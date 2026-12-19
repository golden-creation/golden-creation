/**
 * Read-only Delhivery commercial quote verification preparation.
 * Importing this module does not call Delhivery or open a database.
 * Live network use is blocked in this preparation step; mock requires injected fetchImpl
 * and never binds globalThis.fetch. Write endpoints are refused.
 */

import {
  approvedDelhiveryUrl,
  assertDelhiveryReady,
  DELHIVERY_PRODUCTION_ORIGIN,
  DELHIVERY_STAGING_ORIGIN,
  describeDelhiveryConfig,
  readDelhiveryConfig,
  redactDelhiverySecrets,
} from "./delhivery-client.js";
import { PINCODE_PATH, checkDelhiveryServiceability, normalizeIndianPin } from "./delhivery-serviceability.js";
import { SHIPPING_CHARGE_PATH, quoteDelhiveryShipping } from "./delhivery-shipping-cost.js";
import {
  buildOperatorReconciliationReport,
  normalizeCommercialProviderQuote,
  reconcileCommercialQuote,
} from "./delhivery-quote-reconciliation.js";
import { checkoutEnabled } from "./delhivery-shipping-policy.js";
import { standardDeliveryCharge } from "./payment-policy.js";
import { SHIPMENT_CREATE_PATH } from "./delhivery-booking.js";
import { PICKUP_REQUEST_PATH } from "./delhivery-pickup.js";

export const QUOTE_VERIFY_OPT_IN = "GC_DELHIVERY_QUOTE_VERIFY";
export const QUOTE_VERIFY_LIVE_OPT_IN = "GC_DELHIVERY_QUOTE_VERIFY_LIVE";
export const QUOTE_VERIFY_STAGING_HOST = "staging-express.delhivery.com";
export const QUOTE_VERIFY_PRODUCTION_HOST = "track.delhivery.com";

export const QUOTE_VERIFY_ALLOWED_GET_PATHS = Object.freeze([
  PINCODE_PATH,
  SHIPPING_CHARGE_PATH,
]);

export const QUOTE_VERIFY_PROHIBITED_PATHS = Object.freeze([
  SHIPMENT_CREATE_PATH,
  PICKUP_REQUEST_PATH,
  "/api/p/update",
  "/api/p/edit",
  "/api/cmu/create.json",
  "/fm/request/new/",
]);

export const QUOTE_VERIFY_CASE_MATRIX = Object.freeze([
  { mode: "surface", paymentMode: "prepaid" },
  { mode: "surface", paymentMode: "cod" },
  { mode: "express", paymentMode: "prepaid" },
  { mode: "express", paymentMode: "cod" },
]);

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
    throw failure(`${field} must be an operator-approved six-digit Indian PIN.`, "QUOTE_VERIFY_PIN_REQUIRED");
  }
  return normalized.pin;
}

export function quoteVerifyHostAllowList() {
  return Object.freeze([QUOTE_VERIFY_STAGING_HOST, QUOTE_VERIFY_PRODUCTION_HOST]);
}

export function assertQuoteVerifyHostAllowed(config = readDelhiveryConfig()) {
  const environment = clean(config.environment).toLowerCase();
  if (environment !== "staging" && environment !== "production") {
    throw failure("Quote verification requires DELHIVERY_ENV=staging or production.", "QUOTE_VERIFY_ENV_INVALID");
  }
  const url = approvedDelhiveryUrl(config);
  const expectedHost = environment === "production" ? QUOTE_VERIFY_PRODUCTION_HOST : QUOTE_VERIFY_STAGING_HOST;
  const expectedOrigin = environment === "production" ? DELHIVERY_PRODUCTION_ORIGIN : DELHIVERY_STAGING_ORIGIN;
  if (url.hostname !== expectedHost || url.origin !== expectedOrigin) {
    throw failure(
      `Quote verification host must match ${environment} identity (${expectedHost}).`,
      "QUOTE_VERIFY_HOST_BLOCKED"
    );
  }
  return url;
}

