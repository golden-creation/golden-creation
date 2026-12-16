/**
 * Delhivery B1 live-booking gate + injectable booking adapter.
 * Importing this module does not open sockets, load credentials, or call Delhivery.
 *
 * DELHIVERY_LIVE_BOOKING_ENABLED authorizes controlled booking for one order only.
 * Caller options, request bodies, NODE_ENV, and process.env cannot change the authorized order.
 */

import {
  buildShipmentPayload,
  classifyBookingResponse,
  createDelhiveryShipment,
} from "./delhivery-booking.js";

/** Controlled live booking for the single authorized production order. */
export const DELHIVERY_LIVE_BOOKING_ENABLED = true;

/** Independent staging-booking gate. Must remain false until a later owner approval. */
export const DELHIVERY_STAGING_BOOKING_ENABLED = false;

/** Independent production-pilot gate. Must remain false until a later owner approval. */
export const DELHIVERY_PRODUCTION_PILOT_ENABLED = false;

/**
 * Single-order production booking. Remains disabled until separate owner
 * approval opens the gate for the authorized order only. Request bodies
 * cannot enable it.
 */
export const DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED = false;
export const DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER = "108";

/**
 * All-eligible-orders production booking gate (STEP 29-F69).
 * Manual Book Shipment only. Request bodies cannot open or clear this flag.
 * Immediate closure: DELHIVERY_BOOKING_GATE_CLOSED=true + worker restart.
 * Durable closure: set this constant false, commit, push, redeploy.
 */
export const DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED = true;

/** Env kill-switch. When true/1/yes/on, production booking paths close even if source gates are open. */
export const DELHIVERY_BOOKING_GATE_CLOSED_ENV = "DELHIVERY_BOOKING_GATE_CLOSED";

/**
 * Independent server-owned production booking block. Applies to every live
 * production booking path (single-order and all-eligible). Request bodies and
 * deps cannot remove these entries. Remains until genuine packing is verified
 * and separate owner approval clears the block.
 */
export const DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS = Object.freeze(["106"]);
export const PRODUCTION_PILOT_ORDER_NUMBER = "GC-PROD-PILOT-B34-001";

export function isBookingGateClosed(env = process.env) {
  const closed = clean(env?.[DELHIVERY_BOOKING_GATE_CLOSED_ENV]).toLowerCase();
  return closed === "1" || closed === "true" || closed === "yes" || closed === "on";
}

/** Effective all-eligible gate: source flag open AND kill-switch clear. */
export function isAllEligibleOrdersBookingEnabled(env = process.env) {
  if (isBookingGateClosed(env)) return false;
  return DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED === true;
}

/** Effective controlled booking path: live framework + (all-eligible or single-order) + kill-switch clear. */
export function isProductionBookingPathOpen(env = process.env) {
  if (DELHIVERY_LIVE_BOOKING_ENABLED !== true) return false;
  if (isBookingGateClosed(env)) return false;
  return DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED === true
    || DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED === true;
}

export function describeAllEligibleBookingGateClosure() {
  return Object.freeze({
    immediate: `Set ${DELHIVERY_BOOKING_GATE_CLOSED_ENV}=true on the production host/process and restart Node workers. No code redeploy required.`,
    durable: "Set DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED = false in backend/services/delhivery-live-booking-adapter.js, commit, push, and redeploy.",
    action: `Immediate: set ${DELHIVERY_BOOKING_GATE_CLOSED_ENV}=true and restart workers. Durable: set DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED=false, commit, push, redeploy.`,
    reopenRequiresOwnerApproval: true,
  });
}

/** Explicit fake-only marker. A request body cannot contain this symbol. */
export const ISOLATED_FAKE_BOOKING = Symbol("isolated-fake-delhivery-booking");

const dispatchGrantRecords = new WeakMap();
const CONSUMED_DISPATCH_GRANT = Object.freeze({ consumed: true });

export function productionProcessRuntime() {
  const nodeEnv = clean(process.env.NODE_ENV).toLowerCase();
  const courierEnv = clean(process.env.DELHIVERY_ENV).toLowerCase();
  return nodeEnv === "production" || courierEnv === "production";
}

