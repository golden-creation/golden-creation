/**
 * Production notification worker startup. Default OFF.
 * Disabled path never imports the database pool or sends MailerCloud/Nimbus messages.
 */

import {
  isNotificationWorkerEnabled,
} from "./delhivery-notification-integration.js";
import {
  ISOLATED_FAKE_LIFECYCLE,
} from "./delhivery-lifecycle.js";
import {
  runNotificationOutboxWorkerTick,
} from "./delhivery-notification-outbox.js";

export const DELHIVERY_NOTIFICATION_INTERVAL_MS_ENV = "DELHIVERY_NOTIFICATION_INTERVAL_MS";
export const DELHIVERY_NOTIFICATION_DEFAULT_INTERVAL_MS = 60 * 1000;

let activeTimer = null;
let tickInFlight = false;

function clean(value) {
  return String(value ?? "").trim();
}

export function readNotificationIntervalMs(env = {}) {
  const parsed = Number(env?.[DELHIVERY_NOTIFICATION_INTERVAL_MS_ENV]);
  if (!Number.isFinite(parsed) || parsed < 15_000 || parsed > 30 * 60 * 1000) {
    return DELHIVERY_NOTIFICATION_DEFAULT_INTERVAL_MS;
  }
  return parsed;
}

export function notificationWorkerRunning() {
  return activeTimer != null;
}

export function stopProductionNotificationWorker() {
  if (activeTimer) {
    clearInterval(activeTimer);
    activeTimer = null;
  }
  tickInFlight = false;
  return { stopped: true };
}

/**
 * Starts the outbox worker only when source worker + dispatch gates are open.
 * Production source gates remain false, so this returns disabled.
 */
export function startProductionNotificationWorker(deps = {}) {
  const env = deps.env || process.env;
  const isolated = deps.isolatedFakeLifecycle === ISOLATED_FAKE_LIFECYCLE;
  if (activeTimer) {
    return {
      started: false,
      reason: "already_running",
      connectsDatabase: false,
      sendsMessages: false,
      stop: stopProductionNotificationWorker,
    };
  }
  if (!isolated && !isNotificationWorkerEnabled(env)) {
    return {
      started: false,
      reason: "disabled",
      connectsDatabase: false,
      sendsMessages: false,
      stop: stopProductionNotificationWorker,
    };
  }
  if (typeof deps.query !== "function") {
    return {
      started: false,
      reason: "query_required",
      connectsDatabase: false,
      sendsMessages: false,
      stop: stopProductionNotificationWorker,
    };
  }

  const intervalMs = Math.max(15_000, Number(deps.intervalMs) || readNotificationIntervalMs(env));
  const tick = async () => {
    if (tickInFlight) return;
    tickInFlight = true;
    try {
      await runNotificationOutboxWorkerTick({
        env,
        query: deps.query,
        isolatedFakeLifecycle: isolated ? ISOLATED_FAKE_LIFECYCLE : undefined,
        workerEnabledOverride: isolated ? deps.workerEnabledOverride === true : undefined,
        sendTransactionalEmail: deps.sendTransactionalEmail,
        sendNimbusSms: deps.sendNimbusSms,
        fetchImpl: deps.fetchImpl,
        claimOwner: clean(deps.claimOwner) || undefined,
      });
    } catch (error) {
      if (typeof deps.onError === "function") deps.onError(error);
    } finally {
      tickInFlight = false;
    }
  };

  activeTimer = setInterval(() => {
    void tick();
  }, intervalMs);
  activeTimer.unref?.();
  if (deps.runImmediately === true) void tick();

  return {
    started: true,
    reason: "",
    intervalMs,
    connectsDatabase: true,
    sendsMessages: isolated ? deps.workerEnabledOverride === true : isNotificationWorkerEnabled(env),
    stop: stopProductionNotificationWorker,
  };
}
