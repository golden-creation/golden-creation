/**
 * STEP 29-F78 — COD receivables and settlement reconciliation persistence.
 * Distinguishes Delivered / COD Collected / COD Settled.
 * Never marks collected from delivery alone. Never posts accounts or Razorpay.
 */

import { codReceivable, previewSettlementImport } from "./delhivery-accounts.js";
import {
  DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED,
  DELHIVERY_PROTECTED_LIVE_AWB,
  assertFinanceImportPersistAllowed,
  assertSupportedCurrency,
  clean,
  describeFinanceImportGates,
  moneyPaise,
  moneyText,
  resolveFinanceProviderFormatVerified,
  rupees,
  toCsv,
  withFinanceImportTransaction,
} from "./delhivery-finance-guards.js";

export function normalizePaymentMode(value) {
  const text = clean(value).toLowerCase();
  if (text.includes("partial")) return "partial-cod";
  if (text.includes("online") || text === "prepaid" || text === "full online") return "prepaid";
  if (text.includes("cod")) return "cod";
  return "";
}

export function deriveCodLifecycle({
  deliveryStatus = "unknown",
  confirmedCollection = "0.00",
  settledAmount = "0.00",
  expectedCollection = "0.00",
  markCollectedFromDelivery = false,
} = {}) {
  if (markCollectedFromDelivery === true) {
    return {
      ok: false,
      code: "COD_FROM_DELIVERY_FORBIDDEN",
      deliveryStatus: clean(deliveryStatus) || "unknown",
      collectionStatus: "not_collected",
      settlementStatus: "unsettled",
      deliveredProvesCollection: false,
    };
  }
  const expected = moneyPaise(expectedCollection);
  const collected = moneyPaise(confirmedCollection);
  const settled = moneyPaise(settledAmount);
  let collectionStatus = "not_collected";
  if (collected > 0 && collected < expected) collectionStatus = "partially_collected";
  else if (collected > 0 && collected >= expected && expected > 0) collectionStatus = "collected";
  else if (collected > 0 && expected === 0) collectionStatus = "collected";

  let settlementStatus = "unsettled";
  if (settled > 0 && settled < collected) settlementStatus = "partially_settled";
  else if (settled > 0 && collected > 0 && settled >= collected) settlementStatus = "settled";
  else if (settled > 0 && collected === 0) settlementStatus = "discrepancy";

  // Delivery never flips collection.
  if (markCollectedFromDelivery !== true && clean(deliveryStatus).toLowerCase() === "delivered" && collected === 0) {
    collectionStatus = "not_collected";
  }

  return {
    ok: true,
    code: "",
    deliveryStatus: clean(deliveryStatus) || "unknown",
    collectionStatus,
    settlementStatus,
    deliveredProvesCollection: false,
    expectedCollection: rupees(expected),
    confirmedCollection: rupees(collected),
    settledAmount: rupees(settled),
    pendingSettlement: rupees(Math.max(0, collected - settled)),
    outstanding: rupees(Math.max(0, collected - settled)),
    settledRequiresBankEvidence: true,
  };
}

