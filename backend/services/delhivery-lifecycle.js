const RANK = { Processing: 1, Dispatched: 2, "In Transit": 3, Delivered: 4, Cancelled: 5 };

const EVENT_STATUS = {
  shipment_booked: null,
  pickup_requested: null,
  pickup_confirmed: "Dispatched",
  in_transit: "In Transit",
  out_for_delivery: "In Transit",
  delivered: "Delivered",
  failed_delivery: null,
  rto_initiated: null,
  rto_in_transit: null,
  rto_completed: null,
  reverse_pickup: null,
};

const APPROVED_TRACKING_HOSTS = new Set(["track.delhivery.com", "www.delhivery.com"]);

export function lifecyclePreview(input = {}) {
  const event = String(input.event || "");
  const order = input.order || {};
  const current = String(order.orderStatus || "Processing");
  const porter = String(order.deliveryMethod || "").toLowerCase() === "porter";
  const cancelled = current === "Cancelled";
  const known = Object.prototype.hasOwnProperty.call(EVENT_STATUS, event);
  const parcels = Array.isArray(input.parcels) ? input.parcels : [];
  const deliveredCount = parcels.filter((parcel) => parcel.status === "delivered").length;
  const allDelivered = parcels.length > 0 && deliveredCount === parcels.length;
  const stale = Number(input.eventSequence || 0) < Number(input.appliedSequence || 0);
  let proposed = known ? EVENT_STATUS[event] : null;
  const warnings = [];
  if (!known) warnings.push("unknown_status");
  if (porter) warnings.push("porter");
  if (cancelled) warnings.push("cancelled");
  if (stale) warnings.push("stale_event");
  if (event === "delivered" && parcels.length > 1 && !allDelivered) {
    proposed = null;
    warnings.push("partial_delivery");
  }
  if (proposed && RANK[current] > RANK[proposed]) {
    proposed = null;
    warnings.push("would_reverse_progress");
  }
  if (porter || cancelled || stale || !known) proposed = null;
  const stockDeduction = false;
  return {
    currentStatus: current,
    providerEvent: event,
    proposedStatus: proposed,
    applied: false,
    syncEnabled: false,
    parcelsDelivered: deliveredCount,
    parcelsRequired: parcels.length,
    stockDeducted: stockDeduction,
    stockRestored: false,
    paymentChanged: false,
    codDue: order.codDue ?? null,
    advancePreserved: true,
    refunded: false,
    commissionChanged: false,
    orderNumberChanged: false,
    warnings,
  };
}

export function trackingUrl(awb) {
  const value = String(awb || "").trim();
  if (!/^[A-Za-z0-9]{6,30}$/.test(value)) {
    throw Object.assign(new Error("The tracking reference is not valid."), { code: "TRACKING_URL" });
  }
  const url = new URL(`https://track.delhivery.com/track/package/${value}`);
  if (!APPROVED_TRACKING_HOSTS.has(url.hostname)) {
    throw Object.assign(new Error("The tracking link is not approved."), { code: "TRACKING_URL" });
  }
  return url.toString();
}

export function notificationPreview(input = {}) {
  const allowed = ["order_confirmation", "dispatched", "tracking", "out_for_delivery", "delivered", "failed_delivery", "cancellation", "return_request", "return_received", "refund_completed"];
  if (!allowed.includes(input.event)) throw Object.assign(new Error("This notification event is not approved."), { code: "NOTIFICATION" });
  const link = input.awb ? trackingUrl(input.awb) : "";
  return {
    event: input.event,
    channel: input.channel || "preview",
    orderNumber: String(input.orderNumber || ""),
    customerName: String(input.customerName || ""),
    trackingUrl: link,
    marketing: false,
    sent: false,
    emailSent: false,
    smsSent: false,
    whatsappSent: false,
    workerEnabled: false,
  };
}

export function notificationKey(input = {}) {
  return [input.orderId, input.shipmentId || "", input.event, input.channel].join("|");
}
