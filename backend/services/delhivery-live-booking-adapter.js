/**
 * Delhivery B1 live-booking gate + injectable booking adapter.
 * Importing this module does not open sockets, load credentials, or call Delhivery.
 *
 * DELHIVERY_LIVE_BOOKING_ENABLED is a source constant and stays false.
 * Caller options, request bodies, NODE_ENV, and process.env cannot enable live booking.
 */

import {
  buildShipmentPayload,
  classifyBookingResponse,
  createDelhiveryShipment,
} from "./delhivery-booking.js";

/** Independent live-booking gate. Must remain false until a later owner approval. */
export const DELHIVERY_LIVE_BOOKING_ENABLED = false;

/** Independent staging-booking gate. Must remain false until a later owner approval. */
export const DELHIVERY_STAGING_BOOKING_ENABLED = false;

/** Independent production-pilot gate. Must remain false until a later owner approval. */
export const DELHIVERY_PRODUCTION_PILOT_ENABLED = false;
export const PRODUCTION_PILOT_ORDER_NUMBER = "GC-PROD-PILOT-B34-001";

export const STAGING_TEST_ORDER_NUMBER = "GC-STG-B33-001";
export const STAGING_TEST_BOOKING_REFERENCE = "GC-STG-B33-001-1";

const MOCK_AWB_PREFIX = "MOCK-";

function clean(value) {
  return String(value ?? "").trim();
}

function freezeResult(result) {
  return Object.freeze({ ...result });
}

/**
 * @param {unknown} mode
 * @returns {{ ok: boolean, mode: string, code: string }}
 */
export function validateBookingMode(mode) {
  if (mode == null || clean(mode) === "") {
    return { ok: false, mode: "", code: "BOOKING_MODE_MISSING" };
  }
  const normalized = clean(mode).toLowerCase();
  if (normalized !== "mock" && normalized !== "live") {
    return { ok: false, mode: normalized, code: "BOOKING_MODE_INVALID" };
  }
  return { ok: true, mode: normalized, code: "" };
}

/**
 * Live booking approval. Ignores all caller/env override attempts.
 * @param {object} [options]
 */
export function assertLiveBookingApproved(options = {}) {
  void options?.liveEnabled;
  void options?.activate;
  void options?.forceLive;
  void options?.env;
  void options?.NODE_ENV;
  void options?.processEnv;
  if (DELHIVERY_LIVE_BOOKING_ENABLED !== true) {
    return freezeResult({
      approved: false,
      code: "DELHIVERY_LIVE_BOOKING_DISABLED",
      message: "Delhivery live booking is disabled",
    });
  }
  return freezeResult({
    approved: true,
    code: "",
    message: "",
  });
}

/**
 * Map existing classifyBookingResponse contract to B1 result categories.
 * Does not invent AWBs or claim live success.
 */
export function normalizeDelhiveryBookingProviderBody(body) {
  const classified = classifyBookingResponse(body);
  if (classified.outcome === "booked") {
    return freezeResult({
      category: "BOOKED",
      outcome: classified.outcome,
      awbs: Object.freeze([...(classified.awbs || [])]),
      errorCode: "",
      mock: false,
    });
  }
  if (classified.outcome === "failed") {
    return freezeResult({
      category: "REJECTED",
      outcome: classified.outcome,
      awbs: Object.freeze([]),
      errorCode: classified.errorCode || "DELHIVERY_BOOKING_REJECTED",
      mock: false,
    });
  }
  return freezeResult({
    category: "UNKNOWN_REQUIRES_RECONCILIATION",
    outcome: classified.outcome || "reconciliation_required",
    awbs: Object.freeze([...(classified.awbs || [])]),
    errorCode: classified.errorCode || "DELHIVERY_RESPONSE_AMBIGUOUS",
    mock: false,
  });
}

function sanitizeTransportError(error) {
  const code = clean(error?.code) || "DELHIVERY_REQUEST_FAILED";
  const raw = clean(error?.message) || "Delhivery request failed";
  const message = raw
    .replace(/(Bearer\s+)[^\s]+/gi, "$1[redacted]")
    .replace(/(token|password|authorization)(=|:)\s*[^\s&]+/gi, "$1$2[redacted]");
  return { code, message };
}

