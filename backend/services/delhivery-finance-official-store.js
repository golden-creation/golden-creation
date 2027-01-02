/**
 * Database access for official Delhivery finance formats.
 * Lookups are read-only. Writes go through the existing finance import gate
 * and the existing invoice, settlement, batch and event tables.
 */
import { persistCodSettlementImport } from "./delhivery-cod-settlement.js";
import { assertFinanceImportPersistAllowed, clean, moneyPaise, toCsv, withFinanceImportTransaction } from "./delhivery-finance-guards.js";
import { fingerprintOfficialPreview, previewOfficialFinanceDocument } from "./delhivery-finance-official.js";
import {
  assertOfficialFinancePilotDocument,
  assertOfficialFinancePilotPersistAllowed,
} from "./delhivery-official-finance-pilot.js";
import { previewOfficialWalletReportUpload } from "./delhivery-wallet-reconciliation.js";
import crypto from "node:crypto";
import { buildOfficialLedgerRows, persistOfficialLedgerRows } from "./delhivery-finance-official-ledger.js";
import { DELHIVERY_RETURN_PROTECTED_REQUEST_ID } from "./delhivery-return-operations.js";
import { listWalletTransactions } from "./delhivery-wallet-reconciliation.js";

const missingSchema = (error) => error?.code === "ER_NO_SUCH_TABLE" || error?.code === "ER_BAD_FIELD_ERROR";

async function optional(query, sql, params = [], fallback = []) {
  try {
    return await query(sql, params);
  } catch (error) {
    if (missingSchema(error)) return fallback;
    throw error;
  }
}

async function selectIn(query, sql, values, leading = [], fallback = []) {
  const unique = [...new Set(values.filter(Boolean))];
  const out = [];
  for (let i = 0; i < unique.length; i += 500) {
    const chunk = unique.slice(i, i + 500);
    const rows = await optional(query, sql.replace("(?)", `(${chunk.map(() => "?").join(",")})`), [...leading, ...chunk], fallback);
    if (rows === null) return null;
    out.push(...rows);
  }
  return out;
}

