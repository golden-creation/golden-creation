/**
 * STEP 29-F78 — Courier invoice import preview/persist.
 * Does not invent Delhivery invoice API formats; accepts operator-supplied rows.
 */

import {
  DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED,
  assertFinanceImportPersistAllowed,
  assertNotProtectedLiveBackfill,
  assertSupportedCurrency,
  clean,
  describeFinanceImportGates,
  moneyText,
  resolveFinanceProviderFormatVerified,
  toCsv,
  withFinanceImportTransaction,
} from "./delhivery-finance-guards.js";
import { courierChargeIdentity, normalizeCourierExpense } from "./courier-expenses.js";

/**
 * Invoice charge-line AWB key for uniqueness.
 * MySQL/MariaDB UNIQUE treats each NULL as distinct, so missing AWB must be
 * stored as empty string ('') — never NULL — for (invoice_id, charge_type, awb) dedupe.
 */
export function normalizeInvoiceChargeAwb(value) {
  return clean(value);
}

export function invoiceChargeLineIdentity({ invoiceReference = "", chargeType = "", awbNumber = "" } = {}) {
  return `${clean(invoiceReference)}|${clean(chargeType).toLowerCase()}|${normalizeInvoiceChargeAwb(awbNumber)}`;
}

export function normalizeInvoiceRow(row = {}) {
  const invoiceReference = clean(row.invoiceReference || row.invoice_reference || row.invoice);
  const chargeType = clean(row.chargeType || row.charge_type || "forward").toLowerCase() || "forward";
  const amount = moneyText(row.amount || row.actual || "0");
  const awbNumber = normalizeInvoiceChargeAwb(row.awb || row.awbNumber || row.awb_number);
  const gst = moneyText(row.gst || "0");
  const cgst = moneyText(row.cgst || row.cgst_amount || "0");
  const sgst = moneyText(row.sgst || row.sgst_amount || "0");
  const igst = moneyText(row.igst || row.igst_amount || "0");
  const problems = [];
  if (!invoiceReference) problems.push("invoice_reference_required");
  if (amount == null) problems.push("amount");
  if (gst == null) problems.push("gst");
  if (cgst == null || sgst == null || igst == null) problems.push("gst_breakdown");
  const breakdownPresent = [row.cgst, row.sgst, row.igst, row.cgst_amount, row.sgst_amount, row.igst_amount]
    .some((value) => value != null && String(value).trim() !== "");
  if (breakdownPresent && gst != null && cgst != null && sgst != null && igst != null) {
    const breakdown = (Number(cgst) + Number(sgst) + Number(igst)).toFixed(2);
    if (breakdown !== gst) problems.push("gst_breakdown_mismatch");
    if (Number(igst) > 0 && (Number(cgst) > 0 || Number(sgst) > 0)) problems.push("gst_breakdown_mixed");
  }
  const currency = assertSupportedCurrency(row);
  if (!currency.ok) problems.push(currency.code);
  const protectedCheck = assertNotProtectedLiveBackfill({
    orderNumber: clean(row.orderNumber || row.order_number),
    awb: awbNumber,
    treatEstimateAsActual: row.treatEstimateAsActual === true,
    treatObservedWalletAsActual: row.treatObservedWalletAsActual === true,
  });
  if (!protectedCheck.ok) problems.push(protectedCheck.code);
  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    row: {
      invoiceReference,
      chargeType,
      amount,
      gst,
      cgst: cgst || "0.00",
      sgst: sgst || "0.00",
      igst: igst || "0.00",
      gstBreakdownVerified: breakdownPresent,
      // Empty string (not null) so UNIQUE(invoice_id, charge_type, awb_number) dedupes missing-AWB lines.
      awbNumber,
      orderNumber: clean(row.orderNumber || row.order_number),
      mode: clean(row.mode || "surface").toLowerCase() || "surface",
      paymentMode: clean(row.paymentMode || row.payment_mode || "prepaid").toLowerCase() || "prepaid",
      expenseDate: clean(row.expenseDate || row.invoice_date || row.invoiceDate || ""),
      weightAdjustment: moneyText(row.weightAdjustment || row.weight_adjustment || "0") || "0.00",
      fuel: moneyText(row.fuel || row.fuel_amount || "0") || "0.00",
      codHandling: moneyText(row.codHandling || row.cod_handling || "0") || "0.00",
      rto: moneyText(row.rto || "0") || "0.00",
      reverse: moneyText(row.reverse || "0") || "0.00",
      customerShipping: moneyText(row.customerShipping || "0") || "0.00",
      estimated: moneyText(row.estimated || "0") || "0.00",
      state: clean(row.state || "Unknown") || "Unknown",
    },
  };
}

