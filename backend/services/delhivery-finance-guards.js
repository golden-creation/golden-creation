/**
 * STEP 29-F78 / F78-A — Shared finance reconciliation guards and money helpers.
 * Does not call providers or post accounts on import.
 */

/** Live Order 108 / AWB must not be auto-backfilled from estimate or observed wallet. */
export const DELHIVERY_PROTECTED_LIVE_ORDER_NUMBER = "108";
export const DELHIVERY_PROTECTED_LIVE_AWB = "48351010003194";

/** Automatic/cron settlement import stays off until separate owner approval. */
export const DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED = false;

/**
 * Manual finance import persistence gate.
 * Default OFF: previews remain available; DB persist requires owner activation.
 */
export const DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED = false;

/**
 * Server-owned provider format lock.
 * Remains false until official wallet/settlement/invoice sample formats are approved.
 * Client-supplied providerFormatVerified is ignored.
 */
export const DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED = false;

export const WALLET_TRANSACTION_TYPES = Object.freeze([
  "deduction",
  "credit",
  "recharge",
  "adjustment",
]);

export const SUPPORTED_FINANCE_CURRENCIES = Object.freeze(["INR", "RS", "RUPEE", "RUPEES", "₹"]);

export function clean(value) {
  return String(value ?? "").trim();
}

export function moneyText(value, { allowNegative = false } = {}) {
  const text = clean(value || "0");
  const pattern = allowNegative ? /^-?\d+(\.\d{1,2})?$/ : /^\d+(\.\d{1,2})?$/;
  if (!pattern.test(text)) return null;
  return text.includes(".") ? text : `${text}.00`;
}

export function moneyPaise(value, { allowNegative = false } = {}) {
  const text = moneyText(value, { allowNegative });
  if (text == null) throw Object.assign(new Error("Amounts must be exact decimal values."), { code: "AMOUNT" });
  const negative = text.startsWith("-");
  const [whole, fraction = ""] = text.replace("-", "").split(".");
  return (negative ? -1 : 1) * (Number(whole) * 100 + Number(fraction.padEnd(2, "0")));
}

export function rupees(paise) {
  return (Number(paise) / 100).toFixed(2);
}

export function assertSupportedCurrency(row = {}) {
  const raw = clean(row.currency || row.Currency || row.curr || "INR");
  if (!raw) return { ok: true, currency: "INR" };
  const normalized = raw.toUpperCase().replace(/\s+/g, "");
  if (SUPPORTED_FINANCE_CURRENCIES.includes(normalized) || normalized === "INR") {
    return { ok: true, currency: "INR" };
  }
  return {
    ok: false,
    code: "UNSUPPORTED_CURRENCY",
    message: "Only INR amounts are supported for Delhivery finance reconciliation.",
  };
}

export function isProtectedLiveShipment({ orderNumber = "", awb = "" } = {}) {
  return clean(orderNumber) === DELHIVERY_PROTECTED_LIVE_ORDER_NUMBER
    || clean(awb) === DELHIVERY_PROTECTED_LIVE_AWB;
}

export const DELHIVERY_BLOCKED_ORDER_NUMBER = "106";

/** Shared historical hold used by cancel, manifest, pickup and finance mutations. */
export function assertHistoricalOrderHold(input = {}) {
  const orderNumber = clean(input.orderNumber || input.order_number);
  const awb = clean(input.awb || input.awbNumber || input.awb_number);
  if (orderNumber === DELHIVERY_BLOCKED_ORDER_NUMBER) {
    return { ok: false, code: "ORDER_106_BLOCKED", message: "Order 106 remains independently blocked." };
  }
  if (isProtectedLiveShipment({ orderNumber, awb })) {
    return {
      ok: false,
      code: "PROTECTED_LIVE_SHIPMENT",
      message: "Order 108 / AWB 48351010003194 is on HOLD and cannot be cancelled, remanifested, rebooked, returned, or refunded.",
    };
  }
  return { ok: true };
}

/**
 * Reject treating estimate / observed wallet movement as verified actual expense
 * for the protected live AWB.
 */
export function assertNotProtectedLiveBackfill(input = {}) {
  if (!isProtectedLiveShipment(input)) return { ok: true };
  if (input.allowProtectedMutation === true) {
    return { ok: false, code: "PROTECTED_LIVE_SHIPMENT_MUTATION_FORBIDDEN" };
  }
  if (input.treatEstimateAsActual === true || input.treatObservedWalletAsActual === true) {
    return {
      ok: false,
      code: "PROTECTED_LIVE_EXPENSE_BACKFILL_FORBIDDEN",
      message: "Order 108 AWB 48351010003194 estimate and observed wallet reduction are not verified final courier expense.",
    };
  }
  if (input.markCodCollectedFromDelivery === true) {
    return {
      ok: false,
      code: "PROTECTED_LIVE_COD_FROM_DELIVERY_FORBIDDEN",
      message: "Delivery alone must never mark COD collected for the protected live shipment.",
    };
  }
  return { ok: true };
}

