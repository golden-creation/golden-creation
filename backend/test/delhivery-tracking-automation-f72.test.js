/**
 * STEP 29-F72 — Automatic tracking persist/scheduler/order-sync activation (fake-only).
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
} from "../services/delhivery-live-booking-adapter.js";
import { DELHIVERY_PICKUP_EXECUTION_ENABLED } from "../services/delhivery-pickup.js";
import {
  DELHIVERY_NOTIFICATION_DISPATCH_ENABLED,
  DELHIVERY_ORDER_STATUS_SYNC_ENABLED,
  DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED_ENV,
  DELHIVERY_TRACKING_DEFAULT_INTERVAL_MS,
  DELHIVERY_TRACKING_PERSIST_ENABLED,
  DELHIVERY_TRACKING_SCHEDULER_ENABLED,
  describeTrackingAutomationGateClosure,
  isOrderStatusSyncEnabled,
  isTrackingPersistEnabled,
  isTrackingSchedulerEnabled,
  lifecyclePreview,
  readTrackingIntervalMs,
} from "../services/delhivery-lifecycle.js";
import {
  DELHIVERY_ACCOUNTS_POSTING_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_INVENTORY_ON_AWB_ENABLED,
} from "../services/delhivery-release-candidate.js";
import { DELHIVERY_CANCELLATION_EXECUTION_ENABLED } from "../services/delhivery-shipment-lifecycle.js";
import { checkoutEnabled } from "../services/delhivery-shipping-policy.js";
import {
  ISOLATED_FAKE_TRACKING,
  executeGuardedTrackingCycle,
  mapProviderStatusToLifecycleEvent,
  startDelhiveryTrackingScheduler,
  stopDelhiveryTrackingScheduler,
  trackingSchedulerRunning,
} from "../services/delhivery-tracking-scheduler.js";
import {
  startProductionDelhiveryTrackingScheduler,
} from "../services/delhivery-tracking-scheduler-startup.js";

test("F72 activation gates: persist+scheduler+sync source open; booking and other gates preserved", () => {
  assert.equal(DELHIVERY_TRACKING_PERSIST_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_SCHEDULER_ENABLED, true);
  assert.equal(DELHIVERY_ORDER_STATUS_SYNC_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_DEFAULT_INTERVAL_MS, 30 * 60 * 1000);
  assert.equal(readTrackingIntervalMs({}), 30 * 60 * 1000);
  assert.equal(readTrackingIntervalMs({ DELHIVERY_TRACKING_INTERVAL_MS: "60000" }), 60_000);

  assert.equal(isTrackingPersistEnabled({}), true);
  assert.equal(isOrderStatusSyncEnabled({}), true);
  assert.equal(isTrackingSchedulerEnabled({}), false);
  assert.equal(isTrackingSchedulerEnabled({ DELHIVERY_TRACKING_ENABLED: "true" }), true);
  assert.equal(isTrackingSchedulerEnabled({
    DELHIVERY_TRACKING_ENABLED: "true",
    [DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED_ENV]: "true",
  }), false);

  assert.equal(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_DISPATCH_ENABLED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_INVENTORY_ON_AWB_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(checkoutEnabled({}), false);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, false);

  const closure = describeTrackingAutomationGateClosure();
  assert.match(closure.immediate, /DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED/);
  assert.equal(closure.defaultIntervalMs, 30 * 60 * 1000);
});

test("F72 status mapping uses existing order lifecycle values only", () => {
  assert.equal(mapProviderStatusToLifecycleEvent("DL", "Delivered"), "delivered");
  assert.equal(mapProviderStatusToLifecycleEvent("UD", "In Transit"), "in_transit");
  assert.equal(mapProviderStatusToLifecycleEvent("UD", "Out for Delivery"), "out_for_delivery");
  assert.equal(mapProviderStatusToLifecycleEvent("PP", "Picked Up"), "pickup_confirmed");
  assert.equal(mapProviderStatusToLifecycleEvent("PP", "Manifested"), "shipment_booked");
  assert.equal(mapProviderStatusToLifecycleEvent("UD", "NDR Attempt"), "failed_delivery");
  assert.equal(mapProviderStatusToLifecycleEvent("RT", "RTO"), "rto_initiated");

  assert.equal(lifecyclePreview({
    event: "pickup_confirmed",
    order: { orderStatus: "Processing" },
    parcels: [{ status: "in_transit" }],
  }).proposedStatus, "Dispatched");
  assert.equal(lifecyclePreview({
    event: "out_for_delivery",
    order: { orderStatus: "Dispatched" },
    parcels: [{ status: "in_transit" }],
  }).proposedStatus, "In Transit");
  assert.equal(lifecyclePreview({
    event: "failed_delivery",
    order: { orderStatus: "In Transit" },
    parcels: [{ status: "in_transit" }],
  }).proposedStatus, null);
  assert.equal(lifecyclePreview({
    event: "rto_initiated",
    order: { orderStatus: "In Transit" },
    parcels: [{ status: "in_transit" }],
  }).proposedStatus, null);
  assert.equal(lifecyclePreview({
    event: "delivered",
    order: { orderStatus: "Delivered" },
    parcels: [{ status: "delivered" }],
  }).proposedStatus, null);
});

test("F72 fake cycle: duplicate events, NDR/RTO, overlapping scheduler, kill-switch", async () => {
  const firstEvents = [{
    awb: "14908010030001",
    rawStatus: "In Transit",
    statusType: "UD",
    scannedAt: "2026-12-16T10:00:00+05:30",
    location: "GGN",
  }];
  let persisted = [];
  const body = {
    ShipmentData: [{
      Shipment: {
        AWB: "14908010030001",
        Status: { Status: "In Transit", StatusType: "UD", StatusDateTime: "2026-12-16T10:00:00+05:30" },
        Scans: [{
          ScanDetail: {
            Scan: "In Transit",
            ScanType: "UD",
            ScanDateTime: "2026-12-16T10:00:00+05:30",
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
    injectedTrackingBodies: [body],
    persistEnabled: true,
    syncEnabled: true,
    loadExistingEvents: async () => firstEvents,
    persistEvents: async (payload) => {
      persisted.push(payload);
    },
    loadOrderByAwb: async () => ({
      orderStatus: "Dispatched",
      deliveryMethod: "Standard",
      codDue: 100,
      parcels: [{ status: "in_transit" }],
    }),
    updateOrderStatus: async () => ({ ok: true }),
  });
  assert.equal(cycle.ran, true);
  assert.equal(cycle.persisted, true);
  assert.equal(persisted[0].events.length, 1);

  const ndr = await executeGuardedTrackingCycle({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    env: { DELHIVERY_TRACKING_ENABLED: "true" },
    due: [],
    injectedTrackingBodies: [{
      ShipmentData: [{
        Shipment: {
          AWB: "14908010030002",
          Status: { Status: "NDR", StatusType: "UD", StatusDateTime: "2026-12-16T11:00:00+05:30" },
          Scans: [{
            ScanDetail: {
              Scan: "NDR Attempt Failed",
              ScanType: "UD",
              ScanDateTime: "2026-12-16T11:00:00+05:30",
              ScannedLocation: "DEL",
            },
          }],
        },
      }],
    }],
    persistEnabled: true,
    syncEnabled: true,
    loadExistingEvents: async () => [],
    persistEvents: async () => {},
    loadOrderByAwb: async () => ({
      orderStatus: "In Transit",
      deliveryMethod: "Standard",
      codDue: 50,
      parcels: [{ status: "in_transit" }],
    }),
    updateOrderStatus: async () => {
      throw new Error("NDR must not change order status");
    },
  });
  assert.equal(ndr.ran, true);
  assert.equal(ndr.orderUpdates, 0);
  assert.equal(ndr.changesOrder, false);

  stopDelhiveryTrackingScheduler();
  const started = startDelhiveryTrackingScheduler({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    env: { DELHIVERY_TRACKING_ENABLED: "true" },
    intervalMs: 60_000,
    loadDueRows: async () => [],
  });
  assert.equal(started.started, true);
  assert.equal(started.intervalMs, 60_000);
  assert.equal(trackingSchedulerRunning(), true);
  const overlap = startDelhiveryTrackingScheduler({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    env: { DELHIVERY_TRACKING_ENABLED: "true" },
    loadDueRows: async () => [],
  });
  assert.equal(overlap.started, false);
  assert.equal(overlap.reason, "already_running");
  assert.equal(stopDelhiveryTrackingScheduler().stopped, true);

  const closed = startProductionDelhiveryTrackingScheduler({
    env: { DELHIVERY_TRACKING_ENABLED: "true", [DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED_ENV]: "true" },
    query: async () => [],
  });
  assert.equal(closed.started, false);
  assert.equal(closed.reason, "disabled");
});

test("F73 production-like locked cycle persists once; kill-switch keeps manual read-only; Delivered has no side effects", async () => {
  const lock = { ownerId: "", expiresAt: "1970-01-01 00:00:00" };
  let providerCalls = 0;
  const query = async (sql, params = []) => {
    const text = String(sql);
    if (text.startsWith("INSERT") && text.includes("delhivery_scheduler_lock")) {
      const [owner, expires, current] = params;
      if (!lock.ownerId || lock.expiresAt <= current) {
        lock.ownerId = owner;
        lock.expiresAt = expires;
      }
      return [];
    }
    if (text.startsWith("UPDATE") && text.includes("delhivery_scheduler_lock")) {
      if (params[0] === lock.ownerId) lock.expiresAt = "1970-01-01 00:00:00";
      return { affectedRows: 1 };
    }
    if (text.includes("delhivery_scheduler_lock")) {
      return [{ ownerId: lock.ownerId, expiresAt: lock.expiresAt }];
    }
    return [];
  };

  const env = {
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "staging",
    DELHIVERY_STAGING_API_TOKEN: "fake-token",
    DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com",
    DELHIVERY_TRACKING_ENABLED: "true",
    DELHIVERY_TRACKING_TEST: "1",
    DELHIVERY_TRACKING_OWNER: "f73-owner",
  };

  const body = JSON.stringify({
    ShipmentData: [{
      Shipment: {
        AWB: "14908010040001",
        Status: { Status: "Delivered", StatusType: "DL", StatusDateTime: "2026-12-16T12:00:00+05:30" },
        Scans: [{
          ScanDetail: {
            Scan: "Delivered",
            ScanType: "DL",
            ScanDateTime: "2026-12-16T12:00:00+05:30",
            ScannedLocation: "DEL",
          },
        }],
      },
    }],
  });

  let persisted = null;
  let orderUpdate = null;
  const cycle = await executeGuardedTrackingCycle({
    env,
    query,
    // Pre-selected due shape from repository (no booking_status) — must not be dropped.
    due: [{ awb: "14908010040001", statusType: "UD", shipmentId: 9 }],
    fetchImpl: async () => {
      providerCalls += 1;
      return { ok: true, status: 200, text: async () => body };
    },
    persistEnabled: true,
    syncEnabled: true,
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    loadExistingEvents: async () => [],
    persistEvents: async (payload) => {
      persisted = payload;
    },
    loadOrderByAwb: async () => ({
      id: 90,
      orderStatus: "In Transit",
      deliveryMethod: "Standard",
      codDue: 250,
      parcels: [{ status: "delivered" }],
    }),
    updateOrderStatus: async (input) => {
      orderUpdate = input;
      return { ok: true, changesInventory: false, changesAccounts: false };
    },
  });

  assert.equal(cycle.ran, true);
  assert.equal(providerCalls, 1, "locked poll must not double-fetch");
  assert.equal(cycle.persisted, true);
  assert.equal(cycle.orderUpdates, 1);
  assert.equal(orderUpdate.status, "Delivered");
  assert.equal(persisted?.events?.length, 1);
  assert.equal(lifecyclePreview({
    event: "delivered",
    order: { orderStatus: "In Transit", codDue: 250 },
    parcels: [{ status: "delivered" }],
  }).paymentChanged, false);
  assert.equal(lifecyclePreview({
    event: "delivered",
    order: { orderStatus: "In Transit", codDue: 250 },
    parcels: [{ status: "delivered" }],
  }).stockDeducted, false);

  assert.equal(isTrackingPersistEnabled({ [DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED_ENV]: "true" }), false);
  assert.equal(isOrderStatusSyncEnabled({ [DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED_ENV]: "true" }), false);
  assert.equal(isTrackingSchedulerEnabled({
    DELHIVERY_TRACKING_ENABLED: "true",
    [DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED_ENV]: "true",
  }), false);
});
