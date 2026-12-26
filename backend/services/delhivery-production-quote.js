/**
 * Production Delhivery READ-ONLY quote + PIN serviceability path.
 * Authorized GETs only:
 *   - /c/api/pin-codes/json/
 *   - /api/kinko/v1/invoice/charges/.json
 * No shipment create, pickup, NDR, cancel, checkout enablement, or DB writes.
 * Importing this module does not call Delhivery.
 */

import {
  approvedDelhiveryUrl,
  assertDelhiveryReady,
  DELHIVERY_PRODUCTION_ORIGIN,
  delhiveryRequest,
  describeDelhiveryConfig,
  readDelhiveryConfig,
  redactDelhiverySecrets,
} from "./delhivery-client.js";
import { PINCODE_PATH, normalizeIndianPin } from "./delhivery-serviceability.js";
import { KNOWN_CHARGE_KEYS, SHIPPING_CHARGE_PATH } from "./delhivery-shipping-cost.js";
import {
  buildOperatorReconciliationReport,
  normalizeCommercialProviderQuote,
  reconcileCommercialQuote,
} from "./delhivery-quote-reconciliation.js";
import {
  QUOTE_VERIFY_ALLOWED_GET_PATHS,
  QUOTE_VERIFY_PROHIBITED_PATHS,
  assertQuoteOnlyPath,
  defaultCommercialChargeRecord,
} from "./delhivery-quote-verification.js";
import { checkoutEnabled } from "./delhivery-shipping-policy.js";
import {
  cartPaymentBand,
  porterAvailability,
  resolveCodPinEligibility,
  rupeesToPaise,
  standardDeliveryCharge,
} from "./payment-policy.js";
import { SHIPMENT_CREATE_PATH } from "./delhivery-booking.js";
import { PICKUP_REQUEST_PATH } from "./delhivery-pickup.js";

export const PRODUCTION_QUOTE_OPT_IN = "GC_DELHIVERY_PRODUCTION_QUOTE_GET";
export const PRODUCTION_QUOTE_NETWORK_OPT_IN = "GC_DELHIVERY_PRODUCTION_QUOTE_GET_LIVE";
export const PRODUCTION_QUOTE_ORIGIN_PICKUP_CONFIRMED = "GC_DELHIVERY_ORIGIN_PICKUP_CONFIRMED";
export const PRODUCTION_QUOTE_HOST = "track.delhivery.com";
export const PRODUCTION_QUOTE_ORIGIN = DELHIVERY_PRODUCTION_ORIGIN;
export const PRODUCTION_QUOTE_MAX_QUOTE_REQUESTS = 4;
export const PRODUCTION_QUOTE_MAX_SERVICEABILITY_REQUESTS = 1;

const MODE_QUERY = Object.freeze({ surface: "S", express: "E" });
const PAYMENT_QUERY = Object.freeze({ prepaid: "Pre-paid", cod: "COD" });

function clean(value) {
  return String(value ?? "").trim();
}

function enabledFlag(value) {
  return ["1", "true", "yes", "on"].includes(clean(value).toLowerCase());
}