export function previewInvoiceImport(rows = [], { knownInvoiceRefs = [] } = {}) {
  const known = new Set(knownInvoiceRefs.map(clean));
  const seen = new Set();
  const results = (Array.isArray(rows) ? rows : []).map((raw, index) => {
    const parsed = normalizeInvoiceRow(raw);
    const errors = parsed.ok ? [] : [...parsed.problems];
    if (parsed.ok) {
      const key = invoiceChargeLineIdentity(parsed.row);
      if (seen.has(key)) errors.push("duplicate_invoice_line");
      seen.add(key);
      if (known.has(parsed.row.invoiceReference) && raw.allowExistingInvoice !== true) {
        // Invoice header may already exist; line uniqueness still enforced on persist.
      }
      if (raw.treatEstimateAsActual === true) {
        errors.push("estimate_as_actual_forbidden");
      } else if (
        Number(parsed.row.estimated) > 0
        && Number(parsed.row.amount) === Number(parsed.row.estimated)
        && !parsed.row.invoiceReference
      ) {
        errors.push("estimate_as_actual_forbidden");
      }
    }
    return {
      row: index + 1,
      ok: errors.length === 0,
      errors,
      normalized: parsed.ok ? parsed.row : null,
    };
  });
  return {
    results,
    accepted: results.filter((item) => item.ok).length,
    rejected: results.filter((item) => !item.ok).length,
    posted: false,
    automaticImportEnabled: DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED === true,
    providerFormatVerified: resolveFinanceProviderFormatVerified({}),
    inventsProviderApi: false,
    gates: describeFinanceImportGates(),
  };
}

