/**
 * STEP 29-F76 — Customer shipment notification integration (gates closed).
 * Reuses B110 outbox enqueue/dispatch, MailerCloud and Nimbus adapters.
 * Importing this module does not send messages or open sockets.
 */

import {
  DELHIVERY_NOTIFICATION_DISPATCH_ENABLED,
  ISOLATED_FAKE_LIFECYCLE,
  enqueueShipmentNotification,
  notificationKey,
  notificationPreview,
  trackingUrl,
} from "./delhivery-lifecycle.js";

/** Local copy of provider→lifecycle mapping to avoid circular imports with the scheduler. */
function mapProviderStatusToLifecycleEvent(statusType = "", rawStatus = "") {
  const type = String(statusType || "").trim().toUpperCase();
  const raw = String(rawStatus || "").trim().toLowerCase();
  if (type === "DL" || raw.includes("delivered")) return "delivered";
  if (type === "RT" || type === "RTO" || raw.includes("rto") || raw.includes("return to origin")) return "rto_initiated";
  if (raw.includes("ndr") || raw.includes("failed delivery") || raw.includes("undelivered")) return "failed_delivery";
  if (raw.includes("cancel")) return "";
  if (raw.includes("out for delivery") || raw.includes("out_for_delivery")) return "out_for_delivery";
  if (raw.includes("manifest") || (type === "PP" && raw.includes("pending"))) return "shipment_booked";
  if (raw.includes("picked") || raw.includes("dispatched") || type === "PP") return "pickup_confirmed";
  if (type === "UD" || raw.includes("transit") || raw.includes("in transit")) return "in_transit";
  return "";
}

/** Source gates — all remain false in this package. */
export const DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED = false;
export const DELHIVERY_NOTIFICATION_WORKER_ENABLED = false;
export const DELHIVERY_NOTIFICATION_EMAIL_ENABLED = false;
export const DELHIVERY_NOTIFICATION_SMS_ENABLED = false;
export const DELHIVERY_NOTIFICATION_WHATSAPP_ENABLED = false;

/** Runtime emergency kill-switch (closes enqueue + worker + channel execution). */
export const DELHIVERY_NOTIFICATION_GATE_CLOSED_ENV = "DELHIVERY_NOTIFICATION_GATE_CLOSED";

/** Optional watermark: events before this ISO timestamp are treated as historical. */
export const DELHIVERY_NOTIFICATION_ACTIVATION_AT_ENV = "DELHIVERY_NOTIFICATION_ACTIVATION_AT";

export const SHIPMENT_NOTIFICATION_CHANNELS = Object.freeze(["email", "sms", "whatsapp"]);

/** Lifecycle / booking event → outbox event_type + default channels. */
export const SHIPMENT_NOTIFICATION_EVENT_MATRIX = Object.freeze({
  shipment_booked: Object.freeze({
    outboxEvent: "shipment_booked",
    channels: Object.freeze(["email", "sms"]),
    label: "Shipment booked",
  }),
  pickup_confirmed: Object.freeze({
    outboxEvent: "dispatched",
    channels: Object.freeze(["email", "sms"]),
    label: "Picked Up",
  }),
  in_transit: Object.freeze({
    outboxEvent: "tracking",
    channels: Object.freeze(["email", "sms"]),
    label: "In Transit",
  }),
  out_for_delivery: Object.freeze({
    outboxEvent: "out_for_delivery",
    channels: Object.freeze(["email", "sms"]),
    label: "Out for Delivery",
  }),
  delivered: Object.freeze({
    outboxEvent: "delivered",
    channels: Object.freeze(["email", "sms"]),
    label: "Delivered",
  }),
  failed_delivery: Object.freeze({
    outboxEvent: "failed_delivery",
    channels: Object.freeze(["email", "sms"]),
    label: "Failed Delivery / NDR",
  }),
  rto_initiated: Object.freeze({
    outboxEvent: "return_request",
    channels: Object.freeze(["email", "sms"]),
    label: "RTO",
  }),
});

function clean(value) {
  return String(value ?? "").trim();
}