function failure(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function pinOrThrow(value, field) {
  const normalized = normalizeIndianPin(value);
  if (normalized.error) {
    throw failure(`${field} must be an operator-approved six-digit Indian PIN.`, "PRODUCTION_QUOTE_PIN_REQUIRED");
  }
  return normalized.pin;
}

export function assertProductionQuoteHost(config = readDelhiveryConfig()) {
  if (clean(config.environment).toLowerCase() !== "production") {
    throw failure("Production quote path requires DELHIVERY_ENV=production.", "PRODUCTION_QUOTE_ENV_INVALID");
  }
  const url = approvedDelhiveryUrl(config);
  if (url.protocol !== "https:" || url.hostname !== PRODUCTION_QUOTE_HOST || url.origin !== PRODUCTION_QUOTE_ORIGIN) {
    throw failure(
      `Production quote host must be exactly ${PRODUCTION_QUOTE_ORIGIN}.`,
      "PRODUCTION_QUOTE_HOST_BLOCKED"
    );
  }
  return url;
}

export function assertProductionQuoteAuthorized(env = process.env) {
  if (!enabledFlag(env[PRODUCTION_QUOTE_OPT_IN])) {
    throw failure(
      `Production read-only quotes are disabled. Set ${PRODUCTION_QUOTE_OPT_IN}=1 only for an owner-approved run.`,
      "PRODUCTION_QUOTE_DISABLED"
    );
  }
  if (enabledFlag(env.DELHIVERY_CHECKOUT_ENABLED)) {
    throw failure(
      "DELHIVERY_CHECKOUT_ENABLED must remain off for production read-only quotes.",
      "PRODUCTION_QUOTE_CHECKOUT_BLOCKED"
    );
  }
  const config = readDelhiveryConfig(env);
  assertProductionQuoteHost(config);
  return config;
}

export function assertOriginPickupConfirmed({
  env = process.env,
  allowNetwork = false,
  originPickupConfirmed = false,
  pickupLocation = null,
} = {}) {
  // Only the real-network path requires operator confirmation. Injected-fetch mocks stay unrestricted.
  if (allowNetwork !== true) return true;
  const confirmed = originPickupConfirmed === true || enabledFlag(env[PRODUCTION_QUOTE_ORIGIN_PICKUP_CONFIRMED]);
  if (!confirmed) {
    throw failure(
      "Network production GET requires explicit confirmation that the origin PIN matches the registered Golden Creation pickup location.",
      "PRODUCTION_QUOTE_ORIGIN_PICKUP_UNCONFIRMED"
    );
  }
  const pickup = clean(pickupLocation ?? env.DELHIVERY_PICKUP_LOCATION);
  if (!pickup) {
    throw failure(
      "Registered pickup location name is required when confirming origin PIN for a network production GET.",
      "PRODUCTION_QUOTE_PICKUP_REQUIRED"
    );
  }
  return true;
}

export function assertProductionQuoteOnlyPath(pathname, method = "GET") {
  return assertQuoteOnlyPath(pathname, method);
}

export function describeProductionQuotePlan() {
  return {
    title: "Delhivery production READ-ONLY quote + PIN serviceability",
    automaticExecution: false,
    authorizesCheckout: false,
    booksShipment: false,
    networkByDefault: false,
    databaseWrites: false,
    host: PRODUCTION_QUOTE_HOST,
    origin: PRODUCTION_QUOTE_ORIGIN,
    allowedMethods: ["GET"],
    allowedPaths: [...QUOTE_VERIFY_ALLOWED_GET_PATHS],
    prohibitedPaths: [...new Set([...QUOTE_VERIFY_PROHIBITED_PATHS, SHIPMENT_CREATE_PATH, PICKUP_REQUEST_PATH])],
    maxQuoteRequests: PRODUCTION_QUOTE_MAX_QUOTE_REQUESTS,
    maxServiceabilityRequests: PRODUCTION_QUOTE_MAX_SERVICEABILITY_REQUESTS,
    providerRetries: 0,
    redirect: "error",
    optIn: PRODUCTION_QUOTE_OPT_IN,
    networkOptIn: PRODUCTION_QUOTE_NETWORK_OPT_IN,
    customerShippingWhileCheckoutOff: {
      below1000: standardDeliveryCharge(999),
      from1000: standardDeliveryCharge(1000),
    },
    codPolicy: {
      below1000: "online-only",
      from1000to3000: "full-cod only on verified Delhi-NCR eligible_pins",
      above3000: "20% online / 80% COD on verified NCR eligible_pins",
      outsideNcr: "online-only",
      providerCodIsNotBusinessApproval: true,
    },
    porter: {
      apiCalls: false,
      allowlist: "separate porter_pins; empty means unavailable",
    },
    operatorApprovals: [
      `Set ${PRODUCTION_QUOTE_OPT_IN}=1 for the authorized production read-only session.`,
      `Set ${PRODUCTION_QUOTE_NETWORK_OPT_IN}=1 only when the owner intends a real HTTPS GET (not for unit tests).`,
      "Set DELHIVERY_ENV=production and DELHIVERY_PRODUCTION_BASE_URL=https://track.delhivery.com.",
      "Supply session-only DELHIVERY_PRODUCTION_API_TOKEN (never print/log/commit).",
      "Supply operator-approved origin and destination PINs (never invent PIN→zone maps).",
      `Confirm origin PIN matches registered Golden Creation pickup (${PRODUCTION_QUOTE_ORIGIN_PICKUP_CONFIRMED}=1).`,
      "Keep DELHIVERY_CHECKOUT_ENABLED unset/false. Session DELHIVERY_ENABLED=true is process-local only.",
      "Cap at four kinko quote GETs plus one serviceability GET. Controlled Surface+Express prepaid run uses two quote GETs plus one serviceability GET.",
      "No POST/PUT/PATCH/DELETE. Review sanitized reconciliation output before any checkout-flag discussion.",
    ],
  };
}

export function describeProductionQuoteCredentials(env = process.env) {
  const config = readDelhiveryConfig(env);
  const described = describeDelhiveryConfig(config);
  return {
    ...described,
    tokenConfigured: Boolean(config.token),
    tokenValuePrinted: false,
    environment: config.environment || "unset",
    hostRequired: PRODUCTION_QUOTE_HOST,
    checkoutEnabled: checkoutEnabled(env),
    productionQuoteOptIn: enabledFlag(env[PRODUCTION_QUOTE_OPT_IN]),
    networkOptIn: enabledFlag(env[PRODUCTION_QUOTE_NETWORK_OPT_IN]),
    maxQuoteRequests: PRODUCTION_QUOTE_MAX_QUOTE_REQUESTS,
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

/**
 * Provider charge_* → report field mapping used by normalizeShippingCharge /
 * normalizeCommercialProviderQuote. One source key per report amount.
 */
export const PROVIDER_CHARGE_FIELD_MAP = Object.freeze({
  charge_DL: "freight",
  charge_LM: "lastMile",
  charge_FSC: "fuel",
  charge_PEAK: "peak",
  charge_DPH: "dph",
  charge_COD: "codFee",
  charge_CCOD: "ccodFee",
  gross_amount: "gross",
  tax_data: "gst",
  total_amount: "total",
});

/**
 * Sanitized Surface prepaid fixture from verified production field inventory
 * (122011 → 476001, 500g, ₹1500 prepaid). Includes charge_DPH. Not a live response.
 */
export const SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE = Object.freeze({
  sourceNote: "Sanitized local mock from verified production Surface prepaid field inventory. Not a live Delhivery response.",
  originPin: "122011",
  destinationPin: "476001",
  chargeableWeightGrams: 500,
  merchandise: "1500.00",
  mode: "surface",
  paymentMode: "prepaid",
  previouslyObservedProviderTotal: "42.74",
  verifiedComponents: Object.freeze({
    charge_DL: "33.00",
    charge_PEAK: "2.00",
    charge_DPH: "1.22",
    gross_amount: "36.22",
    gst: "6.52",
    total_amount: "42.74",
    unexplainedGap: "0.00",
  }),
  missingOptionalChargeKeys: Object.freeze([
    "charge_LM",
    "charge_FSC",
    "charge_COD",
    "charge_CCOD",
    "charge_RTO",
    "charge_DTO",
  ]),
  chargeRecord: Object.freeze({
    charge_DL: 33,
    charge_PEAK: 2,
    charge_DPH: 1.22,
    gross_amount: 36.22,
    total_amount: 42.74,
    tax_data: Object.freeze({ IGST: 6.52 }),
    zone: "C",
    charged_weight: 500,
  }),
});

/**
 * Sanitized Express prepaid fixture from verified production field inventory
 * (122011 → 476001, 500g, ₹1500 prepaid). Includes charge_DPH. Not a live response.
 */
export const SANITIZED_MORENA_EXPRESS_PREPAID_FIXTURE = Object.freeze({
  sourceNote: "Sanitized local mock from verified production Express prepaid field inventory. Not a live Delhivery response.",
  originPin: "122011",
  destinationPin: "476001",
  chargeableWeightGrams: 500,
  merchandise: "1500.00",
  mode: "express",
  paymentMode: "prepaid",
  previouslyObservedProviderTotal: "45.10",
  verifiedComponents: Object.freeze({
    charge_DL: "33.00",
    charge_PEAK: "4.00",
    charge_DPH: "1.22",
    gross_amount: "38.22",
    gst: "6.88",
    total_amount: "45.10",
    unexplainedGap: "0.00",
  }),
  chargeRecord: Object.freeze({
    charge_DL: 33,
    charge_PEAK: 4,
    charge_DPH: 1.22,
    gross_amount: 38.22,
    total_amount: 45.10,
    tax_data: Object.freeze({ IGST: 6.88 }),
    zone: "C",
    charged_weight: 500,
  }),
});

/**
 * Pre-Step-332 reconstructed fixture kept only to prove it is NOT the production
 * component breakdown (DL 30 / LM 2.5 / GST 9.02). Do not use for commercial audits.
 */
export const LEGACY_RECONSTRUCTED_MORENA_SURFACE_PREPAID_FIXTURE = Object.freeze({
  sourceNote: "Legacy reconstructed mock used before Step 332 component summary. Intentionally diverges from production freight/peak/gst classification.",
  chargeRecord: Object.freeze({
    charge_DL: 30,
    charge_LM: 2.5,
    charge_FSC: 0,
    charge_PEAK: 0,
    charge_COD: 0,
    charge_RTO: 0,
    charge_DTO: 0,
    charge_CCOD: 0,
    gross_amount: 33.72,
    total_amount: 42.74,
    tax_data: Object.freeze({ CGST: 4.51, SGST: 4.51 }),
    zone: "C",
    charged_weight: 500,
  }),
});

/**
 * Safe proposal for an owner-approved read-only production field inventory.
 * Does not execute network I/O.
 */
export function describeProductionChargeFieldInventoryProposal() {
  return {
    automaticExecution: false,
    authorizesCheckout: false,
    networkByDefault: false,
    purpose: "Capture sanitized charge_* / gross / tax_data / total / zone / charged_weight for Surface and Express prepaid on the Morena lane.",
    entrypoint: ".\\backend\\scripts\\delhivery-production-quote-field-inventory.ps1",
    cliFlags: "--production-get --field-inventory --modes=surface,express --payments=prepaid",
    requiredOperatorApprovals: [
      "GC_DELHIVERY_PRODUCTION_QUOTE_GET=1",
      "GC_DELHIVERY_PRODUCTION_QUOTE_GET_LIVE=1",
      "GC_DELHIVERY_ORIGIN_PICKUP_CONFIRMED=1",
      "Origin PIN 122011 matches registered pickup",
      "Destination PIN 476001",
      "modes=surface,express payments=prepaid only",
    ],
    captureRules: [
      "Print only approved numeric/enum inventory fields via sanitizeProductionChargeFieldInventory.",
      "Never print full raw provider JSON, DELHIVERY_PRODUCTION_API_TOKEN, Authorization headers, cookies, or customer PII.",
      "Do not create shipments, AWBs, pickups, or enable checkout.",
      "Retain provider total_amount as commercial source of truth; use integer paise for reconciliation.",
    ],
    fieldsToInventory: [
      ...KNOWN_CHARGE_KEYS,
      "unknown charge_* keys with numeric values",
      "gross_amount",
      "total_amount",
      "tax_data numeric components",
      "zone",
      "charged_weight",
    ],
  };
}

const ZONE_ENUM_PATTERN = /^[A-Za-z0-9]{1,8}$/;
const CHARGE_KEY_PATTERN = /^charge_[A-Za-z0-9_]{1,32}$/;
const TAX_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,15}$/;
const MONEY_PATTERN = /^\d+(\.\d{1,2})?$/;

/**
 * Strict money → integer paise. Rejects non-numeric values and numeric strings with >2 decimals.
 */
export function parseInventoryMoneyToPaise(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value < 0) {
      return { ok: false, reason: "nonnumeric" };
    }
    const paise = Math.round(value * 100);
    if (!Number.isInteger(paise) || paise < 0) {
      return { ok: false, reason: "nonnumeric" };
    }
    return { ok: true, paise, rupees: (paise / 100).toFixed(2) };
  }
  if (typeof value === "string") {
    const text = clean(value);
    if (!MONEY_PATTERN.test(text)) {
      return { ok: false, reason: "nonnumeric" };
    }
    const [whole, fraction = ""] = text.split(".");
    const paise = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
    if (!Number.isInteger(paise) || paise < 0) {
      return { ok: false, reason: "nonnumeric" };
    }
    return { ok: true, paise, rupees: (paise / 100).toFixed(2) };
  }
  return { ok: false, reason: "nonnumeric" };
}

