/**
 * STEP 29-F80 — Cancellation / NDR / RTO / reverse / returns consolidated tests.
 * Isolated fake only. No production DB, provider API, refund, or inventory writes.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  DELHIVERY_ACCOUNTS_POSTING_ENABLED,
  DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED,
} from "../services/delhivery-accounts.js";
import { DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED } from "../services/delhivery-finance-guards.js";
import {
  DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED,
  DELHIVERY_NOTIFICATION_WORKER_ENABLED,
} from "../services/delhivery-notification-integration.js";
import { DELHIVERY_PICKUP_EXECUTION_ENABLED } from "../services/delhivery-pickup.js";
import { DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED } from "../services/delhivery-pickup-reconciliation.js";
import { DELHIVERY_CANCELLATION_EXECUTION_ENABLED } from "../services/delhivery-shipment-lifecycle.js";
import { DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS } from "../services/delhivery-live-booking-adapter.js";
import { mapProviderStatusToLifecycleEvent, executeGuardedTrackingCycle, ISOLATED_FAKE_TRACKING } from "../services/delhivery-tracking-scheduler.js";
import { lifecyclePreview } from "../services/delhivery-lifecycle.js";
import {
  DELHIVERY_NDR_EXECUTION_ENABLED,
  DELHIVERY_REVERSE_EXECUTION_ENABLED,
  isNdrExecutionEnabled,
  isReverseExecutionEnabled,
  DELHIVERY_RETURNS_FINANCIAL_WRITES_ENABLED,
  DELHIVERY_RETURNS_INVENTORY_WRITES_ENABLED,
  assertNotProtectedProductionMutation,
  classifyCancellationKind,
  consolidateReturnsPreview,
  executeNdrOperationGuarded,
  previewCancellationOperation,
  previewNdrOperation,
  previewReturnInspection,
  previewReversePickupOperation,
  refineRtoPhase,
} from "../services/delhivery-returns-operations-f80.js";

test("F80 gates stay closed for cancel/NDR/reverse/finance/notifications/pickup", () => {
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_NDR_EXECUTION_ENABLED, true);
  assert.equal(isNdrExecutionEnabled({}), false);
  assert.equal(DELHIVERY_REVERSE_EXECUTION_ENABLED, true);
  assert.equal(isReverseExecutionEnabled({}), false);
  assert.equal(DELHIVERY_RETURNS_FINANCIAL_WRITES_ENABLED, false);
  assert.equal(DELHIVERY_RETURNS_INVENTORY_WRITES_ENABLED, false);
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_WORKER_ENABLED, false);
  assert.equal(DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED, false);
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
});

test("F80 distinguishes unbooked order cancellation from booked shipment cancellation", () => {
  const unbooked = classifyCancellationKind({ bookingStatus: "packing_saved", orderStatus: "Processing" });
  assert.equal(unbooked.kind, "unbooked_order_cancellation");
  assert.equal(unbooked.requiresProvider, false);

  const booked = classifyCancellationKind({ bookingStatus: "booked", awb: "AWB123456" });
  assert.equal(booked.kind, "booked_shipment_cancellation");
  assert.equal(booked.requiresProvider, true);
  assert.equal(booked.executionEnabled, false);

  const protectedCancel = previewCancellationOperation({
    orderNumber: "108",
    awb: "48351010003194",
    bookingStatus: "booked",
    shipmentType: "forward",
    confirm: true,
    reason: "customer request",
  });
  assert.equal(protectedCancel.ok, false);
  assert.equal(protectedCancel.code, "PROTECTED_LIVE_SHIPMENT");
});

test("F80 NDR preview allows documented actions only and keeps execution off", async () => {
  const preview = previewNdrOperation({ action: "RE-ATTEMPT", awb: "AWB-F80-1", statusCode: "EOD-74", attemptCount: 1, shipmentStatus: "Pending" });
  assert.equal(preview.ok, true);
  assert.equal(preview.executionEnabled, false);
  assert.equal(preview.providerRequest, false);

  const unsupported = previewNdrOperation({ action: "RTO", awb: "AWB-F80-1" });
  assert.equal(unsupported.ok, false);

  const duplicate = previewNdrOperation({
    action: "PICKUP_RESCHEDULE",
    awb: "AWB-F80-1",
    statusCode: "EOD-21",
    attemptCount: 1,
    shipmentStatus: "Cancelled",
    pendingOpenAction: true,
  });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, "NDR_DUPLICATE");

  const gated = await executeNdrOperationGuarded(
    { action: "RE-ATTEMPT", awb: "AWB-F80-1", statusCode: "EOD-74", attemptCount: 1, shipmentStatus: "Pending" },
    { adminId: 9 }
  );
  assert.equal(gated.errorCode, "NDR_EXECUTION_DISABLED");
});

test("F80 RTO phases never count as customer delivery; inspection required at origin", () => {
  assert.equal(refineRtoPhase({ statusType: "RTO" }).phase, "rto_in_transit");
  assert.equal(refineRtoPhase({ statusType: "RTO" }).customerDelivery, false);
  const done = refineRtoPhase({ statusType: "RTO", returnedDate: "2026-12-17T12:00:00+05:30" });
  assert.equal(done.phase, "rto_delivered");
  assert.equal(done.customerDelivery, false);
  assert.equal(done.inspectionRequired, true);
  assert.equal(done.stockRestored, false);
  assert.equal(done.refunded, false);
});

test("F80 reverse preview keeps identities separate and blocks protected live AWB", () => {
  const ok = previewReversePickupOperation({
    order: { orderStatus: "delivered", deliveryMethod: "Standard", orderNumber: "9001" },
    adminApproved: true,
    pickupAddress: "12 Road",
    returnLocation: "Warehouse",
    forwardAwb: "AWB-FORWARD-1",
    items: [{ quantity: 1, deliveredQuantity: 1 }],
    packedWeightGrams: 800,
    lengthCm: 20,
    widthCm: 15,
    heightCm: 10,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.reverseIdentitySeparate, true);
  assert.equal(ok.executionEnabled, false);
  assert.equal(ok.stockRestored, false);

  const blocked = previewReversePickupOperation({
    order: { orderStatus: "delivered", deliveryMethod: "Standard", orderNumber: "108" },
    adminApproved: true,
    pickupAddress: "12 Road",
    returnLocation: "Warehouse",
    forwardAwb: "48351010003194",
    items: [{ quantity: 1, deliveredQuantity: 1 }],
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "PROTECTED_LIVE_SHIPMENT");
});

test("F80 return inspection separates receipt, outcome, refund and inventory", () => {
  const early = previewReturnInspection({ physicalReceived: false, outcome: "accepted" });
  assert.equal(early.code, "PHYSICAL_RECEIPT_REQUIRED");

  const accepted = previewReturnInspection({ physicalReceived: true, outcome: "accepted" });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.refundEligible, true);
  assert.equal(accepted.refunded, false);
  assert.equal(accepted.stockRestored, false);
  assert.equal(accepted.razorpayUntouched, true);

  const damaged = previewReturnInspection({ physicalReceived: true, outcome: "damaged" });
  assert.equal(damaged.ok, true);
  assert.equal(damaged.refundEligible, false);
});

test("F80 tracking: RTO/reverse delivered never maps to customer delivered; forward still does", () => {
  assert.equal(mapProviderStatusToLifecycleEvent("RT", "RTO Delivered"), "rto_completed");
  assert.equal(mapProviderStatusToLifecycleEvent("RTO", "Delivered to Origin"), "rto_completed");
  assert.equal(mapProviderStatusToLifecycleEvent("DL", "Delivered to Origin"), "rto_completed");
  assert.equal(mapProviderStatusToLifecycleEvent("DL", "Delivered", { shipmentType: "reverse" }), "rto_completed");
  assert.equal(mapProviderStatusToLifecycleEvent("DL", "Delivered", { shipmentType: "rto" }), "rto_completed");
  assert.equal(mapProviderStatusToLifecycleEvent("DL", "Delivered"), "delivered");
  assert.equal(mapProviderStatusToLifecycleEvent("DL", "Delivered", { shipmentType: "forward" }), "delivered");
  assert.equal(mapProviderStatusToLifecycleEvent("DL", "Delivered", { shipmentType: "" }), "delivered");
  assert.equal(mapProviderStatusToLifecycleEvent("RT", "RTO"), "rto_initiated");
  assert.equal(mapProviderStatusToLifecycleEvent("UD", "In Transit", { shipmentType: "" }), "in_transit");
});

test("F80 tracking sync: reverse skipped, forward delivered applied, multi-parcel partial blocked", async () => {
  const updates = [];
  const reverseCycle = await executeGuardedTrackingCycle({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    persistEnabled: true,
    syncEnabled: true,
    due: [{ awb: "REV-AWB-1", shipmentType: "reverse" }],
    injectedTrackingBodies: [{
      ShipmentData: [{
        Shipment: {
          AWB: "REV-AWB-1",
          Status: { StatusType: "DL", Status: "Delivered", StatusDateTime: "2026-12-16T10:00:00+05:30" },
          Scans: [{ ScanDetail: { ScanType: "DL", Scan: "Delivered", ScanDateTime: "2026-12-16T10:00:00+05:30", ScannedLocation: "Hub" } }],
        },
      }],
    }],
    loadExistingEvents: async () => [],
    persistEvents: async () => {},
    loadOrderByAwb: async () => ({
      id: 55,
      orderStatus: "In Transit",
      deliveryMethod: "Standard",
      parcels: [{ status: "in_transit" }, { status: "in_transit" }],
    }),
    updateOrderStatus: async ({ status }) => {
      updates.push(`rev:${status}`);
      return { ok: true };
    },
  });
  assert.equal(reverseCycle.orderUpdates, 0);

  const forwardCycle = await executeGuardedTrackingCycle({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    persistEnabled: true,
    syncEnabled: true,
    due: [{ awb: "FWD-AWB-1", shipmentType: "forward" }],
    injectedTrackingBodies: [{
      ShipmentData: [{
        Shipment: {
          AWB: "FWD-AWB-1",
          Status: { StatusType: "DL", Status: "Delivered", StatusDateTime: "2026-12-16T11:00:00+05:30" },
          Scans: [{ ScanDetail: { ScanType: "DL", Scan: "Delivered", ScanDateTime: "2026-12-16T11:00:00+05:30", ScannedLocation: "DEL" } }],
        },
      }],
    }],
    loadExistingEvents: async () => [],
    persistEvents: async () => {},
    loadOrderByAwb: async () => ({
      id: 56,
      orderStatus: "In Transit",
      deliveryMethod: "Standard",
      parcels: [{ status: "delivered" }],
    }),
    updateOrderStatus: async ({ status }) => {
      updates.push(`fwd:${status}`);
      return { ok: true };
    },
  });
  assert.equal(forwardCycle.orderUpdates, 1);
  assert.ok(updates.includes("fwd:Delivered"));
  assert.equal(updates.some((value) => value.startsWith("rev:")), false);

  const dtoCycle = await executeGuardedTrackingCycle({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    persistEnabled: true,
    syncEnabled: true,
    due: [{ awb: "DTO-AWB-1" }],
    injectedTrackingBodies: [{
      ShipmentData: [{
        Shipment: {
          AWB: "DTO-AWB-1",
          Status: { StatusType: "DL", Status: "Delivered to Origin", StatusDateTime: "2026-12-16T12:00:00+05:30" },
          Scans: [{ ScanDetail: { ScanType: "DL", Scan: "Delivered to Origin", ScanDateTime: "2026-12-16T12:00:00+05:30", ScannedLocation: "WH" } }],
        },
      }],
    }],
    loadExistingEvents: async () => [],
    persistEvents: async () => {},
    loadOrderByAwb: async () => ({
      id: 57,
      orderStatus: "In Transit",
      deliveryMethod: "Standard",
      parcels: [{ status: "in_transit" }],
    }),
    updateOrderStatus: async ({ status }) => {
      updates.push(`dto:${status}`);
      return { ok: true };
    },
  });
  assert.equal(dtoCycle.orderUpdates, 0);

  const partial = lifecyclePreview({
    event: "delivered",
    order: { orderStatus: "In Transit", deliveryMethod: "Standard" },
    parcels: [{ status: "delivered" }, { status: "in_transit" }],
  });
  assert.equal(partial.proposedStatus, null);
  assert.ok(partial.warnings.includes("partial_delivery"));
});

test("F80 protected production mutation guards", () => {
  assert.equal(assertNotProtectedProductionMutation({ orderNumber: "106" }).code, "ORDER_106_BLOCKED");
  assert.equal(assertNotProtectedProductionMutation({ awb: "48351010003194" }).code, "PROTECTED_LIVE_SHIPMENT");
  assert.equal(
    assertNotProtectedProductionMutation({ pickupRequestId: 1, releasePickupClaim: true }).code,
    "PROTECTED_PICKUP_CLAIM"
  );
});

test("F80 consolidated preview never enables financial or inventory writes", () => {
  const preview = consolidateReturnsPreview({
    ndr: { action: "RE-ATTEMPT", awb: "AWB1", statusCode: "EOD-74", attemptCount: 1, shipmentStatus: "Pending" },
    tracking: { statusType: "RTO", returnedDate: "2026-12-17" },
    reverse: {
      order: { orderStatus: "delivered", deliveryMethod: "Standard" },
      adminApproved: true,
      pickupAddress: "A",
      returnLocation: "B",
      items: [{ quantity: 1, deliveredQuantity: 1 }],
    },
    inspection: { physicalReceived: true, outcome: "accepted" },
    cancellation: {
      bookingStatus: "booked",
      awb: "AWB1",
      shipmentType: "forward",
      rawStatus: "Manifested",
      confirm: true,
      reason: "customer asked to cancel",
      shipmentId: 9,
    },
  });
  assert.equal(preview.stockRestored, false);
  assert.equal(preview.refunded, false);
  assert.equal(preview.changesPayment, false);
  assert.equal(preview.gates.ndrExecutionEnabled, false);
  assert.equal(preview.gates.reverseExecutionEnabled, false);
  assert.equal(preview.inspection.refunded, false);
  assert.equal(preview.rto.customerDelivery, false);
});
