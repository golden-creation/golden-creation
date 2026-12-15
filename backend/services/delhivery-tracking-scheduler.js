/**
 * B109 — Feature-gated Delhivery tracking scheduler.
 * When disabled, does not start timers or call the provider.
 * Importing this module does not open sockets or load credentials.
 */

import {
  DELHIVERY_ORDER_STATUS_SYNC_ENABLED,
  DELHIVERY_TRACKING_PERSIST_ENABLED,
  DELHIVERY_TRACKING_SCHEDULER_ENABLED,
  ISOLATED_FAKE_LIFECYCLE,
  applyLifecycleStatusChange,
  lifecyclePreview,
} from "./delhivery-lifecycle.js";
import {
  applyTrackingEvents,
  parseTrackingResponse,
  runTrackingCycle,
  selectDueTrackingShipments,
  trackWaybills,
} from "./delhivery-tracking.js";

/** Explicit fake-only marker. Request bodies cannot contain this symbol. */
export const ISOLATED_FAKE_TRACKING = Symbol("isolated-fake-delhivery-tracking");

const DEFAULT_INTERVAL_MS = 5 * 60 * 1000;

function flagOn(value) {
  return ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase());
}

function schedulerAuthorized(options = {}) {
  if (options.isolatedFakeTracking === ISOLATED_FAKE_TRACKING) return true;
  return DELHIVERY_TRACKING_SCHEDULER_ENABLED === true
    && flagOn(options.env?.DELHIVERY_TRACKING_ENABLED);
}

/**
 * Maps a provider status type into a lifecycle event name for order sync preview/apply.
 */
export function mapProviderStatusToLifecycleEvent(statusType = "", rawStatus = "") {
  const type = String(statusType || "").trim().toUpperCase();
  const raw = String(rawStatus || "").trim().toLowerCase();
  if (type === "DL" || raw.includes("delivered")) return "delivered";
  if (type === "RT" || type === "RTO") return "rto_initiated";
  if (raw.includes("out for delivery") || raw.includes("out_for_delivery")) return "out_for_delivery";
  if (raw.includes("picked") || raw.includes("dispatched") || type === "UD") {
    if (raw.includes("manifest") || raw.includes("pending")) return "pickup_confirmed";
    return "in_transit";
  }
  if (type === "PP") return "pickup_confirmed";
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
  const due = Array.isArray(options.due)
    ? options.due
    : selectDueTrackingShipments(options.rows || [], { nowMs: options.nowMs || Date.now() });

  const injectedOnly = Array.isArray(options.injectedTrackingBodies)
    && options.injectedTrackingBodies.length > 0
    && options.isolatedFakeTracking === ISOLATED_FAKE_TRACKING;

  let cycle = { ran: true, tracked: 0, reason: "" };
  if (!injectedOnly) {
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
  } else if (typeof options.fetchImpl === "function" && due.length) {
    trackedRows = await trackWaybills(due.map((item) => item.awb || item), {
      env,
      fetchImpl: options.fetchImpl,
    });
  }

  const persistEnabled = options.isolatedFakeTracking === ISOLATED_FAKE_TRACKING
    ? options.persistEnabled !== false
    : DELHIVERY_TRACKING_PERSIST_ENABLED === true;
  const syncEnabled = options.isolatedFakeTracking === ISOLATED_FAKE_TRACKING
    ? options.syncEnabled === true
    : DELHIVERY_ORDER_STATUS_SYNC_ENABLED === true;

  let persisted = false;
  const orderUpdates = [];
  for (const row of trackedRows) {
    const existing = typeof options.loadExistingEvents === "function"
      ? await options.loadExistingEvents(row.awb)
      : [];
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

    if (!syncEnabled) continue;
    const event = mapProviderStatusToLifecycleEvent(merged.current?.statusType, merged.current?.rawStatus);
    if (!event) continue;
    const order = typeof options.loadOrderByAwb === "function"
      ? await options.loadOrderByAwb(row.awb)
      : null;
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
    reason: "",
  };
}

let activeTimer = null;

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

  const intervalMs = Math.max(30_000, Number(options.intervalMs) || DEFAULT_INTERVAL_MS);
  const tick = async () => {
    try {
      const rows = typeof options.loadDueRows === "function"
        ? await options.loadDueRows()
        : [];
      await executeGuardedTrackingCycle({
        ...options,
        rows,
      });
    } catch (error) {
      if (typeof options.onError === "function") options.onError(error);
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
  return { stopped: true, reason: "" };
}

export function trackingSchedulerRunning() {
  return activeTimer != null;
}