export function createOfficialFinanceContext(query) {
  return {
    async lookupShipments(awbs) {
      const forward = await selectIn(query,
        `SELECT s.awb_number, s.order_id, s.order_number, s.cod_amount, s.shipping_mode, s.payment_mode, o.payment_method, o.order_status, o.cod_due
           FROM delhivery_shipments s LEFT JOIN orders o ON o.id = s.order_id
          WHERE s.awb_number IN (?)`, awbs, [], null);
      if (forward === null) return { available: false, shipments: {} };
      const reverse = await selectIn(query,
        `SELECT r.reverse_awb AS awb_number, r.order_id, o.order_number, o.payment_method, o.order_status
           FROM delhivery_reverse_requests r LEFT JOIN orders o ON o.id = r.order_id
          WHERE r.reverse_awb IN (?)`, awbs);
      const held = await optional(query, "SELECT * FROM return_requests WHERE id = ? LIMIT 1", [DELHIVERY_RETURN_PROTECTED_REQUEST_ID]);
      const heldOrderId = Number(held?.[0]?.order_id || 0);
      const shipments = {};
      for (const row of [...reverse, ...forward]) {
        shipments[clean(row.awb_number)] = {
          orderId: Number(row.order_id) || null,
          orderNumber: clean(row.order_number),
          paymentMethod: row.payment_method || "",
          shippingMode: row.shipping_mode || "",
          paymentMode: row.payment_mode || "",
          orderStatus: row.order_status || "",
          codDue: String(row.cod_amount ?? "0.00"),
          returnRequestId: heldOrderId && Number(row.order_id) === heldOrderId ? DELHIVERY_RETURN_PROTECTED_REQUEST_ID : null,
        };
      }
      return { available: true, shipments };
    },

    async findExistingWalletRefs(refs = []) {
      const rows = await selectIn(query,
        "SELECT wallet_reference FROM delhivery_wallet_transactions WHERE wallet_reference IN (?)", refs);
      return rows.map((row) => row.wallet_reference);
    },

    async findExisting(kind, reference) {
      const sql = {
        invoice: "SELECT id FROM delhivery_courier_invoices WHERE invoice_reference = ? LIMIT 1",
        settlement: "SELECT id FROM delhivery_settlement_batches WHERE settlement_reference = ? LIMIT 1",
        credit_note: "SELECT id FROM delhivery_finance_notes WHERE memo_number = ? LIMIT 1",
        wallet: "SELECT id FROM delhivery_finance_import_batches WHERE batch_type = 'wallet' AND source_filename = ? LIMIT 1",
      }[kind];
      const rows = await optional(query, sql, [reference], null);
      return { checked: rows !== null, exists: Boolean(rows?.length) };
    },

    async findExistingCharges(kind, reference, charges) {
      if (kind === "domestic_invoice") {
        const rows = await selectIn(query,
          `SELECT l.awb_number, l.charge_type FROM delhivery_invoice_charge_lines l
             JOIN delhivery_courier_invoices i ON i.id = l.invoice_id
            WHERE i.invoice_reference <> ? AND l.awb_number IN (?)`, charges.map((c) => c.awb), [reference]);
        const existing = new Set(rows.map((row) => `${row.awb_number}|${row.charge_type}`));
        return charges.filter((c) => existing.has(`${c.awb}|${c.chargeType}`)).map((c) => ({ row: c.row, identity: c.identity }));
      }
      const rows = await selectIn(query,
        `SELECT l.provider_line_id FROM delhivery_invoice_charge_lines l
           JOIN delhivery_courier_invoices i ON i.id = l.invoice_id
          WHERE i.invoice_reference <> ? AND l.charge_type = ? AND l.provider_line_id IN (?)`,
        charges.map((c) => c.providerLineId), [reference, kind]);
      const existing = new Set(rows.map((row) => clean(row.provider_line_id).toLowerCase()));
      return charges.filter((c) => existing.has(c.providerLineId.toLowerCase())).map((c) => ({ row: c.row, identity: c.identity }));
    },

    async findExistingSettlements(meta, awbs) {
      const reference = meta.remittanceId || "";
      const rows = await selectIn(query,
        `SELECT e.awb_number FROM delhivery_settlement_entries e
           JOIN delhivery_settlement_batches b ON b.id = e.batch_id
          WHERE b.settlement_reference <> ? AND e.awb_number IN (?)`, awbs, [reference]);
      const found = rows.map((row) => ({ identity: `AWB ${row.awb_number}` }));
      if (meta.transactionId) {
        const utr = await optional(query,
          `SELECT e.id FROM delhivery_settlement_entries e
             JOIN delhivery_settlement_batches b ON b.id = e.batch_id
            WHERE b.settlement_reference <> ? AND e.utr_reference = ? LIMIT 1`, [reference, meta.transactionId]);
        if (utr.length) found.push({ identity: `Transaction ${meta.transactionId}` });
      }
      return found;
    },

    async loadWalletCredits() {
      try {
        return await listWalletTransactions(query, { transactionType: "credit", limit: 500 });
      } catch (error) {
        if (missingSchema(error)) return [];
        throw error;
      }
    },

    async loadVerifiedLinks(memoNumber) {
      const rows = await optional(query,
        "SELECT memo_number, wallet_reference FROM delhivery_finance_notes WHERE memo_number = ? AND wallet_match_verified = 1 AND wallet_reference IS NOT NULL",
        [memoNumber]);
      return rows.map((row) => ({ memoNumber: row.memo_number, walletReference: row.wallet_reference, verified: true }));
    },
  };
}

const filterValue = (value) => (typeof value === "string" ? clean(value) : "");

function conditions(list) {
  const active = list.filter(([value]) => value);
  return { sql: active.map(([, sql]) => ` AND ${sql}`).join(""), params: active.map(([value]) => value) };
}

/**
 * Stored official totals for the dashboard. Returns installed=false before migration.
 * COD filters narrow pending COD. AWB, order and date filters narrow expenses and credits,
 * the same way the existing dashboard filters do.
 */
