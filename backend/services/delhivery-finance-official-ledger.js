/**
 * Canonical official courier expense ledger.
 * Invoice charges, GST and VAS are recorded once from official documents.
 * Wallet deductions, wallet recharges and COD remittances never become expenses
 * or revenue merely because money moved. Credit notes are credits, not expenses.
 */
import { clean, moneyPaise, rupees, toCsv } from "./delhivery-finance-guards.js";

const missingSchema = (error) => error?.code === "ER_NO_SUCH_TABLE" || error?.code === "ER_BAD_FIELD_ERROR";

export function officialLedgerIdentity({ sourceKind, sourceReference, awb = "", category = "", providerLineId = "" } = {}) {
  return ["official", clean(sourceKind), clean(sourceReference), clean(awb), clean(category), clean(providerLineId)].join("|");
}

export function buildOfficialLedgerRows(preview = {}) {
  if (preview.kind === "credit_debit_note") {
    const note = preview.note || {};
    return [{
      ledgerIdentity: officialLedgerIdentity({ sourceKind: "credit_note", sourceReference: note.memoNumber, awb: note.awb || "", category: note.classification || "credit" }),
      sourceKind: "credit_note",
      sourceReference: note.memoNumber,
      direction: "credit",
      category: note.classification || "credit",
      awbNumber: note.awb || "",
      orderId: preview.rows?.[0]?.orderId || null,
      orderNumber: preview.rows?.[0]?.orderNumber || null,
      taxableAmount: note.amount,
      gstAmount: preview.totals?.pdf?.gst || "0.00",
      totalAmount: note.amount,
    }];
  }
  if (!["domestic_invoice", "communication_vas", "protect_vas"].includes(preview.kind)) return [];
  const orderByRow = new Map((preview.rows || []).map((row) => [row.row, row]));
  const gstByRow = new Map((preview.rows || []).map((row) => [row.row, row.gst || "0.00"]));
  const gstAssigned = new Set();
  return (preview.charges || []).map((charge) => {
    const row = orderByRow.get(charge.row) || {};
    const gst = gstAssigned.has(charge.row) ? "0.00" : (gstByRow.get(charge.row) || "0.00");
    gstAssigned.add(charge.row);
    const taxable = charge.amount;
    return {
      ledgerIdentity: officialLedgerIdentity({
        sourceKind: preview.kind,
        sourceReference: preview.document?.reference,
        awb: charge.awb,
        category: charge.chargeType,
        providerLineId: charge.providerLineId || "",
      }),
      sourceKind: preview.kind,
      sourceReference: preview.document?.reference,
      direction: "expense",
      category: charge.category,
      awbNumber: charge.awb || "",
      orderId: row.orderId || null,
      orderNumber: row.orderNumber || null,
      taxableAmount: taxable,
      gstAmount: gst,
      totalAmount: rupees(moneyPaise(taxable) + moneyPaise(gst)),
    };
  });
}

export async function persistOfficialLedgerRows(query, rows = [], importBatchId = null) {
  let inserted = 0;
  for (const row of rows) {
    await query(
      `INSERT INTO delhivery_official_expense_ledger
        (ledger_identity, source_kind, source_reference, direction, category, awb_number, order_id, order_number,
         taxable_amount, gst_amount, total_amount, import_batch_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [row.ledgerIdentity, row.sourceKind, row.sourceReference, row.direction, row.category, row.awbNumber,
        row.orderId, row.orderNumber, row.taxableAmount, row.gstAmount, row.totalAmount, importBatchId]
    );
    inserted += 1;
  }
  return inserted;
}

export async function loadOfficialLedger(query, filter = {}) {
  const where = [];
  const params = [];
  if (filter.awb) { where.push("awb_number = ?"); params.push(clean(filter.awb)); }
  if (filter.orderNumber) { where.push("order_number = ?"); params.push(clean(filter.orderNumber)); }
  if (filter.sourceKind) { where.push("source_kind = ?"); params.push(clean(filter.sourceKind)); }
  if (filter.direction) { where.push("direction = ?"); params.push(clean(filter.direction)); }
  const sql = `SELECT ledger_identity, source_kind, source_reference, direction, category, awb_number, order_id, order_number,
      taxable_amount, gst_amount, total_amount, import_batch_id, created_at
     FROM delhivery_official_expense_ledger${where.length ? ` WHERE ${where.join(" AND ")}` : ""}
     ORDER BY id`;
  try {
    const rows = await query(sql, params);
    return { installed: true, rows };
  } catch (error) {
    if (missingSchema(error)) return { installed: false, rows: [] };
    throw error;
  }
}

export function summarizeOfficialLedger(rows = []) {
  let expenses = 0;
  let credits = 0;
  let gst = 0;
  for (const row of rows) {
    const total = moneyPaise(row.total_amount || row.totalAmount || "0");
    if ((row.direction || "") === "credit") credits += total;
    else {
      expenses += total;
      gst += moneyPaise(row.gst_amount || row.gstAmount || "0");
    }
  }
  return {
    expenseTotal: rupees(expenses),
    creditTotal: rupees(credits),
    gstTotal: rupees(gst),
    netCourierCost: rupees(expenses - credits),
    walletDeductionsCounted: false,
    walletRechargesCounted: false,
    codRemittancesCounted: false,
    walletUsedAsExpense: false,
  };
}

export function exportOfficialLedgerCsv(rows = []) {
  return toCsv(
    ["ledgerIdentity", "sourceKind", "sourceReference", "direction", "category", "awbNumber", "orderNumber", "taxableAmount", "gstAmount", "totalAmount"],
    rows.map((row) => ({
      ledgerIdentity: row.ledger_identity || row.ledgerIdentity,
      sourceKind: row.source_kind || row.sourceKind,
      sourceReference: row.source_reference || row.sourceReference,
      direction: row.direction,
      category: row.category,
      awbNumber: row.awb_number || row.awbNumber,
      orderNumber: row.order_number || row.orderNumber || "",
      taxableAmount: row.taxable_amount || row.taxableAmount,
      gstAmount: row.gst_amount || row.gstAmount,
      totalAmount: row.total_amount || row.totalAmount,
    }))
  );
}
