/**
 * Production-capable tracking scheduler startup binder.
 * When gates are disabled, returns without importing the database pool or calling providers.
 * When gates are enabled, wires the authoritative due-shipment repository via injected query.
 */

import {
  isOrderStatusSyncEnabled,
  isTrackingPersistEnabled,
  isTrackingSchedulerEnabled,
  readTrackingIntervalMs,
} from "./delhivery-lifecycle.js";
import {
  ISOLATED_FAKE_TRACKING,
  startDelhiveryTrackingScheduler,
  stopDelhiveryTrackingScheduler,
} from "./delhivery-tracking-scheduler.js";
import { createTrackingShipmentRepository } from "./delhivery-tracking-repository.js";

function schedulerGatesOpen(env = {}) {
  return isTrackingSchedulerEnabled(env);
}

/**
 * Builds scheduler options with DB-backed loadDueRows when a query is provided.
 * Does not start the scheduler and does not open sockets.
 */
export function buildTrackingSchedulerOptions(deps = {}) {
  const env = deps.env || {};
  const isolated = deps.isolatedFakeTracking === ISOLATED_FAKE_TRACKING;
  if (!isolated && !schedulerGatesOpen(env)) {
    return {
      ok: false,
      reason: "disabled",
      options: null,
      connectsDatabase: false,
      providerRequest: false,
    };
  }
  if (typeof deps.query !== "function") {
    return {
      ok: false,
      reason: "query_required",
      options: null,
      connectsDatabase: false,
      providerRequest: false,
    };
  }

  const repository = createTrackingShipmentRepository(deps.query);
  const persistEnabled = isolated
    ? deps.persistEnabled !== false
    : isTrackingPersistEnabled(env);
  const syncEnabled = isolated
    ? deps.syncEnabled === true
    : isOrderStatusSyncEnabled(env);

  return {
    ok: true,
    reason: "",
    connectsDatabase: true,
    providerRequest: false,
    options: {
      env,
      isolatedFakeTracking: isolated ? ISOLATED_FAKE_TRACKING : undefined,
      query: deps.query,
      intervalMs: deps.intervalMs != null ? deps.intervalMs : readTrackingIntervalMs(env),
      fetchImpl: deps.fetchImpl,
      onError: deps.onError,
      persistEnabled,
      syncEnabled,
      loadDueRows: async () => repository.loadDueRows({
        nowMs: typeof deps.nowMs === "function" ? deps.nowMs() : deps.nowMs,
        limit: deps.batchLimit != null ? deps.batchLimit : Number(env.DELHIVERY_TRACKING_BATCH) || undefined,
        // Align due-window with configured poll interval (default 30 minutes).
        maxAgeMs: deps.maxAgeMs != null ? deps.maxAgeMs : readTrackingIntervalMs(env),
      }),
      loadExistingEvents: (awb) => repository.loadExistingEvents(awb),
      persistEvents: persistEnabled
        ? (payload) => repository.persistEvents(payload)
        : undefined,
      loadOrderByAwb: syncEnabled
        ? (awb) => repository.loadOrderByAwb(awb)
        : undefined,
      updateOrderStatus: syncEnabled
        ? (input) => repository.updateOrderStatus(input)
        : undefined,
    },
  };
}

/**
 * Starts the tracking scheduler only when gates (or isolated fake) authorize it
 * and a query function is available. Disabled path never touches the database.
 */
export function startProductionDelhiveryTrackingScheduler(deps = {}) {
  const env = deps.env || process.env;
  const isolated = deps.isolatedFakeTracking === ISOLATED_FAKE_TRACKING;
  if (!isolated && !schedulerGatesOpen(env)) {
    return {
      started: false,
      reason: "disabled",
      providerRequest: false,
      connectsDatabase: false,
      stop: stopDelhiveryTrackingScheduler,
    };
  }

  let query = deps.query;
  if (typeof query !== "function" && typeof deps.resolveQuery === "function") {
    query = deps.resolveQuery();
  }

  const built = buildTrackingSchedulerOptions({
    ...deps,
    env,
    query,
  });
  if (!built.ok) {
    return {
      started: false,
      reason: built.reason,
      providerRequest: false,
      connectsDatabase: false,
      stop: stopDelhiveryTrackingScheduler,
    };
  }

  const started = startDelhiveryTrackingScheduler(built.options);
  return {
    ...started,
    connectsDatabase: started.started === true,
    stop: stopDelhiveryTrackingScheduler,
  };
}

export { stopDelhiveryTrackingScheduler };
