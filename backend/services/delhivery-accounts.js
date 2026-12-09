const money = (value) => {
  const text = String(value ?? "0").trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) throw Object.assign(new Error("Amounts must be exact decimal values."), { code: "AMOUNT" });
  const negative = text.startsWith("-");
  const [whole, fraction = ""] = text.replace("-", "").split(".");
  return (negative ? -1 : 1) * (Number(whole) * 100 + Number(fraction.padEnd(2, "0")));
};
const rupees = (paise) => (paise / 100).toFixed(2);

export function codReceivable(input = {}) {
  const mode = String(input.paymentMode || "").toLowerCase();
  const advance = money(input.advance || 0);
  const storedDue = input.codDue == null ? null : money(input.codDue);
  const expected = mode === "prepaid" ? 0 : storedDue ?? Math.max(0, money(input.orderTotal || 0) - advance);
  const parcels = Array.isArray(input.parcels) ? input.parcels : [];
  const allocated = parcels.reduce((sum, parcel) => sum + money(parcel.allocatedCod || 0), 0);
  if (allocated > expected) throw Object.assign(new Error("Parcel COD allocations exceed the stored order COD balance."), { code: "COD_OVER_ALLOCATED" });
  const collected = money(input.collected || 0);
  const providerRemittance = money(input.providerRemittance || 0);
  const bankReceipt = money(input.bankReceipt || 0);
  const duplicate = Boolean(input.duplicateSettlement);
  let status = "collection_pending";
  if (duplicate) status = "duplicate_settlement";
  else if (input.disputed) status = "disputed_settlement";
  else if (input.reconciliationRequired || (collected > 0 && providerRemittance !== collected)) status = "reconciliation_required";
  else if (bankReceipt > 0 && bankReceipt === providerRemittance) status = "bank_receipt_verified";
  else if (providerRemittance > 0) status = "bank_verification_pending";
  else if (collected > 0) status = "remittance_pending";
  return {
    orderTotal: rupees(money(input.orderTotal || 0)),
    advance: rupees(advance),
    storedCodDue: rupees(expected),
    expectedCollection: rupees(expected),
    actualCollection: rupees(collected),
    expectedRemittance: rupees(collected),
    providerRemittance: rupees(providerRemittance),
    verifiedBankReceipt: rupees(input.bankVerified ? bankReceipt : 0),
    pendingRemittance: rupees(Math.max(0, collected - providerRemittance)),
    settlementDifference: rupees(providerRemittance - bankReceipt),
    status,
    deliveredProvesCollection: false,
    reportProvesBankReceipt: false,
    marksPaid: false,
  };
}

export function courierExpense(input = {}) {
  const names = ["forward", "codHandling", "fuel", "lastMile", "peak", "rto", "reverse", "weightAdjustment", "other"];
  const lines = Object.fromEntries(names.map((name) => [name, money(input[name] || 0)]));
  if (input.rtoIncludesForward) lines.forward = 0;
  const taxable = Object.values(lines).reduce((sum, value) => sum + value, 0);
  const gst = money(input.gst || 0);
  const wallet = money(input.walletRecharge || 0);
  const actual = taxable + gst;
  const customer = money(input.customerShipping || 0);
  return {
    ...Object.fromEntries(Object.entries(lines).map(([name, value]) => [name, rupees(value)])),
    gst: rupees(gst),
    total: rupees(actual),
    walletRecharge: rupees(wallet),
    walletIncludedInExpense: false,
    deductedFromCod: false,
    customerShipping: rupees(customer),
    goldenCreationExpense: rupees(Math.max(0, actual - customer)),
    shippingRecovery: rupees(customer - actual),
    changesCustomerCharge: false,
  };
}

export function previewSettlementImport(rows = [], knownAwbs = []) {
  const seen = new Set();
  const known = new Set(knownAwbs);
  const results = rows.map((row, index) => {
    const errors = [];
    if (!row.awb || !known.has(row.awb)) errors.push("unknown_awb");
    if (!row.settlementReference) errors.push("missing_settlement");
    if (!row.utr) errors.push("missing_utr");
    const key = `${row.settlementReference}|${row.awb}`;
    if (row.settlementReference && seen.has(key)) errors.push("duplicate_settlement");
    if (row.settlementReference) seen.add(key);
    try { money(row.remittance || 0); money(row.gst || 0); } catch { errors.push("amount"); }
    return { row: index + 1, ok: errors.length === 0, errors };
  });
  return { results, posted: false, providerFormatVerified: false };
}

export function settlementCsv(rows) {
  const protect = (value) => /^[\s\t\r]*[=+\-@]/.test(String(value ?? "")) ? `'${value}` : String(value ?? "");
  const header = "awb,order,settlement,utr,remittance";
  return [header, ...rows.map((row) => [row.awb, row.order, row.settlementReference, row.utr, row.remittance].map(protect).join(","))].join("\n");
}