export async function loadOfficialFinanceTotals(query, filter = {}) {
  const awb = filterValue(filter.awb) || filterValue(filter.awbNumber);
  const orderNumber = filterValue(filter.orderNumber);
  const from = filterValue(filter.from);
  const to = filterValue(filter.to);

  const cod = conditions([
    [awb, "e.awb_number = ?"],
    [orderNumber, "e.order_number = ?"],
    [filterValue(filter.settlementStatus), "r.settlement_status = ?"],
    [filterValue(filter.collectionStatus), "r.collection_status = ?"],
    [filterValue(filter.paymentMode), "r.payment_mode = ?"],
  ]);
  const pending = await optional(query, cod.sql
    ? `SELECT COALESCE(SUM(e.remittance_amount), 0) AS total FROM delhivery_settlement_entries e
         LEFT JOIN delhivery_cod_receivables r ON r.order_id = e.order_id
        WHERE e.bank_verified = 0${cod.sql}`
    : "SELECT COALESCE(SUM(remittance_amount), 0) AS total FROM delhivery_settlement_entries WHERE bank_verified = 0", cod.params);
  const codPending = String(pending?.[0]?.total ?? "0.00");

  const dates = [[from, "i.invoice_date >= ?"], [to, "i.invoice_date <= ?"]];
  const byRow = Boolean(awb || orderNumber);
  const lines = conditions([
    ...dates,
    [awb, "l.awb_number = ?"],
    [orderNumber, "l.order_id IN (SELECT o.id FROM orders o WHERE o.order_number = ?)"],
  ]);
  const notes = conditions([
    [from, "note_date >= ?"],
    [to, "note_date <= ?"],
    [awb, "awb_number = ?"],
  ]);
  const fromLines = "FROM delhivery_invoice_charge_lines l JOIN delhivery_courier_invoices i ON i.id = l.invoice_id WHERE l.charge_category IS NOT NULL";
  try {
    const charges = await query(
      `SELECT l.charge_category AS category, SUM(l.amount) AS amount ${fromLines}${lines.sql} GROUP BY l.charge_category`, lines.params);
    let invoices;
    if (byRow) {
      // Invoice-level PDF GST and rounding cannot be split by AWB, so row GST comes from the CSV source rows.
      const source = conditions([
        ...dates,
        [awb, "s.awb_number = ?"],
        [orderNumber, `(s.invoice_id, s.source_row) IN (SELECT l.invoice_id, l.source_row FROM delhivery_invoice_charge_lines l
          WHERE l.order_id IN (SELECT o.id FROM orders o WHERE o.order_number = ?))`],
      ]);
      [invoices] = await query(
        `SELECT COALESCE(SUM(s.cgst_amount + s.sgst_amount + s.igst_amount), 0) AS gst, 0 AS rounding
           FROM delhivery_invoice_source_rows s JOIN delhivery_courier_invoices i ON i.id = s.invoice_id
          WHERE i.invoice_kind IS NOT NULL${source.sql}`, source.params);
    } else {
      const range = conditions(dates);
      [invoices] = await query(
        `SELECT COALESCE(SUM(i.gst_amount), 0) AS gst, COALESCE(SUM(i.rounding_difference), 0) AS rounding
           FROM delhivery_courier_invoices i WHERE i.invoice_kind IS NOT NULL${range.sql}`, range.params);
    }
    let noteSql = notes.sql;
    let noteParams = notes.params;
    if (orderNumber) {
      // Resolved separately because shipment and note tables can use different collations.
      const forward = await query("SELECT awb_number FROM delhivery_shipments WHERE order_number = ? AND awb_number IS NOT NULL", [orderNumber]);
      const reverse = await optional(query,
        "SELECT r.reverse_awb AS awb_number FROM delhivery_reverse_requests r JOIN orders o ON o.id = r.order_id WHERE o.order_number = ? AND r.reverse_awb IS NOT NULL", [orderNumber]);
      const awbs = [...new Set([...forward, ...reverse].map((row) => clean(row.awb_number)).filter(Boolean))];
      noteSql += awbs.length ? ` AND awb_number IN (${awbs.map(() => "?").join(",")})` : " AND 1 = 0";
      noteParams = [...noteParams, ...awbs];
    }
    const credits = await query(
      `SELECT memo_number, classification, amount FROM delhivery_finance_notes WHERE note_type = 'credit'${noteSql}`, noteParams);
    return {
      installed: true,
      charges: charges.map((row) => ({ category: row.category, amount: String(row.amount) })),
      gst: String(invoices?.gst ?? "0.00"),
      rounding: String(invoices?.rounding ?? "0.00"),
      credits: credits.map((row) => ({ memoNumber: row.memo_number, classification: row.classification, amount: String(row.amount) })),
      codPending,
      ...(byRow ? { scopeNote: "Filtered by AWB or order: official GST uses CSV row amounts, and invoice-level rounding is left out." } : {}),
    };
  } catch (error) {
    if (missingSchema(error)) return { installed: false, codPending };
    throw error;
  }
}

const refuse = (code, message) => ({ ok: false, code, message, inserted: 0, posted: false, changesAccounts: false });

async function insertBatch(query, type, filename, count, adminId) {
  const result = await query(
    `INSERT INTO delhivery_finance_import_batches
      (batch_type, source_filename, row_count, accepted_count, rejected_count, provider_format_verified, actor_admin_id)
     VALUES (?, ?, ?, ?, 0, 0, ?)`, [type, filename, count, count, adminId || null]);
  return Number(result.insertId);
}

async function recordEvent(query, type, reference, adminId) {
  await query("INSERT INTO delhivery_finance_events (event_type, reference_key, actor_admin_id) VALUES (?, ?, ?)",
    [type, reference, adminId || null]);
}