function inventoryMoneyEntry(value) {
  const parsed = parseInventoryMoneyToPaise(value);
  if (!parsed.ok) {
    return { included: false, reason: parsed.reason };
  }
  return {
    included: true,
    rupees: parsed.rupees,
    paise: parsed.paise,
  };
}

/**
 * Build a sanitized charge field inventory from one provider charge record.
 * Never returns the raw record. Ignores unapproved / non-numeric fields.
 */
export function sanitizeProductionChargeFieldInventory(record, { secrets = [] } = {}) {
  const rejectedFields = [];
  const knownCharges = [];
  const unknownCharges = [];

  if (!record || typeof record !== "object" || Array.isArray(record)) {
    return {
      ok: false,
      authorizesCheckout: false,
      rawPayloadIncluded: false,
      error: { code: "FIELD_INVENTORY_RECORD_INVALID", message: "Charge record missing or invalid." },
      knownCharges,
      unknownCharges,
      taxComponents: [],
      rejectedFields: [{ field: "(record)", reason: "invalid" }],
      secretsPrinted: false,
    };
  }

  for (const key of Object.keys(record)) {
    if (!CHARGE_KEY_PATTERN.test(key)) continue;
    const money = inventoryMoneyEntry(record[key]);
    if (!money.included) {
      rejectedFields.push({ field: key, reason: money.reason });
      continue;
    }
    const entry = { field: key, rupees: money.rupees, paise: money.paise };
    if (KNOWN_CHARGE_KEYS.includes(key)) knownCharges.push(entry);
    else unknownCharges.push(entry);
  }
  knownCharges.sort((a, b) => a.field.localeCompare(b.field));
  unknownCharges.sort((a, b) => a.field.localeCompare(b.field));

  let grossAmount = null;
  if (Object.prototype.hasOwnProperty.call(record, "gross_amount")) {
    const money = inventoryMoneyEntry(record.gross_amount);
    if (money.included) grossAmount = { rupees: money.rupees, paise: money.paise };
    else rejectedFields.push({ field: "gross_amount", reason: money.reason });
  }

  let totalAmount = null;
  if (Object.prototype.hasOwnProperty.call(record, "total_amount")) {
    const money = inventoryMoneyEntry(record.total_amount);
    if (money.included) totalAmount = { rupees: money.rupees, paise: money.paise };
    else rejectedFields.push({ field: "total_amount", reason: money.reason });
  }

  const taxComponents = [];
  let taxTotalPaise = null;
  if (Object.prototype.hasOwnProperty.call(record, "tax_data")) {
    const tax = record.tax_data;
    if (!tax || typeof tax !== "object" || Array.isArray(tax)) {
      rejectedFields.push({ field: "tax_data", reason: "nonnumeric" });
    } else {
      taxTotalPaise = 0;
      for (const [taxKey, taxValue] of Object.entries(tax)) {
        if (!TAX_KEY_PATTERN.test(taxKey)) {
          rejectedFields.push({ field: `tax_data.${taxKey}`, reason: "unapproved_key" });
          continue;
        }
        const money = inventoryMoneyEntry(taxValue);
        if (!money.included) {
          rejectedFields.push({ field: `tax_data.${taxKey}`, reason: money.reason });
          continue;
        }
        taxComponents.push({ field: taxKey, rupees: money.rupees, paise: money.paise });
        taxTotalPaise += money.paise;
      }
      taxComponents.sort((a, b) => a.field.localeCompare(b.field));
    }
  }

  let zone = null;
  if (Object.prototype.hasOwnProperty.call(record, "zone")) {
    const zoneText = clean(record.zone);
    if (ZONE_ENUM_PATTERN.test(zoneText)) zone = zoneText;
    else rejectedFields.push({ field: "zone", reason: "unapproved_string" });
  }

  let chargedWeightGrams = null;
  if (Object.prototype.hasOwnProperty.call(record, "charged_weight")) {
    const rawWeight = record.charged_weight;
    const weight = typeof rawWeight === "string" && /^\d+$/.test(clean(rawWeight))
      ? Number(clean(rawWeight))
      : Number(rawWeight);
    if (Number.isInteger(weight) && weight > 0 && weight <= 1000000) {
      chargedWeightGrams = weight;
    } else {
      rejectedFields.push({ field: "charged_weight", reason: "nonnumeric" });
    }
  }

  // Explicitly ignore common unapproved keys even when present.
  for (const ignored of ["status", "divisor", "wt_sop_type", "wt_rule_id", "city", "district", "state", "state_code", "name", "phone", "email", "address"]) {
    if (Object.prototype.hasOwnProperty.call(record, ignored)) {
      rejectedFields.push({ field: ignored, reason: "ignored_unapproved" });
    }
  }

  const knownChargePaise = knownCharges.reduce((sum, row) => sum + row.paise, 0);
  const unknownChargePaise = unknownCharges.reduce((sum, row) => sum + row.paise, 0);
  const grossPlusTaxPaise = grossAmount && taxTotalPaise != null ? grossAmount.paise + taxTotalPaise : null;
  const grossPlusTaxEqualsTotal = grossPlusTaxPaise != null && totalAmount != null
    ? grossPlusTaxPaise === totalAmount.paise
    : null;

  const inventory = {
    ok: Boolean(totalAmount),
    authorizesCheckout: false,
    rawPayloadIncluded: false,
    knownCharges,
    unknownCharges,
    grossAmount,
    totalAmount,
    taxComponents,
    taxTotal: taxTotalPaise == null ? null : { rupees: (taxTotalPaise / 100).toFixed(2), paise: taxTotalPaise },
    zone,
    chargedWeightGrams,
    reconciliation: {
      knownChargePaise,
      unknownChargePaise,
      namedChargePaise: knownChargePaise + unknownChargePaise,
      grossPaise: grossAmount?.paise ?? null,
      taxPaise: taxTotalPaise,
      totalPaise: totalAmount?.paise ?? null,
      grossPlusTaxEqualsTotal,
      grossMinusNamedChargePaise: grossAmount == null
        ? null
        : grossAmount.paise - (knownChargePaise + unknownChargePaise),
      totalMinusNamedMinusTaxPaise: totalAmount == null || taxTotalPaise == null
        ? null
        : totalAmount.paise - (knownChargePaise + unknownChargePaise + taxTotalPaise),
    },
    rejectedFields: rejectedFields.sort((a, b) => a.field.localeCompare(b.field)),
    secretsPrinted: false,
  };

  const serialized = JSON.stringify(inventory);
  for (const secret of secrets.filter((item) => clean(item).length >= 4)) {
    if (serialized.includes(secret)) {
      return {
        ok: false,
        authorizesCheckout: false,
        rawPayloadIncluded: false,
        error: { code: "FIELD_INVENTORY_SECRET_LEAK", message: "Inventory output refused because a secret would be printed." },
        knownCharges: [],
        unknownCharges: [],
        taxComponents: [],
        rejectedFields: [],
        secretsPrinted: false,
      };
    }
  }
  return inventory;
}