export function buildCodReceivableRecord(order = {}, extras = {}) {
  const paymentMode = normalizePaymentMode(order.paymentMode || order.payment_method);
  if (!paymentMode) {
    return { ok: false, code: "PAYMENT_MODE_UNSUPPORTED" };
  }
  const receivable = codReceivable({
    paymentMode,
    advance: order.amountPaid ?? order.amount_paid ?? order.advance ?? 0,
    codDue: order.codDue ?? order.cod_due,
    orderTotal: order.totalAmount ?? order.total_amount ?? 0,
    collected: extras.confirmedCollection ?? extras.collected ?? 0,
    providerRemittance: extras.providerRemittance ?? extras.settledAmount ?? 0,
    bankReceipt: extras.bankReceipt ?? 0,
    bankVerified: extras.bankVerified === true,
    duplicateSettlement: extras.duplicateSettlement === true,
    disputed: extras.disputed === true,
    reconciliationRequired: extras.reconciliationRequired === true,
    parcels: extras.parcels,
  });
  const lifecycle = deriveCodLifecycle({
    deliveryStatus: extras.deliveryStatus || order.orderStatus || order.order_status || "unknown",
    confirmedCollection: receivable.actualCollection,
    settledAmount: extras.settledAmount ?? "0.00",
    expectedCollection: receivable.expectedCollection,
    markCollectedFromDelivery: extras.markCollectedFromDelivery === true,
  });
  if (!lifecycle.ok) return lifecycle;
  return {
    ok: true,
    orderId: Number(order.orderId || order.id || 0) || null,
    orderNumber: clean(order.orderNumber || order.order_number),
    awbNumber: clean(extras.awb || extras.awbNumber || order.awb || ""),
    paymentMode,
    storedCodDue: receivable.storedCodDue,
    expectedCollection: receivable.expectedCollection,
    confirmedCollection: lifecycle.confirmedCollection,
    settledAmount: extras.bankVerified === true ? lifecycle.settledAmount : "0.00",
    outstanding: extras.bankVerified === true ? lifecycle.outstanding : lifecycle.confirmedCollection,
    razorpayAdvance: moneyText(order.amountPaid ?? order.amount_paid ?? order.advance ?? "0") || "0.00",
    deductionTotal: moneyText(extras.deductionTotal ?? "0.00"),
    deliveryStatus: lifecycle.deliveryStatus,
    collectionStatus: lifecycle.collectionStatus,
    settlementStatus: extras.bankVerified === true ? lifecycle.settlementStatus : (lifecycle.confirmedCollection !== "0.00" ? "unsettled" : lifecycle.settlementStatus),
    status: receivable.status,
    lastSettlementReference: clean(extras.settlementReference || ""),
    lastSettlementDate: clean(extras.settlementDate || "") || null,
    deliveredProvesCollection: false,
    marksPaid: false,
    changesRazorpay: false,
  };
}

export async function upsertCodReceivable(query, order, extras = {}) {
  const record = buildCodReceivableRecord(order, extras);
  if (!record.ok) return record;
  if (!record.orderId) return { ok: false, code: "ORDER_ID_REQUIRED" };
  await query(
    `INSERT INTO delhivery_cod_receivables
      (order_id, order_number, payment_mode, stored_cod_due, expected_collection, confirmed_collection,
       settled_amount, deduction_total, delivery_status, collection_status, settlement_status, status,
       last_settlement_reference, last_settlement_date, awb_number)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       order_number = VALUES(order_number),
       payment_mode = VALUES(payment_mode),
       stored_cod_due = VALUES(stored_cod_due),
       expected_collection = VALUES(expected_collection),
       confirmed_collection = VALUES(confirmed_collection),
       settled_amount = VALUES(settled_amount),
       deduction_total = VALUES(deduction_total),
       delivery_status = VALUES(delivery_status),
       collection_status = VALUES(collection_status),
       settlement_status = VALUES(settlement_status),
       status = VALUES(status),
       last_settlement_reference = VALUES(last_settlement_reference),
       last_settlement_date = VALUES(last_settlement_date),
       awb_number = VALUES(awb_number)`,
    [
      record.orderId,
      record.orderNumber,
      record.paymentMode,
      record.storedCodDue,
      record.expectedCollection,
      record.confirmedCollection,
      record.settledAmount,
      record.deductionTotal || "0.00",
      record.deliveryStatus,
      record.collectionStatus,
      record.settlementStatus,
      record.status,
      record.lastSettlementReference || null,
      record.lastSettlementDate,
      record.awbNumber || null,
    ]
  );
  return { ok: true, record, posted: false, marksPaid: false };
}