async function persistInvoice(query, preview, adminId) {
  const { document: doc, totals: { csv, pdf }, files } = preview;
  const batchId = await insertBatch(query, "invoice", files.csv, preview.rowCount, adminId);
  const created = await query(
    `INSERT INTO delhivery_courier_invoices
      (invoice_reference, invoice_date, gst_amount, total_amount, import_batch_id, invoice_kind,
       taxable_amount, cgst_amount, sgst_amount, igst_amount,
       source_taxable_amount, source_cgst_amount, source_sgst_amount, source_igst_amount, source_total_amount,
       rounding_difference, reconciliation_status, source_csv_sha256, source_pdf_sha256)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [doc.reference, doc.date, pdf.gst, pdf.total, batchId, preview.kind,
      pdf.taxable, pdf.cgst, pdf.sgst, pdf.igst,
      csv.taxable, csv.cgst, csv.sgst, csv.igst, csv.total,
      preview.reconciliation.totalDifference, preview.reconciliation.status, files.csvSha256, files.pdfSha256]);
  const invoiceId = Number(created.insertId);
  const orderByRow = new Map();
  for (const row of preview.rows) {
    orderByRow.set(row.row, row.orderId);
    await query(
      `INSERT INTO delhivery_invoice_source_rows
        (invoice_id, source_row, awb_number, provider_line_id, provider_order_reference, provider_channel, provider_status,
         provider_timestamp, provider_charge_vas, taxable_amount, cgst_amount, sgst_amount, igst_amount, total_amount)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [invoiceId, row.row, row.awb, row.messageId || "", row.providerOrderId || null, row.channel || null,
        clean(row.status || row.statusType).slice(0, 40) || null, row.txnDate || row.pickupDate || null, row.chargeVas ?? null,
        row.taxable, row.cgst, row.sgst, row.igst, row.total]);
  }
  for (const charge of preview.charges) {
    await query(
      `INSERT INTO delhivery_invoice_charge_lines
        (invoice_id, charge_type, amount, awb_number, provider_line_id, charge_category, source_column, source_row, order_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [invoiceId, charge.chargeType, charge.amount, charge.awb, charge.providerLineId, charge.category, charge.sourceColumn,
        charge.row, orderByRow.get(charge.row) || null]);
  }
  for (const item of preview.roundingDiscrepancies) {
    await query(
      `INSERT INTO delhivery_invoice_rounding_differences
        (invoice_id, scope, field_name, source_row, stated_amount, compared_amount, difference_amount)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [invoiceId, item.scope, item.field, item.row || 0, item.expected, item.actual, item.difference]);
  }
  const ledgerInserted = await persistOfficialLedgerRows(query, buildOfficialLedgerRows(preview), batchId);
  await recordEvent(query, "official_invoice_import", doc.reference, adminId);
  return {
    ok: true, code: "", importBatchId: batchId, invoiceId, inserted: preview.charges.length, ledgerInserted,
    unmatchedAwbs: preview.awbMatch.unmatched, posted: false, changesAccounts: false,
  };
}

async function persistNote(query, preview, adminId) {
  const { note, walletOverlap, files } = preview;
  const batchId = await insertBatch(query, "credit_note", files.pdf, 1, adminId);
  await query(
    `INSERT INTO delhivery_finance_notes
      (memo_number, note_type, classification, document_title, note_date, amount, amount_basis, gst_amount, reason,
       referenced_document, source_reference, awb_number, wallet_match_status, wallet_reference, wallet_match_verified,
       source_pdf_sha256, import_batch_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [note.memoNumber, note.noteType, note.classification, note.documentTitle, note.date, note.amount, note.amountBasis,
      preview.totals.pdf.gst, note.reason.slice(0, 500), note.referencedDocument, note.sourceReference?.slice(0, 120) || null,
      note.awb, walletOverlap.status, walletOverlap.finalMatch, walletOverlap.finalMatch ? 1 : 0, files.pdfSha256, batchId]);
  const ledgerInserted = await persistOfficialLedgerRows(query, buildOfficialLedgerRows(preview), batchId);
  await recordEvent(query, "official_credit_note_import", note.memoNumber, adminId);
  return {
    ok: true, code: "", importBatchId: batchId, inserted: 1, ledgerInserted,
    walletOverlapStatus: walletOverlap.status, walletMatchVerified: Boolean(walletOverlap.finalMatch),
    posted: false, changesAccounts: false,
  };
}

async function persistOfficialWallet(query, preview, adminId) {
  const batchId = await insertBatch(query, "wallet", preview.sourceFilename, preview.uniqueTransactions || preview.rowCount || 0, adminId);
  let inserted = 0;
  for (const item of preview.results || []) {
    if (!item.ok || !item.normalized) continue;
    const row = item.normalized;
    const protectedAwb = clean(row.awbNumber) === "48351010003194";
    await query(
      `INSERT INTO delhivery_wallet_transactions
        (wallet_reference, transaction_type, amount, awb_number, order_id, provider_reference, match_status, verified, import_batch_id, transaction_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      [
        row.walletReference,
        row.transactionType,
        row.amount,
        row.awbNumber,
        protectedAwb ? null : (row.orderId || null),
        row.providerReference,
        row.matchStatus,
        batchId,
        row.transactionDate,
      ]
    );
    inserted += 1;
  }
  if (inserted !== Number(preview.uniqueTransactions || inserted)) {
    return refuse("DOCUMENT_INVALID", "WalletReport persistence must store every unique transaction.");
  }
  await recordEvent(query, "official_wallet_import", preview.sourceFilename, adminId);
  return {
    ok: true, code: "", importBatchId: batchId, inserted, posted: false, changesAccounts: false,
    isFinalCourierExpense: false, marksPaid: false,
  };
}

