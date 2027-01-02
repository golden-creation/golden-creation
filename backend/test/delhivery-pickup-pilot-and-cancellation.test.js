/** Pickup pilot restriction and cancellation conflicts. Mocked repository and provider only. */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import db from "../config/db.js";
import { DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV as MANUAL, addIstCalendarDays, istPickupCalendarDate } from "../services/delhivery-pickup.js";
import { buildProductionPickupRequestDeps, previewAdminDelhiveryPickup, runAdminDelhiveryPickup } from "../services/delhivery-admin-pickup-flow.js";
import {
  DELHIVERY_PICKUP_PILOT_DATE_ENV as PILOT_DATE,
  DELHIVERY_PICKUP_PILOT_ORDER_NUMBER_ENV as PILOT_ORDER,
  DELHIVERY_PICKUP_PILOT_RESTRICTION_ENABLED,
  ISOLATED_UNRESTRICTED_PICKUP,
  readPickupPilotScope,
} from "../services/delhivery-pickup-pilot-scope.js";
import { CANCELLATION_PICKUP_CONFLICT_CODE as CONFLICT, findActiveShipmentPickupClaim } from "../services/delhivery-pickup-claim-guard.js";
import { reserveDurableCancellation } from "../services/delhivery-shipment-lifecycle.js";
import { executeAuthorizedShipmentCancellation } from "../services/delhivery-cancellation-operations.js";
import { cancelStoredOrder } from "../services/order-cancellation-store.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY as FACILITY } from "../services/delhivery-serviceability.js";
import { createDelhiveryAdminHandlers } from "../controllers/delhivery-admin.controller.js";
import { addFixtureManifest, addFixtureShipment, createEligibilityDb, eligibilityRows, fixtureOrder } from "./delhivery-pickup-eligibility-fixtures.js";

const DATE = addIstCalendarDays(istPickupCalendarDate(), 1);
const LATER = addIstCalendarDays(istPickupCalendarDate(), 2);
const ADMIN = { id: 7, role: "operations", permissions: ["shipping"] };
const SCOPE = { [PILOT_ORDER]: "1050", [PILOT_DATE]: DATE };

const env = (flags = SCOPE) => ({
  NODE_ENV: "production", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "production",
  DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com", DELHIVERY_PRODUCTION_API_TOKEN: "fake-production-token-pilot",
  DELHIVERY_ORIGIN_PIN: "122011", DELHIVERY_PICKUP_LOCATION: FACILITY, DELHIVERY_TIMEOUT_MS: "10000", [MANUAL]: "true", ...flags,
});
const body = (o = {}) => ({ pickupLocation: FACILITY, pickupDate: DATE, pickupTime: "13:00:00", manifestReference: "GC-MF-PILOT", shipmentIds: [50], ...o });
const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });

function harness(flags, extra = {}) {
  const store = createEligibilityDb();
  addFixtureManifest(store, 1, "GC-MF-PILOT");
  addFixtureShipment(store, { id: 50 });
  addFixtureShipment(store, { id: 51 });
  const h = { store, calls: 0, writes: 0, beforeClaim: null };
  const query = async (sql, params = []) => {
    const text = String(sql).trim();
    const rows = eligibilityRows(store, text, params);
    if (rows) return rows;
    if (text.includes("information_schema.COLUMNS")) return [{ columnName: "active_facility_date_key" }];
    if (text.includes("information_schema.STATISTICS")) return [{ indexName: "uq_delhivery_pickup_active_facility_date" }];
    if (text.includes("FROM delhivery_manifests")) return store.manifests;
    if (text.includes("FROM delhivery_shipments")) {
      return store.shipments.filter((s) => params.includes(s.id)).map((s) => ({
        id: s.id, orderId: s.order_id, orderNumber: s.order_number, awbNumber: s.awb_number,
        bookingStatus: s.booking_status, pickupLocation: s.pickup_location, parcelReference: s.parcel_reference,
      }));
    }
    if (text.includes("FROM delhivery_pickup_requests")) {
      return store.pickups.filter((p) => p.pickup_date === params[1]).map((p) => ({ id: p.id, requestReference: p.request_reference, requestStatus: p.request_status }));
    }
    h.writes += 1;
    if (text.startsWith("INSERT INTO delhivery_pickup_requests")) {
      store.pickups.push({ id: 10, request_reference: params[0], pickup_date: params[2], request_status: params[7] });
      return { insertId: 10, affectedRows: 1 };
    }
    if (text.startsWith("INSERT INTO delhivery_pickup_shipments")) store.pickupShipments.push({ pickup_request_id: params[0], shipment_id: params[1] });
    if (text.startsWith("UPDATE delhivery_pickup_requests")) store.pickups[0].request_status = params[0];
    return { affectedRows: 1 };
  };
  h.query = query;
  h.deps = buildProductionPickupRequestDeps({
    env: env(flags), query, readConfig: () => ({ pickupLocation: FACILITY }),
    runTransaction: async (work) => { if (h.beforeClaim) { h.beforeClaim(); h.beforeClaim = null; } return work(query); },
    providerTransport: async () => { h.calls += 1; return { ok: true, status: 200, text: async () => JSON.stringify({ pickup_id: 900100 }) }; },
    ...extra,
  });
  h.submit = (o) => runAdminDelhiveryPickup({ admin: ADMIN, body: body(o) }, h.deps);
  h.preview = (o) => previewAdminDelhiveryPickup({ admin: ADMIN, body: body(o) }, h.deps);
  return h;
}