function cleanEnv(value) {
  return clean(value).toLowerCase();
}

function flagTrue(value) {
  return ["1", "true", "yes", "on"].includes(cleanEnv(value));
}

export function isNotificationGateClosed(env = process.env) {
  return flagTrue(env?.[DELHIVERY_NOTIFICATION_GATE_CLOSED_ENV]);
}

export function isNotificationEnqueueEnabled(env = process.env) {
  if (isNotificationGateClosed(env)) return false;
  return DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED === true;
}

export function isNotificationWorkerEnabled(env = process.env) {
  if (isNotificationGateClosed(env)) return false;
  if (DELHIVERY_NOTIFICATION_WORKER_ENABLED !== true) return false;
  // Legacy master gate must also be open before any worker send.
  return DELHIVERY_NOTIFICATION_DISPATCH_ENABLED === true;
}

export function isNotificationEmailEnabled(env = process.env) {
  if (isNotificationGateClosed(env)) return false;
  return DELHIVERY_NOTIFICATION_EMAIL_ENABLED === true;
}

export function isNotificationSmsEnabled(env = process.env) {
  if (isNotificationGateClosed(env)) return false;
  return DELHIVERY_NOTIFICATION_SMS_ENABLED === true;
}

export function isNotificationWhatsappEnabled(env = process.env) {
  if (isNotificationGateClosed(env)) return false;
  return DELHIVERY_NOTIFICATION_WHATSAPP_ENABLED === true;
}

export function describeNotificationGateClosure() {
  return Object.freeze({
    immediate: `Set ${DELHIVERY_NOTIFICATION_GATE_CLOSED_ENV}=true on the production host/process and restart Node workers. No code redeploy required.`,
    durable: "Keep DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED / WORKER / EMAIL / SMS / WHATSAPP and DELHIVERY_NOTIFICATION_DISPATCH_ENABLED = false in source, commit, push, redeploy.",
    reopenRequiresOwnerApproval: true,
  });
}

export function readSupportContact(env = process.env) {
  return Object.freeze({
    brand: clean(env.MAIL_FROM_NAME) || "Golden Creation",
    email: clean(env.MAIL_FROM_EMAIL) || clean(env.SUPPORT_EMAIL) || "info@goldencreation.in",
    phone: clean(env.SUPPORT_PHONE) || "",
    site: "https://goldencreation.in",
  });
}

export function describeNotificationSourceGates() {
  return Object.freeze({
    enqueueEnabled: DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED === true,
    workerEnabled: DELHIVERY_NOTIFICATION_WORKER_ENABLED === true,
    emailEnabled: DELHIVERY_NOTIFICATION_EMAIL_ENABLED === true,
    smsEnabled: DELHIVERY_NOTIFICATION_SMS_ENABLED === true,
    whatsappEnabled: DELHIVERY_NOTIFICATION_WHATSAPP_ENABLED === true,
    legacyDispatchEnabled: DELHIVERY_NOTIFICATION_DISPATCH_ENABLED === true,
  });
}

export function describeNotificationEffectiveGates(env = process.env) {
  return Object.freeze({
    ...describeNotificationSourceGates(),
    gateClosed: isNotificationGateClosed(env),
    enqueueEffective: isNotificationEnqueueEnabled(env),
    workerEffective: isNotificationWorkerEnabled(env),
    emailEffective: isNotificationEmailEnabled(env),
    smsEffective: isNotificationSmsEnabled(env),
    whatsappEffective: isNotificationWhatsappEnabled(env),
  });
}

/**
 * Classifies MailerCloud / SMTP failures.
 * Quota exhaustion must not be retried.
 */