export async function previewOfficialWalletReportDocument(files = {}, context = {}) {
  const file = files.file || files.wallet;
  const preview = await previewOfficialWalletReportUpload(file);
  const fileSha256 = file?.buffer ? crypto.createHash("sha256").update(file.buffer).digest("hex") : null;
  const existing = typeof context.findExisting === "function"
    ? await context.findExisting("wallet", preview.sourceFilename || file?.originalname || "")
    : { checked: false, exists: false };
  const refs = (preview.results || []).map((item) => item.normalized?.walletReference).filter(Boolean);
  let duplicateRefs = 0;
  if (refs.length && typeof context.findExistingWalletRefs === "function") {
    duplicateRefs = ((await context.findExistingWalletRefs(refs)) || []).length;
  }
  const documentAlreadyImported = existing.exists === true || duplicateRefs > 0;
  return {
    ...preview,
    valid: preview.ok === true,
    kind: "wallet_report",
    document: { reference: String(preview.sourceFilename || "").replace(/\.xlsx$/i, ""), date: preview.reportDate?.reportDateIso || null, type: "wallet_report" },
    rowCount: preview.uniqueTransactions || 0,
    rows: (preview.results || []).map((item) => ({
      row: item.row,
      walletReference: item.normalized?.walletReference || "",
      transactionType: item.normalized?.transactionType || "",
      amount: item.normalized?.amount || "",
      awbNumber: item.normalized?.awbNumber || "",
      matchStatus: item.matchStatus,
    })),
    files: { upload: preview.sourceFilename, fileSha256, walletSha256: fileSha256 },
    duplicates: {
      count: (documentAlreadyImported ? 1 : 0) + duplicateRefs,
      documentAlreadyImported,
      storageChecked: existing.checked === true,
      items: [],
    },
    previewFingerprint: fingerprintOfficialPreview("wallet_report", { walletSha256: fileSha256, fileSha256 }, {}),
    persistEnabled: false,
    providerFormatVerified: false,
    posted: false,
  };
}

async function persistRemittance(query, preview, deps, context) {
  const { metadata: meta, totals: { csv }, files, rows } = preview;
  const { shipments } = await context.lookupShipments(rows.map((row) => row.awb));
  const ordersByAwb = Object.fromEntries(Object.entries(shipments).map(([awb, s]) => [awb, {
    id: s.orderId, order_number: s.orderNumber, cod_due: s.codDue, payment_method: s.paymentMethod, order_status: s.orderStatus,
  }]));
  const result = await persistCodSettlementImport(query, rows.map((row) => ({
    awb: row.awb,
    settlementReference: meta.remittanceId,
    settlementDate: meta.remittanceDate,
    utr: meta.transactionId,
    remittance: row.amountPayable,
    collected: row.codAmount,
    deduction: row.deduction,
    bankVerified: false,
  })), {
    ...deps,
    runInTransaction: (work) => work(query),
    sourceFilename: files.upload,
    settlementReference: meta.remittanceId,
    settlementDate: meta.remittanceDate,
    deductionTotal: csv.deduction,
    grossAmount: csv.codAmount,
    netAmount: csv.amountPayable,
    knownAwbs: preview.awbMatch.matched,
    ordersByAwb,
    officialFinanceControlledPersist: deps.officialFinanceControlledPersist === true || deps.isolatedFake === true,
  });
  if (!result.ok) return result;
  if (result.inserted !== rows.length) return refuse("SETTLEMENT_INCOMPLETE", "Not every remittance row could be stored.");
  await query(
    `UPDATE delhivery_settlement_batches
        SET provider_status = ?, provider_transaction_id = ?, metadata_source = ?, source_csv_sha256 = ?
      WHERE id = ?`,
    [meta.providerStatus, meta.transactionId, meta.source, files.csvSha256, result.settlementBatchId]);
  for (const row of rows) {
    await query("UPDATE delhivery_settlement_entries SET provider_order_reference = ? WHERE batch_id = ? AND awb_number = ?",
      [row.providerOrderId || null, result.settlementBatchId, row.awb]);
  }
  await recordEvent(query, "official_remittance_import", meta.remittanceId, deps.adminId);
  return { ok: true, code: "", importBatchId: result.importBatchId, settlementBatchId: result.settlementBatchId, inserted: result.inserted, posted: false, changesAccounts: false, marksPaid: false };
}

/**
 * Re-parses the uploaded files on the server and stores a whole document or nothing.
 * Requires a caller-provided transaction (deps.runInTransaction).
 * Unmatched AWBs are stored without forcing an order link. Protected records stay refused.
 */