export function evaluateSettlementEntry(row = {}, orderByAwb = new Map()) {
  const awb = clean(row.awb || row.awbNumber || row.awb_number);
  const settlementReference = clean(row.settlementReference || row.settlement_reference);
  const remittance = moneyText(row.remittance || row.remittance_amount || "0");
  const collected = moneyText(row.collected || row.collected_amount || remittance || "0");
  const deduction = moneyText(row.deduction || row.deduction_amount || "0");
  const utrReference = clean(row.utr || row.utr_reference || row.bankReference || "") || null;
  const bankVerified = row.bankVerified === true && Boolean(utrReference);
  const errors = [];
  if (!awb) errors.push("missing_awb");
  if (!settlementReference) errors.push("missing_settlement");
  if (!utrReference) errors.push("missing_utr");
  if (remittance == null || collected == null || deduction == null) errors.push("amount");
  const currency = assertSupportedCurrency(row);
  if (!currency.ok) errors.push(currency.code);
  if (awb === DELHIVERY_PROTECTED_LIVE_AWB && row.createProtectedSettlement === true) {
    errors.push("PROTECTED_LIVE_SETTLEMENT_FORBIDDEN");
  }
  const order = orderByAwb.get(awb) || null;
  let entryStatus = "matched";
  let discrepancyCode = "";
  if (!order) {
    entryStatus = "unmatched";
    discrepancyCode = "unknown_awb";
    errors.push("unknown_awb");
  } else {
    const expected = moneyPaise(order.codDue ?? order.cod_due ?? "0");
    const remitted = moneyPaise(remittance || "0");
    if (remitted !== expected && expected > 0) {
      entryStatus = remitted < expected ? "partial" : "discrepancy";
      discrepancyCode = remitted < expected ? "partial_settlement" : "amount_mismatch";
    }
  }
  return {
    ok: errors.filter((code) => code !== "unknown_awb" && code !== "partial_settlement" && code !== "amount_mismatch").length === 0
      || (errors.length === 1 && (errors[0] === "unknown_awb" || errors[0] === "partial_settlement" || errors[0] === "amount_mismatch")),
    softErrors: errors,
    hardReject: errors.some((code) => ["missing_awb", "missing_settlement", "missing_utr", "amount", "PROTECTED_LIVE_SETTLEMENT_FORBIDDEN"].includes(code)),
    entry: {
      awbNumber: awb,
      orderId: order?.id || order?.orderId || null,
      orderNumber: clean(order?.orderNumber || order?.order_number || ""),
      expectedCodDue: order ? moneyText(order.codDue ?? order.cod_due ?? "0") : null,
      remittanceAmount: remittance,
      collectedAmount: collected,
      deductionAmount: deduction,
      utrReference,
      bankVerified,
      entryStatus: bankVerified ? entryStatus : (entryStatus === "matched" ? "bank_verification_pending" : entryStatus),
      discrepancyCode: discrepancyCode || (bankVerified ? null : "bank_verification_pending"),
      settlementReference,
      settlementDate: clean(row.settlementDate || row.settlement_date || "") || null,
    },
  };
}

export function previewCodSettlementImport(rows = [], { knownAwbs = [], ordersByAwb = {} } = {}) {
  const base = previewSettlementImport(rows, knownAwbs);
  const orderMap = new Map(Object.entries(ordersByAwb || {}));
  const normalized = base.results.map((item, index) => {
    const raw = rows[index] || {};
    const evaluated = evaluateSettlementEntry(raw, orderMap);
    const errors = [...item.errors];
    for (const code of evaluated.softErrors) {
      if (!errors.includes(code)) errors.push(code);
    }
    const hard = errors.some((code) => [
      "missing_awb",
      "missing_settlement",
      "missing_utr",
      "amount",
      "UNSUPPORTED_CURRENCY",
      "duplicate_settlement",
      "PROTECTED_LIVE_SETTLEMENT_FORBIDDEN",
    ].includes(code));
    return {
      row: item.row,
      errors,
      ok: !hard,
      hardReject: hard,
      entry: evaluated.entry,
      unmatched: evaluated.entry.entryStatus === "unmatched",
      discrepancy: Boolean(evaluated.entry.discrepancyCode),
    };
  });
  return {
    results: normalized,
    accepted: normalized.filter((item) => item.ok).length,
    rejected: normalized.filter((item) => !item.ok).length,
    unmatched: normalized.filter((item) => item.unmatched).length,
    discrepancies: normalized.filter((item) => item.discrepancy).length,
    posted: false,
    marksPaid: false,
    changesAccounts: false,
    automaticImportEnabled: DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED === true,
    providerFormatVerified: resolveFinanceProviderFormatVerified({}),
    gates: describeFinanceImportGates(),
  };
}