/**
 * Public CLI/report shape for field-inventory mode (no raw provider JSON, no PII-heavy serviceability).
 */
export function buildProductionFieldInventoryOutput(result = {}, { secrets = [] } = {}) {
  const cases = (result.cases || []).map((row) => ({
    mode: row.mode,
    paymentMode: row.paymentMode,
    ok: row.ok === true,
    authorizesCheckout: false,
    providerTotal: row.providerTotal || null,
    fieldInventory: row.fieldInventory || null,
    error: row.error || null,
  }));
  const output = {
    ok: result.ok === true,
    mode: "production_field_inventory",
    authorizesCheckout: false,
    networkUsed: result.networkUsed === true,
    databaseWrites: false,
    writeEndpointsCalled: result.writeEndpointsCalled === true,
    quoteRequests: result.quoteRequests || 0,
    serviceabilityRequests: result.serviceabilityRequests || 0,
    providerRetries: 0,
    originPin: result.originPin || null,
    destinationPin: result.destinationPin || null,
    chargeableWeightGrams: result.chargeableWeightGrams || null,
    merchandise: result.merchandise || null,
    serviceability: result.serviceability
      ? {
        ok: result.serviceability.ok === true,
        pin: result.serviceability.pin || null,
        serviceable: result.serviceability.serviceable ?? null,
        prepaid: result.serviceability.prepaid ?? null,
        cod: result.serviceability.cod ?? null,
      }
      : null,
    cases,
    error: result.error || null,
    note: result.note || null,
    rawPayloadIncluded: false,
    secretsPrinted: false,
  };
  const serialized = JSON.stringify(output);
  for (const secret of secrets.filter((item) => clean(item).length >= 4)) {
    if (serialized.includes(secret)) {
      return {
        ok: false,
        mode: "production_field_inventory",
        authorizesCheckout: false,
        error: { code: "FIELD_INVENTORY_SECRET_LEAK", message: "Field inventory output refused because a secret would be printed." },
        rawPayloadIncluded: false,
        secretsPrinted: false,
      };
    }
  }
  return output;
}