export async function persistOfficialFinanceDocument(kind, files, metadata = {}, deps = {}) {
  const globalAllowed = assertFinanceImportPersistAllowed(deps);
  const pilotAllowed = globalAllowed.ok ? { ok: false } : assertOfficialFinancePilotPersistAllowed(deps);
  const allowed = globalAllowed.ok ? globalAllowed : pilotAllowed;
  if (!allowed.ok) return { ...refuse(allowed.code, allowed.message), providerFormatVerified: false };
  if (pilotAllowed.ok) {
    const scoped = assertOfficialFinancePilotDocument({ kind, files }, deps);
    if (!scoped.ok) return { ...refuse(scoped.code, scoped.message), providerFormatVerified: false };
  }
  if (typeof deps.runInTransaction !== "function" && typeof deps.query !== "function") {
    return refuse("TRANSACTION_REQUIRED", "A database transaction is required.");
  }
  if (deps.requirePreviewFingerprint === true && !clean(deps.previewFingerprint)) {
    return refuse("PREVIEW_FINGERPRINT_REQUIRED", "Confirm import must include the preview fingerprint.");
  }
  try {
    return await withFinanceImportTransaction(deps.query, deps, async (query) => {
      const context = createOfficialFinanceContext(query);
      const preview = kind === "wallet_report"
        ? await previewOfficialWalletReportDocument(files, context)
        : await previewOfficialFinanceDocument(kind, files, metadata, context);
      if (pilotAllowed.ok && preview.duplicates?.documentAlreadyImported) {
        return refuse("DUPLICATE_DOCUMENT", "This document was already imported.");
      }
      if (kind === "wallet_report" ? preview.ok !== true : (!preview.ok || !preview.valid)) {
        return { ...refuse("DOCUMENT_INVALID", "Document failed validation."), validationErrors: preview.validationErrors };
      }
      if (preview.duplicates?.documentAlreadyImported) return refuse("DUPLICATE_DOCUMENT", "This document was already imported.");
      const expected = kind === "wallet_report"
        ? preview.previewFingerprint
        : fingerprintOfficialPreview(kind, preview.files || {}, metadata);
      if (deps.previewFingerprint && deps.previewFingerprint !== expected) {
        return refuse("PREVIEW_MISMATCH", "Confirm import must use the same files and metadata as the preview.");
      }
      if (preview.awbMatch?.protected?.length) return refuse("PROTECTED_RECORD", "Document includes a protected order or return.");
      if (kind === "credit_debit_note" && (/debit/i.test(preview.document?.pdf?.title || "") || preview.note?.noteType === "debit")) {
        return refuse("DEBIT_NOTE_FORMAT_UNVERIFIED", "Debit note format is not verified.");
      }
      if (pilotAllowed.ok) {
        const scoped = assertOfficialFinancePilotDocument({ kind, files, preview, metadata }, deps);
        if (!scoped.ok) return { ...refuse(scoped.code, scoped.message), providerFormatVerified: false };
        if (kind === "wallet_report") {
          const stored = await persistOfficialWallet(query, preview, deps.adminId);
          return { ...stored, persistEnabled: true, officialFinancePilot: true, providerFormatVerified: false };
        }
        if (kind === "credit_debit_note") {
          if (preview.note.classification === "unclassified_credit") return refuse("CREDIT_UNCLASSIFIED", "Credit note type needs manual review.");
          if (preview.walletOverlap.status === "wallet_not_checked") return refuse("WALLET_CHECK_REQUIRED", "Check wallet overlap before storing a credit note.");
          const stored = await persistNote(query, preview, deps.adminId);
          return { ...stored, persistEnabled: true, officialFinancePilot: true, providerFormatVerified: false };
        }
        if (!preview.awbMatch?.lookupAvailable) {
          return refuse("AWB_LOOKUP_UNAVAILABLE", "Shipment lookup is required before official finance persistence.");
        }
        if (kind === "cod_remittance") {
          if (preview.metadata.missing.length) return refuse("METADATA_MISSING", "Complete remittance metadata is required.");
          if (preview.settlement.providerRemittanceStatus !== "remitted") return refuse("REMITTANCE_NOT_COMPLETED", "Provider status must be Completed.");
          const stored = await persistRemittance(query, preview, { ...deps, officialFinanceControlledPersist: true }, context);
          return { ...stored, persistEnabled: stored.ok === true, officialFinancePilot: true, providerFormatVerified: false };
        }
        if (!preview.totals.pdf) return refuse("PDF_REQUIRED", "The invoice PDF is required.");
        const stored = await persistInvoice(query, preview, deps.adminId);
        return { ...stored, persistEnabled: true, officialFinancePilot: true, providerFormatVerified: false };
      }
      if (kind === "wallet_report") {
        return refuse("PROVIDER_FORMAT_UNVERIFIED", "Finance import persistence requires server-owned provider format verification.");
      }
      if (kind === "credit_debit_note") {
        if (preview.note.classification === "unclassified_credit") return refuse("CREDIT_UNCLASSIFIED", "Credit note type needs manual review.");
        if (preview.walletOverlap.status === "wallet_not_checked") return refuse("WALLET_CHECK_REQUIRED", "Check wallet overlap before storing a credit note.");
        return persistNote(query, preview, deps.adminId);
      }
      if (!preview.awbMatch?.lookupAvailable) {
        return refuse("AWB_LOOKUP_UNAVAILABLE", "Shipment lookup is required before official finance persistence.");
      }
      if (kind === "cod_remittance") {
        if (preview.metadata.missing.length) return refuse("METADATA_MISSING", "Complete remittance metadata is required.");
        if (preview.settlement.providerRemittanceStatus !== "remitted") return refuse("REMITTANCE_NOT_COMPLETED", "Provider status must be Completed.");
        return persistRemittance(query, preview, deps, context);
      }
      if (!preview.totals.pdf) return refuse("PDF_REQUIRED", "The invoice PDF is required.");
      return persistInvoice(query, preview, deps.adminId);
    });
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") return refuse("DUPLICATE_DOCUMENT", "This document was already imported.");
    throw error;
  }
}

