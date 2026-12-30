import { delhiveryRequest } from "./delhivery-client.js";
import { isReverseExecutionEnabled } from "./delhivery-reverse-execution-gate.js";

export const NDR_UPDATE_PATH = "/api/p/update";
export const NDR_STATUS_PATH_PREFIX = "/api/cmu/get_bulk_upl/";
/** Current official NDR API actions. DEFER_DLV and EDIT_DETAILS are not current NDR actions. */
export const NDR_ACTIONS = new Set(["RE-ATTEMPT", "PICKUP_RESCHEDULE"]);
const REATTEMPT_CODES = new Set(["EOD-74", "EOD-15", "EOD-104", "EOD-43", "EOD-86", "EOD-11", "EOD-69", "EOD-6"]);
const RESCHEDULE_CODES = new Set(["EOD-777", "EOD-21"]);

export const REVERSE_CREATE_PATH = "/api/cmu/create.json";
export const DOCUMENTED_REVERSE_CONTRACT = Object.freeze({
  path: REVERSE_CREATE_PATH,
  method: "POST",
  paymentMode: "Pickup",
  pickupRequestRequired: false,
  requestContractDocumented: true,
  responseContractVerified: true,
  executionEnabled: false,
});

function clean(value) {
  return String(value ?? "").trim();
}

function attemptCountAllowed(value) {
  const count = Number(value);
  return count === 1 || count === 2;
}

export function buildNdrAction(input = {}) {
  const action = clean(input.action);
  if (!NDR_ACTIONS.has(action)) throw Object.assign(new Error("That NDR action is not documented."), { code: "NDR_ACTION_UNSUPPORTED" });
  const waybill = clean(input.awb);
  if (!waybill) throw Object.assign(new Error("A confirmed AWB is required."), { code: "AWB_MISSING" });
  if (input.pendingOpenAction) throw Object.assign(new Error("An unresolved NDR action must be reconciled first."), { code: "NDR_DUPLICATE" });
  const code = clean(input.statusCode);
  if (!attemptCountAllowed(input.attemptCount)) {
    throw Object.assign(new Error("NDR attempt count must be 1 or 2."), { code: "NDR_ATTEMPT_COUNT_INVALID" });
  }
  if (action === "RE-ATTEMPT") {
    if (!REATTEMPT_CODES.has(code)) throw Object.assign(new Error("This failure code does not allow a reattempt."), { code: "NDR_CODE_UNSUPPORTED" });
    const status = clean(input.shipmentStatus).toLowerCase();
    if (status && status !== "pending") {
      throw Object.assign(new Error("RE-ATTEMPT requires the shipment to be Pending."), { code: "NDR_STATUS_UNSUPPORTED" });
    }
  }
  if (action === "PICKUP_RESCHEDULE") {
    if (!RESCHEDULE_CODES.has(code)) throw Object.assign(new Error("This failure code does not allow pickup reschedule."), { code: "NDR_CODE_UNSUPPORTED" });
    const status = clean(input.shipmentStatus).toLowerCase();
    if (status && status !== "cancelled" && status !== "canceled") {
      throw Object.assign(new Error("PICKUP_RESCHEDULE requires a Cancelled shipment."), { code: "NDR_STATUS_UNSUPPORTED" });
    }
    if (input.otpCancelled === true) {
      throw Object.assign(new Error("PICKUP_RESCHEDULE is not allowed for OTP-cancelled shipments."), { code: "NDR_OTP_CANCELLED" });
    }
  }
  return { data: [{ waybill, act: action }] };
}

export function classifyNdrResponse(body) {
  const upl = clean(body?.request_id || body?.upl_id || body?.upl);
  if (upl) {
    return {
      outcome: "acknowledged",
      providerReference: upl,
      finalSuccess: false,
      reconciliationRequired: true,
    };
  }
  return { outcome: "reconciliation_required", providerReference: "", errorCode: "NDR_RESPONSE_AMBIGUOUS", finalSuccess: false };
}