function assertRefused(h, result, code) {
  assert.equal(result.httpStatus, 403, result.body.code);
  assert.equal(result.body.code, code);
  assert.equal(result.body.providerRequest, false);
  assert.equal(h.calls, 0);
  assert.equal(h.writes, 0);
}

test("the authorized pilot order and date submit once", async () => {
  assert.equal(DELHIVERY_PICKUP_PILOT_RESTRICTION_ENABLED, true);
  const h = harness();
  const preview = await h.preview();
  assert.equal(preview.body.executionEnabled, true);
  assert.deepEqual(preview.body.pilotScope, { authorized: true, orderNumber: "1050", pickupDate: DATE });
  const result = await h.submit();
  assert.equal(result.httpStatus, 201, result.body.code);
  assert.equal((await h.submit({ pickupTime: "15:00:00" })).body.code, "PICKUP_DUPLICATE");
  assert.equal((await h.submit({ pickupDate: LATER })).body.code, "PICKUP_SHIPMENT_ALREADY_CLAIMED");
  assert.equal(h.calls, 1);
});

test("manual pickup stays closed without a valid single-order pilot scope", async () => {
  assertRefused(...await run({}, "PICKUP_PILOT_SCOPE_REQUIRED"));
  for (const flags of [
    { [PILOT_ORDER]: "1050" }, { [PILOT_DATE]: DATE },
    { ...SCOPE, [PILOT_ORDER]: "1050,1051" }, { ...SCOPE, [PILOT_ORDER]: "*" }, { ...SCOPE, [PILOT_ORDER]: ["1050"] },
    { ...SCOPE, [PILOT_ORDER]: "106" }, { ...SCOPE, [PILOT_ORDER]: "108" },
    { ...SCOPE, [PILOT_DATE]: `${DATE},${LATER}` }, { ...SCOPE, [PILOT_DATE]: "2027-02-30" },
  ]) {
    assert.equal(readPickupPilotScope(flags).code, "PICKUP_PILOT_SCOPE_INVALID");
    assertRefused(...await run(flags, "PICKUP_PILOT_SCOPE_INVALID"));
  }
  async function run(flags, code) { const h = harness(flags); return [h, await h.submit(), code]; }
});

test("other orders, other dates and batches are refused in preview and submit", async () => {
  for (const [o, code] of [
    [{ shipmentIds: [51] }, "PICKUP_PILOT_ORDER_NOT_AUTHORIZED"],
    [{ pickupDate: LATER }, "PICKUP_PILOT_DATE_NOT_AUTHORIZED"],
    [{ shipmentIds: [50, 51] }, "PICKUP_PILOT_SINGLE_SHIPMENT_REQUIRED"],
  ]) {
    const h = harness();
    assertRefused(h, await h.preview(o), code);
    assertRefused(h, await h.submit(o), code);
  }
});