export function assertQuoteVerifyAuthorized(env = process.env) {
  if (!enabledFlag(env[QUOTE_VERIFY_OPT_IN])) {
    throw failure(
      `Quote verification is disabled. Set ${QUOTE_VERIFY_OPT_IN}=1 only for an owner-approved dry run.`,
      "QUOTE_VERIFY_DISABLED"
    );
  }
  if (enabledFlag(env.DELHIVERY_CHECKOUT_ENABLED)) {
    throw failure(
      "DELHIVERY_CHECKOUT_ENABLED must remain off for quote verification preparation.",
      "QUOTE_VERIFY_CHECKOUT_BLOCKED"
    );
  }
  const config = readDelhiveryConfig(env);
  assertQuoteVerifyHostAllowed(config);
  return config;
}

export function assertQuoteOnlyPath(pathname, method = "GET") {
  const path = clean(pathname);
  const verb = clean(method).toUpperCase() || "GET";
  if (QUOTE_VERIFY_PROHIBITED_PATHS.includes(path) || /\/create\.json$|\/request\/new\/$|\/update$|\/edit$/i.test(path)) {
    throw failure(`Write/booking path is prohibited for quote verification: ${path || "(empty)"}`, "QUOTE_VERIFY_WRITE_PROHIBITED");
  }
  if (verb !== "GET" && verb !== "HEAD") {
    throw failure(`Only GET serviceability and shipping-charge requests are allowed (got ${verb}).`, "QUOTE_VERIFY_METHOD_PROHIBITED");
  }
  if (!QUOTE_VERIFY_ALLOWED_GET_PATHS.includes(path)) {
    throw failure(`Path is not on the quote-only allow-list: ${path}`, "QUOTE_VERIFY_PATH_PROHIBITED");
  }
  return { path, method: verb };
}

export function describeQuoteVerifyPlan() {
  return {
    title: "Delhivery commercial quote verification (read-only preparation)",
    automaticExecution: false,
    authorizesCheckout: false,
    networkByDefault: false,
    databaseWrites: false,
    allowedMethods: ["GET"],
    allowedPaths: [...QUOTE_VERIFY_ALLOWED_GET_PATHS],
    prohibitedCapabilities: [
      "shipment_create",
      "shipment_cancellation",
      "pickup_request",
      "ndr_update",
      "waybill_edit",
      "any_write_endpoint",
    ],
    hostAllowList: [...quoteVerifyHostAllowList()],
    caseMatrix: [...QUOTE_VERIFY_CASE_MATRIX],
    optIn: QUOTE_VERIFY_OPT_IN,
    liveOptIn: QUOTE_VERIFY_LIVE_OPT_IN,
    liveStatus: "blocked_in_this_preparation_entrypoint",
    customerShippingWhileCheckoutOff: {
      below1000: standardDeliveryCharge(999),
      from1000: standardDeliveryCharge(1000),
    },
    operatorApprovals: [
      `Set ${QUOTE_VERIFY_OPT_IN}=1 for plan/mock only.`,
      "Confirm DELHIVERY_ENV and base URL match exactly (staging-express or track.delhivery.com).",
      "Supply operator-approved origin and destination PINs.",
      "Keep DELHIVERY_CHECKOUT_ENABLED off.",
      "Do not enable live commercial GET until a separate owner-approved step; this entrypoint never binds globalThis.fetch.",
      "Review sanitized reconciliation reports before any checkout-flag discussion.",
    ],
  };
}