function reservationIdentity(identity = {}) {
  const shipmentId = Number(identity.shipmentId);
  const attemptId = Number(identity.attemptId);
  const orderId = Number(identity.orderId);
  const ownerId = Number(identity.ownerId);
  const orderNumber = clean(identity.orderNumber);
  const bookingReference = clean(identity.bookingReference);
  if (!Number.isInteger(shipmentId) || shipmentId <= 0) return null;
  if (!Number.isInteger(attemptId) || attemptId <= 0) return null;
  if (!Number.isInteger(orderId) || orderId <= 0) return null;
  if (!Number.isInteger(ownerId) || ownerId <= 0) return null;
  if (!orderNumber || !bookingReference) return null;
  return Object.freeze({ shipmentId, attemptId, orderId, ownerId, orderNumber, bookingReference });
}

export function issueDispatchGrant(identity) {
  const record = reservationIdentity(identity);
  if (!record) {
    const error = new Error("A dispatch grant requires the authoritative reservation identity.");
    error.code = "RESERVATION_OWNERSHIP_MISSING";
    throw error;
  }
  const grant = Object.freeze({ purpose: "provider-dispatch" });
  dispatchGrantRecords.set(grant, record);
  return grant;
}

/**
 * Synchronous single-use consumption. The private record is replaced before
 * this function returns, including when the identity does not match.
 * A consumed grant is never restored.
 */
