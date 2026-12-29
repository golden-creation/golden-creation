/**
 * B109/B110 / STEP 29-F72 lifecycle helpers.
 * Tracking persist, scheduler, and order-status sync are opened together for
 * automatic Delhivery tracking. Notification dispatch stays off.
 * Importing this module does not call providers.
 */

/**
 * Persist verified provider tracking events. STEP 29-F72 activation.
 * Immediate close: DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED=true + worker restart.
 */
export const DELHIVERY_TRACKING_PERSIST_ENABLED = true;

/**
 * Apply provider-mapped statuses onto orders.order_status using existing lifecycle values.
 * STEP 29-F72 activation. Does not invent NDR/RTO order statuses.
 */
export const DELHIVERY_ORDER_STATUS_SYNC_ENABLED = true;

/**
 * Feature-gated tracking scheduler. STEP 29-F72 activation.
 * Still requires runtime DELHIVERY_TRACKING_ENABLED=true to arm.
 */
export const DELHIVERY_TRACKING_SCHEDULER_ENABLED = true;

/** Env kill-switch. When set, persist + scheduler + order sync close without redeploy. */
export const DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED_ENV = "DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED";

/** Configurable poll interval (ms). Default 30 minutes. */
export const DELHIVERY_TRACKING_INTERVAL_MS_ENV = "DELHIVERY_TRACKING_INTERVAL_MS";
export const DELHIVERY_TRACKING_DEFAULT_INTERVAL_MS = 30 * 60 * 1000;

/** Send Nimbus/MailerCloud shipment messages. Remains false until approved. */
export const DELHIVERY_NOTIFICATION_DISPATCH_ENABLED = false;

/** Explicit fake-only marker for lifecycle/notification execution tests. */
export const ISOLATED_FAKE_LIFECYCLE = Symbol("isolated-fake-delhivery-lifecycle");

function cleanEnv(value) {
  return String(value ?? "").trim().toLowerCase();
}

export function isTrackingAutomationGateClosed(env = process.env) {
  const closed = cleanEnv(env?.[DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED_ENV]);
  return closed === "1" || closed === "true" || closed === "yes" || closed === "on";
}

export function isTrackingPersistEnabled(env = process.env) {
  if (isTrackingAutomationGateClosed(env)) return false;
  return DELHIVERY_TRACKING_PERSIST_ENABLED === true;
}

export function isOrderStatusSyncEnabled(env = process.env) {
  if (isTrackingAutomationGateClosed(env)) return false;
  return DELHIVERY_ORDER_STATUS_SYNC_ENABLED === true;
}

/** Effective scheduler arming: source gate + runtime DELHIVERY_TRACKING_ENABLED + kill-switch clear. */
export function isTrackingSchedulerEnabled(env = process.env) {
  if (isTrackingAutomationGateClosed(env)) return false;
  if (DELHIVERY_TRACKING_SCHEDULER_ENABLED !== true) return false;
  return ["1", "true", "yes", "on"].includes(cleanEnv(env?.DELHIVERY_TRACKING_ENABLED));
}

export function readTrackingIntervalMs(env = process.env) {
  const parsed = Number(env?.[DELHIVERY_TRACKING_INTERVAL_MS_ENV]);
  if (Number.isFinite(parsed) && parsed >= 30_000) return Math.floor(parsed);
  return DELHIVERY_TRACKING_DEFAULT_INTERVAL_MS;
}