export function classifyMailerCloudError(error = {}) {
  const code = clean(error?.code || error?.responseCode || "");
  const message = clean(error?.message || error?.response || "");
  const combined = `${code} ${message}`.toLowerCase();
  if (
    combined.includes("451")
    || combined.includes("4.3.0")
    || combined.includes("maximum sending limit")
    || combined.includes("quota")
    || combined.includes("daily limit")
    || combined.includes("plan maximum")
  ) {
    return {
      kind: "quota_exhausted",
      retryable: false,
      errorCode: "MAILERCLOUD_QUOTA_EXCEEDED",
      accountActionRequired: "Raise or restore the MailerCloud sending plan limit before re-enabling email shipment notifications.",
    };
  }
  if (
    combined.includes("535")
    || combined.includes("534")
    || combined.includes("auth")
    || combined.includes("invalid login")
    || combined.includes("credentials")
  ) {
    return {
      kind: "auth_invalid",
      retryable: false,
      errorCode: "MAILERCLOUD_AUTH_INVALID",
      accountActionRequired: "Verify MailerCloud SMTP username/password and sender domain authorization.",
    };
  }
  if (
    combined.includes("etimedout")
    || combined.includes("econnreset")
    || combined.includes("econnrefused")
    || combined.includes("socket")
    || combined.includes("network")
    || combined.includes("421")
    || combined.includes("450")
    || combined.includes("timeout")
  ) {
    return {
      kind: "network_temporary",
      retryable: true,
      errorCode: "MAILERCLOUD_NETWORK_TEMPORARY",
      accountActionRequired: "",
    };
  }
  return {
    kind: "provider_failed",
    retryable: true,
    errorCode: clean(error?.code) || "MAILERCLOUD_SEND_FAILED",
    accountActionRequired: "",
  };
}

export function classifyNimbusError(error = {}) {
  const message = clean(error?.message || "");
  const combined = message.toLowerCase();
  if (combined.includes("timed out") || combined.includes("timeout")) {
    return { kind: "timeout", retryable: true, errorCode: "NIMBUS_TIMEOUT" };
  }
  if (combined.includes("429") || combined.includes("rate") || combined.includes("throttl")) {
    return { kind: "rate_limited", retryable: true, errorCode: "NIMBUS_RATE_LIMITED" };
  }
  if (combined.includes("disabled") || combined.includes("incomplete")) {
    return { kind: "config", retryable: false, errorCode: "NIMBUS_CONFIG_INVALID" };
  }
  if (combined.includes("403") || combined.includes("401") || combined.includes("unauthori")) {
    return { kind: "auth_invalid", retryable: false, errorCode: "NIMBUS_AUTH_INVALID" };
  }
  return { kind: "provider_failed", retryable: true, errorCode: clean(error?.code) || "NIMBUS_SEND_FAILED" };
}

export function isRealBookedAwb(awb = "") {
  const value = clean(awb);
  if (!value || value.toUpperCase().startsWith("MOCK-")) return false;
  return /^[A-Za-z0-9]{6,30}$/.test(value);
}

export function resolveShipmentNotificationLifecycleEvent(input = {}) {
  if (input.lifecycleEvent && SHIPMENT_NOTIFICATION_EVENT_MATRIX[input.lifecycleEvent]) {
    return input.lifecycleEvent;
  }
  if (input.bookingSucceeded === true) return "shipment_booked";
  return mapProviderStatusToLifecycleEvent(input.statusType || "", input.rawStatus || "");
}

/**
 * Builds customer-facing message content from authoritative order/shipment fields.
 * Never includes credentials, provider errors, or internal IDs.
 */