export function classifyNdrStatusResponse(body, waybill = "") {
  const requestId = clean(body?.request_id || body?.upl_id || body?.upl);
  const successWbns = Array.isArray(body?.success_wbns) ? body.success_wbns.map(clean).filter(Boolean) : [];
  const failedWbns = Array.isArray(body?.failed_wbns) ? body.failed_wbns : [];
  const status = clean(body?.status).toLowerCase();
  const target = clean(waybill);
  const failedMatch = failedWbns.some((row) => !target || clean(row?.waybill) === target);
  if (status === "failure" || failedMatch || (Array.isArray(body?.success_wbns) && successWbns.length === 0 && failedWbns.length > 0)) {
    return {
      outcome: "failed",
      providerReference: requestId,
      finalSuccess: false,
      eligibleSuccessVerified: false,
      errorCode: "NDR_FINAL_FAILURE",
      remark: clean(body?.remark),
    };
  }
  if (target && successWbns.includes(target) && status !== "failure") {
    return {
      outcome: "succeeded",
      providerReference: requestId,
      finalSuccess: true,
      eligibleSuccessVerified: false,
      errorCode: "",
    };
  }
  return {
    outcome: "reconciliation_required",
    providerReference: requestId,
    finalSuccess: false,
    eligibleSuccessVerified: false,
    errorCode: "NDR_STATUS_AMBIGUOUS",
  };
}

export const ISOLATED_FAKE_REVERSE = Symbol("isolated-fake-delhivery-reverse");

export function reverseProviderPayload(built = {}) {
  const payload = {
    pickup_location: built.pickup_location,
    shipments: Array.isArray(built.shipments) ? built.shipments : [],
  };
  return payload;
}

export async function createReverseShipment(input, options = {}) {
  const isolated = options.isolatedFakeReverse === ISOLATED_FAKE_REVERSE;
  if (!isolated && !isReverseExecutionEnabled(options.env || process.env)) {
    return {
      outcome: "not_sent",
      awbs: [],
      errorCode: "REVERSE_EXECUTION_DISABLED",
      requests: 0,
      payload: null,
      pickupRequestRequired: false,
      pickupRequested: false,
      physicalReceiptVerified: false,
      refunded: false,
      stockRestored: false,
      retrySameAwb: false,
    };
  }
  const built = buildReverseShipmentPayload(input);
  const payload = reverseProviderPayload(built);
  const formBody = `format=json&data=${encodeURIComponent(JSON.stringify(payload))}`;
  let calls = 0;
  const fetchImpl = async (...args) => {
    calls += 1;
    if (!options.fetchImpl) throw Object.assign(new Error("Live Delhivery reverse booking is not available."), { code: "DELHIVERY_LIVE_BLOCKED" });
    return options.fetchImpl(...args);
  };
  try {
    const response = await delhiveryRequest({
      env: options.env,
      path: REVERSE_CREATE_PATH,
      method: "POST",
      formBody,
      fetchImpl,
      retry: false,
    });
    const classified = classifyReverseCreateResponse(response.body);
    return {
      ...classified,
      requests: calls,
      payload,
      pickupRequestRequired: false,
      pickupRequested: false,
      providerResponse: undefined,
    };
  } catch (error) {
    const code = error?.code || "DELHIVERY_REQUEST_FAILED";
    if (code === "DELHIVERY_DISABLED" || code === "DELHIVERY_TOKEN_MISSING" || code === "DELHIVERY_LIVE_BLOCKED") {
      return {
        outcome: "not_sent",
        awbs: [],
        errorCode: code,
        requests: calls,
        payload,
        pickupRequestRequired: false,
        pickupRequested: false,
        physicalReceiptVerified: false,
        refunded: false,
        stockRestored: false,
        retrySameAwb: false,
      };
    }
    return {
      outcome: "reconciliation_required",
      awbs: [],
      errorCode: code,
      requests: calls,
      payload,
      pickupRequestRequired: false,
      pickupRequested: false,
      physicalReceiptVerified: false,
      refunded: false,
      stockRestored: false,
      retrySameAwb: false,
    };
  }
}

