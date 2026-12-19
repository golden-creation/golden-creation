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

/**
 * B111 — Full COD / Partial COD reconciliation preview.
 * Never marks payment paid, never posts to BUSY, never changes inventory.
 */
/** Production accounts posting. Remains false until separate owner approval. */
export const DELHIVERY_ACCOUNTS_POSTING_ENABLED = false;

/** Automatic settlement import (cron/provider pull). Remains false. */
export const DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED = false;

/** Explicit fake-only marker for accounts posting tests. */
export const ISOLATED_FAKE_ACCOUNTS = Symbol("isolated-fake-delhivery-accounts");

/**
 * Verified courier expense + COD settlement posting preview.
 * Never writes BUSY / ledger. Duplicate refs blocked when deps supply alreadyPostedRefs.
 */
export function previewFinancePosting(input = {}, deps = {}) {
  const reconciliation = previewCodReconciliation(input.reconciliation || input.cod || {});
  const expense = courierExpense(input.expense || {});
  const settlementKey = String(input.settlementReference || input.settlement_reference || "").trim();
  const expenseKey = String(input.expenseReference || input.expense_reference || "").trim();
  const postedRefs = new Set(Array.isArray(deps.alreadyPostedRefs) ? deps.alreadyPostedRefs : []);
  const duplicateSettlement = Boolean(settlementKey && postedRefs.has(`settlement:${settlementKey}`));
  const duplicateExpense = Boolean(expenseKey && postedRefs.has(`expense:${expenseKey}`));
  return {
    ok: reconciliation.ok === true && !duplicateSettlement && !duplicateExpense,
    code: !reconciliation.ok
      ? reconciliation.code
      : (duplicateSettlement
        ? "ACCOUNTS_DUPLICATE_SETTLEMENT"
        : (duplicateExpense ? "ACCOUNTS_DUPLICATE_EXPENSE" : "")),
    reconciliation,
    expense,
    settlementKey,
    expenseKey,
    posted: false,
    postingEnabled: DELHIVERY_ACCOUNTS_POSTING_ENABLED === true,
    automaticSettlementImportEnabled: DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED === true,
    marksPaid: false,
    changesAccounts: false,
    changesInventory: false,
    busyIntegration: "HOLD",
  };
}

export function previewCodReconciliation(input = {}) {
  const mode = String(input.paymentMode || input.payment_method || "").trim();
  const normalized = mode.toLowerCase();
  if (!["full cod", "partial cod", "full online", "cod", "partial-cod", "prepaid"].includes(normalized)) {
    return {
      ok: false,
      code: "PAYMENT_MODE_UNSUPPORTED",
      posted: false,
      marksPaid: false,
      changesInventory: false,
      changesAccounts: false,
    };
  }
  const paymentMode = normalized.includes("partial")
    ? "partial-cod"
    : (normalized.includes("cod") ? "cod" : "prepaid");
  const receivable = codReceivable({
    paymentMode,
    advance: input.advance ?? input.amountPaid ?? input.amount_paid ?? 0,
    codDue: input.codDue ?? input.cod_due,
    orderTotal: input.orderTotal ?? input.total_amount ?? 0,
    parcels: input.parcels,
    collected: input.collected,
    providerRemittance: input.providerRemittance,
    bankReceipt: input.bankReceipt,
    bankVerified: input.bankVerified === true,
    duplicateSettlement: input.duplicateSettlement === true,
    disputed: input.disputed === true,
    reconciliationRequired: input.reconciliationRequired === true,
  });
  const expense = courierExpense({
    forward: input.forwardCourierCharge ?? input.forward ?? 0,
    codHandling: input.codHandling ?? 0,
    gst: input.gst ?? 0,
    customerShipping: input.customerShipping ?? input.shipping_fee ?? 0,
  });
  return {
    ok: true,
    code: "",
    paymentMode,
    receivable,
    expense,
    posted: false,
    marksPaid: false,
    changesInventory: false,
    changesAccounts: false,
    inventoryBoundary: "Admin Dispatched stock deduction remains independent of AWB booking.",
    accountsBoundary: "BUSY posting remains HOLD; this preview does not write ledger entries.",
  };
}

function accountsPostingAuthorized(deps = {}) {
  if (deps.isolatedFakeAccounts === ISOLATED_FAKE_ACCOUNTS) return deps.postingEnabledOverride === true;
  return DELHIVERY_ACCOUNTS_POSTING_ENABLED === true;
}

/**
 * Guarded COD reconciliation posting path.
 * Requires enabled posting gate, explicit authorization token, and non-duplicate settlement refs.
 * Does not invent BUSY mappings. Does not deduct inventory (AWB-driven inventory remains disabled).
 */
export async function executeAuthorizedCodReconciliation(input = {}, deps = {}) {
  const preview = previewCodReconciliation(input);
  if (!preview.ok) {
    return { ...preview, posted: false, reversesInventory: false };
  }
  if (!accountsPostingAuthorized(deps)) {
    return {
      ...preview,
      posted: false,
      code: "ACCOUNTS_POSTING_DISABLED",
      reversesInventory: false,
      inventoryDeducted: false,
    };
  }
  const expected = String(deps.authorizationToken || "").trim();
  const presented = String(input.authorizationToken || deps.presentedAuthorizationToken || "").trim();
  if (!expected || presented !== expected) {
    return {
      ...preview,
      posted: false,
      code: "ACCOUNTS_AUTHORIZATION_REQUIRED",
      reversesInventory: false,
      inventoryDeducted: false,
    };
  }
  if (preview.receivable.status !== "bank_receipt_verified") {
    return {
      ...preview,
      posted: false,
      code: "ACCOUNTS_SETTLEMENT_NOT_VERIFIED",
      reversesInventory: false,
      inventoryDeducted: false,
    };
  }
  const settlementKey = String(input.settlementReference || input.settlement_reference || "").trim();
  if (!settlementKey) {
    return {
      ...preview,
      posted: false,
      code: "ACCOUNTS_SETTLEMENT_REFERENCE_REQUIRED",
      reversesInventory: false,
      inventoryDeducted: false,
    };
  }
  const postedRefs = new Set(Array.isArray(deps.alreadyPostedRefs) ? deps.alreadyPostedRefs : []);
  if (postedRefs.has(settlementKey)) {
    return {
      ...preview,
      posted: false,
      code: "ACCOUNTS_DUPLICATE_SETTLEMENT",
      reversesInventory: false,
      inventoryDeducted: false,
    };
  }
  if (typeof deps.recordSettlement !== "function") {
    return {
      ...preview,
      posted: false,
      code: "ACCOUNTS_RECORDER_REQUIRED",
      reversesInventory: false,
      inventoryDeducted: false,
    };
  }
  await deps.recordSettlement({
    settlementKey,
    preview,
    paymentMode: preview.paymentMode,
  });
  return {
    ...preview,
    posted: true,
    code: "",
    marksPaid: false,
    changesAccounts: true,
    changesInventory: false,
    inventoryDeducted: false,
    reversesInventory: false,
    busyIntegration: "HOLD",
    settlementKey,
  };
}

export function settlementCsv(rows) {
  const protect = (value) => /^[\s\t\r]*[=+\-@]/.test(String(value ?? "")) ? `'${value}` : String(value ?? "");
  const header = "awb,order,settlement,utr,remittance";
  return [header, ...rows.map((row) => [row.awb, row.order, row.settlementReference, row.utr, row.remittance].map(protect).join(","))].join("\n");
}