/**
 * Injected fake production transport for source-only tests. Never talks to Delhivery.
 */
export function createProductionQuoteMockFetch({
  chargeRecords = {},
  serviceability = null,
  callLog = null,
  failPath = null,
  failStatus = 500,
  redirectTo = null,
} = {}) {
  return async (url, init = {}) => {
    const target = new URL(String(url));
    const method = clean(init.method || "GET").toUpperCase();
    assertProductionQuoteOnlyPath(target.pathname, method);
    if (target.protocol !== "https:" || target.hostname !== PRODUCTION_QUOTE_HOST) {
      throw failure(`Production mock refused host ${target.hostname}.`, "PRODUCTION_QUOTE_HOST_BLOCKED");
    }
    if (redirectTo) {
      // Simulate a forbidden cross-host redirect attempt; client uses redirect:"error".
      const err = new Error("Unexpected redirect");
      err.code = "PRODUCTION_QUOTE_REDIRECT_BLOCKED";
      throw err;
    }
    if (callLog && Array.isArray(callLog)) {
      callLog.push({
        method,
        path: target.pathname,
        host: target.hostname,
        query: Object.fromEntries(target.searchParams.entries()),
      });
    }
    if (failPath && target.pathname === failPath) {
      return jsonResponse({ error: "forced failure" }, failStatus);
    }
    if (target.pathname === PINCODE_PATH) {
      const pin = target.searchParams.get("filter_codes") || "110001";
      return jsonResponse(serviceability || {
        delivery_codes: [{
          postal_code: {
            pin,
            pre_paid: "Y",
            cod: "Y",
            pickup: "Y",
            is_oda: "N",
            district: "Delhi",
            state_code: "DL",
            city: "New Delhi",
          },
        }],
      });
    }
    if (target.pathname === SHIPPING_CHARGE_PATH) {
      const mode = clean(target.searchParams.get("md")).toUpperCase() === "E" ? "express" : "surface";
      const payment = clean(target.searchParams.get("pt")).toLowerCase().includes("cod") ? "cod" : "prepaid";
      const key = `${mode}:${payment}`;
      return jsonResponse(chargeRecords[key] || defaultCommercialChargeRecord({ mode, paymentMode: payment }));
    }
    throw failure(`Production mock has no handler for ${target.pathname}.`, "PRODUCTION_QUOTE_PATH_UNHANDLED");
  };
}

function resolveCases({ modes, payments } = {}) {
  const modeList = (Array.isArray(modes) ? modes : clean(modes).split(",").filter(Boolean))
    .map((item) => clean(item).toLowerCase())
    .filter((item) => item === "surface" || item === "express");
  const paymentList = (Array.isArray(payments) ? payments : clean(payments).split(",").filter(Boolean))
    .map((item) => clean(item).toLowerCase())
    .filter((item) => item === "prepaid" || item === "cod");
  const selectedModes = modeList.length ? modeList : ["surface", "express"];
  const selectedPayments = paymentList.length ? paymentList : ["prepaid", "cod"];
  const cases = [];
  for (const mode of selectedModes) {
    for (const paymentMode of selectedPayments) {
      cases.push({ mode, paymentMode });
    }
  }
  return cases;
}

function safeError(error, secrets) {
  return {
    code: error?.code || "PRODUCTION_QUOTE_FAILED",
    message: redactDelhiverySecrets(error?.message || "Production quote failed.", secrets),
  };
}

function mapServiceabilityRecord(body, pin) {
  if (!body || !Array.isArray(body.delivery_codes)) {
    return {
      ok: false,
      pin,
      serviceable: "unknown",
      prepaid: "unknown",
      cod: "unknown",
      errorCode: "DELHIVERY_INVALID_RESPONSE",
      providerCodIsBusinessApproval: false,
    };
  }
  const match = body.delivery_codes.find((item) => clean(item?.postal_code?.pin) === pin);
  const postal = match?.postal_code;
  if (!postal) {
    return {
      ok: true,
      pin,
      found: false,
      serviceable: false,
      prepaid: "unknown",
      cod: "unknown",
      errorCode: "",
      providerCodIsBusinessApproval: false,
    };
  }
  const flag = (value) => {
    const normalized = clean(value).toUpperCase();
    if (normalized === "Y") return true;
    if (normalized === "N") return false;
    return "unknown";
  };
  const prepaid = flag(postal.pre_paid);
  const cod = flag(postal.cod);
  const pickup = flag(postal.pickup);
  const present = [prepaid, cod, pickup].filter((value) => value !== "unknown");
  return {
    ok: true,
    pin,
    found: true,
    serviceable: present.length ? present.some(Boolean) : "unknown",
    prepaid,
    cod,
    pickup,
    oda: flag(postal.is_oda),
    stateCode: clean(postal.state_code) || null,
    errorCode: "",
    providerCodIsBusinessApproval: false,
  };
}

