/**
 * B109 — Feature-gated Delhivery tracking scheduler.
 * When disabled, does not start timers or call the provider.
 * Importing this module does not open sockets or load credentials.
 */

import {
  DELHIVERY_TRACKING_DEFAULT_INTERVAL_MS,
  ISOLATED_FAKE_LIFECYCLE,
  applyLifecycleStatusChange,
  isOrderStatusSyncEnabled,
  isTrackingPersistEnabled,
  isTrackingSchedulerEnabled,
  lifecyclePreview,
  readTrackingIntervalMs,
} from "./delhivery-lifecycle.js";
import { maybeEnqueueAfterVerifiedTracking } from "./delhivery-notification-integration.js";
import {
  applyTrackingEvents,
  parseTrackingResponse,
  runTrackingCycle,
  selectDueTrackingShipments,
  trackWaybills,
} from "./delhivery-tracking.js";

/** Explicit fake-only marker. Request bodies cannot contain this symbol. */
export const ISOLATED_FAKE_TRACKING = Symbol("isolated-fake-delhivery-tracking");

const DEFAULT_INTERVAL_MS = DELHIVERY_TRACKING_DEFAULT_INTERVAL_MS;

function schedulerAuthorized(options = {}) {
  if (options.isolatedFakeTracking === ISOLATED_FAKE_TRACKING) return true;
  return isTrackingSchedulerEnabled(options.env || {});
}

/**
 * Maps a provider status type into a lifecycle event name for order sync preview/apply.
 */
/**
 * Maps provider scan/status text into lifecycle event names.
 * Order sync only applies events that map to existing order_status values
 * (Dispatched / In Transit / Delivered). NDR/RTO/Cancelled stay recorded in
 * tracking events without inventing incompatible order statuses.
 */
