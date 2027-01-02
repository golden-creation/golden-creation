/**
 * STEP47-A1 — Explicit Delhivery provider status classification.
 * Customer Delivered requires a verified explicit delivered status.
 * Substring matching, Undelivered / Not Delivered, and status type DL alone
 * never prove customer delivery. Unknown or conflicting statuses fail closed.
 * Importing this module does not call providers or open sockets.
 */

export const TERMINAL_TRACKING_RECONCILE_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const TERMINAL_TRACKING_RECONCILE_MAX_PER_CYCLE = 8;

const CUSTOMER_DELIVERED_RAW = new Set([
  "delivered",
  "shipment delivered",
  "delivered to consignee",
]);

const UNDELIVERED_RAW = new Set([
  "undelivered",
  "not delivered",
  "notdelivered",
  "delivery failed",
  "failed delivery",
]);

function clean(value) {
  return String(value ?? "").trim();
}

export function normalizeProviderStatusText(value) {
  return clean(value).toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

function hasPhrase(raw, phrases) {
  return phrases.some((phrase) => raw === phrase || raw.startsWith(`${phrase} `) || raw.endsWith(` ${phrase}`) || raw.includes(` ${phrase} `));
}

function isReturnLane(type, raw, context = {}) {
  const shipmentType = normalizeProviderStatusText(context.shipmentType || context.shipment_type);
  return type === "RT"
    || type === "RTO"
    || raw === "rto"
    || hasPhrase(raw, ["return to origin", "rto"])
    || raw.includes("delivered to origin")
    || raw === "dto"
    || shipmentType === "reverse"
    || shipmentType === "rto"
    || Boolean(clean(context.returnedDate));
}

function freezeClassification(fields) {
  return Object.freeze({
    classification: fields.classification,
    lifecycleEvent: fields.lifecycleEvent || "",
    customerDelivered: fields.customerDelivered === true,
    exception: fields.exception === true,
    reviewRequired: fields.reviewRequired === true,
    terminal: fields.terminal === true,
    reason: fields.reason || "",
  });
}

/**
 * Classifies one provider status type + raw status into an explicit outcome.
 */
export function classifyProviderTrackingStatus(statusType = "", rawStatus = "", context = {}) {
  const type = clean(statusType).toUpperCase();
  const raw = normalizeProviderStatusText(rawStatus);
  const returnLane = isReturnLane(type, raw, context);

  if (UNDELIVERED_RAW.has(raw) || hasPhrase(raw, ["undelivered", "not delivered"])) {
    return freezeClassification({
      classification: "ndr",
      lifecycleEvent: "failed_delivery",
      exception: true,
      reason: "undelivered_or_not_delivered",
    });
  }
  if (hasPhrase(raw, ["lost"]) || raw === "lt") {
    return freezeClassification({
      classification: "lost",
      lifecycleEvent: "lost",
      exception: true,
      reviewRequired: true,
      terminal: true,
      reason: "lost",
    });
  }
  if (hasPhrase(raw, ["damaged", "damage"])) {
    return freezeClassification({
      classification: "damaged",
      lifecycleEvent: "damaged",
      exception: true,
      reviewRequired: true,
      terminal: true,
      reason: "damaged",
    });
  }
  if (hasPhrase(raw, ["missing"])) {
    return freezeClassification({
      classification: "missing",
      lifecycleEvent: "missing",
      exception: true,
      reviewRequired: true,
      reason: "missing",
    });
  }
  if (raw === "cancelled" || raw === "canceled" || hasPhrase(raw, ["cancelled", "canceled"]) || type === "CN") {
    return freezeClassification({
      classification: "cancelled",
      lifecycleEvent: "cancelled",
      exception: true,
      reviewRequired: true,
      terminal: true,
      reason: "cancelled",
    });
  }
  if (returnLane) {
    const completed = CUSTOMER_DELIVERED_RAW.has(raw)
      || raw.includes("delivered to origin")
      || raw === "rto delivered"
      || raw.endsWith(" rto delivered")
      || hasPhrase(raw, ["returned"])
      || Boolean(clean(context.returnedDate));
    if (completed) {
      return freezeClassification({
        classification: "rto",
        lifecycleEvent: "rto_completed",
        exception: true,
        terminal: Boolean(clean(context.returnedDate)) || completed,
        reason: "rto_completed",
      });
    }
    if (hasPhrase(raw, ["in transit", "out for delivery", "out for"])) {
      return freezeClassification({
        classification: "rto",
        lifecycleEvent: "rto_in_transit",
        exception: true,
        reason: "rto_in_transit",
      });
    }
    return freezeClassification({
      classification: "rto",
      lifecycleEvent: "rto_initiated",
      exception: true,
      reason: "rto_initiated",
    });
  }
  if (hasPhrase(raw, ["ndr"]) || raw === "ndr") {
    return freezeClassification({
      classification: "ndr",
      lifecycleEvent: "failed_delivery",
      exception: true,
      reason: "ndr",
    });
  }

  const explicitDelivered = CUSTOMER_DELIVERED_RAW.has(raw);
  if (type === "DL" && explicitDelivered) {
    return freezeClassification({
      classification: "customer_delivered",
      lifecycleEvent: "delivered",
      customerDelivered: true,
      terminal: true,
      reason: "explicit_customer_delivered",
    });
  }
  if (explicitDelivered && type !== "DL") {
    return freezeClassification({
      classification: "conflict",
      lifecycleEvent: "review_required",
      reviewRequired: true,
      reason: "delivered_text_without_dl",
    });
  }
  if (type === "DL" && !explicitDelivered) {
    return freezeClassification({
      classification: "conflict",
      lifecycleEvent: "review_required",
      reviewRequired: true,
      terminal: true,
      reason: raw ? "dl_without_explicit_delivered" : "dl_alone",
    });
  }
  if (hasPhrase(raw, ["out for delivery"])) {
    return freezeClassification({
      classification: "out_for_delivery",
      lifecycleEvent: "out_for_delivery",
      reason: "out_for_delivery",
    });
  }
  if (raw === "manifested" || (type === "PP" && (raw === "pending" || raw === "manifested" || !raw))) {
    return freezeClassification({
      classification: "booked",
      lifecycleEvent: "shipment_booked",
      reason: "manifested",
    });
  }
  if (type === "PP" && (raw === "open" || raw === "scheduled" || raw === "yet to pickup" || raw === "pickup scheduled" || hasPhrase(raw, ["yet to pickup", "pickup scheduled"]))) {
    return freezeClassification({
      classification: "booked",
      lifecycleEvent: "shipment_booked",
      reason: "awaiting_pickup",
    });
  }
  if (hasPhrase(raw, ["picked up", "picked", "dispatched"]) || (type === "PP" && raw)) {
    return freezeClassification({
      classification: "picked_up",
      lifecycleEvent: "pickup_confirmed",
      reason: "picked_up",
    });
  }
  if (type === "UD" || hasPhrase(raw, ["in transit", "transit"])) {
    return freezeClassification({
      classification: "in_transit",
      lifecycleEvent: "in_transit",
      reason: "in_transit",
    });
  }
  if (!type || type === "UNKNOWN" || !raw) {
    return freezeClassification({
      classification: "unknown",
      lifecycleEvent: "review_required",
      reviewRequired: true,
      reason: "unknown_or_incomplete",
    });
  }
  return freezeClassification({
    classification: "unknown",
    lifecycleEvent: "review_required",
    reviewRequired: true,
    reason: "unrecognized_status",
  });
}

export function mapClassifiedStatusToLifecycleEvent(statusType = "", rawStatus = "", context = {}) {
  return classifyProviderTrackingStatus(statusType, rawStatus, context).lifecycleEvent;
}

export function isCustomerDeliveredStatus(statusType = "", rawStatus = "", context = {}) {
  return classifyProviderTrackingStatus(statusType, rawStatus, context).customerDelivered === true;
}

export function detectDeliveredTrackingConflict({
  orderStatus = "",
  previousStatusType = "",
  previousRawStatus = "",
  currentStatusType = "",
  currentRawStatus = "",
  context = {},
} = {}) {
  const previous = classifyProviderTrackingStatus(previousStatusType, previousRawStatus, context);
  const current = classifyProviderTrackingStatus(currentStatusType, currentRawStatus, context);
  const orderDelivered = clean(orderStatus).toLowerCase() === "delivered";
  const previouslyDelivered = previous.customerDelivered === true || orderDelivered;
  const conflicting = previouslyDelivered && (
    current.customerDelivered !== true
    && (current.exception === true || current.reviewRequired === true || current.classification !== "customer_delivered")
  );
  return Object.freeze({
    reconciliationRequired: conflicting === true || current.reviewRequired === true,
    previouslyDelivered,
    currentClassification: current.classification,
    previousClassification: previous.classification,
    reversesOrder: false,
    reversesPayment: false,
    reversesInventory: false,
    reason: conflicting
      ? "delivered_shipment_later_exception"
      : (current.reviewRequired ? current.reason : ""),
  });
}

export function isTerminalTrackingStatus(statusType = "", rawStatus = "", context = {}) {
  const classified = classifyProviderTrackingStatus(statusType, rawStatus, context);
  if (classified.customerDelivered || classified.terminal) return true;
  const type = clean(statusType).toUpperCase();
  return type === "DL" || ((type === "RT" || type === "RTO") && Boolean(clean(context.returnedDate)));
}
