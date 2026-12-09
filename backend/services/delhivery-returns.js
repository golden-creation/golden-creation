import { delhiveryRequest } from "./delhivery-client.js";

export const NDR_UPDATE_PATH = "/api/p/update";
export const NDR_ACTIONS = new Set(["DEFER_DLV", "EDIT_DETAILS", "RE-ATTEMPT"]);
const REATTEMPT_CODES = new Set(["EOD-74", "EOD-15", "EOD-104", "EOD-43", "EOD-86", "EOD-11", "EOD-16", "EOD-69", "EOD-6", "ST-108"]);
const DEFER_CODES = new Set(["EOD-74", "EOD-15", "EOD-11", "EOD-3", "EOD-16", "EOD-6", "ST-108"]);

function clean(value) {
  return String(value ?? "").trim();
}

export function buildNdrAction(input = {}) {
  const action = clean(input.action);
  if (!NDR_ACTIONS.has(action)) throw Object.assign(new Error("That NDR action is not documented."), { code: "NDR_ACTION_UNSUPPORTED" });
  const waybill = clean(input.awb);
  if (!waybill) throw Object.assign(new Error("A confirmed AWB is required."), { code: "AWB_MISSING" });
  if (input.pendingOpenAction) throw Object.assign(new Error("An unresolved NDR action must be reconciled first."), { code: "NDR_DUPLICATE" });
  const code = clean(input.statusCode);
  const payload = { waybill, act: action };
  if (action === "DEFER_DLV") {
    if (!DEFER_CODES.has(code)) throw Object.assign(new Error("This failure code does not allow a deferred date."), { code: "NDR_CODE_UNSUPPORTED" });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clean(input.deferredDate))) throw Object.assign(new Error("Deferred date must be YYYY-MM-DD."), { code: "NDR_DATE_INVALID" });
    payload.deferred_date = clean(input.deferredDate);
  } else if (action === "RE-ATTEMPT") {
    if (!REATTEMPT_CODES.has(code)) throw Object.assign(new Error("This failure code does not allow a reattempt."), { code: "NDR_CODE_UNSUPPORTED" });
  }
  return payload;
}

export function classifyNdrResponse(body) {
  const upl = clean(body?.request_id || body?.upl_id);
  if (upl) return { outcome: "acknowledged", providerReference: upl };
  return { outcome: "reconciliation_required", providerReference: "", errorCode: "NDR_RESPONSE_AMBIGUOUS" };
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
    return { ...classifyNdrResponse(response.body), requests: calls, payload, notifiesCustomer: false, changesOrder: false };
  } catch (error) {
    const code = error?.code || "DELHIVERY_REQUEST_FAILED";
    if (["DELHIVERY_DISABLED", "DELHIVERY_TOKEN_MISSING", "DELHIVERY_LIVE_BLOCKED"].includes(code)) {
      return { outcome: "not_sent", requests: calls, payload, errorCode: code, notifiesCustomer: false, changesOrder: false };
    }
    return { outcome: "reconciliation_required", requests: calls, payload, errorCode: code, notifiesCustomer: false, changesOrder: false };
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
