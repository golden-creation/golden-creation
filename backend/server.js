import "./config/load-env.js";
import app from "./app.js";
import { recoverInterruptedCatalogGenerations } from "./controllers/sales.controller.js";
import { expirePendingPayments } from "./controllers/checkout.controller.js";
import { releaseEligibleCommissions } from "./services/referral-affiliate.service.js";
import { listenHost, startupJobsEnabled } from "./config/runtime-safety.js";
import { startAuditOutboxWorker } from "./services/admin-audit-worker.js";
import { createCheckoutDelhiveryFetch } from "./services/checkout-delhivery-fetch.js";
import { prepareProductionCheckoutStartup } from "./services/checkout-production-startup.js";
import { preparePrivatePilotQuoteStartup } from "./services/delhivery-checkout-shipping-pilot-quote.js";
import { prepareRestrictedPilotCheckoutStartup } from "./services/delhivery-checkout-shipping-pilot-runtime.js";
import {
  startProductionDelhiveryTrackingScheduler,
  stopDelhiveryTrackingScheduler,
} from "./services/delhivery-tracking-scheduler-startup.js";
import { isTrackingSchedulerEnabled } from "./services/delhivery-lifecycle.js";
import { startProductionDelhiveryPickupScheduler } from "./services/delhivery-pickup-scheduler.js";
import { isAutomaticPickupEnabled } from "./services/delhivery-pickup.js";
import { isNotificationWorkerEnabled } from "./services/delhivery-notification-integration.js";
import {
  startProductionNotificationWorker,
  stopProductionNotificationWorker,
} from "./services/delhivery-notification-worker-startup.js";
import { probeProductCategoryMembership } from "./services/category-membership.service.js";
import { readCatalogWriteFreezeState } from "./services/catalog-write-freeze.service.js";

// Checkout courier registration stays withheld unless source activation/execution
// gates are opened and the owner later sets DELHIVERY_CHECKOUT_ACTIVATE with both
// courier flags. Source gates are open in this activation-ready commit. Runtime
// flags DELHIVERY_CHECKOUT_ENABLED and DELHIVERY_CHECKOUT_ACTIVATE stay off until
// a later owner activation. Restricted pilot runtime stays off.
// Emergency: DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED=true plus both runtime flags false.
const checkoutActivate = ["1", "true", "yes", "on"].includes(String(process.env.DELHIVERY_CHECKOUT_ACTIVATE || "").trim().toLowerCase());
const checkoutDelhiveryFetch = createCheckoutDelhiveryFetch();
prepareProductionCheckoutStartup({
  env: process.env,
  activate: checkoutActivate,
  fetchImpl: checkoutDelhiveryFetch,
});
preparePrivatePilotQuoteStartup({
  env: process.env,
  fetchImpl: checkoutDelhiveryFetch,
});
prepareRestrictedPilotCheckoutStartup({
  env: process.env,
  fetchImpl: checkoutDelhiveryFetch,
});

const PORT = Number(process.env.PORT) || 5000;

if (startupJobsEnabled(process.env)) {
  const freezeState = await readCatalogWriteFreezeState().catch(() => ({ frozen: false }));
  if (freezeState.frozen) {
    console.log("Catalog generation recovery skipped: catalog writes are frozen");
  } else {
    await recoverInterruptedCatalogGenerations().catch((error) => {
      console.log("Catalog generation recovery skipped:", error.message);
    });
  }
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

  // B109/F72 — Tracking scheduler mount. Requires source gate + DELHIVERY_TRACKING_ENABLED
  // and a clear automation kill-switch. Disabled path never imports the DB pool or calls Delhivery.
  let trackingQuery;
  if (isTrackingSchedulerEnabled(process.env)) {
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
    // Expected when DELHIVERY_TRACKING_ENABLED is unset/false or kill-switch is closed.
  }

  // Automatic pickup stays OFF until pickup runtime is ON. Disabled path never imports the DB pool or calls Delhivery.
  let pickupQuery;
  let pickupRunTransaction;
  let pickupTransport;
  let pickupLocation = "";
  if (isAutomaticPickupEnabled(process.env)) {
    const commerce = await import("./services/commerce.service.js");
    const admin = await import("./controllers/delhivery-admin.controller.js");
    const booking = await import("./services/delhivery-admin-booking-flow.js");
    const client = await import("./services/delhivery-client.js");
    pickupQuery = commerce.dbQuery;
    pickupRunTransaction = admin.createProductionBookingRunTransaction();
    pickupTransport = booking.createServerOwnedProductionFetch(process.env);
    pickupLocation = String(client.readDelhiveryConfig(process.env).pickupLocation || "").trim();
  }
  const pickupScheduler = startProductionDelhiveryPickupScheduler({
    env: process.env,
    query: pickupQuery,
    runTransaction: pickupRunTransaction,
    providerTransport: pickupTransport,
    pickupLocation,
    onError: (error) => {
      console.error("Delhivery pickup scheduler tick failed:", error?.message || error);
    },
  });
  if (pickupScheduler.started !== true || isAutomaticPickupEnabled(process.env) !== true) {
    // Expected while pickup runtime, later-date confirmation, or automatic pickup remain closed.
  }

  // Notification worker mount. Source enqueue/worker/email/SMS/WhatsApp gates stay
  // false. Disabled path never imports the DB pool or sends customer messages.
  let notificationQuery;
  if (isNotificationWorkerEnabled(process.env)) {
    const commerce = await import("./services/commerce.service.js");
    notificationQuery = commerce.dbQuery;
  }
  const notificationWorker = startProductionNotificationWorker({
    env: process.env,
    query: notificationQuery,
    onError: (error) => {
      console.error("Delhivery notification worker tick failed:", error?.message || error);
    },
  });
  if (notificationWorker.started !== true) {
    // Expected while notification source gates remain closed.
  }

  const shutdownTracking = () => {
    stopDelhiveryTrackingScheduler();
    stopProductionNotificationWorker();
  };
  process.once("SIGINT", shutdownTracking);
  process.once("SIGTERM", shutdownTracking);
}

await probeProductCategoryMembership().catch(() => false);

const host = listenHost(process.env);
const onListen = () => {
  console.log(host ? `Server running on ${host}:${PORT}` : `Server running on port ${PORT}`);
};
if (host) {
  app.listen(PORT, host, onListen);
} else {
  app.listen(PORT, onListen);
}
