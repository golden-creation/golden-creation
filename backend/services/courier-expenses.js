import { stateExpenseReport } from "./delhivery-shipping-policy.js";
import { assertNotProtectedLiveBackfill, toCsv } from "./delhivery-finance-guards.js";

const MODES = new Set(["surface", "express"]);
const PAYMENTS = new Set(["prepaid", "cod", "partial-cod"]);
const SOURCES = new Set(["manual", "api", "import"]);

function money(value) {
  const text = String(value ?? "0").trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  return text.includes(".") ? text : `${text}.00`;
}

export function normalizeCourierExpense(body = {}) {
  const problems = [];
  const state = String(body.state || "").trim();
  const mode = String(body.mode || "").trim().toLowerCase();
  const paymentMode = String(body.paymentMode || "").trim().toLowerCase();
  if (!state) problems.push("State is required.");
  if (!MODES.has(mode)) problems.push("Shipping mode must be surface or express.");
  if (!PAYMENTS.has(paymentMode)) problems.push("Payment mode must be prepaid, cod, or partial-cod.");
  const source = String(body.source || "manual").trim().toLowerCase();
  const expenseDate = String(body.expenseDate || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(expenseDate)) problems.push("Expense date is required.");
  if (!SOURCES.has(source)) problems.push("Expense source must be manual, api, or import.");
  const amounts = {
    estimated: money(body.estimated ?? "0"),
    actual: money(body.actual ?? "0"),
    codHandling: money(body.codHandling ?? "0"),
    expressRecovered: money(body.expressRecovered ?? "0"),
    rto: money(body.rto ?? "0"),
    reverse: money(body.reverse ?? "0"),
    weightAdjustment: money(body.weightAdjustment ?? body.weight_adjustment ?? "0"),
    fuel: money(body.fuel ?? body.fuel_amount ?? "0"),
    gst: money(body.gst ?? "0"),
    customerShipping: money(body.customerShipping ?? "0"),
  };
  if (Object.values(amounts).some((value) => value === null)) problems.push("Amounts must be zero or positive with up to two decimals.");
  if (body.treatEstimateAsActual === true) {
    problems.push("Estimated courier cost must never be recorded as actual expense.");
  }
  const orderNumber = String(body.orderNumber || "").trim();
  const awbNumber = String(body.awb || body.awbNumber || "").trim();
  const invoiceReference = String(body.invoiceReference || "").trim();
  const estimatedEqualsActual = amounts.estimated && amounts.actual && amounts.estimated === amounts.actual && amounts.actual !== "0.00";
  const verifiedInvoiceEvidence = Boolean(invoiceReference);
  if (estimatedEqualsActual && !verifiedInvoiceEvidence) {
    problems.push("Estimated courier cost must never be recorded as actual expense.");
  }
  if (amounts.actual !== "0.00" && !verifiedInvoiceEvidence) {
    problems.push("Verified actual courier expense requires an invoice reference.");
  }
  if ((orderNumber === "108" || awbNumber === "48351010003194") && estimatedEqualsActual && !verifiedInvoiceEvidence) {
    problems.push("Order 108 AWB 48351010003194 estimate and observed wallet reduction are not verified final courier expense.");
  }
  if ((orderNumber === "108" || awbNumber === "48351010003194") && amounts.actual !== "0.00" && !verifiedInvoiceEvidence) {
    problems.push("Protected live AWB actual expense requires a verified invoice reference.");
  }
  const protectedCheck = assertNotProtectedLiveBackfill({
    orderNumber,
    awb: awbNumber,
    treatEstimateAsActual: body.treatEstimateAsActual === true || (estimatedEqualsActual && !verifiedInvoiceEvidence),
    treatObservedWalletAsActual: body.treatObservedWalletAsActual === true,
  });
  if (!protectedCheck.ok) problems.push(protectedCheck.message || protectedCheck.code);
  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    row: {
      state,
      pin: String(body.pin || "").trim(),
      zone: String(body.zone || "").trim(),
      mode,
      paymentMode,
      ...amounts,
      rtoIncludesForward: body.rtoIncludesForward === true,
      gstIncluded: body.gstIncluded === true,
      codHandlingIncluded: body.codHandlingIncluded === true,
      verified: true,
      source,
      expenseDate,
      orderNumber: String(body.orderNumber || "").trim(),
      shipmentId: body.shipmentId ? Number(body.shipmentId) : null,
      parcelReference: String(body.parcelReference || "").trim(),
      awbNumber: String(body.awb || body.awbNumber || "").trim(),
      verificationNote: String(body.verificationNote || "").trim().slice(0, 255),
      invoiceReference: String(body.invoiceReference || "").trim(),
      importBatchId: body.importBatchId ? Number(body.importBatchId) : null,
    },
  };
}

