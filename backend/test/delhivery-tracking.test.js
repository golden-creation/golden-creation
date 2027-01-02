import assert from "node:assert/strict";
import test from "node:test";
import { createDelhiveryAdminHandlers, requireShippingAccess } from "../controllers/delhivery-admin.controller.js";
import { addIstCalendarDays, buildPickupRequest, createPickupRequest, istPickupCalendarDate } from "../services/delhivery-pickup.js";
import { applyTrackingEvents, parseTrackingResponse, runTrackingCycle, shouldPoll, trackWaybills } from "../services/delhivery-tracking.js";

const shipment = { awbNumber: "AWB1", bookingStatus: "booked", pickupLocation: "Warehouse" };
const pickup = { pickupLocation: "Warehouse", pickupDate: addIstCalendarDays(istPickupCalendarDate(), 1), pickupTime: "18:30:00", expectedPackageCount: 1, shipments: [shipment] };
const env = { NODE_ENV: "test", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "staging", DELHIVERY_STAGING_API_TOKEN: "staging-secret", DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com" };

test("pickup requests use only documented fields and do not retry", async () => {
  const payload = buildPickupRequest(pickup);
  assert.deepEqual(Object.keys(payload).sort(), ["expected_package_count", "pickup_date", "pickup_location", "pickup_time"]);
  assert.throws(() => buildPickupRequest({ ...pickup, pickupLocation: "" }), /location/);
  assert.throws(() => buildPickupRequest({ ...pickup, pickupDate: "04-12-2026" }), /date/);
  assert.throws(() => buildPickupRequest({ ...pickup, pickupTime: "6pm" }), /time/);
  assert.throws(() => buildPickupRequest({ ...pickup, shipments: [{ ...shipment, awbNumber: "" }] }), /AWB/);
  assert.throws(() => buildPickupRequest({ ...pickup, shipments: [{ ...shipment, bookingStatus: "cancelled" }] }), /cancelled/);
  assert.throws(() => buildPickupRequest({ ...pickup, activeRequest: true }), /open pickup/);
  let calls = 0;
  // Source gate closed: even with fetchImpl, create stays not_sent unless isolated fake marker is used.
  const gated = await createPickupRequest(pickup, { env, fetchImpl: async () => { calls += 1; throw Object.assign(new Error("aborted"), { name: "AbortError" }); } });
  assert.equal(calls, 0);
  assert.equal(gated.outcome, "not_sent");
  assert.equal(gated.errorCode, "PICKUP_EXECUTION_DISABLED");
  assert.equal(gated.pickedUp, false);
  assert.equal(gated.changesOrder, false);
  assert.equal(gated.providerRequest, false);
  const disabled = await createPickupRequest(pickup, { env: { ...env, DELHIVERY_ENABLED: "false" }, fetchImpl: () => { throw new Error("network"); } });
  assert.equal(disabled.outcome, "not_sent");
});

test("tracking preserves unknown statuses and ignores duplicate or older events", () => {
  const parsed = parseTrackingResponse({ ShipmentData: [{ Shipment: { AWB: "AWB1", Status: { Status: "In Transit", StatusType: "UD" }, ExpectedDeliveryDate: "2026-12-06", Scans: [{ ScanDetail: { Scan: "Manifested", ScanType: "PP", ScanDateTime: "2026-12-03T09:00:00", ScannedLocation: "Warehouse" } }, { ScanDetail: { Scan: "In Transit", ScanType: "UD", ScanDateTime: "2026-12-03T12:00:00", ScannedLocation: "Delhi" } }] } }, { Shipment: { AWB: "AWB2", Status: { Status: "Mystery", StatusType: "ZZ" }, Scans: [] } }] });
  assert.equal(parsed[1].statusType, "unknown");
  const applied = applyTrackingEvents(parsed[0].events, [{ ...parsed[0].events[1] }, { awb: "AWB1", rawStatus: "RTO", statusType: "RTO", scannedAt: "2026-12-04T09:00:00", location: "Delhi" }, { awb: "AWB1", rawStatus: "Old", statusType: "UD", scannedAt: "2026-12-02T09:00:00", location: "Warehouse" }]);
  assert.equal(applied.events.length, 4);
  assert.equal(applied.current.statusType, "RTO");
  assert.equal(applied.returnLane, true);
  assert.equal(applied.returnCompleted, false);
  assert.equal(applied.returned, false);
  assert.equal(applied.delivered, false);
  assert.equal(shouldPoll("DL"), false);
  assert.equal(shouldPoll("DL", "", { allowTerminalReconcile: true, lastTrackedAt: "2026-12-01T00:00:00.000Z", nowMs: Date.parse("2026-12-15T12:00:00.000Z") }), true);
  assert.equal(shouldPoll("RTO"), true);
  assert.equal(shouldPoll("RTO", "2026-12-06T10:00:00"), false);
  assert.equal(shouldPoll("UD"), true);
  assert.throws(() => parseTrackingResponse({ nope: true }), /invalid/);
});

test("tracking requests stay bounded and the scheduler stays off", async () => {
  let address = "";
  const rows = await trackWaybills(["AWB1", "AWB2"], { env, fetchImpl: async (url) => { address = String(url); return { ok: true, status: 200, text: async () => JSON.stringify({ ShipmentData: [] }) }; } });
  assert.equal(rows.length, 0);
  assert.equal(address.includes("waybill=AWB1%2CAWB2") || address.includes("waybill=AWB1,AWB2"), true);
  assert.equal(address.includes("staging-secret"), false);
  await assert.rejects(() => trackWaybills([], { env, fetchImpl: async () => { throw new Error("network"); } }), /1 and 50/);
  assert.equal((await runTrackingCycle({ env })).reason, "disabled");
  const row = { ownerId: "", expiresAt: "1970-01-01 00:00:00" };
  const query = async (sql, params = []) => {
    if (sql.startsWith("INSERT")) {
      const [owner, expires, current] = params;
      if (!row.ownerId || row.expiresAt <= current) { row.ownerId = owner; row.expiresAt = expires; }
      return [];
    }
    if (sql.startsWith("UPDATE")) { if (params[0] === row.ownerId) row.expiresAt = "1970-01-01 00:00:00"; return []; }
    return [row];
  };
  const enabled = { ...env, DELHIVERY_TRACKING_ENABLED: "true", DELHIVERY_TRACKING_TEST: "1", DELHIVERY_TRACKING_OWNER: "one" };
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const first = runTrackingCycle({ env: enabled, query, due: [{ awb: "AWB1", statusType: "RTO" }], fetchImpl: () => gate.then(() => ({ ok: true, status: 200, text: async () => "{\"ShipmentData\":[]}" })) });
  await new Promise((resolve) => setImmediate(resolve));
  const second = await runTrackingCycle({ env: { ...enabled, DELHIVERY_TRACKING_OWNER: "two" }, query, due: [{ awb: "AWB1", statusType: "RTO" }], fetchImpl: async () => ({ ok: true, status: 200, text: async () => "{\"ShipmentData\":[]}" }) });
  assert.equal(second.reason, "overlap");
  release();
  await first;
  row.expiresAt = "1970-01-01 00:00:00";
  const recovered = await runTrackingCycle({ env: { ...enabled, DELHIVERY_TRACKING_OWNER: "two" }, query, due: [], fetchImpl: async () => ({ ok: true, status: 200, text: async () => "{\"ShipmentData\":[]}" }) });
  assert.equal(recovered.ran, true);
});

test("pickup and tracking previews do not mutate orders", async () => {
  const denied = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  requireShippingAccess({ admin: { id: 2, role: "staff", permissions: ["orders"] } }, denied, () => {});
  assert.equal(denied.statusCode, 403);
  const statements = [];
  const handlers = createDelhiveryAdminHandlers({ env: { DELHIVERY_ENABLED: "false", DELHIVERY_TRACKING_ENABLED: "false" }, query: async (sql) => { statements.push(sql); return []; } });
  const preview = { body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await handlers.pickupPreview({ admin: { id: 1, role: "super admin" }, body: pickup }, preview);
  assert.equal(preview.body.pickedUp, false);
  assert.equal(statements.length, 0);
  const tracking = { body: null, json(body) { this.body = body; }, status() { return this; } };
  await handlers.trackingPreview({ admin: { id: 1, role: "super admin" }, body: { events: [{ awb: "AWB1", statusType: "DL", rawStatus: "Delivered", scannedAt: "2026-12-05T10:00:00", location: "Delhi" }] } }, tracking);
  assert.equal(tracking.body.changesOrder, false);
  assert.equal(tracking.body.mock, true);
});