export async function persistCodSettlementImport(query, rows = [], deps = {}) {
  const allowed = deps.officialFinanceControlledPersist === true
    ? { ok: true, providerFormatVerified: false }
    : assertFinanceImportPersistAllowed(deps);
  if (!allowed.ok) {
    return { ok: false, code: allowed.code, inserted: 0, providerFormatVerified: false, message: allowed.message };
  }
  const preview = previewCodSettlementImport(rows, deps);
  const settlementReference = clean(deps.settlementReference || rows[0]?.settlementReference || rows[0]?.settlement_reference);
  if (!settlementReference) {
    return { ok: false, code: "SETTLEMENT_REFERENCE_REQUIRED", preview, inserted: 0 };
  }
  return withFinanceImportTransaction(query, deps, async (txQuery) => {
    const batchInsert = await txQuery(
      `INSERT INTO delhivery_finance_import_batches
        (batch_type, source_filename, row_count, accepted_count, rejected_count, provider_format_verified, actor_admin_id)
       VALUES ('settlement', ?, ?, ?, ?, 0, ?)`,
      [clean(deps.sourceFilename || "settlement-import"), preview.results.length, preview.accepted, preview.rejected, deps.adminId || null]
    );
    const importBatchId = Number(batchInsert?.insertId || 0);
    let settlementBatchId;
    try {
      const created = await txQuery(
        `INSERT INTO delhivery_settlement_batches
          (settlement_reference, settlement_date, deduction_total, gross_amount, net_amount, status, import_batch_id, provider_format_verified)
         VALUES (?, ?, ?, ?, ?, 'imported', ?, 0)`,
        [
          settlementReference,
          clean(deps.settlementDate || rows[0]?.settlementDate || "") || null,
          moneyText(deps.deductionTotal || "0") || "0.00",
          moneyText(deps.grossAmount || "0") || "0.00",
          moneyText(deps.netAmount || "0") || "0.00",
          importBatchId || null,
        ]
      );
      settlementBatchId = Number(created?.insertId || 0);
    } catch (error) {
      if (error?.code === "ER_DUP_ENTRY") {
        return { ok: false, code: "DUPLICATE_SETTLEMENT_REFERENCE", preview, inserted: 0 };
      }
      throw error;
    }

    let inserted = 0;
    const duplicates = [];
    for (const item of preview.results) {
      if (!item.ok || !item.entry) continue;
      const entry = item.entry;
      try {
        await txQuery(
          `INSERT INTO delhivery_settlement_entries
            (batch_id, awb_number, order_id, order_number, expected_cod_due, remittance_amount,
             collected_amount, deduction_amount, utr_reference, bank_verified, entry_status, discrepancy_code)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            settlementBatchId,
            entry.awbNumber,
            entry.orderId,
            entry.orderNumber || null,
            entry.expectedCodDue,
            entry.remittanceAmount,
            entry.collectedAmount,
            entry.deductionAmount,
            entry.utrReference,
            entry.bankVerified === true ? 1 : 0,
            entry.entryStatus,
            entry.discrepancyCode,
          ]
        );
        inserted += 1;
        if (entry.orderId && entry.entryStatus !== "unmatched") {
          await upsertCodReceivable(txQuery, {
            id: entry.orderId,
            orderNumber: entry.orderNumber,
            payment_method: deps.ordersByAwb?.[entry.awbNumber]?.payment_method || "Full COD",
            cod_due: entry.expectedCodDue,
          }, {
            awb: entry.awbNumber,
            confirmedCollection: entry.collectedAmount,
            settledAmount: entry.bankVerified === true ? entry.remittanceAmount : "0.00",
            bankVerified: entry.bankVerified === true,
            bankReceipt: entry.bankVerified === true ? entry.remittanceAmount : "0.00",
            deductionTotal: entry.deductionAmount,
            settlementReference,
            settlementDate: entry.settlementDate,
            deliveryStatus: deps.ordersByAwb?.[entry.awbNumber]?.order_status || "unknown",
          });
        }
      } catch (error) {
        if (error?.code === "ER_DUP_ENTRY") {
          duplicates.push(entry.awbNumber);
          continue;
        }
        throw error;
      }
    }

    return {
      ok: true,
      code: "",
      importBatchId,
      settlementBatchId,
      settlementReference,
      inserted,
      duplicates,
      preview,
      posted: false,
      marksPaid: false,
      changesAccounts: false,
      changesRazorpay: false,
      providerFormatVerified: deps.officialFinanceControlledPersist === true ? false : true,
    };
  });
}

export async function listCodReceivables(query, filter = {}) {
  const limit = Math.min(500, Math.max(1, Number(filter.limit) || 200));
  const params = [
    clean(filter.settlementStatus),
    clean(filter.settlementStatus),
    clean(filter.collectionStatus),
    clean(filter.collectionStatus),
    clean(filter.awb),
    clean(filter.awb),
    clean(filter.paymentMode),
    clean(filter.paymentMode),
    clean(filter.orderNumber),
    clean(filter.orderNumber),
    limit,
  ];
  let rows;
  try {
    rows = await query(
      `SELECT r.id, r.order_id, r.order_number, r.payment_mode, r.stored_cod_due, r.expected_collection, r.confirmed_collection,
              r.settled_amount, r.deduction_total, r.delivery_status, r.collection_status, r.settlement_status, r.status,
              r.last_settlement_reference, r.last_settlement_date, r.awb_number, r.created_at, r.updated_at,
              o.amount_paid AS razorpay_advance, o.total_amount, o.payment_method
         FROM delhivery_cod_receivables r
         LEFT JOIN orders o ON o.id = r.order_id
        WHERE (? = '' OR r.settlement_status = ?)
          AND (? = '' OR r.collection_status = ?)
          AND (? = '' OR r.awb_number = ?)
          AND (? = '' OR r.payment_mode = ?)
          AND (? = '' OR r.order_number = ?)
        ORDER BY r.id DESC
        LIMIT ?`,
      params
    );
  } catch (error) {
    if (error?.code !== "ER_BAD_FIELD_ERROR" && error?.code !== "ER_NO_SUCH_TABLE") throw error;
    rows = await query(
      `SELECT id, order_id, order_number, payment_mode, stored_cod_due, expected_collection, confirmed_collection,
              settled_amount, deduction_total, delivery_status, collection_status, settlement_status, status,
              last_settlement_reference, last_settlement_date, awb_number, created_at, updated_at
         FROM delhivery_cod_receivables
        WHERE (? = '' OR settlement_status = ?)
          AND (? = '' OR collection_status = ?)
          AND (? = '' OR awb_number = ?)
          AND (? = '' OR payment_mode = ?)
          AND (? = '' OR order_number = ?)
        ORDER BY id DESC
        LIMIT ?`,
      params
    );
  }
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    id: row.id,
    orderId: row.order_id,
    orderNumber: row.order_number || "",
    paymentMode: row.payment_mode,
    storedCodDue: row.stored_cod_due,
    expectedCollection: row.expected_collection,
    confirmedCollection: row.confirmed_collection,
    settledAmount: row.settled_amount,
    deductionTotal: row.deduction_total,
    deliveryStatus: row.delivery_status,
    collectionStatus: row.collection_status,
    settlementStatus: row.settlement_status,
    status: row.status,
    lastSettlementReference: row.last_settlement_reference || "",
    lastSettlementDate: row.last_settlement_date,
    awbNumber: row.awb_number || "",
    razorpayAdvance: moneyText(row.razorpay_advance ?? "0") || "0.00",
    orderTotal: moneyText(row.total_amount ?? "0") || "0.00",
    outstanding: rupees(Math.max(0, moneyPaise(row.confirmed_collection || "0") - moneyPaise(row.settled_amount || "0"))),
    razorpayAdvanceIsNotCourierReceivable: true,
    discrepancy: row.settlement_status === "discrepancy" || row.status === "reconciliation_required",
  }));
}

export async function listSettlementDiscrepancies(query) {
  const rows = await query(
    `SELECT e.id, e.batch_id, e.awb_number, e.order_number, e.expected_cod_due, e.remittance_amount,
            e.collected_amount, e.deduction_amount, e.utr_reference, e.bank_verified, e.entry_status, e.discrepancy_code, b.settlement_reference
       FROM delhivery_settlement_entries e
       JOIN delhivery_settlement_batches b ON b.id = e.batch_id
      WHERE e.entry_status IN ('unmatched', 'partial', 'discrepancy', 'bank_verification_pending')
         OR e.discrepancy_code IS NOT NULL
      ORDER BY e.id DESC
      LIMIT 500`
  );
  return Array.isArray(rows) ? rows : [];
}

export function exportCodReceivablesCsv(rows = []) {
  return toCsv(
    ["orderNumber", "awbNumber", "paymentMode", "storedCodDue", "expectedCollection", "confirmedCollection", "settledAmount", "outstanding", "deductionTotal", "deliveryStatus", "collectionStatus", "settlementStatus", "status"],
    rows
  );
}