export function mapProviderStatusToLifecycleEvent(statusType = "", rawStatus = "") {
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

/**
 * Full guarded tracking cycle: poll → idempotent persist → optional order sync.
 * Disabled by default. Isolated fake tests may authorize via ISOLATED_FAKE_TRACKING.
 */
export async function executeGuardedTrackingCycle(options = {}) {
  if (!schedulerAuthorized(options)) {
    return {
      ran: false,
      reason: "disabled",
      providerRequest: false,
      persisted: false,
      orderUpdates: 0,
      changesOrder: false,
    };
  }

  const env = options.env || {};
  // Prefer explicit due (production loadDueRows already selects). Only re-filter raw shipment rows.
  const due = Array.isArray(options.due)
    ? options.due
    : selectDueTrackingShipments(options.rows || [], {
      nowMs: options.nowMs || Date.now(),
      maxAgeMs: options.maxAgeMs,
    });

  const injectedOnly = Array.isArray(options.injectedTrackingBodies)
    && options.injectedTrackingBodies.length > 0
    && options.isolatedFakeTracking === ISOLATED_FAKE_TRACKING;

  let cycle = { ran: true, tracked: 0, reason: "", rows: [] };
  if (!injectedOnly) {
    // Durable DB lock lives inside runTrackingCycle (delhivery_scheduler_lock).
    cycle = await runTrackingCycle({
      env: { ...env, DELHIVERY_TRACKING_ENABLED: "true", DELHIVERY_TRACKING_TEST: "1" },
      now: options.nowMs || Date.now(),
      fetchImpl: options.fetchImpl,
      query: options.query,
      due,
    });
    if (!cycle.ran) {
      return {
        ...cycle,
        providerRequest: false,
        persisted: false,
        orderUpdates: 0,
        changesOrder: false,
      };
    }
  }

  let trackedRows = [];
  if (injectedOnly) {
    trackedRows = options.injectedTrackingBodies.flatMap((body) => parseTrackingResponse(body));
  } else if (Array.isArray(cycle.rows)) {
    // Use rows from the locked poll — do not issue a second provider request.
    trackedRows = cycle.rows;
  }

  const persistEnabled = options.isolatedFakeTracking === ISOLATED_FAKE_TRACKING
    ? options.persistEnabled !== false
    : isTrackingPersistEnabled(env);
  const syncEnabled = options.isolatedFakeTracking === ISOLATED_FAKE_TRACKING
    ? options.syncEnabled === true
    : isOrderStatusSyncEnabled(env);

  let persisted = false;
  const orderUpdates = [];
  const notificationResults = [];
  for (const row of trackedRows) {
    const existing = typeof options.loadExistingEvents === "function"
      ? await options.loadExistingEvents(row.awb)
      : [];
    const beforeCount = Array.isArray(existing) ? existing.length : 0;
    const merged = applyTrackingEvents(existing, row.events || []);
    if (persistEnabled && typeof options.persistEvents === "function") {
      await options.persistEvents({
        awb: row.awb,
        events: merged.events,
        current: merged.current,
        delivered: merged.delivered,
      });
      persisted = true;
    }

    const event = mapProviderStatusToLifecycleEvent(merged.current?.statusType, merged.current?.rawStatus);
    const order = typeof options.loadOrderByAwb === "function"
      ? await options.loadOrderByAwb(row.awb)
      : null;

    // F76: enqueue stays gated off; duplicate In Transit shares event_reference.
    // Only consider newly verified current status after persist (not mock/stale).
    if (persistEnabled && event && merged.events.length > beforeCount) {
      const notified = await maybeEnqueueAfterVerifiedTracking({
        lifecycleEvent: event,
        awb: row.awb,
        orderId: order?.id || order?.orderId || merged.current?.orderId,
        shipmentId: order?.shipmentId || row.shipmentId,
        orderNumber: order?.orderNumber || order?.order_number,
        customerName: order?.customerName || order?.customer_name,
        codDue: order?.codDue ?? order?.cod_due,
        statusType: merged.current?.statusType,
        rawStatus: merged.current?.rawStatus,
        scannedAt: merged.current?.scannedAt,
        verifiedLive: true,
        mock: false,
      }, {
        env,
        query: options.query,
        isolatedFakeLifecycle: options.isolatedFakeTracking === ISOLATED_FAKE_TRACKING
          ? ISOLATED_FAKE_LIFECYCLE
          : undefined,
        enqueueEnabledOverride: options.notificationEnqueueOverride === true,
      });
      notificationResults.push({ awb: row.awb, ...notified });
    }

    if (!syncEnabled) continue;
    if (!event) continue;
    if (!order) continue;
    const preview = lifecyclePreview({
      event,
      order: {
        orderStatus: order.orderStatus || order.order_status,
        deliveryMethod: order.deliveryMethod || order.delivery_method,
        codDue: order.codDue ?? order.cod_due,
      },
      parcels: Array.isArray(order.parcels) ? order.parcels : [{ status: merged.delivered ? "delivered" : "in_transit" }],
    });
    const applied = await applyLifecycleStatusChange(preview, {
      isolatedFakeLifecycle: options.isolatedFakeTracking === ISOLATED_FAKE_TRACKING
        ? ISOLATED_FAKE_LIFECYCLE
        : undefined,
      syncEnabledOverride: true,
      updateOrderStatus: options.updateOrderStatus
        ? (status) => options.updateOrderStatus({ order, awb: row.awb, status, preview })
        : undefined,
    });
    if (applied.applied === true) {
      orderUpdates.push({ awb: row.awb, status: applied.proposedStatus });
    }
  }

  return {
    ran: true,
    tracked: trackedRows.length || cycle.tracked || 0,
    providerRequest: typeof options.fetchImpl === "function" && due.length > 0,
    persisted,
    orderUpdates: orderUpdates.length,
    changesOrder: orderUpdates.length > 0,
    updates: Object.freeze(orderUpdates),
    notifications: Object.freeze(notificationResults),
    reason: "",
  };
}

let activeTimer = null;
let tickInFlight = false;

export function startDelhiveryTrackingScheduler(options = {}) {
  if (activeTimer) {
    return { started: false, reason: "already_running", providerRequest: false };
  }
  if (!schedulerAuthorized(options)) {
    return { started: false, reason: "disabled", providerRequest: false };
  }
  if (typeof options.query !== "function" && typeof options.loadDueRows !== "function") {
    return { started: false, reason: "query_required", providerRequest: false };
  }

  const intervalMs = Math.max(
    30_000,
    Number(options.intervalMs) || readTrackingIntervalMs(options.env || {}) || DEFAULT_INTERVAL_MS,
  );
  const tick = async () => {
    if (tickInFlight) return;
    tickInFlight = true;
    try {
      const dueRows = typeof options.loadDueRows === "function"
        ? await options.loadDueRows()
        : [];
      // Pass as `due` so pre-selected repository rows are not re-filtered away.
      await executeGuardedTrackingCycle({
        ...options,
        due: Array.isArray(dueRows) ? dueRows : [],
      });
    } catch (error) {
      if (typeof options.onError === "function") options.onError(error);
    } finally {
      tickInFlight = false;
    }
  };

  activeTimer = setInterval(() => {
    void tick();
  }, intervalMs);
  if (typeof activeTimer.unref === "function") activeTimer.unref();

  return {
    started: true,
    reason: "",
    intervalMs,
    providerRequest: false,
    stop: stopDelhiveryTrackingScheduler,
  };
}

export function stopDelhiveryTrackingScheduler() {
  if (!activeTimer) return { stopped: false, reason: "not_running" };
  clearInterval(activeTimer);
  activeTimer = null;
  tickInFlight = false;
  return { stopped: true, reason: "" };
}

export function trackingSchedulerRunning() {
  return activeTimer != null;
}