function buildBusinessPolicyPreview({
  merchandise,
  destinationPin,
  eligiblePins = null,
  porterPins = null,
  porterEnabled = false,
  providerServiceability = null,
}) {
  const merchandisePaise = rupeesToPaise(merchandise);
  const band = cartPaymentBand(merchandisePaise);
  const codPin = resolveCodPinEligibility({
    pin: destinationPin,
    eligiblePins,
    providerServiceability,
  });
  const porter = porterAvailability({
    enabled: porterEnabled,
    pin: destinationPin,
    pins: porterPins,
  });
  return {
    merchandiseBand: band,
    customerFlatShippingWhileCheckoutOff: standardDeliveryCharge(merchandise),
    cod: {
      band,
      verifiedForCod: codPin.verifiedForCod,
      providerServiceabilityAccepted: false,
      providerServiceabilityIgnored: codPin.providerServiceabilityIgnored,
      message: codPin.message || "",
    },
    porter: {
      available: porter.available,
      allowlistConfigured: porter.allowlistConfigured,
      apiCallsInThisStep: false,
    },
  };
}

function guardedProductionFetch(fetchImpl, counters) {
  return async (url, init = {}) => {
    const target = new URL(String(url));
    const method = clean(init.method || "GET").toUpperCase();
    assertProductionQuoteOnlyPath(target.pathname, method);
    if (target.protocol !== "https:" || target.hostname !== PRODUCTION_QUOTE_HOST) {
      throw failure(`Production quote refused host ${target.hostname}.`, "PRODUCTION_QUOTE_HOST_BLOCKED");
    }
    if (target.pathname === SHIPPING_CHARGE_PATH) {
      if (counters.quoteRequests >= PRODUCTION_QUOTE_MAX_QUOTE_REQUESTS) {
        throw failure(
          `Production quote capped at ${PRODUCTION_QUOTE_MAX_QUOTE_REQUESTS} kinko GETs per authorized run.`,
          "PRODUCTION_QUOTE_LIMIT"
        );
      }
      counters.quoteRequests += 1;
    }
    if (target.pathname === PINCODE_PATH) {
      if (counters.serviceabilityRequests >= PRODUCTION_QUOTE_MAX_SERVICEABILITY_REQUESTS) {
        throw failure(
          `Production quote capped at ${PRODUCTION_QUOTE_MAX_SERVICEABILITY_REQUESTS} serviceability GET per authorized run.`,
          "PRODUCTION_QUOTE_SERVICEABILITY_LIMIT"
        );
      }
      counters.serviceabilityRequests += 1;
    }
    return fetchImpl(url, init);
  };
}

/**
 * Run production READ-ONLY quotes.
 * Injected fetchImpl is preferred. Real network requires network opt-in + allowNetwork.
 * Never retries provider requests. Never authorizes checkout.
 */