export function describeTrackingAutomationGateClosure() {
  return Object.freeze({
    immediate: `Set ${DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED_ENV}=true (or DELHIVERY_TRACKING_ENABLED=false) on the production host/process and restart Node workers. No code redeploy required.`,
    durable: "Set DELHIVERY_TRACKING_PERSIST_ENABLED / DELHIVERY_TRACKING_SCHEDULER_ENABLED / DELHIVERY_ORDER_STATUS_SYNC_ENABLED = false in backend/services/delhivery-lifecycle.js, commit, push, and redeploy.",
    action: `Immediate: set ${DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED_ENV}=true and restart workers. Durable: close the three source gates, commit, push, redeploy.`,
    reopenRequiresOwnerApproval: true,
    defaultIntervalMs: DELHIVERY_TRACKING_DEFAULT_INTERVAL_MS,
  });
}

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
  lost: null,
  damaged: null,
  missing: null,
  cancelled: null,
  review_required: null,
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
  if (proposed && RANK[current] === RANK[proposed]) {
    proposed = null;
    warnings.push("already_at_status");
  }
  if (porter || cancelled || stale || !known) proposed = null;
  const stockDeduction = false;
  return {
    currentStatus: current,
    providerEvent: event,
    proposedStatus: proposed,
    applied: false,
    syncEnabled: isOrderStatusSyncEnabled(),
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

/**
 * Applies a lifecycle preview only when order-status sync is explicitly enabled
 * (module gate or isolated fake override). Default configuration never mutates orders.
 */
export async function applyLifecycleStatusChange(preview = {}, deps = {}) {
  const syncAuthorized = deps.isolatedFakeLifecycle === ISOLATED_FAKE_LIFECYCLE
    ? deps.syncEnabledOverride === true
    : isOrderStatusSyncEnabled(deps.env || process.env);
  if (!syncAuthorized) {
    return {
      ok: false,
      applied: false,
      code: "ORDER_STATUS_SYNC_DISABLED",
      changesOrder: false,
      proposedStatus: preview?.proposedStatus || null,
    };
  }
  if (!preview?.proposedStatus) {
    return {
      ok: false,
      applied: false,
      code: "ORDER_STATUS_SYNC_NOT_AUTHORIZED",
      changesOrder: false,
      proposedStatus: null,
    };
  }
  if (typeof deps.updateOrderStatus !== "function") {
    return {
      ok: false,
      applied: false,
      code: "ORDER_STATUS_UPDATER_REQUIRED",
      changesOrder: false,
      proposedStatus: preview.proposedStatus,
    };
  }
  const result = await deps.updateOrderStatus(preview.proposedStatus);
  if (result?.ok === false) {
    return {
      ok: false,
      applied: false,
      code: result.code || "ORDER_STATUS_UPDATE_FAILED",
      changesOrder: false,
      proposedStatus: preview.proposedStatus,
    };
  }
  return {
    ok: true,
    applied: true,
    code: "",
    changesOrder: true,
    proposedStatus: preview.proposedStatus,
    previousStatus: preview.currentStatus || null,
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
  const allowed = [
    "order_confirmation",
    "shipment_booked",
    "dispatched",
    "tracking",
    "out_for_delivery",
    "delivered",
    "failed_delivery",
    "cancellation",
    "return_request",
    "return_received",
    "refund_completed",
  ];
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
    dispatchEnabled: DELHIVERY_NOTIFICATION_DISPATCH_ENABLED === true,
  };
}

export function notificationKey(input = {}) {
  return [input.orderId, input.shipmentId || "", input.event, input.channel].join("|");
}

/**
 * Enqueues a shipment notification into the outbox without sending email/SMS.
 * Duplicate event_reference inserts are treated as success (idempotent).
 */
export async function enqueueShipmentNotification(input = {}, deps = {}) {
  const preview = notificationPreview(input);
  const orderId = Number(input.orderId);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    return { ok: false, code: "ORDER_ID_REQUIRED", queued: false, sent: false };
  }
  const eventReference = notificationKey({
    orderId,
    shipmentId: input.shipmentId || "",
    event: preview.event,
    channel: preview.channel === "preview" ? (input.channel || "email") : preview.channel,
  });
  const channel = String(input.channel || "email").toLowerCase();
  if (channel !== "email" && channel !== "sms") {
    return { ok: false, code: "NOTIFICATION_CHANNEL_INVALID", queued: false, sent: false, eventReference };
  }
  if (typeof deps.query !== "function") {
    return {
      ok: true,
      queued: false,
      sent: false,
      code: "NOTIFICATION_OUTBOX_DRY_RUN",
      eventReference,
      preview,
      dispatchEnabled: DELHIVERY_NOTIFICATION_DISPATCH_ENABLED === true,
    };
  }
  try {
    await deps.query(
      `INSERT INTO delhivery_notification_outbox
        (event_reference, order_id, shipment_id, event_type, channel, template_reference, delivery_status, attempt_count)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', 0)`,
      [
        eventReference,
        orderId,
        input.shipmentId ? Number(input.shipmentId) : null,
        preview.event,
        channel,
        `shipment_${preview.event}`,
      ]
    );
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY" || /duplicate/i.test(String(error?.message || ""))) {
      return {
        ok: true,
        queued: true,
        duplicate: true,
        sent: false,
        code: "NOTIFICATION_ALREADY_QUEUED",
        eventReference,
        preview,
        dispatchEnabled: false,
      };
    }
    throw error;
  }
  return {
    ok: true,
    queued: true,
    duplicate: false,
    sent: false,
    code: "",
    eventReference,
    preview,
    dispatchEnabled: DELHIVERY_NOTIFICATION_DISPATCH_ENABLED === true,
  };
}

const MAX_NOTIFICATION_ATTEMPTS = 3;

function notificationDispatchAuthorized(deps = {}) {
  if (deps.isolatedFakeLifecycle === ISOLATED_FAKE_LIFECYCLE) return deps.dispatchEnabledOverride === true;
  return DELHIVERY_NOTIFICATION_DISPATCH_ENABLED === true;
}

