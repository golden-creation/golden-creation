import "./config/load-env.js";
import app from "./app.js";
import { recoverInterruptedCatalogGenerations } from "./controllers/sales.controller.js";
import { expirePendingPayments } from "./controllers/checkout.controller.js";
import { releaseEligibleCommissions } from "./services/referral-affiliate.service.js";
import { listenHost, startupJobsEnabled } from "./config/runtime-safety.js";
import { startAuditOutboxWorker } from "./services/admin-audit-worker.js";
import { createCheckoutDelhiveryFetch } from "./services/checkout-delhivery-fetch.js";
import { prepareProductionCheckoutStartup } from "./services/checkout-production-startup.js";
import {
  startProductionDelhiveryTrackingScheduler,
  stopDelhiveryTrackingScheduler,
} from "./services/delhivery-tracking-scheduler-startup.js";
import { DELHIVERY_TRACKING_SCHEDULER_ENABLED } from "./services/delhivery-lifecycle.js";

// Checkout courier registration stays withheld unless the owner later sets
// DELHIVERY_CHECKOUT_ACTIVATE together with both courier flags. Default is off.
const checkoutActivate = ["1", "true", "yes", "on"].includes(String(process.env.DELHIVERY_CHECKOUT_ACTIVATE || "").trim().toLowerCase());
prepareProductionCheckoutStartup({
  env: process.env,
  activate: checkoutActivate,
  fetchImpl: createCheckoutDelhiveryFetch(),
});

const PORT = Number(process.env.PORT) || 5000;

if (startupJobsEnabled(process.env)) {
  await recoverInterruptedCatalogGenerations().catch((error) => {
    console.log("Catalog generation recovery skipped:", error.message);
  });
  await expirePendingPayments().catch((error) => {
    console.log("Payment hold cleanup skipped:", error.message);
  });
  await releaseEligibleCommissions().catch((error) => {
    console.log("Commission release cleanup skipped:", error.message);
  });

  setInterval(() => {
    void expirePendingPayments().catch((error) => {
      console.error("Payment hold cleanup failed:", error.message);
    });
  }, 60 * 1000).unref();

  setInterval(() => {
    void releaseEligibleCommissions().catch((error) => {
      console.error("Commission release cleanup failed:", error.message);
    });
  }, 10 * 60 * 1000).unref();

  startAuditOutboxWorker();

  // B109 — Tracking scheduler mount. Disabled gates never import the DB pool or
  // call the provider. When both gates are later enabled, wire dbQuery lazily.
  const trackingEnvOn = ["1", "true", "yes", "on"].includes(
    String(process.env.DELHIVERY_TRACKING_ENABLED || "").trim().toLowerCase()
  );
  let trackingQuery;
  if (DELHIVERY_TRACKING_SCHEDULER_ENABLED === true && trackingEnvOn) {
    const commerce = await import("./services/commerce.service.js");
    trackingQuery = commerce.dbQuery;
  }
  const trackingScheduler = startProductionDelhiveryTrackingScheduler({
    env: process.env,
    query: trackingQuery,
    onError: (error) => {
      console.error("Delhivery tracking scheduler tick failed:", error?.message || error);
    },
  });
  if (trackingScheduler.started !== true) {
    // Expected in default config (gates disabled).
  }

  const shutdownTracking = () => {
    stopDelhiveryTrackingScheduler();
  };
  process.once("SIGINT", shutdownTracking);
  process.once("SIGTERM", shutdownTracking);
}

const host = listenHost(process.env);
const onListen = () => {
  console.log(host ? `Server running on ${host}:${PORT}` : `Server running on port ${PORT}`);
};
if (host) {
  app.listen(PORT, host, onListen);
} else {
  app.listen(PORT, onListen);
}