export function buildShipmentNotificationContent(input = {}, env = process.env) {
  const support = readSupportContact(env);
  const awb = clean(input.awb || input.awbNumber);
  const orderNumber = clean(input.orderNumber);
  const customerName = clean(input.customerName) || "Customer";
  const statusLabel = clean(input.statusLabel) || clean(input.event) || "update";
  const codDue = input.codDue == null || input.codDue === "" ? null : Number(input.codDue);
  let link = "";
  try {
    if (isRealBookedAwb(awb)) link = trackingUrl(awb);
  } catch {
    link = "";
  }
  const codLine = Number.isFinite(codDue) && codDue > 0
    ? `COD payable: Rs. ${codDue.toFixed(2)}.`
    : "";
  const supportLine = support.phone
    ? `Support: ${support.email} / ${support.phone}`
    : `Support: ${support.email}`;
  const text = [
    `Dear ${customerName},`,
    `Your ${support.brand} order ${orderNumber || "—"} is ${statusLabel}.`,
    awb ? `AWB: ${awb}.` : "",
    link ? `Track: ${link}` : "",
    codLine,
    supportLine,
    `Team ${support.brand}`,
  ].filter(Boolean).join(" ");

  const html = `
    <p>Dear ${escapeHtml(customerName)},</p>
    <p>Your <strong>${escapeHtml(support.brand)}</strong> order <strong>${escapeHtml(orderNumber || "—")}</strong> is <strong>${escapeHtml(statusLabel)}</strong>.</p>
    ${awb ? `<p>AWB: <strong>${escapeHtml(awb)}</strong></p>` : ""}
    ${link ? `<p><a href="${escapeHtml(link)}">Track shipment</a></p>` : ""}
    ${codLine ? `<p>${escapeHtml(codLine)}</p>` : ""}
    <p>${escapeHtml(supportLine)}</p>
    <p>Team ${escapeHtml(support.brand)}</p>
  `;

  return Object.freeze({
    brand: support.brand,
    customerName,
    orderNumber,
    awb,
    statusLabel,
    trackingUrl: link,
    codDue: Number.isFinite(codDue) ? codDue : null,
    support,
    subject: `${support.brand} order ${orderNumber || ""} — ${statusLabel}`.trim(),
    text,
    html,
  });
}