export async function resolveOfficialWalletOverlap(input = {}, deps = {}) {
  const allowed = assertFinanceImportPersistAllowed(deps);
  if (!allowed.ok) return { ...refuse(allowed.code, allowed.message), providerFormatVerified: false };
  if (typeof deps.runInTransaction !== "function" && typeof deps.query !== "function") {
    return refuse("TRANSACTION_REQUIRED", "A database transaction is required.");
  }
  const memoNumber = clean(input.memoNumber);
  const walletReference = clean(input.walletReference);
  const evidenceBasis = clean(input.evidenceBasis);
  const evidenceNote = clean(input.evidenceNote).slice(0, 255);
  if (!memoNumber || !walletReference) return refuse("OVERLAP_EVIDENCE_REQUIRED", "Memo number and wallet reference are required.");
  if (!["memo_number_in_wallet_transaction", "operator_evidence"].includes(evidenceBasis)) {
    return refuse("OVERLAP_EVIDENCE_REQUIRED", "Possible wallet overlap needs explicit evidence.");
  }
  if (evidenceBasis === "operator_evidence" && evidenceNote.length < 8) {
    return refuse("OVERLAP_EVIDENCE_REQUIRED", "Operator evidence needs a short note.");
  }
  try {
    return await withFinanceImportTransaction(deps.query, deps, async (query) => {
      const notes = await query("SELECT * FROM delhivery_finance_notes WHERE memo_number = ? LIMIT 1", [memoNumber]);
      const note = notes?.[0];
      if (!note) return refuse("NOTE_NOT_FOUND", "Credit note is not stored.");
      if (Number(note.wallet_match_verified) === 1) return refuse("OVERLAP_ALREADY_RESOLVED", "This credit note already has a verified wallet link.");
      if (note.wallet_match_status !== "possible_match") return refuse("OVERLAP_NOT_PENDING", "Only a possible wallet overlap can be resolved.");
      const wallet = await optional(query, "SELECT wallet_reference, provider_reference, amount, transaction_type FROM delhivery_wallet_transactions WHERE wallet_reference = ? LIMIT 1", [walletReference], null);
      if (wallet === null) return refuse("WALLET_STORAGE_UNAVAILABLE", "Wallet storage is not available.");
      const walletRow = wallet?.[0];
      if (!walletRow) return refuse("WALLET_REFERENCE_NOT_FOUND", "Wallet reference is not stored.");
      if (clean(walletRow.transaction_type) !== "credit") return refuse("WALLET_REFERENCE_NOT_CREDIT", "Overlap resolution needs a wallet credit.");
      if (moneyPaise(walletRow.amount) !== moneyPaise(note.amount)) {
        return refuse("OVERLAP_AMOUNT_MISMATCH", "Wallet credit amount must match the stored credit note.");
      }
      if (evidenceBasis === "memo_number_in_wallet_transaction") {
        const haystack = `${walletRow.provider_reference || ""} ${walletRow.wallet_reference || ""}`;
        if (!haystack.includes(memoNumber)) return refuse("WALLET_IDENTITY_MISSING", "The wallet transaction does not carry this memo number.");
      }
      await query(
        `UPDATE delhivery_finance_notes
            SET wallet_match_status = 'verified_match', wallet_reference = ?, wallet_match_verified = 1
          WHERE memo_number = ?`,
        [walletReference, memoNumber]
      );
      await query(
        `INSERT INTO delhivery_official_overlap_resolutions
          (memo_number, wallet_reference, evidence_basis, evidence_note, actor_admin_id)
         VALUES (?, ?, ?, ?, ?)`,
        [memoNumber, walletReference, evidenceBasis, evidenceNote, deps.adminId || null]
      );
      await recordEvent(query, "official_wallet_overlap_resolved", memoNumber, deps.adminId);
      return { ok: true, code: "", memoNumber, walletReference, walletMatchVerified: true, posted: false, changesAccounts: false };
    });
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") return refuse("DUPLICATE_OVERLAP_LINK", "This memo or wallet reference is already linked.");
    if (missingSchema(error)) return refuse("OFFICIAL_STORAGE_MISSING", "Official finance storage is not installed.");
    throw error;
  }
}