export async function runProductionReadOnlyQuotes({
  env = process.env,
  fetchImpl = null,
  allowNetwork = false,
  originPin,
  destinationPin,
  chargeableWeightGrams = 500,
  merchandise = "1500.00",
  modes,
  payments,
  verifiedAnnexureZone = null,
  zoneMappingVerified = false,
  contractInputs = null,
  eligiblePins = null,
  porterPins = null,
  porterEnabled = false,
  originPickupConfirmed = false,
  pickupLocation = null,
  emitFieldInventory = false,
} = {}) {
  const secrets = [
    clean(env.DELHIVERY_PRODUCTION_API_TOKEN),
    clean(env.DELHIVERY_STAGING_API_TOKEN),
    clean(env.DELHIVERY_API_TOKEN),
  ].filter((item) => item.length >= 4);
  const plan = describeProductionQuotePlan();
  const credentials = describeProductionQuoteCredentials(env);
  const counters = { quoteRequests: 0, serviceabilityRequests: 0 };

  try {
    assertProductionQuoteAuthorized(env);
    assertOriginPickupConfirmed({
      env,
      allowNetwork,
      originPickupConfirmed,
      pickupLocation,
    });
  } catch (error) {
    return {
      ok: false,
      mode: "production_readonly",
      plan,
      credentials,
      cases: [],
      error: safeError(error, secrets),
      networkUsed: false,
      databaseWrites: false,
      authorizesCheckout: false,
      writeEndpointsCalled: false,
      quoteRequests: 0,
      serviceabilityRequests: 0,
      providerRetries: 0,
      secretsPrinted: false,
    };
  }

  let origin;
  let destination;
  try {
    origin = pinOrThrow(originPin || env.DELHIVERY_ORIGIN_PIN, "originPin");
    destination = pinOrThrow(destinationPin, "destinationPin");
  } catch (error) {
    return {
      ok: false,
      mode: "production_readonly",
      plan,
      credentials,
      cases: [],
      error: safeError(error, secrets),
      networkUsed: false,
      databaseWrites: false,
      authorizesCheckout: false,
      writeEndpointsCalled: false,
      quoteRequests: 0,
      serviceabilityRequests: 0,
      providerRetries: 0,
      secretsPrinted: false,
    };
  }

  const grams = Number(chargeableWeightGrams);
  if (!Number.isInteger(grams) || grams < 1) {
    return {
      ok: false,
      mode: "production_readonly",
      plan,
      credentials,
      cases: [],
      error: { code: "PRODUCTION_QUOTE_WEIGHT_INVALID", message: "chargeableWeightGrams must be a positive integer." },
      networkUsed: false,
      databaseWrites: false,
      authorizesCheckout: false,
      writeEndpointsCalled: false,
      quoteRequests: 0,
      serviceabilityRequests: 0,
      providerRetries: 0,
      secretsPrinted: false,
    };
  }

  const cases = resolveCases({ modes, payments });
  if (cases.length < 1) {
    return {
      ok: false,
      mode: "production_readonly",
      plan,
      credentials,
      cases: [],
      error: { code: "PRODUCTION_QUOTE_CASES_INVALID", message: "Select at least one Surface/Express × prepaid/COD case." },
      networkUsed: false,
      databaseWrites: false,
      authorizesCheckout: false,
      writeEndpointsCalled: false,
      quoteRequests: 0,
      serviceabilityRequests: 0,
      providerRetries: 0,
      secretsPrinted: false,
    };
  }
  if (cases.length > PRODUCTION_QUOTE_MAX_QUOTE_REQUESTS) {
    return {
      ok: false,
      mode: "production_readonly",
      plan,
      credentials,
      cases: [],
      error: {
        code: "PRODUCTION_QUOTE_LIMIT",
        message: `At most ${PRODUCTION_QUOTE_MAX_QUOTE_REQUESTS} quote GETs are allowed per authorized run (requested ${cases.length}).`,
      },
      networkUsed: false,
      databaseWrites: false,
      authorizesCheckout: false,
      writeEndpointsCalled: false,
      quoteRequests: 0,
      serviceabilityRequests: 0,
      providerRetries: 0,
      secretsPrinted: false,
    };
  }

  const networkAuthorized = allowNetwork === true && enabledFlag(env[PRODUCTION_QUOTE_NETWORK_OPT_IN]);
  let transportBase = fetchImpl;
  let networkUsed = false;
  if (typeof transportBase !== "function") {
    if (!networkAuthorized) {
      return {
        ok: false,
        mode: "production_readonly",
        plan,
        credentials,
        cases: [],
        error: {
          code: "PRODUCTION_QUOTE_TRANSPORT_REQUIRED",
          message: `Injected fetchImpl is required unless ${PRODUCTION_QUOTE_NETWORK_OPT_IN}=1 and allowNetwork=true.`,
        },
        networkUsed: false,
        databaseWrites: false,
        authorizesCheckout: false,
        writeEndpointsCalled: false,
        quoteRequests: 0,
        serviceabilityRequests: 0,
        providerRetries: 0,
        secretsPrinted: false,
      };
    }
    if (typeof globalThis.fetch !== "function") {
      return {
        ok: false,
        mode: "production_readonly",
        plan,
        credentials,
        cases: [],
        error: { code: "PRODUCTION_QUOTE_FETCH_UNAVAILABLE", message: "globalThis.fetch is unavailable." },
        networkUsed: false,
        databaseWrites: false,
        authorizesCheckout: false,
        writeEndpointsCalled: false,
        quoteRequests: 0,
        serviceabilityRequests: 0,
        providerRetries: 0,
        secretsPrinted: false,
      };
    }
    transportBase = globalThis.fetch.bind(globalThis);
    networkUsed = true;
  }

  const sessionEnv = {
    ...env,
    DELHIVERY_ENV: "production",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_CHECKOUT_ENABLED: "0",
    DELHIVERY_PRODUCTION_BASE_URL: clean(env.DELHIVERY_PRODUCTION_BASE_URL) || PRODUCTION_QUOTE_ORIGIN,
    DELHIVERY_ORIGIN_PIN: origin,
    NODE_ENV: clean(env.NODE_ENV) || "production",
  };

  let config;
  try {
    config = assertDelhiveryReady(readDelhiveryConfig(sessionEnv));
    assertProductionQuoteHost(config);
  } catch (error) {
    return {
      ok: false,
      mode: "production_readonly",
      plan,
      credentials: describeProductionQuoteCredentials(sessionEnv),
      cases: [],
      error: safeError(error, secrets),
      networkUsed: false,
      databaseWrites: false,
      authorizesCheckout: false,
      writeEndpointsCalled: false,
      quoteRequests: 0,
      serviceabilityRequests: 0,
      providerRetries: 0,
      secretsPrinted: false,
    };
  }

  const transport = guardedProductionFetch(transportBase, counters);
  const results = [];
  let writeEndpointsCalled = false;
  let serviceability = null;

  try {
    const serviceabilityResponse = await delhiveryRequest({
      env: sessionEnv,
      config,
      path: PINCODE_PATH,
      method: "GET",
      query: { filter_codes: destination },
      fetchImpl: transport,
      retry: false,
    });
    serviceability = mapServiceabilityRecord(serviceabilityResponse.body, destination);
    if (!serviceability.ok || serviceability.serviceable === false || serviceability.serviceable === "unknown") {
      return {
        ok: false,
        mode: "production_readonly",
        plan,
        credentials: describeProductionQuoteCredentials(sessionEnv),
        originPin: origin,
        destinationPin: destination,
        serviceability,
        cases: [],
        error: {
          code: "PRODUCTION_QUOTE_SERVICEABILITY_FAILED",
          message: "Destination PIN serviceability failed closed before quote GETs.",
        },
        networkUsed,
        databaseWrites: false,
        authorizesCheckout: false,
        writeEndpointsCalled: false,
        quoteRequests: counters.quoteRequests,
        serviceabilityRequests: counters.serviceabilityRequests,
        providerRetries: 0,
        secretsPrinted: false,
      };
    }
  } catch (error) {
    if (error?.code === "QUOTE_VERIFY_WRITE_PROHIBITED" || error?.code === "QUOTE_VERIFY_PATH_PROHIBITED") {
      writeEndpointsCalled = true;
    }
    return {
      ok: false,
      mode: "production_readonly",
      plan,
      credentials: describeProductionQuoteCredentials(sessionEnv),
      originPin: origin,
      destinationPin: destination,
      cases: [],
      error: safeError(error, secrets),
      networkUsed,
      databaseWrites: false,
      authorizesCheckout: false,
      writeEndpointsCalled,
      quoteRequests: counters.quoteRequests,
      serviceabilityRequests: counters.serviceabilityRequests,
      providerRetries: 0,
      secretsPrinted: false,
    };
  }

  const businessPolicy = buildBusinessPolicyPreview({
    merchandise,
    destinationPin: destination,
    eligiblePins,
    porterPins,
    porterEnabled,
    providerServiceability: serviceability,
  });

  for (const quoteCase of cases) {
    try {
      const modeCode = MODE_QUERY[quoteCase.mode];
      const paymentCode = PAYMENT_QUERY[quoteCase.paymentMode];
      if (!modeCode || !paymentCode) {
        throw failure("Requested mode or payment type is invalid.", "PRODUCTION_QUOTE_MODE_INVALID");
      }
      if (quoteCase.paymentMode === "prepaid" && serviceability.prepaid === false) {
        throw failure("Provider marks destination prepaid unserviceable.", "PRODUCTION_QUOTE_PREPAID_UNSERVICEABLE");
      }
      if (quoteCase.paymentMode === "cod" && serviceability.cod === false) {
        throw failure("Provider marks destination COD unserviceable.", "PRODUCTION_QUOTE_COD_UNSERVICEABLE");
      }

      const response = await delhiveryRequest({
        env: sessionEnv,
        config,
        path: SHIPPING_CHARGE_PATH,
        method: "GET",
        query: {
          md: modeCode,
          cgm: grams,
          o_pin: origin,
          d_pin: destination,
          ss: "Delivered",
          pt: paymentCode,
        },
        fetchImpl: transport,
        retry: false,
      });

      const record = Array.isArray(response.body) ? response.body[0] : response.body;
      if (!record || typeof record !== "object") {
        throw failure("Delhivery returned an invalid charge response.", "DELHIVERY_INVALID_RESPONSE");
      }

      const fieldInventory = emitFieldInventory === true
        ? sanitizeProductionChargeFieldInventory(record, { secrets })
        : null;

      const provider = normalizeCommercialProviderQuote({
        record,
        mode: quoteCase.mode,
        originPin: origin,
        destinationPin: destination,
        chargeableWeightGrams: grams,
        paymentMode: quoteCase.paymentMode,
        shipmentType: "forward",
        environment: "production",
      });

      const reconciled = reconcileCommercialQuote({
        provider,
        merchandise,
        verifiedAnnexureZone,
        zoneMappingVerified: zoneMappingVerified === true,
        contractInputs: contractInputs || {
          lmCity: "OTHER",
          gstRatePercent: 18,
          confirmFuelHikeNotApplicable: true,
        },
        eligiblePins,
        providerServiceability: serviceability,
      });

      const report = buildOperatorReconciliationReport(reconciled);
      results.push({
        mode: quoteCase.mode,
        paymentMode: quoteCase.paymentMode,
        ok: provider.ok && reconciled.ok,
        authorizesCheckout: false,
        providerTotal: provider.amounts?.total || null,
        freight: provider.amounts?.freight || null,
        gst: provider.amounts?.gst || null,
        chargeableWeightGrams: grams,
        providerChargedWeightGrams: provider.providerChargedWeightGrams,
        surcharges: {
          fuel: provider.amounts?.fuel || null,
          lastMile: provider.amounts?.lastMile || null,
          peak: provider.amounts?.peak || null,
          dph: provider.amounts?.dph || null,
          codFee: provider.amounts?.codFee || null,
        },
        providerZone: provider.providerZone,
        zoneMappingVerified: zoneMappingVerified === true,
        replacedProviderWithContract: false,
        contribution: reconciled.contribution,
        paymentPreview: reconciled.paymentPreview,
        providerChargeReconciliation: reconciled.providerChargeReconciliation,
        discrepancies: reconciled.discrepancies,
        report,
        fieldInventory,
        businessCodNote: "Provider COD serviceability is never treated as Golden Creation NCR COD approval.",
      });
    } catch (error) {
      if (error?.code === "QUOTE_VERIFY_WRITE_PROHIBITED" || error?.code === "QUOTE_VERIFY_PATH_PROHIBITED") {
        writeEndpointsCalled = true;
      }
      results.push({
        mode: quoteCase.mode,
        paymentMode: quoteCase.paymentMode,
        ok: false,
        authorizesCheckout: false,
        error: safeError(error, secrets),
      });
    }
  }

  const allOk = results.length > 0 && results.every((row) => row.ok) && !writeEndpointsCalled;
  return {
    ok: allOk,
    mode: emitFieldInventory ? "production_field_inventory" : "production_readonly",
    plan,
    credentials: describeProductionQuoteCredentials(sessionEnv),
    originPin: origin,
    destinationPin: destination,
    chargeableWeightGrams: grams,
    merchandise,
    serviceability,
    businessPolicy: emitFieldInventory ? null : businessPolicy,
    cases: results,
    networkUsed,
    databaseWrites: false,
    authorizesCheckout: false,
    writeEndpointsCalled,
    quoteRequests: counters.quoteRequests,
    serviceabilityRequests: counters.serviceabilityRequests,
    providerRetries: 0,
    secretsPrinted: false,
    rawPayloadIncluded: false,
    note: emitFieldInventory
      ? (networkUsed
        ? "Production HTTPS GET field inventory only. Raw provider JSON omitted. Checkout remains unauthorized."
        : "Injected-transport sanitized field inventory only. Not a live provider field dump until owner-approved network opt-in succeeds.")
      : (networkUsed
        ? "Production HTTPS GET used for this owner-approved session. Checkout remains unauthorized."
        : "Injected-transport production path only. Not a live commercial verification until owner-approved network opt-in succeeds."),
  };
}

export function buildProductionQuotePowerShellTemplate() {
  return [
    "# Owner-approved production READ-ONLY quote verification (PowerShell).",
    "# Prompts for origin/destination PINs, pickup confirmation, and hidden token.",
    "# Restores env in finally. Controlled dual-mode run = Surface + Express prepaid (2 quote GETs).",
    "# Exact entrypoint:",
    "cd D:\\golden-creation-btc-latest",
    ".\\backend\\scripts\\delhivery-production-quote.ps1",
  ].join("\n");
}

export function buildProductionFieldInventoryPowerShellTemplate() {
  return [
    "# Owner-approved production READ-ONLY sanitized field inventory (PowerShell).",
    "# Surface + Express prepaid only. Prints approved numeric/enum fields; never raw JSON or tokens.",
    "# Exact entrypoint:",
    "cd D:\\golden-creation-btc-latest",
    ".\\backend\\scripts\\delhivery-production-quote-field-inventory.ps1",
  ].join("\n");
}
