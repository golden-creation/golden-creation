/**
 * STEP47-A2 — Tracking safety closure: terminal corrections, stored warnings,
 * multi-parcel protection, stale ordering, and bounded fair polling.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { applyTrackingEvents, compareTrackingTimestamps, selectDueTrackingShipments } from "../services/delhivery-tracking.js";
import { interpretProviderTracking, nextTrackingState } from "../services/delhivery-shipment-lifecycle.js";
import { buildStoredTrackingResponse } from "../services/delhivery-admin-tracking-flow.js";
import { createTrackingShipmentRepository } from "../services/delhivery-tracking-repository.js";
import { executeGuardedTrackingCycle, ISOLATED_FAKE_TRACKING } from "../services/delhivery-tracking-scheduler.js";
import { classifyProviderTrackingStatus } from "../services/delhivery-tracking-classification.js";

test("STEP47-A2 later Lost after Delivered is accepted and flagged without reversal", () => {
  const interpreted = interpretProviderTracking(
    {
      ShipmentData: [{
        Shipment: {
          AWB: "LIVEAWB1",
          Status: { Status: "Lost", StatusType: "UD", StatusDateTime: "2026-12-23T10:00:00+05:30" },
          Scans: [
            { ScanDetail: { Scan: "Delivered", ScanType: "DL", ScanDateTime: "2026-12-22T10:00:00+05:30", ScannedLocation: "DEL" } },
            { ScanDetail: { Scan: "Lost", ScanType: "UD", ScanDateTime: "2026-12-23T10:00:00+05:30", ScannedLocation: "DEL" } },
          ],
        },
      }],
    },
    "LIVEAWB1",
    {
      scannedAt: "2026-12-22T10:00:00+05:30",
      statusType: "DL",
      rawStatus: "Delivered",
      events: [{ awb: "LIVEAWB1", rawStatus: "Delivered", statusType: "DL", scannedAt: "2026-12-22T10:00:00+05:30", location: "DEL" }],
    },
  );
  assert.equal(interpreted.ok, true);
  assert.equal(interpreted.preserved, false);
  assert.equal(interpreted.statusType, "UD");
  assert.equal(interpreted.rawStatus, "Lost");
  assert.equal(interpreted.reconciliationRequired, true);
  assert.equal(interpreted.reversesOrder, false);
  assert.equal(interpreted.reversesPayment, false);
  assert.equal(interpreted.reversesInventory, false);
  assert.equal(classifyProviderTrackingStatus("UD", "Lost").customerDelivered, false);
});

test("STEP47-A2 older scans stay stale and mixed timestamps keep the later event", () => {
  const stale = interpretProviderTracking(
    { ShipmentData: [{ Shipment: { AWB: "LIVEAWB1", Status: { Status: "In Transit", StatusType: "UD" }, Scans: [{ ScanDetail: { Scan: "In Transit", ScanType: "UD", ScanDateTime: "2026-12-13T07:00:00", ScannedLocation: "Delhi" } }] } }] },
    "LIVEAWB1",
    { scannedAt: "2026-12-13T09:00:00", statusType: "DL", rawStatus: "Delivered", currentStatus: "Delivered" },
  );
  assert.equal(stale.code, "TRACKING_STALE");
  assert.equal(stale.statusType, "DL");

  const staleAfterException = interpretProviderTracking(
    { ShipmentData: [{ Shipment: { AWB: "LIVEAWB1", Status: { Status: "In Transit", StatusType: "UD" }, Scans: [{ ScanDetail: { Scan: "In Transit", ScanType: "UD", ScanDateTime: "2026-12-21T07:00:00+05:30", ScannedLocation: "Delhi" } }] } }] },
    "LIVEAWB1",
    {
      scannedAt: "2026-12-23T10:00:00+05:30",
      statusType: "UD",
      rawStatus: "Lost",
      currentStatus: "Lost",
      events: [
        { awb: "LIVEAWB1", rawStatus: "Delivered", statusType: "DL", scannedAt: "2026-12-22T10:00:00+05:30", location: "DEL" },
        { awb: "LIVEAWB1", rawStatus: "Lost", statusType: "UD", scannedAt: "2026-12-23T10:00:00+05:30", location: "DEL" },
      ],
    },
  );
  assert.equal(staleAfterException.code, "TRACKING_STALE");
  assert.equal(staleAfterException.reconciliationRequired, true);
  assert.equal(staleAfterException.reversesOrder, false);

  const merged = applyTrackingEvents(
    [{ awb: "A1", rawStatus: "Lost", statusType: "UD", scannedAt: "2026-12-23T05:00:00Z", location: "DEL" }],
    [{ awb: "A1", rawStatus: "Delivered", statusType: "DL", scannedAt: "2026-12-23T10:00:00+05:30", location: "DEL" }],
  );
  assert.equal(compareTrackingTimestamps("2026-12-23T05:00:00Z", "2026-12-23T10:00:00+05:30") > 0, true);
  assert.equal(merged.current.rawStatus, "Lost");
  assert.equal(merged.delivered, false);

  const older = nextTrackingState(
    [{ awb: "MOCK-1", rawStatus: "Delivered", statusType: "DL", scannedAt: "2026-12-07T10:00:00", location: "Delhi" }],
    [{ awb: "MOCK-1", rawStatus: "In Transit", statusType: "UD", scannedAt: "2026-12-07T09:00:00", location: "Delhi" }],
  );
  assert.equal(older.ok, false);
});

test("STEP47-A2 stored tracking keeps the reconciliation warning after refresh", () => {
  const stored = buildStoredTrackingResponse({
    shipment: { orderNumber: "SYNTH-47", awbNumber: "SYNTHAWB47", providerStatus: "DL", shipmentType: "forward" },
    orderStatus: "Delivered",
    events: [
      { status: "Delivered", statusType: "DL", scannedAt: "2026-12-22T10:00:00+05:30", location: "DEL" },
      { status: "Lost", statusType: "UD", scannedAt: "2026-12-23T10:00:00+05:30", location: "DEL" },
    ],
  });
  assert.equal(stored.providerRequest, false);
  assert.equal(stored.storedTracking, true);
  assert.equal(stored.customerDelivered, false);
  assert.equal(stored.reconciliationRequired, true);
  assert.equal(stored.reversesOrder, false);
  assert.equal(stored.displayStatus.includes("Lost") || stored.classification === "lost", true);

  const genuine = buildStoredTrackingResponse({
    shipment: { orderNumber: "SYNTH-48", awbNumber: "SYNTHAWB48", providerStatus: "DL", shipmentType: "forward" },
    orderStatus: "Delivered",
    events: [{ status: "Delivered", statusType: "DL", scannedAt: "2026-12-22T10:00:00+05:30", location: "DEL" }],
  });
  assert.equal(genuine.customerDelivered, true);
  assert.equal(genuine.reconciliationRequired, false);
  assert.equal(genuine.displayStatus, "Delivered");
});

test("STEP47-A2 multi-parcel orders do not become Delivered from one parcel", async () => {
  const updates = [];
  const cycle = await executeGuardedTrackingCycle({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    persistEnabled: true,
    syncEnabled: true,
    due: [{ awb: "PARCEL-A", shipmentType: "forward" }],
    injectedTrackingBodies: [{
      ShipmentData: [{
        Shipment: {
          AWB: "PARCEL-A",
          Status: { StatusType: "DL", Status: "Delivered", StatusDateTime: "2026-12-22T12:00:00+05:30" },
          Scans: [{ ScanDetail: { ScanType: "DL", Scan: "Delivered", ScanDateTime: "2026-12-22T12:00:00+05:30", ScannedLocation: "DEL" } }],
        },
      }],
    }],
    loadExistingEvents: async () => [],
    persistEvents: async () => {},
    loadOrderByAwb: async () => ({
      id: 301,
      orderStatus: "In Transit",
      deliveryMethod: "Standard",
      parcels: [
        { awb: "PARCEL-A", status: "in_transit" },
        { awb: "PARCEL-B", status: "in_transit" },
      ],
    }),
    updateOrderStatus: async ({ status }) => {
      updates.push(status);
      return { ok: true };
    },
  });
  assert.equal(cycle.orderUpdates, 0);
  assert.deepEqual(updates, []);

  const unknownParcels = [];
  const unknownCycle = await executeGuardedTrackingCycle({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    persistEnabled: true,
    syncEnabled: true,
    due: [{ awb: "PARCEL-A", shipmentType: "forward" }],
    injectedTrackingBodies: [{
      ShipmentData: [{
        Shipment: {
          AWB: "PARCEL-A",
          Status: { StatusType: "DL", Status: "Delivered", StatusDateTime: "2026-12-22T12:00:00+05:30" },
          Scans: [{ ScanDetail: { ScanType: "DL", Scan: "Delivered", ScanDateTime: "2026-12-22T12:00:00+05:30", ScannedLocation: "DEL" } }],
        },
      }],
    }],
    loadExistingEvents: async () => [],
    persistEvents: async () => {},
    loadOrderByAwb: async () => ({
      id: 302,
      orderStatus: "In Transit",
      deliveryMethod: "Standard",
      parcels: [],
      parcelsUnknown: true,
    }),
    updateOrderStatus: async ({ status }) => {
      unknownParcels.push(status);
      return { ok: true };
    },
  });
  assert.equal(unknownCycle.orderUpdates, 0);
  assert.deepEqual(unknownParcels, []);
});

test("STEP47-A2 terminal polling stays bounded, fair, and below the provider batch cap", () => {
  const rows = [
    { id: 1, awb_number: "LIVE-OLD", booking_status: "booked", statusType: "UD", rawStatus: "In Transit", last_tracked_at: "2020-01-01T00:00:00.000Z" },
  ];
  for (let index = 1; index <= 10; index += 1) {
    rows.push({
      id: index + 1,
      awb_number: `TERM-${index}`,
      booking_status: "booked",
      statusType: "DL",
      rawStatus: "Delivered",
      last_tracked_at: `2026-12-${String(index).padStart(2, "0")}T10:00:00.000Z`,
    });
  }
  const due = selectDueTrackingShipments(rows, { nowMs: Date.parse("2026-12-20T12:00:00.000Z") });
  assert.equal(due[0].awb, "LIVE-OLD");
  const terminal = due.filter((row) => row.terminalReconcile === true);
  assert.equal(terminal.length, 8);
  assert.equal(terminal[0].awb, "TERM-1");
  assert.equal(terminal.some((row) => row.awb === "TERM-10"), false);
  assert.equal(due.length <= 50, true);
});

test("STEP47-A2 repository loads sibling parcels for delivery protection", async () => {
  const query = async (sql, params = []) => {
    const text = String(sql).replace(/\s+/g, " ");
    if (text.includes("JOIN orders o")) {
      return [{ id: 44, orderNumber: "144", orderStatus: "In Transit", deliveryMethod: "Standard", codDue: 0 }];
    }
    if (text.includes("s.order_id = ?")) {
      return [
        { awb_number: "P-A", provider_status: "DL", shipment_type: "forward" },
        { awb_number: "P-B", provider_status: "UD", shipment_type: "forward" },
      ];
    }
    if (text.includes("FROM delhivery_tracking_events") && params[0] === "P-A") {
      return [
        { awb: "P-A", rawStatus: "Lost", statusType: "UD", scannedAt: "2026-12-23T05:00:00Z", location: "DEL" },
        { awb: "P-A", rawStatus: "Delivered", statusType: "DL", scannedAt: "2026-12-23T10:00:00+05:30", location: "DEL" },
      ];
    }
    if (text.includes("FROM delhivery_tracking_events") && params[0] === "P-B") {
      return [{ awb: "P-B", rawStatus: "In Transit", statusType: "UD", scannedAt: "2026-12-23T09:00:00+05:30", location: "DEL" }];
    }
    return [];
  };
  const order = await createTrackingShipmentRepository(query).loadOrderByAwb("P-A");
  assert.equal(order.parcels.length, 2);
  assert.equal(order.parcels.find((parcel) => parcel.awb === "P-A").status, "in_transit");
  assert.equal(order.parcels.filter((parcel) => parcel.status === "delivered").length, 0);
});
