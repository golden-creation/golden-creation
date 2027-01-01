/**
 * Focused fake-only operational closure tests for gated execution paths.
 * No database, SQL, .env secrets, provider HTTP, real AWB, or customer notifications.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  createPickupRequest,
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
  ISOLATED_FAKE_PICKUP,
  addIstCalendarDays,
  istPickupCalendarDate,
} from "../services/delhivery-pickup.js";
import {
  applyLifecycleStatusChange,
  DELHIVERY_NOTIFICATION_DISPATCH_ENABLED,
  DELHIVERY_ORDER_STATUS_SYNC_ENABLED,
  DELHIVERY_TRACKING_PERSIST_ENABLED,
  DELHIVERY_TRACKING_SCHEDULER_ENABLED,
  dispatchPendingShipmentNotifications,
  ISOLATED_FAKE_LIFECYCLE,
  lifecyclePreview,
  persistInjectedTrackingUpdate,
} from "../services/delhivery-lifecycle.js";
import {
  executeGuardedTrackingCycle,
  ISOLATED_FAKE_TRACKING,
  mapProviderStatusToLifecycleEvent,
  startDelhiveryTrackingScheduler,
  stopDelhiveryTrackingScheduler,
  trackingSchedulerRunning,
} from "../services/delhivery-tracking-scheduler.js";
import {
  DELHIVERY_ACCOUNTS_POSTING_ENABLED,
  executeAuthorizedCodReconciliation,
  ISOLATED_FAKE_ACCOUNTS,
  previewCodReconciliation,
} from "../services/delhivery-accounts.js";
import {
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  executeGuardedCheckoutShippingCalculation,
  ISOLATED_FAKE_CHECKOUT,
} from "../services/delhivery-shipping-policy.js";
import { createShipmentNotificationAdapters } from "../services/delhivery-notification-adapters.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY } from "../services/delhivery-serviceability.js";

const PICKUP = REGISTERED_DELHIVERY_PICKUP_FACILITY;

const pickupInput = {
  pickupLocation: PICKUP,
  pickupDate: addIstCalendarDays(istPickupCalendarDate(), 1),
  pickupTime: "10:00:00",
  expectedPackageCount: 1,
  shipments: [{
    awbNumber: "14908010020001",
    bookingStatus: "booked",
    pickupLocation: PICKUP,
  }],
  activeRequest: false,
};

test("B108 pickup without transport stays not-sent; fake path executes contract", async () => {
  // F66 keeps the source gate closed; createPickupRequest stays not_sent without fake marker.
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, true);
  const disabled = await createPickupRequest(pickupInput);
  assert.equal(disabled.outcome, "not_sent");
  assert.equal(disabled.requests, 0);
  assert.equal(disabled.providerRequest, false);
  assert.equal(disabled.errorCode, "PICKUP_EXECUTION_DISABLED");
  assert.equal(disabled.contract.path, "/fm/request/new/");

  let calls = 0;
  const fake = await createPickupRequest(pickupInput, {
    isolatedFakePickup: ISOLATED_FAKE_PICKUP,
    env: {
      DELHIVERY_ENABLED: "true",
      DELHIVERY_ENV: "staging",
      DELHIVERY_STAGING_API_TOKEN: "fake-token",
      DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com",
    },
    fetchImpl: async () => {
      calls += 1;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ pickup_id: "PKP-FAKE-1" }),
      };
    },
  });
  assert.equal(fake.outcome, "requested");
  assert.equal(fake.providerReference, "PKP-FAKE-1");
  assert.equal(fake.requests, 1);
  assert.equal(fake.retried, false);
  assert.equal(fake.changesOrder, false);
  assert.equal(calls, 1);

  const again = await createPickupRequest(pickupInput, {
    isolatedFakePickup: ISOLATED_FAKE_PICKUP,
    env: {
      DELHIVERY_ENABLED: "true",
      DELHIVERY_ENV: "staging",
      DELHIVERY_STAGING_API_TOKEN: "fake-token",
      DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com",
    },
    fetchImpl: async () => {
      calls += 1;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ pickup_id: "PKP-FAKE-2" }),
      };
    },
  });
  assert.equal(again.providerReference, "PKP-FAKE-2");
  assert.equal(calls, 2);
});

test("B109 kill-switch closes scheduler; fake cycle persists and syncs Delivered", async () => {
  assert.equal(DELHIVERY_TRACKING_SCHEDULER_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_PERSIST_ENABLED, true);
  assert.equal(DELHIVERY_ORDER_STATUS_SYNC_ENABLED, true);

  const disabledCycle = await executeGuardedTrackingCycle({
    env: { DELHIVERY_TRACKING_ENABLED: "true", DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED: "true" },
    due: [{ awb: "14908010020002" }],
    fetchImpl: async () => {
      throw new Error("must not call provider when kill-switch closed");
    },
  });
  assert.equal(disabledCycle.ran, false);
  assert.equal(disabledCycle.providerRequest, false);

  const startedDisabled = startDelhiveryTrackingScheduler({
    env: { DELHIVERY_TRACKING_ENABLED: "true", DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED: "true" },
    loadDueRows: async () => [],
  });
  assert.equal(startedDisabled.started, false);
  assert.equal(startedDisabled.reason, "disabled");
  assert.equal(trackingSchedulerRunning(), false);

  assert.equal(mapProviderStatusToLifecycleEvent("DL", "Delivered"), "delivered");

  const persisted = [];
  const orderUpdates = [];
  const deliveredBody = {
    ShipmentData: [{
      Shipment: {
        AWB: "14908010020002",
        Status: { Status: "Delivered", StatusType: "DL", StatusDateTime: "2026-12-15T10:00:00", StatusLocation: "GGN" },
        Scans: [{
          ScanDetail: {
            Scan: "Delivered",
            ScanType: "DL",
            ScanDateTime: "2026-12-15T10:00:00",
            ScannedLocation: "GGN",
          },
        }],
      },
    }],
  };

  const cycle = await executeGuardedTrackingCycle({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    env: { DELHIVERY_TRACKING_ENABLED: "true" },
    due: [],
    injectedTrackingBodies: [deliveredBody],
    persistEnabled: true,
    syncEnabled: true,
    loadExistingEvents: async () => [],
    persistEvents: async (payload) => {
      persisted.push(payload);
    },
    loadOrderByAwb: async () => ({
      orderStatus: "In Transit",
      deliveryMethod: "Standard",
      codDue: 0,
      parcels: [{ status: "delivered" }],
    }),
    updateOrderStatus: async ({ status }) => {
      orderUpdates.push(status);
      return { ok: true };
    },
  });
  assert.equal(cycle.ran, true);
  assert.equal(cycle.persisted, true);
  assert.equal(cycle.orderUpdates, 1);
  assert.equal(cycle.changesOrder, true);
  assert.equal(persisted.length, 1);
  assert.equal(persisted[0].delivered, true);
  assert.deepEqual(orderUpdates, ["Delivered"]);

  // Idempotent: already Delivered yields no further status change
  const preview = lifecyclePreview({
    event: "delivered",
    order: { orderStatus: "Delivered", deliveryMethod: "Standard", codDue: 0 },
    parcels: [{ status: "delivered" }],
  });
  assert.equal(preview.proposedStatus, null);
  assert.ok(preview.warnings.includes("already_at_status"));

  const started = startDelhiveryTrackingScheduler({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    env: { DELHIVERY_TRACKING_ENABLED: "true" },
    intervalMs: 60_000,
    loadDueRows: async () => [],
  });
  assert.equal(started.started, true);
  assert.equal(trackingSchedulerRunning(), true);
  const overlap = startDelhiveryTrackingScheduler({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    env: { DELHIVERY_TRACKING_ENABLED: "true" },
    loadDueRows: async () => [],
  });
  assert.equal(overlap.started, false);
  assert.equal(overlap.reason, "already_running");
  assert.equal(stopDelhiveryTrackingScheduler().stopped, true);
  assert.equal(trackingSchedulerRunning(), false);

  const server = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  assert.equal(server.includes("runTrackingCycle"), false);
  assert.match(server, /startProductionDelhiveryTrackingScheduler/);
  assert.match(server, /stopDelhiveryTrackingScheduler/);
  assert.match(server, /isTrackingSchedulerEnabled/);
});

test("B110 disabled dispatch never sends; fake dispatch records delivery without reversing booking", async () => {
  assert.equal(DELHIVERY_NOTIFICATION_DISPATCH_ENABLED, false);
  const disabled = await dispatchPendingShipmentNotifications({
    loadPending: async () => [{ id: 1, channel: "email", attempt_count: 0 }],
    markDelivery: async () => {
      throw new Error("must not mark when disabled");
    },
    sendEmail: async () => {
      throw new Error("must not send when disabled");
    },
  });
  assert.equal(disabled.ran, false);
  assert.equal(disabled.sent, 0);
  assert.equal(disabled.reversesBooking, false);

  const marks = [];
  const adapters = createShipmentNotificationAdapters({
    sendTransactionalEmail: async () => ({ ok: true, messageId: "fake-mail" }),
    sendNimbusSms: async () => ({ ok: true }),
    smsTemplateId: "fake-template",
    allowMissingConsent: true,
  });
  const sent = await dispatchPendingShipmentNotifications({
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    dispatchEnabledOverride: true,
    loadPending: async () => ([
      {
        id: 11,
        channel: "email",
        attempt_count: 0,
        event_type: "dispatched",
        order_number: "107",
        recipient_email: "buyer@example.com",
        awb: "14908010020005",
        emailConsent: true,
      },
      {
        id: 12,
        channel: "email",
        attempt_count: 0,
        event_type: "dispatched",
        order_number: "107",
        recipient_email: "buyer@example.com",
        awb: "14908010020005",
        emailConsent: true,
      },
    ]),
    markDelivery: async (row) => {
      marks.push(row);
    },
    sendEmail: adapters.sendEmail,
    sendSms: adapters.sendSms,
  });
  assert.equal(sent.ran, true);
  assert.equal(sent.sent, 2);
  assert.equal(sent.failed, 0);
  assert.equal(sent.changesOrder, false);
  assert.equal(sent.reversesBooking, false);
  assert.equal(marks.every((row) => row.deliveryStatus === "sent"), true);

  const failedMarks = [];
  const failed = await dispatchPendingShipmentNotifications({
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    dispatchEnabledOverride: true,
    loadPending: async () => ([{
      id: 99,
      channel: "email",
      attempt_count: 2,
      event_type: "delivered",
      recipient_email: "buyer@example.com",
    }]),
    markDelivery: async (row) => {
      failedMarks.push(row);
    },
    sendEmail: async () => {
      throw Object.assign(new Error("smtp down"), { code: "SMTP_DOWN" });
    },
  });
  assert.equal(failed.ran, true);
  assert.equal(failed.sent, 0);
  assert.equal(failed.failed, 1);
  assert.equal(failed.reversesBooking, false);
  assert.equal(failedMarks[0].deliveryStatus, "failed");
});

test("B111 disabled posting never writes; fake posting requires auth and blocks duplicates", async () => {
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  const base = {
    paymentMode: "Full COD",
    orderTotal: "1499.00",
    codDue: "1499.00",
    collected: "1499.00",
    providerRemittance: "1499.00",
    bankReceipt: "1499.00",
    bankVerified: true,
    forwardCourierCharge: "80.00",
    gst: "14.40",
    customerShipping: "0.00",
    settlementReference: "SET-1",
  };
  const preview = previewCodReconciliation(base);
  assert.equal(preview.posted, false);

  const disabled = await executeAuthorizedCodReconciliation(base, {
    authorizationToken: "owner-token",
    presentedAuthorizationToken: "owner-token",
    recordSettlement: async () => {
      throw new Error("must not post when disabled");
    },
  });
  assert.equal(disabled.posted, false);
  assert.equal(disabled.code, "ACCOUNTS_POSTING_DISABLED");
  assert.equal(disabled.inventoryDeducted, false);

  const recorded = [];
  const posted = await executeAuthorizedCodReconciliation(base, {
    isolatedFakeAccounts: ISOLATED_FAKE_ACCOUNTS,
    postingEnabledOverride: true,
    authorizationToken: "owner-token",
    presentedAuthorizationToken: "owner-token",
    alreadyPostedRefs: [],
    recordSettlement: async (entry) => {
      recorded.push(entry);
    },
  });
  assert.equal(posted.posted, true);
  assert.equal(posted.inventoryDeducted, false);
  assert.equal(posted.busyIntegration, "HOLD");
  assert.equal(recorded.length, 1);

  const dup = await executeAuthorizedCodReconciliation(base, {
    isolatedFakeAccounts: ISOLATED_FAKE_ACCOUNTS,
    postingEnabledOverride: true,
    authorizationToken: "owner-token",
    presentedAuthorizationToken: "owner-token",
    alreadyPostedRefs: ["SET-1"],
    recordSettlement: async () => {
      throw new Error("must not duplicate");
    },
  });
  assert.equal(dup.posted, false);
  assert.equal(dup.code, "ACCOUNTS_DUPLICATE_SETTLEMENT");

  const unauthorized = await executeAuthorizedCodReconciliation(base, {
    isolatedFakeAccounts: ISOLATED_FAKE_ACCOUNTS,
    postingEnabledOverride: true,
    authorizationToken: "owner-token",
    presentedAuthorizationToken: "wrong",
    recordSettlement: async () => {
      throw new Error("must not post without auth");
    },
  });
  assert.equal(unauthorized.posted, false);
  assert.equal(unauthorized.code, "ACCOUNTS_AUTHORIZATION_REQUIRED");
});

test("B112 disabled checkout calc has zero side effects; fake path preserves policy", () => {
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  const disabled = executeGuardedCheckoutShippingCalculation({
    merchandise: "500.00",
    courierCharge: "120.00",
  });
  assert.equal(disabled.executed, false);
  assert.equal(disabled.code, "CHECKOUT_SHIPPING_DISABLED");
  assert.equal(disabled.providerRequest, false);

  const belowBand = executeGuardedCheckoutShippingCalculation({
    merchandise: "500.00",
    courierCharge: "120.00",
  }, { isolatedFakeCheckout: ISOLATED_FAKE_CHECKOUT });
  assert.equal(belowBand.executed, true);
  assert.equal(belowBand.customerShipping, "120.00");
  assert.equal(belowBand.booksShipment, false);
  assert.equal(belowBand.razorpayCompatible, true);

  const atBand = executeGuardedCheckoutShippingCalculation({
    merchandise: "1000.00",
    courierCharge: "120.00",
  }, { isolatedFakeCheckout: ISOLATED_FAKE_CHECKOUT });
  assert.equal(atBand.customerShipping, "120.00");
  assert.equal(atBand.gcContribution, "0.00");

  const commercial = executeGuardedCheckoutShippingCalculation({
    merchandise: "1000.01",
    courierCharge: "120.00",
  }, { isolatedFakeCheckout: ISOLATED_FAKE_CHECKOUT });
  assert.equal(commercial.customerShipping, "21.00");
  assert.equal(commercial.gcContribution, "99.00");

  const porter = executeGuardedCheckoutShippingCalculation({
    deliveryMethod: "Porter",
  }, { isolatedFakeCheckout: ISOLATED_FAKE_CHECKOUT });
  assert.equal(porter.customerShipping, "0.00");
  assert.equal(porter.paymentAllowed, true);

  const missing = executeGuardedCheckoutShippingCalculation({
    measurementMissing: true,
  }, { isolatedFakeCheckout: ISOLATED_FAKE_CHECKOUT });
  assert.equal(missing.code, "PACKAGING_MEASUREMENT_REQUIRED");
  assert.equal(missing.paymentAllowed, false);
  assert.equal(missing.packagingMasterRequired, false);

  const express = executeGuardedCheckoutShippingCalculation({
    merchandise: "500.00",
    surfaceCost: "100.00",
    expressCost: "150.00",
    mode: "express",
    paymentMode: "prepaid",
    codHandlingSeparated: true,
  }, { isolatedFakeCheckout: ISOLATED_FAKE_CHECKOUT });
  assert.equal(express.expressAvailable, true);
  assert.equal(express.expressSurcharge, "50.00");
  assert.equal(express.customerShipping, "150.00");
  assert.equal(express.codCourierExpenseBearer, "included_in_applicable_charge");
  assert.equal(express.volumetricDivisorSurface, 5000);
});

test("B109 fake lifecycle apply and persist respect kill-switch and open source gates", async () => {
  const preview = lifecyclePreview({
    event: "delivered",
    order: { orderStatus: "In Transit", codDue: 0 },
    parcels: [{ status: "delivered" }],
  });
  const blocked = await applyLifecycleStatusChange(preview, {
    env: { DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED: "true" },
    updateOrderStatus: async () => ({ ok: true }),
  });
  assert.equal(blocked.code, "ORDER_STATUS_SYNC_DISABLED");

  const applied = await applyLifecycleStatusChange(preview, {
    updateOrderStatus: async () => ({ ok: true }),
  });
  assert.equal(applied.applied, true);
  assert.equal(applied.proposedStatus, "Delivered");

  const isolated = await applyLifecycleStatusChange(preview, {
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    syncEnabledOverride: true,
    updateOrderStatus: async () => ({ ok: true }),
  });
  assert.equal(isolated.applied, true);

  const persistBlocked = await persistInjectedTrackingUpdate(
    { injected: true, body: { ShipmentData: [] } },
    {
      env: { DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED: "true" },
      applyParsedTracking: async () => {},
    }
  );
  assert.equal(persistBlocked.code, "TRACKING_PERSIST_DISABLED");

  const persistOk = await persistInjectedTrackingUpdate(
    { injected: true, body: { ShipmentData: [] } },
    { applyParsedTracking: async () => {} }
  );
  assert.equal(persistOk.persisted, true);
  assert.equal(persistOk.providerRequest, false);
});