/**
 * In-memory injected transport probe for fake tests / response normalization.
 * Refuses global fetch. Does not read credentials. Does not authorize live booking.
 * Production booking must use attemptDelhiveryBooking (gate-enforced).
 */
export async function probeInjectedBookingTransport(transport, request = {}) {
  if (typeof transport !== "function") {
    return freezeResult({
      category: "REJECTED",
      errorCode: "TRANSPORT_INVALID",
      awbs: Object.freeze([]),
      fetchCalls: 0,
      mock: false,
      message: "Injected transport is required",
    });
  }
  if (transport === globalThis.fetch) {
    return freezeResult({
      category: "BLOCKED",
      errorCode: "GLOBAL_FETCH_FORBIDDEN",
      awbs: Object.freeze([]),
      fetchCalls: 0,
      mock: false,
      message: "global fetch is not allowed",
    });
  }

  let fetchCalls = 0;
  try {
    fetchCalls += 1;
    const raw = await transport(request);
    if (raw && typeof raw === "object" && raw.timeout === true) {
      return freezeResult({
        category: "UNKNOWN_REQUIRES_RECONCILIATION",
        errorCode: "DELHIVERY_TIMEOUT",
        awbs: Object.freeze([]),
        fetchCalls,
        mock: false,
        message: "Provider timeout requires reconciliation",
        retried: false,
      });
    }
    if (raw && typeof raw === "object" && raw.unauthorized === true) {
      return freezeResult({
        category: "REJECTED",
        errorCode: "DELHIVERY_UNAUTHORIZED",
        awbs: Object.freeze([]),
        fetchCalls,
        mock: false,
        message: "Delhivery rejected the request",
      });
    }
    const body = raw && typeof raw === "object" && "body" in raw ? raw.body : raw;
    const normalized = normalizeDelhiveryBookingProviderBody(body);
    return freezeResult({ ...normalized, fetchCalls, retried: false });
  } catch (error) {
    const sanitized = sanitizeTransportError(error);
    if (sanitized.code === "DELHIVERY_TIMEOUT" || /timeout/i.test(sanitized.message)) {
      return freezeResult({
        category: "UNKNOWN_REQUIRES_RECONCILIATION",
        errorCode: "DELHIVERY_TIMEOUT",
        awbs: Object.freeze([]),
        fetchCalls,
        mock: false,
        message: sanitized.message,
        retried: false,
      });
    }
    return freezeResult({
      category: "REJECTED",
      errorCode: sanitized.code,
      awbs: Object.freeze([]),
      fetchCalls,
      mock: false,
      message: sanitized.message,
      retried: false,
    });
  }
}

function mockAwb(shipmentId) {
  const id = clean(shipmentId) || "LOCAL";
  return `${MOCK_AWB_PREFIX}${id}`;
}

/**
 * Production-facing booking attempt entrypoint.
 * LIVE is blocked while DELHIVERY_LIVE_BOOKING_ENABLED !== true.
 * Never falls back between mock and live.
 */