export function describeQuoteVerifyCredentials(env = process.env) {
  const config = readDelhiveryConfig(env);
  const described = describeDelhiveryConfig(config);
  return {
    ...described,
    tokenConfigured: Boolean(config.token),
    tokenValuePrinted: false,
    checkoutEnabled: checkoutEnabled(env),
    quoteVerifyOptIn: enabledFlag(env[QUOTE_VERIFY_OPT_IN]),
    liveOptIn: enabledFlag(env[QUOTE_VERIFY_LIVE_OPT_IN]),
    hostAllowList: [...quoteVerifyHostAllowList()],
    customerShippingSlabs: {
      below1000: standardDeliveryCharge(999),
      from1000: standardDeliveryCharge(1000),
    },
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
 * Injected fake transport for source-only tests. Never talks to Delhivery.
 */
export function createQuoteVerifyMockFetch({
  host = QUOTE_VERIFY_STAGING_HOST,
  chargeRecords = {},
  serviceability = null,
  callLog = null,
} = {}) {
  return async (url, init = {}) => {
    const target = new URL(String(url));
    const method = clean(init.method || "GET").toUpperCase();
    assertQuoteOnlyPath(target.pathname, method);
    if (target.hostname !== host) {
      throw failure(`Mock transport refused host ${target.hostname}.`, "QUOTE_VERIFY_HOST_BLOCKED");
    }
    if (callLog && Array.isArray(callLog)) {
      callLog.push({ method, path: target.pathname, query: Object.fromEntries(target.searchParams.entries()) });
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
      const record = chargeRecords[key] || defaultCommercialChargeRecord({ mode, paymentMode: payment });
      return jsonResponse(record);
    }
    throw failure(`Mock transport has no handler for ${target.pathname}.`, "QUOTE_VERIFY_PATH_UNHANDLED");
  };
}

export function defaultCommercialChargeRecord({ mode = "surface", paymentMode = "prepaid", zone = "A" } = {}) {
  const freightPaise = mode === "express" ? 5800 : 4400;
  const codPaise = paymentMode === "cod" ? 4000 : 0;
  const lmPaise = mode === "surface" ? 250 : 0;
  const grossPaise = freightPaise + codPaise + lmPaise;
  const cgstPaise = Math.round((grossPaise * 9) / 100);
  const sgstPaise = cgstPaise;
  const totalPaise = grossPaise + cgstPaise + sgstPaise;
  const rupees = (paise) => (paise / 100).toFixed(2);
  return {
    charge_DL: Number(rupees(freightPaise)),
    charge_COD: Number(rupees(codPaise)),
    charge_LM: Number(rupees(lmPaise)),
    charge_FSC: 0,
    charge_PEAK: 0,
    charge_DPH: 0,
    charge_RTO: 0,
    charge_DTO: 0,
    gross_amount: Number(rupees(grossPaise)),
    total_amount: Number(rupees(totalPaise)),
    tax_data: { CGST: Number(rupees(cgstPaise)), SGST: Number(rupees(sgstPaise)) },
    zone,
    charged_weight: 500,
  };
}

function guardedFetch(fetchImpl, allowedHost) {
  return async (url, init = {}) => {
    const target = new URL(String(url));
    assertQuoteOnlyPath(target.pathname, init.method || "GET");
    if (target.hostname !== allowedHost) {
      throw failure(`Quote verification refused host ${target.hostname}.`, "QUOTE_VERIFY_HOST_BLOCKED");
    }
    return fetchImpl(url, init);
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
    code: error?.code || "QUOTE_VERIFY_FAILED",
    message: redactDelhiverySecrets(error?.message || "Quote verification failed.", secrets),
  };
}

function chargeField(value) {
  if (value === undefined || value === null || value === "unknown") return undefined;
  return value;
}

/** Rebuild a kinko-shaped record from normalizeShippingCharge output for reconciliation. */
export function rebuildChargeRecordFromNormalizedQuote(rawQuote = {}) {
  const record = {};
  const assign = (key, value) => {
    const next = chargeField(value);
    if (next !== undefined) record[key] = next;
  };
  assign("charge_DL", rawQuote.baseCharge);
  assign("charge_COD", rawQuote.codCharge);
  assign("charge_LM", rawQuote.lmSurcharge);
  assign("charge_FSC", rawQuote.fuelSurcharge);
  assign("charge_PEAK", rawQuote.peakSurcharge);
  assign("charge_DPH", rawQuote.dphCharge);
  assign("charge_RTO", rawQuote.rtoCharge);
  assign("charge_DTO", rawQuote.dtoCharge);
  assign("gross_amount", rawQuote.grossAmount);
  assign("total_amount", rawQuote.totalAmount);
  assign("charged_weight", rawQuote.chargedWeightGrams);
  if (rawQuote.zone && rawQuote.zone !== "unknown") record.zone = rawQuote.zone;
  if (rawQuote.gstState !== "missing" && rawQuote.gst !== "unknown" && rawQuote.gst != null) {
    record.tax_data = { GST: rawQuote.gst };
  }
  return record;
}

function sanitizeServiceability(row) {
  if (!row) return null;
  return {
    pin: row.pin || null,
    serviceable: row.serviceable ?? null,
    prepaid: row.prepaid ?? null,
    cod: row.cod ?? null,
    pickup: row.pickup ?? null,
    oda: row.oda ?? null,
    stateCode: row.stateCode || row.state_code || null,
    errorCode: row.errorCode || null,
  };
}

/**
 * Run read-only quote verification cases with an injected transport.
 * Does not authorize checkout. Does not call write endpoints.
 */
export async function runQuoteVerification({
  env = process.env,
  fetchImpl = null,
  mode = "mock",
  originPin,
  destinationPin,
  chargeableWeightGrams = 500,
  merchandise = "1500.00",
  modes,
  payments,
  verifiedAnnexureZone = null,
  zoneMappingVerified = false,
  contractInputs = null,
} = {}) {
  const secrets = [
    clean(env.DELHIVERY_STAGING_API_TOKEN),
    clean(env.DELHIVERY_PRODUCTION_API_TOKEN),
    clean(env.DELHIVERY_API_TOKEN),
  ].filter((item) => item.length >= 4);
  const plan = describeQuoteVerifyPlan();
  const credentials = describeQuoteVerifyCredentials(env);

  try {
    assertQuoteVerifyAuthorized(env);
  } catch (error) {
    return {
      ok: false,
      mode,
      plan,
      credentials,
      cases: [],
      error: safeError(error, secrets),
      networkUsed: false,
      databaseWrites: false,
      authorizesCheckout: false,
      writeEndpointsCalled: false,
    };
  }

  if (mode === "live" || enabledFlag(env[QUOTE_VERIFY_LIVE_OPT_IN])) {
    return {
      ok: false,
      mode: "live_blocked",
      plan,
      credentials,
      cases: [],
      error: {
        code: "QUOTE_VERIFY_LIVE_BLOCKED",
        message: "Live Delhivery commercial quote GET remains blocked in this preparation entrypoint. Injected mock transport only.",
      },
      networkUsed: false,
      databaseWrites: false,
      authorizesCheckout: false,
      writeEndpointsCalled: false,
      remainingApprovals: plan.operatorApprovals,
    };
  }

  if (typeof fetchImpl !== "function") {
    return {
      ok: false,
      mode: "mock",
      plan,
      credentials,
      cases: [],
      error: {
        code: "QUOTE_VERIFY_TRANSPORT_REQUIRED",
        message: "Injected fetchImpl is required. globalThis.fetch is never used.",
      },
      networkUsed: false,
      databaseWrites: false,
      authorizesCheckout: false,
      writeEndpointsCalled: false,
    };
  }

  if (mode !== "mock") {
    return {
      ok: false,
      mode,
      plan,
      credentials,
      cases: [],
      error: { code: "QUOTE_VERIFY_MODE_INVALID", message: "Only mode=mock is supported in this preparation step." },
      networkUsed: false,
      databaseWrites: false,
      authorizesCheckout: false,
      writeEndpointsCalled: false,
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
      mode: "mock",
      plan,
      credentials,
      cases: [],
      error: safeError(error, secrets),
      networkUsed: false,
      databaseWrites: false,
      authorizesCheckout: false,
      writeEndpointsCalled: false,
    };
  }

  const grams = Number(chargeableWeightGrams);
  if (!Number.isInteger(grams) || grams < 1) {
    return {
      ok: false,
      mode: "mock",
      plan,
      credentials,
      cases: [],
      error: { code: "QUOTE_VERIFY_WEIGHT_INVALID", message: "chargeableWeightGrams must be a positive integer." },
      networkUsed: false,
      databaseWrites: false,
      authorizesCheckout: false,
      writeEndpointsCalled: false,
    };
  }

  const config = readDelhiveryConfig(env);
  const host = clean(config.environment) === "production" ? QUOTE_VERIFY_PRODUCTION_HOST : QUOTE_VERIFY_STAGING_HOST;
  const verifyEnv = {
    ...env,
    DELHIVERY_ENABLED: "true",
    DELHIVERY_CHECKOUT_ENABLED: "0",
    DELHIVERY_ORIGIN_PIN: origin,
  };

  assertDelhiveryReady(readDelhiveryConfig(verifyEnv));
  assertQuoteVerifyHostAllowed(readDelhiveryConfig(verifyEnv));

  const transport = guardedFetch(fetchImpl, host);
  const cases = resolveCases({ modes, payments });
  const results = [];
  let writeEndpointsCalled = false;

  const serviceability = await checkDelhiveryServiceability([destination], {
    env: verifyEnv,
    fetchImpl: transport,
    fresh: true,
  });
  const destinationServiceability = sanitizeServiceability(serviceability.results?.[0]);

  for (const quoteCase of cases) {
    try {
      const rawQuote = await quoteDelhiveryShipping({
        mode: quoteCase.mode,
        shipmentType: "forward",
        paymentMode: quoteCase.paymentMode,
        destinationPin: destination,
        chargeableWeightGrams: grams,
        codAmount: quoteCase.paymentMode === "cod" ? Number(merchandise) : 0,
      }, {
        env: verifyEnv,
        fetchImpl: transport,
      });

      const record = rebuildChargeRecordFromNormalizedQuote(rawQuote);
      const provider = normalizeCommercialProviderQuote({
        record,
        mode: quoteCase.mode,
        originPin: origin,
        destinationPin: destination,
        chargeableWeightGrams: grams,
        paymentMode: quoteCase.paymentMode,
        shipmentType: "forward",
        environment: clean(config.environment) || "staging",
        quotedAt: rawQuote.quotedAt || null,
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
      });

      const report = buildOperatorReconciliationReport(reconciled);
      results.push({
        mode: quoteCase.mode,
        paymentMode: quoteCase.paymentMode,
        ok: provider.ok && reconciled.ok,
        authorizesCheckout: false,
        serviceability: destinationServiceability,
        providerTotal: provider.amounts?.total || null,
        freight: provider.amounts?.freight || null,
        gst: provider.amounts?.gst || null,
        surcharges: {
          fuel: provider.amounts?.fuel || null,
          lastMile: provider.amounts?.lastMile || null,
          peak: provider.amounts?.peak || null,
          codFee: provider.amounts?.codFee || null,
        },
        chargeableWeightGrams: grams,
        providerChargedWeightGrams: provider.providerChargedWeightGrams,
        providerZone: provider.providerZone,
        zoneMappingVerified: zoneMappingVerified === true,
        replacedProviderWithContract: false,
        contribution: reconciled.contribution,
        discrepancies: reconciled.discrepancies,
        report,
        rawQuoteError: rawQuote.ok ? "" : rawQuote.errorCode,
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

  const allOk = results.length > 0 && results.every((row) => row.ok);
  return {
    ok: allOk && !writeEndpointsCalled,
    mode: "mock",
    plan,
    credentials,
    originPin: origin,
    destinationPin: destination,
    chargeableWeightGrams: grams,
    merchandise,
    serviceability: destinationServiceability,
    cases: results,
    networkUsed: false,
    databaseWrites: false,
    authorizesCheckout: false,
    writeEndpointsCalled,
    secretsPrinted: false,
    note: "Mock verification only. Do not treat as production commercial quote verification.",
  };
}

export async function runQuoteVerificationEntrypoint(options = {}) {
  return runQuoteVerification(options);
}

export function buildQuoteVerifyOperatorCommandTemplate() {
  return [
    "# Plan only (no network):",
    "node backend/scripts/delhivery-quote-verification.js --plan",
    "",
    "# Mock dry-run with injected transport (source-only; no real Delhivery calls):",
    `set ${QUOTE_VERIFY_OPT_IN}=1`,
    "set DELHIVERY_ENV=staging",
    "set DELHIVERY_ENABLED=false",
    "set DELHIVERY_CHECKOUT_ENABLED=0",
    "set DELHIVERY_STAGING_BASE_URL=https://staging-express.delhivery.com",
    "set DELHIVERY_ORIGIN_PIN=<operator-approved-origin-pin>",
    "set DELHIVERY_STAGING_API_TOKEN=<session-only-staging-token>",
    "node backend/scripts/delhivery-quote-verification.js --mock --origin-pin=<origin> --destination-pin=<destination> --weight-grams=500 --merchandise=1500.00 --modes=surface,express --payments=prepaid,cod",
    "",
    "# Live commercial GET is refused by this preparation entrypoint.",
    "# A future owner-approved step must still inject transport controls and keep checkout flags off.",
  ].join("\n");
}