export function classifyReverseCreateResponse(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { outcome: "reconciliation_required", awbs: [], errorCode: "REVERSE_RESPONSE_MALFORMED", physicalReceiptVerified: false, refunded: false, stockRestored: false };
  }
  const packages = Array.isArray(body.packages) ? body.packages : [];
  const reversePackages = packages.filter((item) => clean(item?.payment).toLowerCase() === "pickup" || !clean(item?.payment));
  const awbs = reversePackages.map((item) => clean(item?.waybill)).filter(Boolean);
  const created = body.success === true && awbs.length > 0 && awbs.length === packages.length
    && packages.every((item) => clean(item?.status).toLowerCase() === "success" || clean(item?.waybill));
  if (created) {
    return {
      outcome: "booked",
      awbs,
      errorCode: "",
      creationAcknowledged: true,
      pickupScheduledAutomatically: Number(body.pickups_count) > 0,
      serviceable: packages.every((item) => item?.serviceable === true),
      physicalReceiptVerified: false,
      refunded: false,
      stockRestored: false,
      retrySameAwb: false,
    };
  }
  if (body.success === false) {
    return { outcome: "failed", awbs: [], errorCode: "REVERSE_BOOKING_REJECTED", physicalReceiptVerified: false, refunded: false, stockRestored: false };
  }
  return { outcome: "reconciliation_required", awbs, errorCode: "REVERSE_RESPONSE_AMBIGUOUS", physicalReceiptVerified: false, refunded: false, stockRestored: false };
}

export function ndrStatusLookupPath(uplId) {
  const id = clean(uplId);
  if (!id) return "";
  return `${NDR_STATUS_PATH_PREFIX}${encodeURIComponent(id)}?verbose=true`;
}

export async function submitNdrAction(input, options = {}) {
  const payload = buildNdrAction(input);
  let calls = 0;
  try {
    const response = await delhiveryRequest({
      env: options.env,
      path: NDR_UPDATE_PATH,
      method: "POST",
      body: payload,
      retry: false,
      fetchImpl: async (...args) => {
        calls += 1;
        if (!options.fetchImpl) throw Object.assign(new Error("Live NDR actions are not available."), { code: "DELHIVERY_LIVE_BLOCKED" });
        return options.fetchImpl(...args);
      },
    });
    return { ...classifyNdrResponse(response.body), requests: calls, payload, notifiesCustomer: false, changesOrder: false, refunded: false, stockRestored: false };
  } catch (error) {
    const code = error?.code || "DELHIVERY_REQUEST_FAILED";
    if (["DELHIVERY_DISABLED", "DELHIVERY_TOKEN_MISSING", "DELHIVERY_LIVE_BLOCKED"].includes(code)) {
      return { outcome: "not_sent", requests: calls, payload, errorCode: code, notifiesCustomer: false, changesOrder: false };
    }
    return { outcome: "reconciliation_required", requests: calls, payload, errorCode: code, notifiesCustomer: false, changesOrder: false };
  }
}

export async function lookupNdrStatus(uplId, options = {}) {
  const path = ndrStatusLookupPath(uplId);
  if (!path) return { outcome: "reconciliation_required", errorCode: "NDR_UPL_MISSING", finalSuccess: false };
  let calls = 0;
  try {
    const response = await delhiveryRequest({
      env: options.env,
      path: `${NDR_STATUS_PATH_PREFIX}${encodeURIComponent(clean(uplId))}`,
      query: { verbose: "true" },
      method: "GET",
      retry: false,
      fetchImpl: async (...args) => {
        calls += 1;
        if (!options.fetchImpl) throw Object.assign(new Error("Live NDR status lookup is not available."), { code: "DELHIVERY_LIVE_BLOCKED" });
        return options.fetchImpl(...args);
      },
    });
    return { ...classifyNdrStatusResponse(response.body, options.waybill), requests: calls, notifiesCustomer: false, changesOrder: false, refunded: false, stockRestored: false };
  } catch (error) {
    const code = error?.code || "DELHIVERY_REQUEST_FAILED";
    if (["DELHIVERY_DISABLED", "DELHIVERY_TOKEN_MISSING", "DELHIVERY_LIVE_BLOCKED"].includes(code)) {
      return { outcome: "not_sent", requests: calls, errorCode: code, finalSuccess: false, notifiesCustomer: false, changesOrder: false };
    }
    return { outcome: "reconciliation_required", requests: calls, errorCode: code, finalSuccess: false, notifiesCustomer: false, changesOrder: false };
  }
}

export function classifyRto(tracking = {}) {
  const type = clean(tracking.statusType).toUpperCase();
  if (type !== "RT" && type !== "RTO") return { phase: "not_rto", stockRestored: false, refunded: false };
  if (clean(tracking.returnedDate)) return { phase: "rto_delivered_to_origin", stockRestored: false, refunded: false, inspectionRequired: true };
  return { phase: "rto_in_transit", stockRestored: false, refunded: false };
}