export function attemptDelhiveryBooking(input = {}) {
  const overrideAttempt =
    input.liveEnabled === true
    || input.activate === true
    || input.forceLive === true
    || clean(input?.env?.DELHIVERY_LIVE_BOOKING_ENABLED).toLowerCase() === "true"
    || clean(input?.processEnv?.DELHIVERY_LIVE_BOOKING_ENABLED).toLowerCase() === "true"
    || clean(input?.NODE_ENV).toLowerCase() === "production";

  let credentialLoaderCalls = 0;
  const credentialLoader = typeof input.credentialLoader === "function"
    ? () => {
      credentialLoaderCalls += 1;
      return input.credentialLoader();
    }
    : null;

  let providerTransportCalls = 0;
  const providerTransport = typeof input.providerTransport === "function"
    ? (...args) => {
      providerTransportCalls += 1;
      return input.providerTransport(...args);
    }
    : null;

  const modeCheck = validateBookingMode(input.mode);
  if (!modeCheck.ok) {
    return freezeResult({
      category: "BLOCKED",
      mode: modeCheck.mode || null,
      code: modeCheck.code,
      errorCode: modeCheck.code,
      awbs: Object.freeze([]),
      mock: false,
      liveRequested: false,
      overrideIgnored: overrideAttempt,
      credentialLoaderCalls,
      providerTransportCalls,
      message: modeCheck.code === "BOOKING_MODE_MISSING"
        ? "Booking mode is required"
        : "Booking mode must be mock or live",
    });
  }

  if (modeCheck.mode === "mock") {
    if (input.mock?.fail === true) {
      return freezeResult({
        category: "REJECTED",
        mode: "mock",
        code: "MOCK_BOOKING_FAILED",
        errorCode: "MOCK_BOOKING_FAILED",
        awbs: Object.freeze([]),
        mock: true,
        liveRequested: false,
        overrideIgnored: overrideAttempt,
        credentialLoaderCalls,
        providerTransportCalls,
        message: "Mock booking failed",
        fellBackToLive: false,
      });
    }
    const awb = mockAwb(input.mock?.shipmentId);
    return freezeResult({
      category: "BOOKED",
      mode: "mock",
      code: "",
      errorCode: "",
      awbs: Object.freeze([awb]),
      mock: true,
      liveRequested: false,
      overrideIgnored: overrideAttempt,
      credentialLoaderCalls,
      providerTransportCalls,
      message: "",
      fellBackToLive: false,
    });
  }

  // LIVE path — gate first; never read credentials or call transport when disabled.
  const gate = assertLiveBookingApproved(input);
  if (!gate.approved) {
    return freezeResult({
      category: "BLOCKED",
      mode: "live",
      code: "DELHIVERY_LIVE_BOOKING_DISABLED",
      errorCode: "DELHIVERY_LIVE_BOOKING_DISABLED",
      awbs: Object.freeze([]),
      mock: false,
      liveRequested: true,
      overrideIgnored: overrideAttempt,
      credentialLoaderCalls,
      providerTransportCalls,
      message: gate.message,
      fellBackToMock: false,
    });
  }

  // Production live dispatch stays unreachable while the source gate is false.
  void credentialLoader;
  void providerTransport;
  return freezeResult({
    category: "BLOCKED",
    mode: "live",
    code: "DELHIVERY_LIVE_BOOKING_DISABLED",
    errorCode: "DELHIVERY_LIVE_BOOKING_DISABLED",
    awbs: Object.freeze([]),
    mock: false,
    liveRequested: true,
    overrideIgnored: overrideAttempt,
    credentialLoaderCalls,
    providerTransportCalls,
    message: "Delhivery live booking is disabled",
    fellBackToMock: false,
  });
}

function money(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : null;
}

function itemDescription(items) {
  const rows = Array.isArray(items) ? items : [];
  const names = rows.map((item) => clean(item?.product_name || item?.productName || item?.description)).filter(Boolean);
  return names.join(", ");
}

function itemQuantity(items) {
  const rows = Array.isArray(items) ? items : [];
  if (rows.length < 1) return null;
  let total = 0;
  for (const item of rows) {
    const quantity = Number(item?.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0) return null;
    total += quantity;
  }
  return total > 0 ? total : null;
}

/**
 * Map authoritative server-owned order, packing, pickup and eligibility into the
 * existing Delhivery booking-builder input. Does not trust client AWB, URL,
 * payment status, COD amount or serviceability.
 */