export function courierChargeIdentity(row) {
  if (row.shipmentId) return `shipment:${row.shipmentId}`;
  if (row.awbNumber) return `awb:${row.awbNumber}`;
  if (row.parcelReference) return `parcel:${row.orderNumber}:${row.parcelReference}`;
  return `manual:${row.state}|${row.pin}|${row.mode}|${row.expenseDate}|${row.orderNumber}|${row.actual}|${row.codHandling}|${row.rto}|${row.reverse}|${row.gst}|${row.customerShipping}`;
}

export function filterCourierExpenses(rows, filter = {}) {
  const state = String(filter.state || "").trim().toLowerCase();
  const mode = String(filter.mode || "").trim().toLowerCase();
  const pin = String(filter.pin || "").trim();
  const orderNumber = String(filter.orderNumber || "").trim().toLowerCase();
  const from = String(filter.from || "").trim();
  const to = String(filter.to || "").trim();
  const verified = String(filter.verified || "").trim().toLowerCase();
  const awb = String(filter.awb || filter.awbNumber || "").trim().toLowerCase();
  return rows.filter((row) => {
    if (state && String(row.state).toLowerCase() !== state) return false;
    if (mode && row.mode !== mode) return false;
    if (pin && String(row.pin || "") !== pin) return false;
    if (orderNumber && String(row.orderNumber || "").toLowerCase() !== orderNumber) return false;
    if (awb && String(row.awbNumber || "").toLowerCase() !== awb) return false;
    if (from && String(row.expenseDate) < from) return false;
    if (to && String(row.expenseDate) > to) return false;
    if (verified === "yes" && row.verified !== true) return false;
    if (verified === "no" && row.verified === true) return false;
    return true;
  });
}

export function expenseReportRows(rows) {
  return stateExpenseReport(rows).map((row) => {
    const net = Number(row.netBorne);
    return {
      ...row,
      netExpense: net > 0 ? row.netBorne : "0.00",
      shippingSurplus: net < 0 ? Math.abs(net).toFixed(2) : "0.00",
      estimateDifference: (Number(row.actual) - Number(row.estimated)).toFixed(2),
    };
  });
}