export function consumeDispatchGrant(grant, expected) {
  const record = dispatchGrantRecords.get(grant);
  if (!record || record === CONSUMED_DISPATCH_GRANT) {
    return { ok: false, code: "DISPATCH_GRANT_CONSUMED" };
  }
  dispatchGrantRecords.set(grant, CONSUMED_DISPATCH_GRANT);
  const presented = reservationIdentity(expected);
  if (!presented
    || presented.shipmentId !== record.shipmentId
    || presented.attemptId !== record.attemptId
    || presented.orderId !== record.orderId
    || presented.ownerId !== record.ownerId
    || presented.orderNumber !== record.orderNumber
    || presented.bookingReference !== record.bookingReference) {
    return { ok: false, code: "DISPATCH_GRANT_MISMATCH" };
  }
  return { ok: true, code: "" };
}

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
  // Never print customer phone numbers in logs or transport error text.
  const message = raw
    .replace(/(Bearer\s+)[^\s]+/gi, "$1[redacted]")
    .replace(/(token|password|authorization)(=|:)\s*[^\s&]+/gi, "$1$2[redacted]")
    .replace(/(phone|mobile|customer_phone)(=|:)\s*["']?\d{6,}["']?/gi, "$1$2[redacted]")
    .replace(/\b(?:\+?91[\s-]?)?[6-9]\d{9}\b/g, "[redacted-phone]");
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

  // LIVE path — a caller boolean cannot authorize provider dispatch.
  void input.reservationCommitted;
  void input.injectedTestDispatch;
  void input.allowInjectedLiveDispatch;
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

  return dispatchPreparedLiveBooking({
    dispatchGrant: input.dispatchGrant,
    reservation: input.reservation,
    injectedTestDispatch: false,
    fetchImpl: input.fetchImpl,
    env: input.env,
    mappingInput: input.mappingInput,
    credentialLoader: input.credentialLoader,
  });
}

const ELIGIBLE_BOOKING_ORDER_STATUSES = new Set([
  "processing",
  "confirmed",
  "packed",
  "ready to ship",
  "ready_to_ship",
]);

const SYNTHETIC_ORDER_NUMBER_PATTERN = /^(MOCK|TEST|SYNTH|FAKE|STG|PILOT|ALLOC|INTERNAL)[-_ ]|(MOCK|SYNTH|STAGING|PILOT|TEST[-_ ]?ONLY)/i;

/**
 * Validates that an authoritative loaded order is a genuine customer order in
 * an eligible pre-dispatch status. Rejects synthetic, mock, staging, pilot,
 * cancelled, delivered, pending, failed, and itemless orders.
 */
export function assessGenuineCustomerOrderForBooking(order = null) {
  if (!order || typeof order !== "object") {
    return freezeResult({
      ok: false,
      code: "ORDER_INVALID",
      message: "An authoritative customer order is required.",
    });
  }
  const orderId = Number(order.id);
  const orderNumber = clean(order.order_number ?? order.orderNumber);
  if (!Number.isInteger(orderId) || orderId <= 0 || !orderNumber) {
    return freezeResult({
      ok: false,
      code: "ORDER_INVALID",
      message: "A valid authoritative customer order id and order number are required.",
    });
  }
  if (
    order.mock === true
    || order.is_mock === true
    || order.synthetic === true
    || order.is_synthetic === true
    || order.is_test === true
    || order.test_only === true
    || order.is_internal === true
    || orderNumber === STAGING_TEST_ORDER_NUMBER
    || orderNumber === PRODUCTION_PILOT_ORDER_NUMBER
    || SYNTHETIC_ORDER_NUMBER_PATTERN.test(orderNumber)
  ) {
    return freezeResult({
      ok: false,
      code: "SYNTHETIC_ORDER_REJECTED",
      message: "Synthetic, mock, staging, pilot, or test orders cannot use live customer booking.",
    });
  }
  const status = clean(order.order_status ?? order.orderStatus).toLowerCase();
  if (status === "cancelled" || status === "canceled") {
    return freezeResult({
      ok: false,
      code: "ORDER_CANCELLED",
      message: "Cancelled orders cannot be booked.",
    });
  }
  if (!ELIGIBLE_BOOKING_ORDER_STATUSES.has(status)) {
    return freezeResult({
      ok: false,
      code: "ORDER_STATUS_INELIGIBLE",
      message: `Order status '${clean(order.order_status ?? order.orderStatus) || "unknown"}' is not eligible for shipment booking.`,
    });
  }
  const items = Array.isArray(order.items) ? order.items : [];
  if (items.length < 1) {
    return freezeResult({
      ok: false,
      code: "ORDER_ITEMS_MISSING",
      message: "At least one authoritative order item is required for shipment booking.",
    });
  }
  return freezeResult({
    ok: true,
    code: "",
    message: "",
    orderId,
    orderNumber,
    orderStatus: status,
  });
}

/**
 * Server-owned independent booking block. Client options and request bodies
 * cannot clear or replace the blocked order list.
 */
export function isProductionBookingOrderBlocked(orderNumber = "") {
  const target = clean(orderNumber);
  if (!target) return false;
  return DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS.includes(target);
}

export function assertIndependentProductionBookingBlock(orderNumber = "") {
  if (!isProductionBookingOrderBlocked(orderNumber)) {
    return freezeResult({ ok: true, code: "", message: "", orderNumber: clean(orderNumber) });
  }
  return freezeResult({
    ok: false,
    code: "ORDER_BOOKING_BLOCKED",
    message: "Order 106 booking is temporarily blocked until genuine packing is verified and separate owner approval is received.",
    orderNumber: clean(orderNumber),
  });
}

export function assertControlledProductionOrder({
  orderNumber = "",
  order = null,
  admin = null,
  enabled = DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
  authorizedOrderNumber = DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  allEligibleOrdersEnabled = DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
} = {}) {
  const requestedNumber = clean(orderNumber || order?.order_number || order?.orderNumber);
  const independentBlock = assertIndependentProductionBookingBlock(requestedNumber);
  if (!independentBlock.ok) {
    return independentBlock;
  }

  const role = clean(admin?.role).toLowerCase();
  const permissions = Array.isArray(admin?.permissions) ? admin.permissions : [];
  const adminAllowed = Number(admin?.id) > 0 && (
    role === "super admin"
    || role === "technical developer"
    || permissions.includes("shipping")
  );

  if (allEligibleOrdersEnabled === true) {
    if (!adminAllowed) {
      return freezeResult({
        ok: false,
        code: "ADMIN_UNAUTHORIZED",
        message: "An authenticated shipping admin is required.",
      });
    }
    if (order == null || typeof order !== "object") {
      return freezeResult({
        ok: false,
        code: "ORDER_INVALID",
        message: "An authoritative customer order is required.",
      });
    }
    const genuine = assessGenuineCustomerOrderForBooking(order);
    if (!genuine.ok) {
      return freezeResult({
        ok: false,
        code: genuine.code,
        message: genuine.message,
      });
    }
    if (requestedNumber && requestedNumber !== genuine.orderNumber) {
      return freezeResult({
        ok: false,
        code: "ORDER_IDENTITY_MISMATCH",
        message: "Requested order number does not match the loaded authoritative order.",
      });
    }
    return freezeResult({
      ok: true,
      code: "",
      message: "",
      orderNumber: genuine.orderNumber,
      scope: "all_eligible_orders",
    });
  }

  if (enabled !== true) {
    return freezeResult({
      ok: false,
      code: "SINGLE_ORDER_BOOKING_DISABLED",
      message: "Single-order production booking is disabled.",
    });
  }
  const expected = clean(authorizedOrderNumber);
  if (!expected) {
    return freezeResult({
      ok: false,
      code: "SINGLE_ORDER_UNCONFIGURED",
      message: "The authorized production order number is not configured.",
    });
  }
  if (!adminAllowed) {
    return freezeResult({
      ok: false,
      code: "ADMIN_UNAUTHORIZED",
      message: "An authenticated shipping admin is required.",
    });
  }
  if (requestedNumber !== expected) {
    return freezeResult({
      ok: false,
      code: "ORDER_NOT_AUTHORIZED",
      message: "This order is not the authorized production booking.",
    });
  }
  if (order == null || typeof order !== "object") {
    return freezeResult({
      ok: false,
      code: "ORDER_INVALID",
      message: "An authoritative customer order is required.",
    });
  }
  const genuine = assessGenuineCustomerOrderForBooking(order);
  if (!genuine.ok) {
    return freezeResult({
      ok: false,
      code: genuine.code,
      message: genuine.message,
    });
  }
  if (genuine.orderNumber !== expected) {
    return freezeResult({
      ok: false,
      code: "ORDER_IDENTITY_MISMATCH",
      message: "Loaded order number does not match the authorized production booking.",
    });
  }
  return freezeResult({ ok: true, code: "", message: "", orderNumber: expected, scope: "single_order" });
}

function documentedPinBookingDecision(evidence, paymentConfirmed) {
  if (!paymentConfirmed) {
    return {
      ok: false,
      code: "SERVICEABILITY_FLAG_AMBIGUOUS",
      message: "Explicit prepaid or COD serviceability is required.",
    };
  }
  const remarksState = clean(evidence?.remarksState).toLowerCase();
  const remarks = clean(evidence?.remarks);
  const embargoText = evidence?.remarksIndicateEmbargo === true || /embargo/i.test(remarks);
  if (evidence?.embargo === true || embargoText) {
    return { ok: false, code: "SERVICEABILITY_EMBARGO", message: "An explicit embargo prevents booking." };
  }
  if (!remarksState || remarksState === "missing") {
    return { ok: false, code: "SERVICEABILITY_REMARKS_MISSING", message: "Documented PIN remarks are required." };
  }
  if (remarksState === "null") {
    return { ok: false, code: "SERVICEABILITY_REMARKS_NULL", message: "Documented PIN remarks are required." };
  }
  if (remarksState === "malformed") {
    return { ok: false, code: "SERVICEABILITY_REMARKS_MALFORMED", message: "Documented PIN remarks are required." };
  }
  if (remarksState !== "blank" || evidence?.remarksIndicateServiceable !== true) {
    return { ok: false, code: "SERVICEABILITY_REMARKS_NONBLANK", message: "Nonblank PIN remarks do not establish serviceability." };
  }
  const zone = clean(evidence?.covidZone ?? evidence?.temporaryRestriction).toUpperCase();
  const explicitBlock = evidence?.temporaryRestriction === true
    || zone === "Y"
    || zone === "YES"
    || zone === "RED"
    || zone === "CONTAINMENT";
  if (explicitBlock) {
    return { ok: false, code: "SERVICEABILITY_RESTRICTION", message: "An explicit temporary restriction prevents booking." };
  }
  const explicitClear = evidence?.temporaryRestriction === false || zone === "N" || zone === "NO" || zone === "FALSE";
  const omittedOrObservedG = zone === "" || zone === "UNKNOWN" || zone === "MISSING" || zone === "G";
  if (!explicitClear && !omittedOrObservedG) {
    return {
      ok: false,
      code: "SERVICEABILITY_RESTRICTION_UNRESOLVED",
      message: "Unresolved PIN serviceability does not authorize booking.",
    };
  }
  return { ok: true, code: "", message: "" };
}

export function assertProviderRouteAuthorization(evidence = {}) {
  const declared = clean(evidence?.routeAuthorizationSource).toLowerCase();
  const source = clean(evidence?.source).toLowerCase();
  if (declared === "rate_quote" || source === "rate_quote") {
    return freezeResult({
      ok: false,
      code: "ROUTE_AUTHORIZATION_MISSING",
      message: "A rate quote does not authorize a shipment.",
      missing: Object.freeze(["provider_route_confirmation", "shipment_authorization", "route_authorization_source"]),
      routeVerified: false,
      authorizesShipment: false,
    });
  }
  const paymentMode = clean(evidence?.paymentMode).toLowerCase();
  const paymentConfirmed = paymentMode === "prepaid"
    ? evidence?.prepaid === true
    : paymentMode === "cod"
      ? evidence?.cod === true
      : false;
  const pinEvidence = source === "delhivery-pin-api"
    && evidence?.serverOwned === true
    && evidence?.mock !== true
    && evidence?.ok === true
    && clean(evidence?.checkedAt)
    && clean(evidence?.destinationPin)
    && clean(evidence?.originPin)
    && clean(evidence?.pickupLocation);
  if (pinEvidence) {
    const decision = documentedPinBookingDecision(evidence, paymentConfirmed);
    if (decision.ok) {
      return freezeResult({
        ok: true,
        code: "",
        message: "",
        missing: Object.freeze([]),
        routeVerified: false,
        authorizesShipment: false,
        documentedPinServiceable: true,
        covidZoneDocumented: false,
        covidZoneUnrestricted: false,
      });
    }
    return freezeResult({
      ok: false,
      code: decision.code,
      message: decision.message,
      missing: Object.freeze([]),
      routeVerified: false,
      authorizesShipment: false,
      covidZoneDocumented: false,
      covidZoneUnrestricted: false,
    });
  }
  const missing = [];
  if (evidence?.routeVerified !== true) missing.push("provider_route_confirmation");
  if (evidence?.authorizesShipment !== true) missing.push("shipment_authorization");
  if (!declared || declared === "pin_serviceability") missing.push("route_authorization_source");
  if (missing.length) {
    return freezeResult({
      ok: false,
      code: "ROUTE_AUTHORIZATION_MISSING",
      message: "Destination PIN serviceability and a rate quote do not authorize a shipment route.",
      missing: Object.freeze(missing),
      routeVerified: false,
      authorizesShipment: false,
    });
  }
  return freezeResult({
    ok: true,
    code: "",
    message: "",
    missing: Object.freeze([]),
    routeVerified: true,
    authorizesShipment: true,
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
  const productionRuntime = productionProcessRuntime();
  const injected = options.injectedTestDispatch === true && !productionRuntime;
  const isolatedFake = options.isolatedFakeBooking === ISOLATED_FAKE_BOOKING && !productionRuntime;
  let grantAccepted = false;
  if (!injected && options.dispatchGrant != null) {
    const consumption = consumeDispatchGrant(options.dispatchGrant, options.reservation);
    if (!consumption.ok) {
      return freezeResult({
        category: "BLOCKED",
        code: consumption.code,
        errorCode: consumption.code,
        awbs: Object.freeze([]),
        mock: false,
        fetchCalls: 0,
        credentialLoaderCalls: 0,
        retried: false,
        fellBackToMock: false,
        message: "The dispatch grant is single-use and must match the authoritative reservation.",
      });
    }
    grantAccepted = true;
  }
  if (DELHIVERY_LIVE_BOOKING_ENABLED !== true && !injected && !(grantAccepted && isolatedFake)) {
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
  if (!injected && !grantAccepted) {
    return freezeResult({
      category: "BLOCKED",
      code: "RESERVATION_OWNERSHIP_REQUIRED",
      errorCode: "RESERVATION_OWNERSHIP_REQUIRED",
      awbs: Object.freeze([]),
      mock: false,
      fetchCalls: 0,
      credentialLoaderCalls: 0,
      retried: false,
      fellBackToMock: false,
      message: "Authoritative reservation ownership is required before provider booking.",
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