export function mapAuthoritativeOrderToShipmentInput({
  order = {},
  packing = {},
  pickupLocation = "",
  shippingMode = "",
  eligibility = {},
  bookingReference = "",
} = {}) {
  const paymentMode = clean(eligibility.paymentMode).toLowerCase();
  const codAmount = money(eligibility.codAmount);
  const invoiceValue = money(order.subtotal ?? order.merchandiseSubtotal);
  const description = itemDescription(order.items);
  const quantity = itemQuantity(order.items);
  const input = {
    orderNumber: clean(order.order_number || order.orderNumber),
    customerName: clean(order.customer_name || order.customerName),
    mobile: clean(order.customer_phone || order.mobile),
    address: clean(order.street_address || order.address),
    pin: clean(order.zip_code || order.zipCode || order.pin),
    city: clean(order.city),
    state: clean(order.state),
    paymentMode,
    invoiceValue,
    pickupLocation: clean(pickupLocation),
    parcels: [{
      reference: "1",
      shippingMode: clean(shippingMode).toLowerCase(),
      weightGrams: Number(packing.packed_weight_grams ?? packing.weightGrams),
      lengthCm: Number(packing.length_cm ?? packing.lengthCm),
      widthCm: Number(packing.width_cm ?? packing.widthCm),
      heightCm: Number(packing.height_cm ?? packing.heightCm),
      description,
      quantity,
    }],
  };
  if (paymentMode === "cod") input.codAmount = codAmount;
  if (clean(bookingReference) && clean(bookingReference) !== `${input.orderNumber}-1`) {
    throw Object.assign(new Error("Trusted booking reference does not match the reserved parcel."), { code: "BOOKING_REFERENCE_MISMATCH" });
  }
  if (paymentMode !== "prepaid" && paymentMode !== "cod") {
    throw Object.assign(new Error("Payment mode is not eligible for provider mapping."), { code: "PAYMENT_MODE_INVALID" });
  }
  if (invoiceValue == null || invoiceValue <= 0) {
    throw Object.assign(new Error("Authoritative merchandise subtotal is required."), { code: "INVOICE_VALUE_MISSING" });
  }
  if (!description || quantity == null) {
    throw Object.assign(new Error("Authoritative order-item description and quantity are required."), { code: "ORDER_ITEMS_MISSING" });
  }
  if (paymentMode === "prepaid" && codAmount !== 0) {
    throw Object.assign(new Error("Prepaid shipments must collect zero COD."), { code: "PREPAID_COD_INVALID" });
  }
  if (paymentMode === "cod" && !(codAmount > 0)) {
    throw Object.assign(new Error("A COD shipment needs the stored remaining collectible amount."), { code: "COD_AMOUNT_MISSING" });
  }
  return input;
}

export function prepareLiveShipmentPayload(mappingInput = {}) {
  const input = mapAuthoritativeOrderToShipmentInput(mappingInput);
  return {
    input,
    payload: buildShipmentPayload(input),
  };
}

export function classifyLiveBookingResult(providerResult = {}) {
  const code = clean(providerResult.errorCode || providerResult.code);
  if (code === "DELHIVERY_TIMEOUT" || /timeout/i.test(clean(providerResult.message))) {
    return freezeResult({
      category: "UNKNOWN_REQUIRES_RECONCILIATION",
      outcome: "reconciliation_required",
      awbs: Object.freeze([]),
      errorCode: "DELHIVERY_TIMEOUT",
      mock: false,
    });
  }
  if (providerResult.outcome === "not_sent") {
    return freezeResult({
      category: "BLOCKED",
      outcome: "not_sent",
      awbs: Object.freeze([]),
      errorCode: code || "DELHIVERY_LIVE_BLOCKED",
      mock: false,
    });
  }
  const classified = providerResult.outcome
    ? {
      outcome: providerResult.outcome,
      awbs: Array.isArray(providerResult.awbs) ? providerResult.awbs : [],
      errorCode: code,
    }
    : classifyBookingResponse(providerResult.body || providerResult);
  const awbs = (classified.awbs || []).map((item) => clean(item)).filter(Boolean);
  if (classified.outcome === "booked") {
    if (awbs.length !== 1 || awbs.some((awb) => isMockAwb(awb))) {
      return freezeResult({
        category: "UNKNOWN_REQUIRES_RECONCILIATION",
        outcome: "reconciliation_required",
        awbs: Object.freeze(awbs),
        errorCode: awbs.some((awb) => isMockAwb(awb)) ? "LIVE_MOCK_AWB_FORBIDDEN" : "DELHIVERY_RESPONSE_AMBIGUOUS",
        mock: false,
      });
    }
    return freezeResult({
      category: "BOOKED",
      outcome: "booked",
      awbs: Object.freeze(awbs),
      errorCode: "",
      mock: false,
    });
  }
  if (classified.outcome === "failed") {
    return freezeResult({
      category: "REJECTED",
      outcome: "failed",
      awbs: Object.freeze([]),
      errorCode: classified.errorCode || "DELHIVERY_BOOKING_REJECTED",
      mock: false,
    });
  }
  return freezeResult({
    category: "UNKNOWN_REQUIRES_RECONCILIATION",
    outcome: "reconciliation_required",
    awbs: Object.freeze(awbs),
    errorCode: classified.errorCode || "DELHIVERY_RESPONSE_AMBIGUOUS",
    mock: false,
  });
}

