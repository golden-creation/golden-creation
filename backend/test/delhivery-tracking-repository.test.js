/**
 * Fake-only tracking repository + production scheduler startup wiring.
 * No real database, SQL execution against MySQL, or provider HTTP.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  createTrackingShipmentRepository,
  inferStatusTypeFromProviderStatus,
  TRACKING_REPOSITORY_SQL,
} from "../services/delhivery-tracking-repository.js";
import {
  buildTrackingSchedulerOptions,
  startProductionDelhiveryTrackingScheduler,
  stopDelhiveryTrackingScheduler,
} from "../services/delhivery-tracking-scheduler-startup.js";
import {
  DELHIVERY_TRACKING_SCHEDULER_ENABLED,
  DELHIVERY_TRACKING_PERSIST_ENABLED,
  DELHIVERY_ORDER_STATUS_SYNC_ENABLED,
} from "../services/delhivery-lifecycle.js";
import {
  executeGuardedTrackingCycle,
  ISOLATED_FAKE_TRACKING,
  trackingSchedulerRunning,
} from "../services/delhivery-tracking-scheduler.js";

function createFakeDb(seed = {}) {
  const shipments = Array.isArray(seed.shipments) ? [...seed.shipments] : [];
  const events = Array.isArray(seed.events) ? [...seed.events] : [];
  const orders = Array.isArray(seed.orders) ? [...seed.orders] : [];
  const calls = [];

  const query = async (sql, params = []) => {
    calls.push({ sql, params });
    const text = String(sql).replace(/\s+/g, " ");
    if (text.includes("FROM delhivery_shipments s") && text.includes("s.order_id = ?") && text.includes("booking_status = 'booked'")) {
      return shipments
        .filter((row) => Number(row.order_id) === Number(params[0]) && row.booking_status === "booked" && row.awb_number)
        .map((row) => {
          const latest = events
            .filter((event) => event.awb === row.awb_number || event.awb_number === row.awb_number)
            .sort((left, right) => String(left.scannedAt || left.scanned_at).localeCompare(String(right.scannedAt || right.scanned_at)))
            .at(-1);
          return {
            awb_number: row.awb_number,
            provider_status: row.provider_status,
            shipment_type: row.shipment_type || "forward",
            latest_raw_status: latest?.rawStatus || latest?.raw_status || "",
            latest_status_type: latest?.statusType || latest?.status_type || "",
          };
        });
    }
    if (text.includes("FROM delhivery_shipments s") && text.includes("booking_status = 'booked'")) {
      return shipments.filter((row) => row.booking_status === "booked");
    }
    if (text.includes("FROM delhivery_tracking_events") && text.includes("WHERE awb_number = ?")) {
      return events.filter((row) => row.awb === params[0] || row.awb_number === params[0]);
    }
    if (text.includes("INSERT INTO delhivery_tracking_events")) {
      const [awb, rawStatus, statusType, scannedAt, location] = params;
      const dup = events.some(
        (row) =>
          row.awb === awb
          && row.scannedAt === scannedAt
          && row.rawStatus === rawStatus
          && row.location === location
      );
      if (dup) {
        const error = new Error("Duplicate");
        error.code = "ER_DUP_ENTRY";
        throw error;
      }
      events.push({ awb, rawStatus, statusType, scannedAt, location });
      return { affectedRows: 1 };
    }
    if (text.includes("UPDATE delhivery_shipments") && text.includes("provider_status")) {
      const [status, awb] = params;
      for (const row of shipments) {
        if (row.awb_number === awb) row.provider_status = status;
      }
      return { affectedRows: 1 };
    }
    if (text.includes("JOIN orders o") && text.includes("awb_number = ?")) {
      const shipment = shipments.find((row) => row.awb_number === params[0]);
      if (!shipment) return [];
      const order = orders.find((row) => row.id === shipment.order_id);
      return order ? [order] : [];
    }
    if (text.includes("UPDATE orders") && text.includes("order_status")) {
      const [status, id] = params;
      const order = orders.find((row) => row.id === id);
      if (!order || order.orderStatus === "Cancelled") return { affectedRows: 0 };
      order.orderStatus = status;
      return { affectedRows: 1 };
    }
    if (text.includes("delhivery_scheduler_lock")) {
      return [{ ownerId: String(params[0] || "owner"), expiresAt: "2099-01-01 00:00:00" }];
    }
    return [];
  };

  return { query, calls, shipments, events, orders };
}

test("kill-switch and unarmed runtime never connect to database or provider", () => {
  assert.equal(DELHIVERY_TRACKING_SCHEDULER_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_PERSIST_ENABLED, true);
  assert.equal(DELHIVERY_ORDER_STATUS_SYNC_ENABLED, true);

  let queryCalls = 0;
  const unarmed = startProductionDelhiveryTrackingScheduler({
    env: {},
    query: async () => {
      queryCalls += 1;
      throw new Error("must not query when unarmed");
    },
    fetchImpl: async () => {
      throw new Error("must not call provider when unarmed");
    },
  });
  assert.equal(unarmed.started, false);
  assert.equal(unarmed.reason, "disabled");
  assert.equal(queryCalls, 0);

  const closed = startProductionDelhiveryTrackingScheduler({
    env: { DELHIVERY_TRACKING_ENABLED: "true", DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED: "true" },
    query: async () => {
      queryCalls += 1;
      throw new Error("must not query when kill-switch closed");
    },
    fetchImpl: async () => {
      throw new Error("must not call provider when kill-switch closed");
    },
  });
  assert.equal(closed.started, false);
  assert.equal(closed.reason, "disabled");
  assert.equal(closed.connectsDatabase, false);
  assert.equal(queryCalls, 0);
  assert.equal(trackingSchedulerRunning(), false);

  const built = buildTrackingSchedulerOptions({
    env: { DELHIVERY_TRACKING_ENABLED: "true", DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED: "true" },
    query: async () => [],
  });
  assert.equal(built.ok, false);
  assert.equal(built.reason, "disabled");
  assert.equal(built.connectsDatabase, false);
});

test("repository selects due shipments and persists events idempotently with fake DB", async () => {
  assert.equal(inferStatusTypeFromProviderStatus("Delivered"), "DL");
  assert.equal(inferStatusTypeFromProviderStatus("Undelivered"), "UD");
  assert.equal(inferStatusTypeFromProviderStatus("Not Delivered"), "UD");
  assert.equal(inferStatusTypeFromProviderStatus("In Transit"), "UD");
  assert.match(TRACKING_REPOSITORY_SQL.dueShipments, /delhivery_shipments/);
  assert.match(TRACKING_REPOSITORY_SQL.insertEvent, /delhivery_tracking_events/);

  const fake = createFakeDb({
    shipments: [
      {
        id: 1,
        awb_number: "MOCK-1",
        booking_status: "booked",
        provider_status: "UD",
        updated_at: "2020-01-01T00:00:00.000Z",
        order_id: 10,
      },
      {
        id: 2,
        awb_number: "14908010020011",
        booking_status: "booked",
        provider_status: "UD",
        updated_at: "2020-01-01T00:00:00.000Z",
        last_tracked_at: "2020-01-01T00:00:00.000Z",
        order_id: 11,
      },
      {
        id: 3,
        awb_number: "14908010020012",
        booking_status: "booked",
        provider_status: "DL",
        updated_at: "2020-01-01T00:00:00.000Z",
        order_id: 12,
      },
      {
        id: 4,
        awb_number: "14908010020013",
        booking_status: "packing_saved",
        provider_status: "UD",
        updated_at: "2020-01-01T00:00:00.000Z",
        order_id: 13,
      },
    ],
    orders: [
      {
        id: 11,
        orderNumber: "111",
        orderStatus: "In Transit",
        deliveryMethod: "Standard",
        codDue: 0,
      },
    ],
    events: [],
  });

  const repo = createTrackingShipmentRepository(fake.query);
  const due = await repo.loadDueRows({ nowMs: Date.parse("2026-12-15T12:00:00.000Z") });
  assert.equal(due.some((row) => row.awb === "14908010020011"), true);
  assert.equal(due.some((row) => row.awb === "MOCK-1"), false);
  assert.equal(due[0].awb, "14908010020011");

  await repo.persistEvents({
    awb: "14908010020011",
    events: [{
      awb: "14908010020011",
      rawStatus: "Delivered",
      statusType: "DL",
      scannedAt: "2026-12-15T10:00:00",
      location: "GGN",
    }],
  });
  assert.equal(fake.events.length, 1);
  assert.equal(fake.shipments.find((row) => row.awb_number === "14908010020011").provider_status, "DL");

  await repo.persistEvents({
    awb: "14908010020011",
    events: [{
      awb: "14908010020011",
      rawStatus: "Delivered",
      statusType: "DL",
      scannedAt: "2026-12-15T10:00:00",
      location: "GGN",
    }],
  });
  assert.equal(fake.events.length, 1);

  const order = await repo.loadOrderByAwb("14908010020011");
  assert.equal(order.orderStatus, "In Transit");
  const updated = await repo.updateOrderStatus({ order, status: "Delivered" });
  assert.equal(updated.ok, true);
  assert.equal(updated.changesInventory, false);
  assert.equal(fake.orders.find((row) => row.id === 11).orderStatus, "Delivered");
});

test("fake-enabled production startup wires repository and completes Delivered sync", async () => {
  stopDelhiveryTrackingScheduler();
  const fake = createFakeDb({
    shipments: [{
      id: 2,
      awb_number: "14908010020021",
      booking_status: "booked",
      provider_status: "UD",
      updated_at: "2020-01-01T00:00:00.000Z",
      last_tracked_at: "2020-01-01T00:00:00.000Z",
      order_id: 21,
    }],
    orders: [{
      id: 21,
      orderNumber: "121",
      orderStatus: "In Transit",
      deliveryMethod: "Standard",
      codDue: 0,
    }],
  });

  const built = buildTrackingSchedulerOptions({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    env: { DELHIVERY_TRACKING_ENABLED: "true" },
    query: fake.query,
    persistEnabled: true,
    syncEnabled: true,
  });
  assert.equal(built.ok, true);
  assert.equal(built.connectsDatabase, true);
  assert.equal(typeof built.options.loadDueRows, "function");

  const due = await built.options.loadDueRows();
  assert.equal(due.length, 1);

  const deliveredBody = {
    ShipmentData: [{
      Shipment: {
        AWB: "14908010020021",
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
    ...built.options,
    due: [],
    injectedTrackingBodies: [deliveredBody],
  });
  assert.equal(cycle.ran, true);
  assert.equal(cycle.persisted, true);
  assert.equal(cycle.orderUpdates, 1);
  assert.equal(fake.events.length, 1);
  assert.equal(fake.orders[0].orderStatus, "Delivered");

  const started = startProductionDelhiveryTrackingScheduler({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    env: { DELHIVERY_TRACKING_ENABLED: "true" },
    query: fake.query,
    intervalMs: 60_000,
    persistEnabled: true,
    syncEnabled: false,
  });
  assert.equal(started.started, true);
  assert.equal(started.connectsDatabase, true);
  assert.equal(stopDelhiveryTrackingScheduler().stopped, true);

  const server = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  assert.equal(server.includes("runTrackingCycle"), false);
  assert.match(server, /startProductionDelhiveryTrackingScheduler/);
  assert.match(server, /commerce\.service\.js/);
});

test("due query failures are surfaced safely without provider calls", async () => {
  const repo = createTrackingShipmentRepository(async () => {
    throw Object.assign(new Error("connection refused"), { code: "ECONNREFUSED" });
  });
  await assert.rejects(() => repo.loadDueRows(), (error) => error.code === "TRACKING_DUE_QUERY_FAILED");
});
