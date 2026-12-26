/**
 * STEP47-A1 — False Delivered classification, later exceptions, stale events,
 * genuine Delivered, and bounded terminal reconciliation.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyProviderTrackingStatus,
  detectDeliveredTrackingConflict,
  mapClassifiedStatusToLifecycleEvent,
} from "../services/delhivery-tracking-classification.js";
import { applyTrackingEvents, selectDueTrackingShipments, shouldPoll } from "../services/delhivery-tracking.js";
import { inferStatusTypeFromProviderStatus } from "../services/delhivery-tracking-repository.js";
import { lifecyclePreview } from "../services/delhivery-lifecycle.js";
import {
  ISOLATED_FAKE_TRACKING,
  executeGuardedTrackingCycle,
  mapProviderStatusToLifecycleEvent,
} from "../services/delhivery-tracking-scheduler.js";
import { describeDocumentedTrackingStatus } from "../services/delhivery-shipment-lifecycle.js";
import {
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
} from "../services/delhivery-live-booking-adapter.js";
import { DELHIVERY_PICKUP_EXECUTION_ENABLED } from "../services/delhivery-pickup.js";
import { DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED } from "../services/delhivery-finance-guards.js";

test("STEP47-A1 undelivered and not delivered never map to customer Delivered", () => {
  for (const raw of ["Undelivered", "Not Delivered", "NOT DELIVERED", "undelivered"]) {
    const classified = classifyProviderTrackingStatus("UD", raw);
    assert.equal(classified.customerDelivered, false);
    assert.notEqual(classified.lifecycleEvent, "delivered");
    assert.equal(mapProviderStatusToLifecycleEvent("UD", raw), "failed_delivery");
    assert.equal(mapProviderStatusToLifecycleEvent("DL", raw), "failed_delivery");
    assert.equal(inferStatusTypeFromProviderStatus(raw), "UD");
    assert.notEqual(describeDocumentedTrackingStatus(raw, "DL").displayStatus, "Delivered");
  }
});

test("STEP47-A1 DL alone is not proof of customer delivery", () => {
  const classified = classifyProviderTrackingStatus("DL", "");
  assert.equal(classified.customerDelivered, false);
  assert.equal(classified.reviewRequired, true);
  assert.equal(mapClassifiedStatusToLifecycleEvent("DL", ""), "review_required");
  assert.equal(describeDocumentedTrackingStatus("", "DL").displayStatus, "Tracking status requires review");
  const merged = applyTrackingEvents([], [{
    awb: "AWB-DL-ONLY",
    rawStatus: "",
    statusType: "DL",
    scannedAt: "2026-12-22T10:00:00+05:30",
    location: "DEL",
  }]);
  assert.equal(merged.delivered, false);
  assert.equal(merged.reviewRequired, true);
});

test("STEP47-A1 lost damaged missing NDR RTO cancelled stay distinct from Delivered", () => {
  assert.equal(classifyProviderTrackingStatus("UD", "Lost").classification, "lost");
  assert.equal(classifyProviderTrackingStatus("UD", "Damaged").classification, "damaged");
  assert.equal(classifyProviderTrackingStatus("UD", "Missing").classification, "missing");
  assert.equal(classifyProviderTrackingStatus("UD", "NDR Attempt").classification, "ndr");
  assert.equal(classifyProviderTrackingStatus("RT", "RTO").classification, "rto");
  assert.equal(classifyProviderTrackingStatus("UD", "Cancelled").classification, "cancelled");
  assert.equal(mapProviderStatusToLifecycleEvent("DL", "Lost"), "lost");
  assert.equal(mapProviderStatusToLifecycleEvent("DL", "Damaged"), "damaged");
  assert.equal(mapProviderStatusToLifecycleEvent("DL", "Delivered to Origin"), "rto_completed");
  assert.notEqual(mapProviderStatusToLifecycleEvent("DL", "Lost"), "delivered");
});

test("STEP47-A1 genuine Delivered requires explicit DL + Delivered", () => {
  assert.equal(mapProviderStatusToLifecycleEvent("DL", "Delivered"), "delivered");
  assert.equal(classifyProviderTrackingStatus("DL", "Delivered").customerDelivered, true);
  assert.equal(describeDocumentedTrackingStatus("Delivered", "DL").displayStatus, "Delivered");
  const preview = lifecyclePreview({
    event: "delivered",
    order: { orderStatus: "In Transit" },
    parcels: [{ status: "delivered" }],
  });
  assert.equal(preview.proposedStatus, "Delivered");
  const partial = lifecyclePreview({
    event: "delivered",
    order: { orderStatus: "In Transit" },
    parcels: [{ status: "delivered" }, { status: "in_transit" }],
  });
  assert.equal(partial.proposedStatus, null);
  assert.ok(partial.warnings.includes("partial_delivery"));
});

test("STEP47-A1 unknown or conflicting statuses fail closed", () => {
  assert.equal(classifyProviderTrackingStatus("ZZ", "Mystery").reviewRequired, true);
  assert.equal(classifyProviderTrackingStatus("UD", "Delivered").classification, "conflict");
  assert.equal(mapProviderStatusToLifecycleEvent("UD", "Delivered"), "review_required");
  const stale = lifecyclePreview({
    event: "delivered",
    order: { orderStatus: "In Transit" },
    parcels: [{ status: "delivered" }],
    eventSequence: 1,
    appliedSequence: 4,
  });
  assert.equal(stale.proposedStatus, null);
  assert.ok(stale.warnings.includes("stale_event"));
});

test("STEP47-A1 later exception after Delivered flags reconciliation and does not reverse", async () => {
  const conflict = detectDeliveredTrackingConflict({
    orderStatus: "Delivered",
    previousStatusType: "DL",
    previousRawStatus: "Delivered",
    currentStatusType: "UD",
    currentRawStatus: "Lost",
  });
  assert.equal(conflict.reconciliationRequired, true);
  assert.equal(conflict.reversesOrder, false);
  assert.equal(conflict.reversesPayment, false);
  assert.equal(conflict.reversesInventory, false);

  const updates = [];
  const cycle = await executeGuardedTrackingCycle({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    persistEnabled: true,
    syncEnabled: true,
    due: [{ awb: "LOST-AWB-1", shipmentType: "forward" }],
    injectedTrackingBodies: [{
      ShipmentData: [{
        Shipment: {
          AWB: "LOST-AWB-1",
          Status: { StatusType: "UD", Status: "Lost", StatusDateTime: "2026-12-23T10:00:00+05:30" },
          Scans: [
            { ScanDetail: { ScanType: "DL", Scan: "Delivered", ScanDateTime: "2026-12-22T10:00:00+05:30", ScannedLocation: "DEL" } },
            { ScanDetail: { ScanType: "UD", Scan: "Lost", ScanDateTime: "2026-12-23T10:00:00+05:30", ScannedLocation: "DEL" } },
          ],
        },
      }],
    }],
    loadExistingEvents: async () => [{
      awb: "LOST-AWB-1",
      rawStatus: "Delivered",
      statusType: "DL",
      scannedAt: "2026-12-22T10:00:00+05:30",
      location: "DEL",
    }],
    persistEvents: async () => {},
    loadOrderByAwb: async () => ({
      id: 201,
      orderStatus: "Delivered",
      deliveryMethod: "Standard",
      parcels: [{ status: "delivered" }],
    }),
    updateOrderStatus: async ({ status }) => {
      updates.push(status);
      return { ok: true };
    },
  });
  assert.equal(cycle.orderUpdates, 0);
  assert.equal(updates.length, 0);
  assert.equal(cycle.reconciliationFlags.length, 1);
  assert.equal(cycle.reconciliationFlags[0].classification, "lost");
  assert.equal(cycle.reconciliationFlags[0].reversesOrder, false);
});

test("STEP47-A1 genuine delivered cycle still applies and stale older delivered does not win", async () => {
  const updates = [];
  const delivered = await executeGuardedTrackingCycle({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    persistEnabled: true,
    syncEnabled: true,
    due: [{ awb: "OK-AWB-1", shipmentType: "forward" }],
    injectedTrackingBodies: [{
      ShipmentData: [{
        Shipment: {
          AWB: "OK-AWB-1",
          Status: { StatusType: "DL", Status: "Delivered", StatusDateTime: "2026-12-22T12:00:00+05:30" },
          Scans: [{ ScanDetail: { ScanType: "DL", Scan: "Delivered", ScanDateTime: "2026-12-22T12:00:00+05:30", ScannedLocation: "DEL" } }],
        },
      }],
    }],
    loadExistingEvents: async () => [],
    persistEvents: async () => {},
    loadOrderByAwb: async () => ({
      id: 202,
      orderStatus: "In Transit",
      deliveryMethod: "Standard",
      parcels: [{ status: "delivered" }],
    }),
    updateOrderStatus: async ({ status }) => {
      updates.push(status);
      return { ok: true };
    },
  });
  assert.equal(delivered.orderUpdates, 1);
  assert.deepEqual(updates, ["Delivered"]);

  const merged = applyTrackingEvents(
    [{ awb: "OK-AWB-1", rawStatus: "Lost", statusType: "UD", scannedAt: "2026-12-23T10:00:00+05:30", location: "DEL" }],
    [{ awb: "OK-AWB-1", rawStatus: "Delivered", statusType: "DL", scannedAt: "2026-12-22T10:00:00+05:30", location: "DEL" }],
  );
  assert.equal(merged.current.rawStatus, "Lost");
  assert.equal(merged.delivered, false);
});

test("STEP47-A1 terminal delivered shipments reconcile later on a bounded interval", () => {
  assert.equal(shouldPoll("DL"), false);
  const due = selectDueTrackingShipments([
    { id: 1, awb_number: "TERM-1", booking_status: "booked", statusType: "DL", rawStatus: "Delivered", last_tracked_at: "2026-12-15T10:00:00.000Z" },
    { id: 2, awb_number: "TERM-2", booking_status: "booked", statusType: "DL", rawStatus: "Delivered", last_tracked_at: "2026-12-10T10:00:00.000Z" },
    { id: 3, awb_number: "LIVE-1", booking_status: "booked", statusType: "UD", rawStatus: "In Transit", last_tracked_at: "2020-01-01T00:00:00.000Z" },
  ], { nowMs: Date.parse("2026-12-15T12:00:00.000Z") });
  assert.equal(due[0].awb, "LIVE-1");
  assert.equal(due.some((row) => row.awb === "TERM-1"), false);
  assert.equal(due.some((row) => row.awb === "TERM-2" && row.terminalReconcile === true), true);
});

test("STEP47-A1 preserves order 106 block and closed pickup/finance persist gates", () => {
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED, false);
});