/**
 * Functional live dispatch. Production callers remain blocked while the source
 * gate is false. Fake tests may inject transport only through this function's
 * injectedTestDispatch flag, which HTTP request fields cannot set.
 */
export async function dispatchPreparedLiveBooking(options = {}) {
  const injected = options.injectedTestDispatch === true;
  if (DELHIVERY_LIVE_BOOKING_ENABLED !== true && !injected) {
    return freezeResult({
      category: "BLOCKED",
      code: "DELHIVERY_LIVE_BOOKING_DISABLED",
      errorCode: "DELHIVERY_LIVE_BOOKING_DISABLED",
      awbs: Object.freeze([]),
      mock: false,
      fetchCalls: 0,
      credentialLoaderCalls: 0,
      retried: false,
      fellBackToMock: false,
      message: "Delhivery live booking is disabled",
    });
  }
  if (typeof options.fetchImpl !== "function" || options.fetchImpl === globalThis.fetch) {
    return freezeResult({
      category: "BLOCKED",
      code: "TRANSPORT_INVALID",
      errorCode: "TRANSPORT_INVALID",
      awbs: Object.freeze([]),
      mock: false,
      fetchCalls: 0,
      credentialLoaderCalls: 0,
      retried: false,
      fellBackToMock: false,
      message: "Injected provider transport is required",
    });
  }
  if (!options.env || typeof options.env !== "object") {
    return freezeResult({
      category: "BLOCKED",
      code: "PROVIDER_ENV_REQUIRED",
      errorCode: "PROVIDER_ENV_REQUIRED",
      awbs: Object.freeze([]),
      mock: false,
      fetchCalls: 0,
      credentialLoaderCalls: 0,
      retried: false,
      fellBackToMock: false,
      message: "Injected provider configuration is required",
    });
  }

  let credentialLoaderCalls = 0;
  if (typeof options.credentialLoader === "function") {
    credentialLoaderCalls += 1;
    options.credentialLoader();
  }

  let mapped;
  try {
    mapped = prepareLiveShipmentPayload(options.mappingInput || {});
  } catch (error) {
    return freezeResult({
      category: "REJECTED",
      outcome: "failed",
      code: clean(error?.code) || "SHIPMENT_FIELD_MISSING",
      errorCode: clean(error?.code) || "SHIPMENT_FIELD_MISSING",
      awbs: Object.freeze([]),
      mock: false,
      fetchCalls: 0,
      credentialLoaderCalls,
      retried: false,
      fellBackToMock: false,
      message: clean(error?.message) || "Mandatory shipment fields are missing.",
    });
  }

  const providerResult = await createDelhiveryShipment(mapped.input, {
    env: options.env,
    fetchImpl: options.fetchImpl,
  });
  const classified = classifyLiveBookingResult(providerResult);
  return freezeResult({
    ...classified,
    payload: providerResult.payload || mapped.payload,
    fetchCalls: Number(providerResult.requests) || 0,
    credentialLoaderCalls,
    retried: false,
    fellBackToMock: false,
  });
}

export function assertStagingBookingApproved(options = {}) {
  void options?.stagingEnabled;
  void options?.activate;
  void options?.forceStaging;
  void options?.env;
  void options?.NODE_ENV;
  void options?.processEnv;
  void options?.injectedTestDispatch;
  void options?.allowInjectedLiveDispatch;
  if (DELHIVERY_STAGING_BOOKING_ENABLED !== true) {
    return freezeResult({
      approved: false,
      code: "DELHIVERY_STAGING_BOOKING_DISABLED",
      message: "Delhivery staging booking is disabled",
    });
  }
  return freezeResult({
    approved: true,
    code: "",
    message: "",
  });
}

/**
 * Staging dispatch boundary. The fake-test injectedTestDispatch flag cannot open
 * this path. While the staging source gate is false, credentials and transport
 * stay unreachable.
 */
export async function dispatchPreparedStagingBooking(options = {}) {
  void options.injectedTestDispatch;
  void options.allowInjectedLiveDispatch;
  if (DELHIVERY_STAGING_BOOKING_ENABLED !== true) {
    return freezeResult({
      category: "BLOCKED",
      code: "DELHIVERY_STAGING_BOOKING_DISABLED",
      errorCode: "DELHIVERY_STAGING_BOOKING_DISABLED",
      awbs: Object.freeze([]),
      mock: false,
      fetchCalls: 0,
      credentialLoaderCalls: 0,
      retried: false,
      fellBackToMock: false,
      message: "Delhivery staging booking is disabled",
    });
  }
  return dispatchPreparedLiveBooking({
    ...options,
    injectedTestDispatch: false,
  });
}