export function reverseEligibility(input = {}) {
  const blocks = [];
  const order = input.order || {};
  if (clean(order.deliveryMethod).toLowerCase() === "porter") blocks.push("Porter orders cannot use a Delhivery reverse pickup.");
  if (["cancelled", "canceled"].includes(clean(order.orderStatus).toLowerCase())) blocks.push("A cancelled order cannot be returned.");
  if (clean(order.orderStatus).toLowerCase() !== "delivered") blocks.push("Only a delivered order can start a reverse pickup.");
  if (!input.adminApproved) blocks.push("An authorized admin must approve a reverse pickup.");
  if (!clean(input.pickupAddress)) blocks.push("The customer pickup address is required.");
  if (!clean(input.returnLocation)) blocks.push("The Golden Creation return location is required.");
  const items = Array.isArray(input.items) ? input.items : [];
  if (!items.length) blocks.push("Select at least one returned product.");
  for (const item of items) {
    const requested = Number(item.quantity);
    const delivered = Number(item.deliveredQuantity);
    const reserved = Number(item.reservedQuantity || 0);
    if (!Number.isInteger(requested) || requested < 1 || requested > delivered - reserved) blocks.push("Returned quantity cannot exceed the remaining delivered quantity.");
  }
  return { eligible: blocks.length === 0, blocks, authorizesBooking: false, changesForwardShipment: false, stockRestored: false };
}

/**
 * Official reverse create uses the same manifestation API with payment_mode Pickup.
 * Customer fields are the pickup address. return_* fields are the Golden Creation drop.
 * Reverse pickup requests are scheduled automatically; do not call /fm/request/new/.
 */
export function buildReverseShipmentPayload(input = {}) {
  const eligibility = reverseEligibility(input);
  if (!eligibility.eligible) {
    throw Object.assign(new Error(eligibility.blocks[0] || "Reverse pickup is not eligible."), { code: "REVERSE_INELIGIBLE" });
  }
  const order = input.order || {};
  const pickupLocation = clean(input.returnLocation || input.pickupLocation);
  const orderRef = clean(input.reverseOrderId || `RVP-${clean(order.orderNumber || order.order_number)}`);
  if (!orderRef || orderRef === "RVP-") {
    throw Object.assign(new Error("A unique reverse order reference is required."), { code: "REVERSE_ORDER_REQUIRED" });
  }
  return {
    pickup_location: { name: pickupLocation },
    shipments: [
      {
        name: clean(input.customerName || order.customerName || "Customer"),
        add: clean(input.pickupAddress),
        pin: clean(input.pickupPin || order.pin),
        city: clean(input.pickupCity || order.city),
        state: clean(input.pickupState || order.state),
        country: "India",
        phone: clean(input.pickupPhone || order.phone),
        order: orderRef,
        payment_mode: "Pickup",
        pickup_location: pickupLocation,
        return_name: clean(input.returnName || "Golden Creation"),
        return_add: clean(input.returnAddress || input.returnLocation),
        return_city: clean(input.returnCity),
        return_state: clean(input.returnState),
        return_pin: clean(input.returnPin),
        return_phone: clean(input.returnPhone),
        return_country: "India",
        products_desc: clean(input.productsDesc || "Customer return"),
        quantity: String((input.items || []).reduce((sum, item) => sum + Number(item.quantity || 0), 0) || 1),
      },
    ],
    pickupRequestRequired: false,
    reverseAwb: "",
    authorizesBooking: false,
  };
}

export function returnExpense({ forward = 0, rto = null, reverse = 0, rtoIncludesForward = false } = {}) {
  const reverseCost = Number(reverse) || 0;
  if (rto == null || !Number.isFinite(Number(rto))) return { estimated: null, chargesCustomer: false };
  const forwardCost = rtoIncludesForward ? 0 : Number(forward) || 0;
  return {
    forward: forwardCost,
    rto: Number(rto),
    reverse: reverseCost,
    estimated: Math.round((forwardCost + Number(rto) + reverseCost) * 100) / 100,
    chargesCustomer: false,
    doubleCounted: false,
  };
}