export async function insertCourierExpense(query, body, adminId) {
  const parsed = normalizeCourierExpense(body);
  if (!parsed.ok) return { status: 400, message: parsed.problems[0] };
  const row = parsed.row;
  try {
    await query(
      `INSERT INTO delhivery_courier_expenses
        (state_name, pin, zone_code, shipping_mode, payment_mode, estimated_amount, actual_amount, cod_handling, express_recovered, rto_amount, rto_includes_forward, reverse_amount, weight_adjustment, fuel_amount, gst_amount, gst_included, customer_shipping, expense_date, order_number, shipment_id, parcel_reference, awb_number, charge_identity, expense_source, verified, verified_by, verification_note, invoice_reference, import_batch_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
      [row.state, row.pin, row.zone || null, row.mode, row.paymentMode, row.estimated, row.actual, row.codHandling, row.expressRecovered, row.rto, row.rtoIncludesForward ? 1 : 0, row.reverse, row.weightAdjustment || "0.00", row.fuel || "0.00", row.gst, row.gstIncluded ? 1 : 0, row.customerShipping, row.expenseDate, row.orderNumber, row.shipmentId, row.parcelReference || null, row.awbNumber || null, courierChargeIdentity(row), row.source, adminId || null, row.verificationNote || null, row.invoiceReference || null, row.importBatchId || null]
    );
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") return { status: 409, message: "This expense is already recorded." };
    if (error?.code === "ER_BAD_FIELD_ERROR") {
      await query(
        `INSERT INTO delhivery_courier_expenses
          (state_name, pin, zone_code, shipping_mode, payment_mode, estimated_amount, actual_amount, cod_handling, express_recovered, rto_amount, rto_includes_forward, reverse_amount, gst_amount, gst_included, customer_shipping, expense_date, order_number, shipment_id, parcel_reference, awb_number, charge_identity, expense_source, verified, verified_by, verification_note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        [row.state, row.pin, row.zone || null, row.mode, row.paymentMode, row.estimated, row.actual, row.codHandling, row.expressRecovered, row.rto, row.rtoIncludesForward ? 1 : 0, row.reverse, row.gst, row.gstIncluded ? 1 : 0, row.customerShipping, row.expenseDate, row.orderNumber, row.shipmentId, row.parcelReference || null, row.awbNumber || null, courierChargeIdentity(row), row.source, adminId || null, row.verificationNote || null]
      );
      return { status: 201, row, changesCheckout: false, schemaFallback: true };
    }
    throw error;
  }
  return { status: 201, row, changesCheckout: false };
}

export async function updateCourierExpense(query, id, body, adminId) {
  const parsed = normalizeCourierExpense(body);
  if (!parsed.ok) return { status: 400, message: parsed.problems[0] };
  const row = parsed.row;
  const result = await query(
    `UPDATE delhivery_courier_expenses
        SET actual_amount = ?, cod_handling = ?, gst_amount = ?, gst_included = ?, customer_shipping = ?, expense_source = ?, verified_by = ?
      WHERE id = ?`,
    [row.actual, row.codHandling, row.gst, row.gstIncluded ? 1 : 0, row.customerShipping, row.source, adminId || null, Number(id)]
  );
  if (!result?.affectedRows) return { status: 404, message: "Expense was not found." };
  return { status: 200, row, changesCheckout: false };
}

export function mapExpenseRow(row) {
  return {
    id: row.id,
    state: row.state_name,
    pin: row.pin || "",
    zone: row.zone_code || "",
    mode: row.shipping_mode,
    paymentMode: row.payment_mode,
    estimated: row.estimated_amount,
    actual: row.actual_amount,
    codHandling: row.cod_handling,
    expressRecovered: row.express_recovered,
    rto: row.rto_amount,
    rtoIncludesForward: Boolean(row.rto_includes_forward),
    reverse: row.reverse_amount,
    weightAdjustment: row.weight_adjustment ?? "0.00",
    fuel: row.fuel_amount ?? "0.00",
    gst: row.gst_amount,
    gstIncluded: Boolean(row.gst_included),
    customerShipping: row.customer_shipping,
    expenseDate: row.expense_date instanceof Date ? row.expense_date.toISOString().slice(0, 10) : String(row.expense_date || "").slice(0, 10),
    orderNumber: row.order_number || "",
    shipmentId: row.shipment_id || null,
    parcelReference: row.parcel_reference || "",
    awbNumber: row.awb_number || "",
    source: row.expense_source,
    verified: Boolean(row.verified),
    invoiceReference: row.invoice_reference || "",
    importBatchId: row.import_batch_id || null,
    estimateIsNotActual: true,
  };
}

export function exportCourierExpensesCsv(rows = []) {
  return toCsv(
    ["id", "state", "pin", "mode", "paymentMode", "estimated", "actual", "codHandling", "weightAdjustment", "fuel", "rto", "reverse", "gst", "customerShipping", "awbNumber", "orderNumber", "expenseDate", "invoiceReference", "source"],
    rows
  );
}