/**
 * Server-owned format verification. Never trusts client body.providerFormatVerified.
 * Isolated fake tests may override via providerFormatVerifiedOverride only.
 */
export function resolveFinanceProviderFormatVerified(deps = {}) {
  if (deps.isolatedFake === true && deps.providerFormatVerifiedOverride === true) {
    return true;
  }
  return DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED === true;
}

export function assertFinanceImportPersistAllowed(deps = {}) {
  if (deps.automatic === true) {
    return { ok: false, code: "AUTOMATIC_FINANCE_IMPORT_DISABLED" };
  }
  // Client-supplied providerFormatVerified is never read; only server flag / test override.
  if (!resolveFinanceProviderFormatVerified(deps)) {
    return {
      ok: false,
      code: "PROVIDER_FORMAT_UNVERIFIED",
      message: "Finance import persistence requires server-owned provider format verification.",
      providerFormatVerified: false,
    };
  }
  const env = deps.env || process.env;
  const runtimeEnabled = ["1", "true", "yes", "on"].includes(String(env.DELHIVERY_FINANCE_IMPORT_RUNTIME_ENABLED || "").trim().toLowerCase());
  const killSwitchClosed = ["1", "true", "yes", "on"].includes(String(env.DELHIVERY_FINANCE_IMPORT_GATE_CLOSED || "").trim().toLowerCase());
  if (killSwitchClosed && deps.isolatedFake !== true) {
    return {
      ok: false,
      code: "FINANCE_IMPORT_GATE_CLOSED",
      message: "Finance import kill-switch is closed.",
      persistEnabled: false,
    };
  }
  if (DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED !== true && deps.isolatedFake !== true) {
    return {
      ok: false,
      code: "FINANCE_IMPORT_PERSIST_DISABLED",
      message: "Manual finance import persistence gate is closed.",
      persistEnabled: false,
    };
  }
  if (!runtimeEnabled && deps.isolatedFake !== true) {
    return {
      ok: false,
      code: "FINANCE_IMPORT_RUNTIME_DISABLED",
      message: "Finance import runtime gate is closed.",
      persistEnabled: false,
    };
  }
  return {
    ok: true,
    providerFormatVerified: true,
    persistEnabled: (DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED === true && runtimeEnabled && !killSwitchClosed)
      || deps.isolatedFake === true,
  };
}

/**
 * Run import work atomically when a real DB query is available.
 * Isolated fakes skip START/COMMIT.
 */
export async function withFinanceImportTransaction(query, deps, work) {
  if (typeof deps?.runInTransaction === "function") {
    return deps.runInTransaction(async (txQuery) => work(txQuery));
  }
  if (deps?.isolatedFake === true || typeof query !== "function") {
    return work(query);
  }
  await query("START TRANSACTION");
  try {
    const result = await work(query);
    if (result && result.ok === false) {
      await query("ROLLBACK");
      return result;
    }
    await query("COMMIT");
    return result;
  } catch (error) {
    try {
      await query("ROLLBACK");
    } catch {
      // ignore rollback failure; surface original error
    }
    throw error;
  }
}

export function csvEscape(value) {
  const text = String(value ?? "");
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function toCsv(headers, rows) {
  const lines = [headers.join(",")];
  for (const row of rows) {
    lines.push(headers.map((key) => csvEscape(row[key])).join(","));
  }
  return `${lines.join("\n")}\n`;
}

export function describeFinanceImportGates(env = process.env) {
  const runtimeEnabled = ["1", "true", "yes", "on"].includes(String(env.DELHIVERY_FINANCE_IMPORT_RUNTIME_ENABLED || "").trim().toLowerCase());
  const killSwitchClosed = ["1", "true", "yes", "on"].includes(String(env.DELHIVERY_FINANCE_IMPORT_GATE_CLOSED || "").trim().toLowerCase());
  return Object.freeze({
    financeImportPersistEnabled: DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED === true
      && runtimeEnabled
      && !killSwitchClosed
      && DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED === true,
    financeImportSourceEnabled: DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED === true,
    financeImportRuntimeEnabled: runtimeEnabled,
    financeImportGateClosed: killSwitchClosed,
    automaticSettlementImportEnabled: DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED === true,
    providerFormatVerified: DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED === true,
    accountsPostingSeparate: true,
  });
}