test("request data and the production builder cannot widen the pilot", async () => {
  const forged = { ...SCOPE, env: SCOPE, pilotScope: { authorized: true }, isolatedUnrestrictedPickup: true, isolatedFakePickup: true, automaticPickup: false };
  const h = harness({}, { isolatedUnrestrictedPickup: ISOLATED_UNRESTRICTED_PICKUP });
  assert.equal(h.deps.isolatedUnrestrictedPickup, undefined);
  assertRefused(h, await h.submit(forged), "PICKUP_PILOT_SCOPE_REQUIRED");
  h.deps.isolatedUnrestrictedPickup = "true";
  assertRefused(h, await h.submit(forged), "PICKUP_PILOT_SCOPE_REQUIRED");

  const controller = fs.readFileSync(new URL("../controllers/delhivery-admin.controller.js", import.meta.url), "utf8");
  assert.doesNotMatch(controller, /ISOLATED_UNRESTRICTED_PICKUP|isolatedUnrestrictedPickup|ISOLATED_FAKE_PICKUP|isolatedFakePickup/);
  const handlers = createDelhiveryAdminHandlers({ env: env({}), query: h.query });
  const r = res();
  await handlers.pickupRequest({ admin: ADMIN, body: body(forged) }, r);
  assert.equal(r.statusCode, 403);
  assert.equal(r.body.code, "PICKUP_PILOT_SCOPE_REQUIRED");
});

test("pilot scope is rechecked under lock and never opens the gate", async () => {
  const h = harness();
  h.beforeClaim = () => { h.deps.env[PILOT_DATE] = LATER; };
  assertRefused(h, await h.submit(), "PICKUP_PILOT_DATE_NOT_AUTHORIZED");
  const off = harness({ ...SCOPE, [MANUAL]: "false" });
  assertRefused(off, await off.submit(), "PICKUP_EXECUTION_DISABLED");
});

test("preview without a pilot stays read-only and automatic pickup is refused", async () => {
  const h = harness({});
  const preview = await h.preview({ shipmentIds: [50, 51] });
  assert.equal(preview.httpStatus, 200);
  assert.equal(preview.body.executionEnabled, false);
  assert.equal(preview.body.code, "PICKUP_PILOT_SCOPE_REQUIRED");
  assert.equal(preview.body.pilotScope.authorized, false);
  const auto = harness(SCOPE, { automaticPickup: true });
  assertRefused(auto, await auto.submit({ automaticPickup: false }), "PICKUP_PILOT_MANUAL_ONLY");
  const scheduler = fs.readFileSync(new URL("../services/delhivery-pickup-scheduler.js", import.meta.url), "utf8");
  assert.match(scheduler, /automaticPickup: true/);
});

const SHIPMENT = { id: 50, orderId: 1050, orderNumber: "1050", awbNumber: "48351010000050", bookingReference: "B50", bookingStatus: "booked", providerStatus: "UD", rawStatus: "Manifested", shipmentType: "forward" };
const claimRow = (request_status, provider_duplicates = 0) => ({ id: 10, request_reference: "PU-FIXTURE", request_status, provider_duplicates });
const ACTIVE = [claimRow("requested"), claimRow("reconciliation_required"), claimRow("unknown"), claimRow("failed", 1)];
const RELEASED = [[], [claimRow("failed")], [claimRow("resolved_absent")]];

function connection(claims, order = fixtureOrder(1050)) {
  const state = { sql: [], writes: [], commits: 0, rollbacks: 0 };
  const conn = {
    beginTransaction: (cb) => cb(), commit: (cb) => { state.commits += 1; cb(); }, rollback: (cb) => { state.rollbacks += 1; cb(); },
    release() {}, destroy() {},
    query(sql, params, cb) {
      const text = String(sql).replace(/\s+/g, " ").trim();
      state.sql.push(text);
      if (/^(INSERT|UPDATE)/.test(text)) { state.writes.push(text); return cb(null, { insertId: 1, affectedRows: 1 }); }
      if (text.includes("FROM delhivery_pickup_shipments")) return claims instanceof Error ? cb(claims) : cb(null, claims);
      if (text.startsWith("SELECT * FROM orders")) return cb(null, [order]);
      if (text.includes("FROM delhivery_shipments")) {
        return cb(null, [{ id: 50, order_id: 1050, order_number: "1050", awb_number: SHIPMENT.awbNumber, booking_reference: "B50", booking_status: "booked", provider_status: "UD", shipment_type: "forward" }]);
      }
      if (text.includes("FROM delhivery_tracking_events")) return cb(null, [{ raw_status: "Manifested" }]);
      return cb(null, []);
    },
  };
  state.getConnection = (cb) => cb(null, conn);
  return state;
}