function escapeHtml(value) {
  return clean(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isHistoricalEvent(input = {}, env = process.env) {
  if (input.historical === true) return true;
  if (input.suppressHistorical === false) return false;
  const watermark = clean(env?.[DELHIVERY_NOTIFICATION_ACTIVATION_AT_ENV] || input.activationAt);
  if (!watermark) {
    // Without an explicit activation watermark, refuse automatic historical backfill.
    return input.allowHistorical !== true && input.verifiedLive !== true;
  }
  const eventMs = Date.parse(input.eventOccurredAt || input.scannedAt || "");
  const activationMs = Date.parse(watermark);
  if (!Number.isFinite(eventMs) || !Number.isFinite(activationMs)) {
    return input.allowHistorical !== true && input.verifiedLive !== true;
  }
  return eventMs < activationMs;
}

/**
 * Enqueues channel rows for a verified shipment/tracking event.
 * All execution stays gated off in this package; returns structured refusals.
 */
export async function enqueueVerifiedShipmentNotifications(input = {}, deps = {}) {
  const env = deps.env || process.env;
  const isolated = deps.isolatedFakeLifecycle === ISOLATED_FAKE_LIFECYCLE;
  const enqueueAuthorized = isolated
    ? deps.enqueueEnabledOverride === true
    : isNotificationEnqueueEnabled(env);

  if (!enqueueAuthorized) {
    return {
      ok: false,
      queued: false,
      sent: false,
      code: "NOTIFICATION_ENQUEUE_DISABLED",
      channels: [],
      reversesBooking: false,
      changesOrder: false,
      changesPayment: false,
    };
  }

  const awb = clean(input.awb || input.awbNumber);
  if (!isRealBookedAwb(awb)) {
    return {
      ok: false,
      queued: false,
      sent: false,
      code: "NOTIFICATION_REQUIRES_REAL_AWB",
      channels: [],
      reversesBooking: false,
    };
  }
  if (input.mock === true || input.synthetic === true || input.preview === true) {
    return { ok: false, queued: false, sent: false, code: "NOTIFICATION_MOCK_FORBIDDEN", channels: [] };
  }
  if (input.bookingFailed === true || input.ambiguous === true || input.stale === true) {
    return { ok: false, queued: false, sent: false, code: "NOTIFICATION_EVENT_UNVERIFIED", channels: [] };
  }
  if (isHistoricalEvent(input, env)) {
    return {
      ok: true,
      queued: false,
      sent: false,
      suppressed: true,
      code: "NOTIFICATION_HISTORICAL_SUPPRESSED",
      channels: [],
    };
  }

  const lifecycleEvent = resolveShipmentNotificationLifecycleEvent(input);
  const matrix = SHIPMENT_NOTIFICATION_EVENT_MATRIX[lifecycleEvent];
  if (!matrix) {
    return { ok: false, queued: false, sent: false, code: "NOTIFICATION_EVENT_UNSUPPORTED", channels: [] };
  }

  const orderId = Number(input.orderId);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    return { ok: false, queued: false, sent: false, code: "ORDER_ID_REQUIRED", channels: [] };
  }

  const channels = Array.isArray(input.channels) && input.channels.length
    ? input.channels.map((item) => clean(item).toLowerCase())
    : [...matrix.channels];

  const results = [];
  for (const channel of channels) {
    if (channel === "whatsapp") {
      results.push({
        channel,
        ok: false,
        queued: false,
        code: isNotificationWhatsappEnabled(env)
          ? "NOTIFICATION_WHATSAPP_PROVIDER_UNVERIFIED"
          : "NOTIFICATION_WHATSAPP_DISABLED",
      });
      continue;
    }
    if (channel === "email" && !isNotificationEmailEnabled(env) && !(isolated && deps.enqueueEnabledOverride === true)) {
      // Channel execution gates stay off; enqueue may still record rows when enqueue gate is on.
      // In this package enqueue gate is also off; isolated tests may override enqueue only.
    }
    if (channel !== "email" && channel !== "sms") {
      results.push({ channel, ok: false, queued: false, code: "NOTIFICATION_CHANNEL_INVALID" });
      continue;
    }

    const queued = await enqueueShipmentNotification({
      orderId,
      shipmentId: input.shipmentId,
      event: matrix.outboxEvent,
      channel,
      orderNumber: input.orderNumber,
      customerName: input.customerName,
      awb,
    }, {
      query: deps.query,
      isolatedFakeLifecycle: deps.isolatedFakeLifecycle,
    });
    results.push({ channel, ...queued });
  }

  const anyQueued = results.some((row) => row.queued === true && row.duplicate !== true);
  const anyDuplicate = results.some((row) => row.duplicate === true);
  return {
    ok: true,
    queued: anyQueued || anyDuplicate,
    sent: false,
    duplicate: anyDuplicate && !anyQueued,
    code: anyQueued ? "" : (anyDuplicate ? "NOTIFICATION_ALREADY_QUEUED" : (results[0]?.code || "")),
    event: matrix.outboxEvent,
    lifecycleEvent,
    channels: Object.freeze(results),
    content: buildShipmentNotificationContent({
      ...input,
      awb,
      statusLabel: matrix.label,
      event: matrix.outboxEvent,
    }, env),
    reversesBooking: false,
    changesOrder: false,
    changesPayment: false,
  };
}

/**
 * After a verified tracking persist, optionally enqueue notifications (gated off).
 * Never throws into the tracking cycle; failures are isolated.
 */
export async function maybeEnqueueAfterVerifiedTracking(input = {}, deps = {}) {
  try {
    const lifecycleEvent = resolveShipmentNotificationLifecycleEvent({
      lifecycleEvent: input.lifecycleEvent,
      statusType: input.statusType || input.current?.statusType,
      rawStatus: input.rawStatus || input.current?.rawStatus,
    });
    if (!lifecycleEvent || !SHIPMENT_NOTIFICATION_EVENT_MATRIX[lifecycleEvent]) {
      return { queued: false, code: "NOTIFICATION_EVENT_SKIPPED" };
    }
    // Repeated identical In Transit scans share the same event_reference → duplicate protected.
    return enqueueVerifiedShipmentNotifications({
      ...input,
      lifecycleEvent,
      verifiedLive: input.verifiedLive !== false,
      eventOccurredAt: input.scannedAt || input.current?.scannedAt || input.eventOccurredAt,
    }, deps);
  } catch (error) {
    return {
      ok: false,
      queued: false,
      sent: false,
      code: clean(error?.code) || "NOTIFICATION_ENQUEUE_ISOLATED_FAILURE",
      reversesBooking: false,
      changesOrder: false,
    };
  }
}

export {
  notificationKey,
  notificationPreview,
  trackingUrl,
};