function importFilter(filter = {}) {
  const where = ["batch_type IN ('invoice','credit_note','settlement','wallet')"];
  const params = [];
  if (filter.batchType) { where.push("batch_type = ?"); params.push(clean(filter.batchType)); }
  if (filter.from) { where.push("created_at >= ?"); params.push(`${clean(filter.from)} 00:00:00`); }
  if (filter.to) { where.push("created_at <= ?"); params.push(`${clean(filter.to)} 23:59:59`); }
  return { sql: where.join(" AND "), params };
}

export async function listOfficialFinanceImports(query, filter = {}) {
  const { sql, params } = importFilter(filter);
  try {
    const rows = await query(
      `SELECT id, batch_type, source_filename, row_count, accepted_count, rejected_count, actor_admin_id, created_at
         FROM delhivery_finance_import_batches WHERE ${sql} ORDER BY id DESC`,
      params
    );
    return { installed: true, rows };
  } catch (error) {
    if (missingSchema(error)) return { installed: false, rows: [] };
    throw error;
  }
}

export async function listOfficialFinanceDiscrepancies(query, filter = {}) {
  const rows = [];
  try {
    const rounding = await query(
      `SELECT i.invoice_reference AS reference, r.scope, r.field_name, r.source_row, r.stated_amount, r.compared_amount, r.difference_amount
         FROM delhivery_invoice_rounding_differences r
         JOIN delhivery_courier_invoices i ON i.id = r.invoice_id
        ORDER BY r.id`
    );
    for (const item of rounding) {
      rows.push({
        type: "rounding",
        reference: item.reference,
        awb: "",
        detail: `${item.scope} ${item.field_name} row ${item.source_row}`,
        amount: String(item.difference_amount),
      });
    }
    const unmatched = await query(
      `SELECT i.invoice_reference AS reference, s.awb_number, s.total_amount
         FROM delhivery_invoice_source_rows s
         JOIN delhivery_courier_invoices i ON i.id = s.invoice_id
         LEFT JOIN delhivery_invoice_charge_lines l ON l.invoice_id = s.invoice_id AND l.source_row = s.source_row
        WHERE l.order_id IS NULL
        GROUP BY i.invoice_reference, s.awb_number, s.total_amount`
    );
    for (const item of unmatched) {
      if (filter.awb && clean(item.awb_number) !== clean(filter.awb)) continue;
      rows.push({ type: "unmatched_awb", reference: item.reference, awb: item.awb_number, detail: "No order link", amount: String(item.total_amount) });
    }
    const notes = await query(
      `SELECT memo_number, awb_number, amount, wallet_match_status, wallet_match_verified
         FROM delhivery_finance_notes WHERE wallet_match_status = 'possible_match' AND wallet_match_verified = 0`
    );
    for (const item of notes) {
      rows.push({ type: "wallet_overlap", reference: item.memo_number, awb: item.awb_number || "", detail: "Possible wallet overlap needs evidence", amount: String(item.amount) });
    }
    const settlements = await query(
      `SELECT b.settlement_reference, e.awb_number, e.remittance_amount, e.entry_status, e.bank_verified
         FROM delhivery_settlement_entries e
         JOIN delhivery_settlement_batches b ON b.id = e.batch_id
        WHERE e.bank_verified = 0`
    );
    for (const item of settlements) {
      rows.push({
        type: item.entry_status === "unmatched" ? "unmatched_awb" : "cod_pending",
        reference: item.settlement_reference,
        awb: item.awb_number,
        detail: item.entry_status,
        amount: String(item.remittance_amount),
      });
    }
  } catch (error) {
    if (missingSchema(error)) return { installed: false, rows: [] };
    throw error;
  }
  const filtered = rows.filter((row) => {
    if (filter.type && row.type !== filter.type) return false;
    if (filter.awb && clean(row.awb) !== clean(filter.awb)) return false;
    if (filter.reference && clean(row.reference) !== clean(filter.reference)) return false;
    return true;
  });
  return { installed: true, rows: filtered };
}

export function exportOfficialFinanceRowsCsv(rows = [], headers) {
  return toCsv(headers, rows);
}