/**
 * Guarded outbox dispatcher using existing Nimbus/MailerCloud adapters (injected).
 * Notification failure never reverses booking or order updates.
 */
export async function dispatchPendingShipmentNotifications(deps = {}) {
  if (!notificationDispatchAuthorized(deps)) {
    return {
      ran: false,
      sent: 0,
      failed: 0,
      reason: "disabled",
      changesOrder: false,
      reversesBooking: false,
    };
  }
  if (typeof deps.loadPending !== "function" || typeof deps.markDelivery !== "function") {
    return {
      ran: false,
      sent: 0,
      failed: 0,
      reason: "outbox_adapters_required",
      changesOrder: false,
      reversesBooking: false,
    };
  }
  const pending = await deps.loadPending({ limit: Number(deps.limit) || 20 });
  let sent = 0;
  let failed = 0;
  for (const row of Array.isArray(pending) ? pending : []) {
    const attempts = Number(row.attempt_count || row.attemptCount || 0);
    if (attempts >= MAX_NOTIFICATION_ATTEMPTS) {
      await deps.markDelivery({
        id: row.id,
        deliveryStatus: "failed",
        attemptCount: attempts,
        errorCode: "NOTIFICATION_RETRY_EXHAUSTED",
      });
      failed += 1;
      continue;
    }
    try {
      // Stamp in-flight before provider I/O so a crash after acceptance cannot auto-resend.
      if (typeof deps.beginDispatch === "function") {
        const started = await deps.beginDispatch(row);
        if (started && started.ok === false) {
          throw Object.assign(new Error(started.code || "NOTIFICATION_DISPATCH_START_FAILED"), {
            code: started.code || "NOTIFICATION_DISPATCH_START_FAILED",
          });
        }
      }
      if (String(row.channel).toLowerCase() === "sms") {
        if (typeof deps.sendSms !== "function") throw Object.assign(new Error("SMS adapter missing"), { code: "SMS_ADAPTER_REQUIRED" });
        const smsResult = await deps.sendSms(row);
        if (smsResult?.skipped) {
          throw Object.assign(new Error(smsResult.reason || "SMS skipped"), {
            code: smsResult.code || "SMS_SKIPPED",
          });
        }
      } else {
        if (typeof deps.sendEmail !== "function") throw Object.assign(new Error("Email adapter missing"), { code: "EMAIL_ADAPTER_REQUIRED" });
        const emailResult = await deps.sendEmail(row);
        if (emailResult?.skipped) {
          throw Object.assign(new Error(emailResult.reason || "Email skipped"), {
            code: emailResult.code || "EMAIL_SKIPPED",
          });
        }
      }
      await deps.markDelivery({
        id: row.id,
        deliveryStatus: "sent",
        attemptCount: attempts + 1,
        errorCode: "",
      });
      sent += 1;
    } catch (error) {
      const ambiguous = error?.code === "NOTIFICATION_CLAIM_LOST" || error?.code === "NOTIFICATION_AMBIGUOUS";
      await deps.markDelivery({
        id: row.id,
        deliveryStatus: ambiguous
          ? "reconciliation_required"
          : (attempts + 1 >= MAX_NOTIFICATION_ATTEMPTS ? "failed" : "pending"),
        attemptCount: attempts + 1,
        errorCode: error?.code || "NOTIFICATION_DISPATCH_FAILED",
      });
      failed += 1;
    }
  }
  return {
    ran: true,
    sent,
    failed,
    reason: "",
    changesOrder: false,
    reversesBooking: false,
  };
}

/**
 * Persists an injected provider tracking body into local event storage only when
 * tracking persist is enabled (or isolated fake). Never calls Delhivery.
 */
export async function persistInjectedTrackingUpdate(input = {}, deps = {}) {
  const persistAuthorized = deps.isolatedFakeLifecycle === ISOLATED_FAKE_LIFECYCLE
    ? deps.persistEnabledOverride !== false
    : isTrackingPersistEnabled(deps.env || process.env);
  if (!persistAuthorized) {
    return {
      ok: false,
      persisted: false,
      code: "TRACKING_PERSIST_DISABLED",
      changesOrder: false,
      providerRequest: false,
    };
  }
  if (input.injected !== true || !input.body) {
    return {
      ok: false,
      persisted: false,
      code: "TRACKING_INJECTION_REQUIRED",
      changesOrder: false,
      providerRequest: false,
    };
  }
  if (typeof deps.applyParsedTracking !== "function") {
    return {
      ok: false,
      persisted: false,
      code: "TRACKING_APPLIER_REQUIRED",
      changesOrder: false,
      providerRequest: false,
    };
  }
  await deps.applyParsedTracking(input.body);
  return {
    ok: true,
    persisted: true,
    code: "",
    changesOrder: false,
    providerRequest: false,
  };
}