async function cancelOrder(state, o = {}) {
  const original = db.getConnection;
  db.getConnection = state.getConnection;
  try { return await cancelStoredOrder({ orderId: 1050, reason: "Fixture reason", ...o }); } finally { db.getConnection = original; }
}

function assertLockedFirst(state) {
  assert.match(state.sql[0], /FOR UPDATE$/);
  assert.ok(state.sql.findIndex((s) => s.includes("FROM delhivery_pickup_shipments")) > 0);
}

test("shipment cancellation refuses an active pickup claim without side effects", async () => {
  for (const claim of ACTIVE) {
    const state = connection([claim]);
    let calls = 0;
    const result = await executeAuthorizedShipmentCancellation(SHIPMENT, { confirm: true, adminId: 7 }, {
      env: env({}), persistence: state, injectedTestExecution: true, fetchImpl: async () => { calls += 1; },
    });
    assert.equal(result.code, CONFLICT);
    assert.match(result.message, /PU-FIXTURE/);
    assert.equal(result.reservationWritten, false);
    assert.equal(result.cancelled, false);
    assert.equal(calls, 0);
    assert.deepEqual(state.writes, []);
    assert.equal(state.rollbacks, 1);
    assertLockedFirst(state);
  }
  const state = connection([claimRow("requested")]);
  const handlers = createDelhiveryAdminHandlers({ query: async () => [SHIPMENT], env: { NODE_ENV: "test" }, cancellationPersistence: state, cancellationTestExecution: true });
  const r = res();
  await handlers.cancel({ params: { id: "50" }, body: { confirm: true }, admin: { id: 7 } }, r);
  assert.equal(r.statusCode, 409);
  assert.equal(r.body.code, CONFLICT);
  assert.match(r.body.message, /Nothing was cancelled/);
});

test("order cancellation refuses an active pickup claim before any write", async () => {
  for (const claim of ACTIVE) {
    for (const [order_status, resolution] of [["Processing", ""], ["Pending", "carrier_intercepted"]]) {
      const state = connection([claim], fixtureOrder(1050, "1050", { order_status }));
      const result = await cancelOrder(state, { resolution });
      assert.equal(result.statusCode, 409);
      assert.equal(result.code, CONFLICT);
      assert.match(result.message, /PU-FIXTURE/);
      assert.deepEqual(state.writes, []);
      assert.equal(state.rollbacks, 1);
      assertLockedFirst(state);
    }
  }
});

test("cancellation proceeds when no active claim exists", async () => {
  const missing = Object.assign(new Error("missing"), { code: "ER_NO_SUCH_TABLE" });
  for (const claims of [...RELEASED, missing]) {
    const shipment = connection(claims);
    assert.equal((await reserveDurableCancellation(SHIPMENT, { confirm: true, adminId: 7 }, shipment)).code, "CANCELLATION_RESERVED");
    const order = connection(claims);
    assert.equal((await cancelOrder(order)).ok, true);
    assert.equal(order.commits, 1);
  }
  const shipped = connection([claimRow("requested")], fixtureOrder(1050, "1050", { order_status: "In Transit" }));
  assert.equal((await cancelOrder(shipped, { resolution: "carrier_intercepted" })).ok, true);
});

test("cancellation fails closed when claims cannot be read", async () => {
  const failure = Object.assign(new Error("denied"), { code: "ER_TABLEACCESS_DENIED_ERROR" });
  const shipment = connection(failure);
  assert.equal((await reserveDurableCancellation(SHIPMENT, { confirm: true, adminId: 7 }, shipment)).ok, false);
  assert.deepEqual(shipment.writes, []);
  const order = connection(failure);
  await assert.rejects(cancelOrder(order), /denied/);
  assert.deepEqual(order.writes, []);
  await assert.rejects(findActiveShipmentPickupClaim(async () => undefined, 50), { code: "CANCELLATION_PICKUP_CHECK_FAILED" });
});