/**
 * Production-pilot approval. Ignores environment, request, query, and UI overrides.
 * The normal live booking gate cannot open this path.
 */
export function assertProductionPilotApproved(options = {}) {
  void options?.pilotEnabled;
  void options?.liveEnabled;
  void options?.activate;
  void options?.forcePilot;
  void options?.env;
  void options?.NODE_ENV;
  void options?.processEnv;
  void options?.query;
  void options?.body;
  if (DELHIVERY_PRODUCTION_PILOT_ENABLED !== true) {
    return freezeResult({
      approved: false,
      code: "DELHIVERY_PRODUCTION_PILOT_DISABLED",
      message: "Delhivery production pilot is disabled",
    });
  }
  return freezeResult({
    approved: true,
    code: "",
    message: "",
  });
}

/**
 * Isolated production-pilot dispatch. A fake-test flag may exercise this path
 * only with a non-global transport. It cannot open a real provider request.
 */
export async function dispatchPreparedProductionPilot(options = {}) {
  const injected = options.injectedTestDispatch === true;
  void options?.pilotEnabled;
  void options?.liveEnabled;
  if (DELHIVERY_PRODUCTION_PILOT_ENABLED !== true && !injected) {
    return freezeResult({
      category: "BLOCKED",
      code: "DELHIVERY_PRODUCTION_PILOT_DISABLED",
      errorCode: "DELHIVERY_PRODUCTION_PILOT_DISABLED",
      awbs: Object.freeze([]),
      mock: false,
      fetchCalls: 0,
      credentialLoaderCalls: 0,
      retried: false,
      fellBackToMock: false,
      message: "Delhivery production pilot is disabled",
    });
  }
  if (typeof options.fetchImpl !== "function" || options.fetchImpl === globalThis.fetch) {
    return freezeResult({
      category: "BLOCKED",
      code: "TRANSPORT_INVALID",
      errorCode: "TRANSPORT_INVALID",
      awbs: Object.freeze([]),
      mock: false,
      fetchCalls: 0,
      credentialLoaderCalls: 0,
      retried: false,
      fellBackToMock: false,
      message: "Injected provider transport is required",
    });
  }
  if (!options.env || typeof options.env !== "object") {
    return freezeResult({
      category: "BLOCKED",
      code: "PROVIDER_ENV_REQUIRED",
      errorCode: "PROVIDER_ENV_REQUIRED",
      awbs: Object.freeze([]),
      mock: false,
      fetchCalls: 0,
      credentialLoaderCalls: 0,
      retried: false,
      fellBackToMock: false,
      message: "Injected provider configuration is required",
    });
  }

  let credentialLoaderCalls = 0;
  if (typeof options.credentialLoader === "function") {
    credentialLoaderCalls += 1;
    options.credentialLoader();
  }

  let mapped;
  try {
    mapped = prepareLiveShipmentPayload(options.mappingInput || {});
  } catch (error) {
    return freezeResult({
      category: "REJECTED",
      outcome: "failed",
      code: clean(error?.code) || "SHIPMENT_FIELD_MISSING",
      errorCode: clean(error?.code) || "SHIPMENT_FIELD_MISSING",
      awbs: Object.freeze([]),
      mock: false,
      fetchCalls: 0,
      credentialLoaderCalls,
      retried: false,
      fellBackToMock: false,
      message: clean(error?.message) || "Mandatory shipment fields are missing.",
    });
  }

  const providerResult = await createDelhiveryShipment(mapped.input, {
    env: options.env,
    fetchImpl: options.fetchImpl,
  });
  const classified = classifyLiveBookingResult(providerResult);
  return freezeResult({
    ...classified,
    payload: providerResult.payload || mapped.payload,
    fetchCalls: Number(providerResult.requests) || 0,
    credentialLoaderCalls,
    retried: false,
    fellBackToMock: false,
  });
}

export function isMockAwb(awb) {
  return clean(awb).startsWith(MOCK_AWB_PREFIX);
}