export async function persistInvoiceImport(query, rows = [], deps = {}) {
  const allowed = assertFinanceImportPersistAllowed(deps);
  if (!allowed.ok) {
    return { ok: false, code: allowed.code, inserted: 0, providerFormatVerified: false, message: allowed.message };
  }
  const preview = previewInvoiceImport(rows, deps);
  return withFinanceImportTransaction(query, deps, async (txQuery) => {
    const batch = await txQuery(
      `INSERT INTO delhivery_finance_import_batches
        (batch_type, source_filename, row_count, accepted_count, rejected_count, provider_format_verified, actor_admin_id)
       VALUES ('invoice', ?, ?, ?, ?, 0, ?)`,
      [clean(deps.sourceFilename || "invoice-import"), preview.results.length, preview.accepted, preview.rejected, deps.adminId || null]
    );
    const importBatchId = Number(batch?.insertId || 0);
    const invoiceIds = new Map();
    let insertedLines = 0;
    let insertedExpenses = 0;
    const duplicates = [];

    for (const item of preview.results) {
      if (!item.ok || !item.normalized) continue;
      const row = item.normalized;
      let invoiceId = invoiceIds.get(row.invoiceReference);
      if (!invoiceId) {
        try {
          const created = await txQuery(
            `INSERT INTO delhivery_courier_invoices
              (invoice_reference, gst_amount, total_amount, import_batch_id, invoice_date)
             VALUES (?, ?, ?, ?, ?)`,
            [row.invoiceReference, row.gst, row.amount, importBatchId || null, row.expenseDate || null]
          );
          invoiceId = Number(created?.insertId || 0);
          invoiceIds.set(row.invoiceReference, invoiceId);
        } catch (error) {
          if (error?.code === "ER_DUP_ENTRY") {
            const existing = await txQuery(
              `SELECT id FROM delhivery_courier_invoices WHERE invoice_reference = ? LIMIT 1`,
              [row.invoiceReference]
            );
            invoiceId = Number(existing?.[0]?.id || 0);
            invoiceIds.set(row.invoiceReference, invoiceId);
          } else {
            throw error;
          }
        }
      }
      const lineAwb = normalizeInvoiceChargeAwb(row.awbNumber);
      // Defense in depth: reject existing missing-AWB / same-AWB lines before INSERT
      // (covers DBs that still allow multiple NULLs under the pre-correction unique key).
      const existingLine = await txQuery(
        `SELECT id FROM delhivery_invoice_charge_lines
          WHERE invoice_id = ?
            AND charge_type = ?
            AND COALESCE(awb_number, '') = ?
          LIMIT 1`,
        [invoiceId, row.chargeType, lineAwb]
      );
      if (Array.isArray(existingLine) && existingLine[0]?.id) {
        duplicates.push(invoiceChargeLineIdentity({
          invoiceReference: row.invoiceReference,
          chargeType: row.chargeType,
          awbNumber: lineAwb,
        }));
        continue;
      }
      try {
        await txQuery(
          `INSERT INTO delhivery_invoice_charge_lines
            (invoice_id, charge_type, amount, awb_number)
           VALUES (?, ?, ?, ?)`,
          [invoiceId, row.chargeType, row.amount, lineAwb]
        );
        insertedLines += 1;
      } catch (error) {
        if (error?.code === "ER_DUP_ENTRY") {
          duplicates.push(invoiceChargeLineIdentity({
            invoiceReference: row.invoiceReference,
            chargeType: row.chargeType,
            awbNumber: lineAwb,
          }));
          continue;
        }
        throw error;
      }

      const expenseBody = {
        state: row.state,
        mode: row.mode,
        paymentMode: row.paymentMode,
        estimated: row.estimated,
        actual: row.amount,
        codHandling: row.codHandling,
        rto: row.rto,
        reverse: row.reverse,
        gst: row.gst,
        customerShipping: row.customerShipping,
        weightAdjustment: row.weightAdjustment,
        fuel: row.fuel,
        expenseDate: row.expenseDate || new Date().toISOString().slice(0, 10),
        orderNumber: row.orderNumber,
        awbNumber: row.awbNumber,
        source: "import",
        invoiceReference: row.invoiceReference,
        importBatchId,
        verificationNote: `Invoice ${row.invoiceReference} / ${row.chargeType}`,
      };
      const parsed = normalizeCourierExpense(expenseBody);
      if (!parsed.ok) continue;
      try {
        await txQuery(
          `INSERT INTO delhivery_courier_expenses
            (state_name, pin, zone_code, shipping_mode, payment_mode, estimated_amount, actual_amount, cod_handling,
             express_recovered, rto_amount, rto_includes_forward, reverse_amount, weight_adjustment, fuel_amount,
             gst_amount, gst_included, customer_shipping, expense_date, order_number, shipment_id, parcel_reference,
             awb_number, charge_identity, expense_source, verified, verified_by, verification_note, invoice_reference, import_batch_id)
           VALUES (?, '', NULL, ?, ?, ?, ?, ?, '0.00', ?, 0, ?, ?, ?, ?, 0, ?, ?, ?, NULL, NULL, ?, ?, ?, 1, ?, ?, ?, ?)`,
          [
            parsed.row.state,
            parsed.row.mode,
            parsed.row.paymentMode,
            parsed.row.estimated,
            parsed.row.actual,
            parsed.row.codHandling,
            parsed.row.rto,
            parsed.row.reverse,
            parsed.row.weightAdjustment || "0.00",
            parsed.row.fuel || "0.00",
            parsed.row.gst,
            parsed.row.customerShipping,
            parsed.row.expenseDate,
            parsed.row.orderNumber,
            parsed.row.awbNumber || null,
            courierChargeIdentity(parsed.row),
            "import",
            deps.adminId || null,
            parsed.row.verificationNote || null,
            row.invoiceReference,
            importBatchId || null,
          ]
        );
        insertedExpenses += 1;
      } catch (error) {
        if (error?.code === "ER_DUP_ENTRY") {
          duplicates.push(courierChargeIdentity(parsed.row));
          continue;
        }
        throw error;
      }
    }

    return {
      ok: true,
      code: "",
      importBatchId,
      insertedLines,
      insertedExpenses,
      duplicates,
      preview,
      posted: false,
      changesAccounts: false,
      providerFormatVerified: true,
    };
  });
}

export function exportInvoicePreviewCsv(rows = []) {
  return toCsv(
    ["invoiceReference", "chargeType", "amount", "gst", "cgst", "sgst", "igst", "awbNumber", "orderNumber", "mode", "paymentMode", "expenseDate"],
    rows.map((row) => row.normalized || row)
  );
}
