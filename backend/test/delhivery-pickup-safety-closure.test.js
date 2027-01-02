/** Pickup operational safety closure. Mocked repository and provider only. */
import assert from "node:assert/strict";
import test from "node:test";

import {
  DELHIVERY_AUTHORIZED_PICKUP_AWB as HELD_AWB,
  DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE as HELD_MANIFEST,
  DELHIVERY_AUTOMATIC_PICKUP_RUNTIME_ENABLED_ENV as AUTO,
  DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE as HELD_REQUEST,
  DELHIVERY_PICKUP_GATE_CLOSED_ENV as KILL,
  DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV as MANUAL,
  addIstCalendarDays,
  classifyPickupResponse,
  isAutomaticPickupEnabled,
  isPickupExecutionEnabled,
  istPickupCalendarDate,
} from "../services/delhivery-pickup.js";
import { buildProductionPickupRequestDeps, previewAdminDelhiveryPickup, runAdminDelhiveryPickup } from "../services/delhivery-admin-pickup-flow.js";
import { ISOLATED_UNRESTRICTED_PICKUP } from "../services/delhivery-pickup-pilot-scope.js";
import { isValidPickupAwb, pickupHoldRefusal } from "../services/delhivery-pickup-eligibility.js";
import { loadOccupiedPickupDates, nextAutomaticPickupDate, startProductionDelhiveryPickupScheduler } from "../services/delhivery-pickup-scheduler.js";
import { describeAllowedPickupReconciliationActions, persistPickupReconciliation } from "../services/delhivery-pickup-reconciliation.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY as FACILITY } from "../services/delhivery-serviceability.js";
import { createDelhiveryAdminHandlers, requireShippingAccess } from "../controllers/delhivery-admin.controller.js";
import { addFixtureManifest, addFixtureShipment, createEligibilityDb, eligibilityRows } from "./delhivery-pickup-eligibility-fixtures.js";

const DATE = addIstCalendarDays(istPickupCalendarDate(), 1);
const LATER = addIstCalendarDays(istPickupCalendarDate(), 2);
const ADMIN = { id: 7, role: "operations", permissions: ["shipping"] };
const ACTIVE = ["requested", "reconciliation_required"];
const DUPLICATE = { error: { code: 669, message: "A Pickup Request Already Exist" }, pickup_id: 800001, pr_exist: true, status: true, success: false };

const env = (flags = { [MANUAL]: "true" }) => ({
  NODE_ENV: "production", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "production",
  DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com", DELHIVERY_PRODUCTION_API_TOKEN: "fake-production-token-safety",
  DELHIVERY_ORIGIN_PIN: "122011", DELHIVERY_PICKUP_LOCATION: FACILITY, DELHIVERY_TIMEOUT_MS: "10000", ...flags,
});
const body = (o = {}) => ({ pickupLocation: FACILITY, pickupDate: DATE, pickupTime: "13:00:00", manifestReference: "GC-MF-SAFE", shipmentIds: [50], ...o });
const reply = (payload, status = 200) => ({ ok: status < 300, status, text: async () => JSON.stringify(payload) });

function harness({ respond = (n) => reply({ pickup_id: 900000 + n }), flags } = {}) {
  const db = createEligibilityDb();
  addFixtureManifest(db, 1, "GC-MF-SAFE");
  addFixtureManifest(db, 2, "GC-MF-OTHER");
  const one = addFixtureShipment(db, { id: 50 });
  const two = addFixtureShipment(db, { id: 51 });
  const calls = [];
  const tx = [];
  const h = { db, one, two, calls, tx, beforeClaim: null };
  const query = async (sql, params = []) => {
    const text = String(sql).trim();
    const rows = eligibilityRows(db, text, params);
    if (rows) return rows;
    if (text.includes("information_schema.COLUMNS")) return [{ columnName: "active_facility_date_key" }];
    if (text.includes("information_schema.STATISTICS")) return [{ indexName: "uq_delhivery_pickup_active_facility_date" }];
    if (text.includes("FROM delhivery_manifests")) return db.manifests.filter((m) => m.manifest_reference === params[0]);
    if (text.includes("FROM delhivery_shipments")) {
      return db.shipments.filter((s) => params.includes(s.id) && s.booking_status !== "packing_saved").map((s) => ({
        id: s.id, orderId: s.order_id, orderNumber: s.order_number, awbNumber: s.awb_number,
        bookingStatus: s.booking_status, pickupLocation: s.pickup_location, parcelReference: s.parcel_reference,
      }));
    }
    if (text.includes("FROM delhivery_pickup_requests")) {
      return db.pickups.filter((p) => p.pickup_location === params[0] && p.pickup_date === params[1] && ACTIVE.includes(p.request_status))
        .map((p) => ({ id: p.id, requestReference: p.request_reference, requestStatus: p.request_status }));
    }
    if (text.startsWith("INSERT INTO delhivery_pickup_requests")) {
      const id = db.pickups.length + 10;
      db.pickups.push({ id, request_reference: params[0], pickup_location: params[1], pickup_date: params[2], expected_package_count: params[4], manifest_reference: params[5], provider_reference: params[6], request_status: params[7] });
      return { insertId: id, affectedRows: 1 };
    }
    if (text.startsWith("INSERT INTO delhivery_pickup_shipments")) { db.pickupShipments.push({ pickup_request_id: params[0], shipment_id: params[1] }); return { affectedRows: 1 }; }
    if (text.startsWith("INSERT INTO delhivery_pickup_attempts")) { db.pickupAttempts.push({ pickup_request_id: params[0], attempt_status: params[1], error_code: params[2] }); return { affectedRows: 1 }; }
    if (text.startsWith("UPDATE delhivery_pickup_requests")) {
      assert.ok(text.includes(`request_reference <> '${HELD_REQUEST}'`));
      const row = db.pickups.find((p) => p.id === params.at(-1));
      if (text.includes("SET request_status = 'failed'")) row.request_status = "failed";
      else [row.request_status, row.provider_reference] = params;
      return { affectedRows: 1 };
    }
    throw new Error(`Unexpected SQL: ${text}`);
  };
  let chain = Promise.resolve();
  const runTransaction = (work) => {
    const next = chain.then(async () => {
      if (h.beforeClaim) { const fn = h.beforeClaim; h.beforeClaim = null; fn(); }
      return work((sql, params) => { tx.push(String(sql).trim()); return query(sql, params); });
    });
    chain = next.catch(() => {});
    return next;
  };
  h.query = query;
  h.deps = buildProductionPickupRequestDeps({
    env: env(flags), query, runTransaction, readConfig: () => ({ pickupLocation: FACILITY }),
    providerTransport: async (_url, init) => { calls.push(JSON.parse(init.body)); return respond(calls.length); },
  });
  // Multi-shipment coverage. The pilot restriction has its own tests.
  h.deps.isolatedUnrestrictedPickup = ISOLATED_UNRESTRICTED_PICKUP;
  h.submit = (o, admin = ADMIN) => runAdminDelhiveryPickup({ admin, body: body(o) }, h.deps);
  h.preview = (o, admin = ADMIN) => previewAdminDelhiveryPickup({ admin, body: body(o) }, h.deps);
  return h;
}

function claim(h, status, { shipmentId = 50, date = LATER, ref = "PU-EXISTING", error } = {}) {
  const id = 500 + h.db.pickups.length;
  h.db.pickups.push({ id, request_reference: ref, pickup_location: FACILITY, pickup_date: date, request_status: status });
  h.db.pickupShipments.push({ pickup_request_id: id, shipment_id: shipmentId });
  if (error) h.db.pickupAttempts.push({ pickup_request_id: id, attempt_status: status, error_code: error });
}

async function refused(mutate, code, o = {}) {
  const h = harness();
  mutate(h);
  const before = h.db.pickups.length;
  for (const run of [h.preview, h.submit]) {
    const result = await run(o);
    assert.equal(result.body.code, code, result.body.message);
    assert.equal(result.body.ok, false);
    assert.equal(result.body.providerRequest, false);
  }
  assert.equal(h.calls.length, 0);
  assert.equal(h.db.pickups.length, before);
}

const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });

test("pickup preview and submit require shipping authorization", async () => {
  const h = harness();
  for (const admin of [null, {}, { id: 7 }, { id: 7, role: "staff", permissions: ["orders"] }, { id: 0, role: "super admin" }]) {
    for (const run of [h.preview, h.submit]) {
      const result = await run({ role: "super admin", permissions: ["shipping"] }, admin);
      assert.equal(result.httpStatus, 403);
      assert.equal(result.body.code, "ADMIN_UNAUTHORIZED");
    }
  }
  const handlers = createDelhiveryAdminHandlers({ env: env(), query: h.query });
  const r = res();
  await handlers.pickupPreview({ admin: { id: 9, role: "staff", permissions: [] }, body: body() }, r);
  assert.equal(r.statusCode, 403);
  const denied = res();
  requireShippingAccess({ admin: { id: 9, role: "staff", permissions: [] } }, denied, () => assert.fail("denied"));
  assert.equal(denied.statusCode, 403);
  assert.equal(h.db.statements.length, 0);
  assert.equal((await h.preview({}, { id: 1, role: "super admin" })).httpStatus, 200);
});

test("controller preview reads stored rows and writes nothing", async () => {
  const h = harness();
  const handlers = createDelhiveryAdminHandlers({ env: env({}), query: h.query });
  const r = res();
  await handlers.pickupPreview({ admin: ADMIN, body: body({ shipmentIds: [50, 51] }) }, r);
  assert.equal(r.statusCode, 200, r.body.code);
  assert.equal(r.body.expected_package_count, 2);
  assert.equal(r.body.executionEnabled, false);
  assert.equal(r.body.code, "PICKUP_EXECUTION_DISABLED");
  assert.deepEqual(r.body.shipments.map((s) => s.awbNumber), [h.one.shipment.awb_number, h.two.shipment.awb_number]);
  assert.equal(h.db.pickups.length, 0);
  assert.ok(h.db.statements.every((s) => !s.includes("FOR UPDATE")));
});

test("tampered browser shipment data is ignored or refused", async () => {
  const forged = { id: 50, bookingStatus: "booked", providerStatus: "Manifested", paymentStatus: "Paid", packingSaved: true, pickupLocation: FACILITY };
  const extra = { shipments: [forged], order: { payment_status: "Paid" }, paymentStatus: "Paid", packingSaved: true, eligible: true, activeRequest: false };
  await refused((h) => { h.one.order.payment_status = "Pending"; }, "PREPAID_UNCONFIRMED", extra);
  await refused((h) => { h.one.shipment.booking_status = "cancelled"; }, "PICKUP_INELIGIBLE", extra);
  await refused((h) => { h.db.events = []; }, "PICKUP_MANIFESTED_STATE_UNCONFIRMED", extra);
  await refused((h) => claim(h, "requested"), "PICKUP_SHIPMENT_ALREADY_CLAIMED", extra);
  await refused(() => {}, "PICKUP_SHIPMENT_NOT_AUTHORIZED", { shipmentIds: undefined, shipments: [forged] });
  await refused(() => {}, "PICKUP_SHIPMENT_NOT_AUTHORIZED", { shipmentIds: [50, "x"] });
  await refused(() => {}, "PICKUP_SHIPMENT_NOT_AUTHORIZED", { shipmentIds: [true] });
  await refused(() => {}, "PICKUP_COUNT_MISMATCH", { expectedPackageCount: 9 });
  await refused(() => {}, "PICKUP_CLIENT_DATA_CONFLICT", { shipments: [{ id: 50, awbNumber: "48351010000000" }] });
  await refused(() => {}, "PICKUP_CLIENT_DATA_CONFLICT", { shipments: [{ id: 50, orderNumber: "999" }] });
  await refused(() => {}, "PICKUP_CLIENT_DATA_CONFLICT", { shipments: [{ id: 51 }] });
  await refused(() => {}, "PICKUP_CLIENT_DATA_CONFLICT", { awb: "48351010000000" });
  await refused(() => {}, "PICKUP_DATE_PAST", { pickupDate: "2026-01-01", now: "2025-12-31" });
});

test("payment eligibility comes from the stored order", async () => {
  const order = (o) => (h) => Object.assign(h.one.order, o);
  await refused(order({ payment_status: "Authorized" }), "AUTHORIZED_PAYMENT_UNCONFIRMED");
  await refused(order({ payment_status: "Refunded" }), "PREPAID_UNCONFIRMED");
  await refused(order({ amount_paid: "0.00" }), "PREPAID_UNCONFIRMED");
  await refused(order({ payment_method: "Cash" }), "PAYMENT_UNSUPPORTED");
  await refused((h) => { h.one.shipment.payment_mode = "cod"; }, "PICKUP_PAYMENT_MISMATCH");
  const cod = { payment_method: "Full COD", payment_status: "Pending", amount_paid: "0.00", cod_due: "500.00" };
  await refused(order({ ...cod, payment_status: "Failed" }), "PICKUP_PAYMENT_INELIGIBLE");
  await refused(order({ ...cod, payment_status: "Paid" }), "PICKUP_PAYMENT_INELIGIBLE");
  await refused(order({ ...cod, zip_code: "700001" }), "NCR_COD_REJECTED");
  await refused(order({ ...cod, payment_method: "Partial COD" }), "ADVANCE_MISSING");
  await refused((h) => { order(cod)(h); Object.assign(h.one.shipment, { payment_mode: "cod", cod_amount: "400.00" }); }, "PICKUP_PAYMENT_MISMATCH");
  for (const o of [cod, { ...cod, payment_method: "Partial COD", payment_status: "Partially Paid", amount_paid: "100.00" }]) {
    const h = harness();
    order(o)(h);
    Object.assign(h.one.shipment, { payment_mode: "cod", cod_amount: "500.00" });
    const result = await h.submit();
    assert.equal(result.httpStatus, 201, result.body.code);
  }
});

test("saved packing, a valid booked AWB and a forward shipment are required", async () => {
  await refused((h) => { h.db.shipments = h.db.shipments.filter((s) => s !== h.one.packing); }, "PACKING_REQUIRED");
  await refused((h) => { h.one.packing.packed_weight_grams = 0; }, "PACKED_MEASUREMENTS_MISSING");
  await refused((h) => { h.one.packing.length_cm = "30.00"; }, "PACKING_MEASUREMENT_CONFLICT");
  await refused(() => {}, "SHIPMENT_SELECTION_INVALID", { shipmentIds: [100050] });
  for (const awb of ["MOCK-123456", "TEST123456", "12", "4835 1010"]) {
    assert.equal(isValidPickupAwb(awb), false);
    await refused((h) => { h.one.shipment.awb_number = awb; }, "PICKUP_INELIGIBLE");
  }
  await refused((h) => { h.one.shipment.booking_status = "booking_pending"; }, "PICKUP_INELIGIBLE");
  await refused((h) => { h.one.shipment.shipment_type = "reverse"; }, "PICKUP_SHIPMENT_TYPE_UNSUPPORTED");
  await refused((h) => { h.one.shipment.shipment_type = null; }, "PICKUP_SHIPMENT_TYPE_UNSUPPORTED");
  await refused((h) => { h.db.attempts[0].attempt_status = "reconciliation_required"; }, "ATTEMPT_UNRESOLVED");
  await refused((h) => { h.db.shipments.push({ ...h.one.shipment, id: 60, awb_number: "48351010000060" }); }, "DUPLICATE_BOOKING");
});

test("manifest must be active, matching and contain every shipment", async () => {
  await refused(() => {}, "MANIFEST_REQUIRED", { manifestReference: "" });
  await refused(() => {}, "MANIFEST_NOT_FOUND", { manifestReference: "GC-MF-NONE" });
  await refused(() => {}, "PICKUP_MANIFEST_MEMBERSHIP_INVALID", { manifestReference: "GC-MF-OTHER" });
  await refused((h) => { h.db.entries[1].manifest_id = 2; }, "PICKUP_MANIFEST_MEMBERSHIP_INVALID", { shipmentIds: [50, 51] });
  await refused((h) => { h.db.entries[0].entry_status = "removed"; }, "PICKUP_MANIFEST_MEMBERSHIP_INVALID");
  await refused((h) => { h.db.manifests[0].manifest_status = "closed"; }, "PICKUP_MANIFEST_INACTIVE");
  await refused((h) => { h.db.manifests[0].shipping_mode = "express"; }, "PICKUP_MANIFEST_MISMATCH");
  await refused((h) => { h.db.manifests[0].pickup_location = "Elsewhere"; }, "PICKUP_MANIFEST_MISMATCH");
});

test("manifested state is required and closed shipments are refused", async () => {
  const event = (raw_status, status_type) => (h) => h.db.events.push({ awb_number: h.one.shipment.awb_number, raw_status, status_type });
  await refused((h) => { h.db.events = []; }, "PICKUP_MANIFESTED_STATE_UNCONFIRMED");
  await refused(event("In Transit", "UD"), "PICKUP_SHIPMENT_NOT_MANIFESTED");
  await refused(event("Dispatched", "UD"), "PICKUP_SHIPMENT_NOT_MANIFESTED");
  await refused(event("Delivered", "DL"), "PICKUP_SHIPMENT_TERMINAL");
  await refused(event("In Transit", "RT"), "PICKUP_SHIPMENT_TERMINAL");
  await refused(event("Cancelled", "CN"), "PICKUP_SHIPMENT_TERMINAL");
  await refused((h) => { h.one.shipment.provider_status = "DL"; }, "PICKUP_SHIPMENT_TERMINAL");
  for (const operation_status of ["reserved", "confirmed", "reconciliation_required"]) {
    await refused((h) => h.db.cancellations.push({ id: 1, shipment_id: 50, operation_status }), "PICKUP_CANCELLATION_ACTIVE");
  }
  await refused((h) => { h.one.order.order_status = "Cancelled"; }, "ORDER_CANCELLED");
  await refused((h) => { h.one.order.order_status = "Delivered"; }, "ORDER_STATUS_INELIGIBLE");
  await refused((h) => { h.one.order.order_status = "Dispatched"; }, "ORDER_STATUS_INELIGIBLE");
  await refused((h) => { h.one.order.delivered_at = "2026-12-29"; }, "PICKUP_ORDER_CLOSED");
  await refused((h) => { h.one.order.order_number = h.one.shipment.order_number = "TEST-1"; }, "SYNTHETIC_ORDER_REJECTED");
  await refused((h) => { h.db.items = []; }, "ORDER_ITEMS_MISSING");
  const h = harness();
  h.db.cancellations.push({ id: 1, shipment_id: 50, operation_status: "rejected" });
  assert.equal((await h.submit()).httpStatus, 201);
});

test("existing pickups block the shipment on any date", async () => {
  for (const status of ["requested", "reconciliation_required", "unknown"]) await refused((h) => claim(h, status), "PICKUP_SHIPMENT_ALREADY_CLAIMED");
  await refused((h) => claim(h, "failed", { error: "PICKUP_DUPLICATE" }), "PICKUP_SHIPMENT_ALREADY_CLAIMED");
  await refused((h) => claim(h, "requested", { date: DATE }), "PICKUP_DUPLICATE");
  await refused((h) => claim(h, "requested", { date: DATE, shipmentId: 51 }), "PICKUP_DUPLICATE");
  for (const status of ["failed", "resolved_absent"]) {
    const h = harness();
    claim(h, status, { error: "PICKUP_EXECUTION_DISABLED" });
    assert.equal((await h.submit()).httpStatus, 201);
  }
});

test("eligibility is rechecked under locks before the claim is written", async () => {
  const ok = harness();
  assert.equal((await ok.submit()).httpStatus, 201);
  assert.match(ok.tx[0], /^SELECT \* FROM orders .* FOR UPDATE$/);
  assert.match(ok.tx[1], /FROM delhivery_shipments[\s\S]*FOR UPDATE$/);
  const insert = ok.tx.findIndex((s) => s.startsWith("INSERT INTO delhivery_pickup_requests"));
  assert.equal(ok.tx.slice(0, insert).filter((s) => s.endsWith("FOR UPDATE")).length, 6);

  const races = [
    [(h) => { h.one.order.order_status = "Cancelled"; }, "ORDER_CANCELLED"],
    [(h) => h.db.cancellations.push({ id: 1, shipment_id: 50, operation_status: "reserved" }), "PICKUP_CANCELLATION_ACTIVE"],
    [(h) => { h.db.entries[0].entry_status = "removed"; }, "PICKUP_MANIFEST_MEMBERSHIP_INVALID"],
    [(h) => claim(h, "requested"), "PICKUP_SHIPMENT_ALREADY_CLAIMED"],
    [(h) => { h.one.packing.packed_weight_grams = h.one.shipment.packed_weight_grams = 900; }, "PICKUP_STATE_CHANGED"],
  ];
  for (const [mutate, code] of races) {
    const h = harness();
    h.beforeClaim = () => mutate(h);
    assert.equal((await h.submit()).body.code, code);
    assert.equal(h.calls.length, 0);
    assert.ok(!h.tx.some((s) => s.startsWith("INSERT")));
  }
  const h = harness();
  h.deps.runTransaction = async () => { throw Object.assign(new Error("deadlock"), { code: "ER_LOCK_DEADLOCK" }); };
  assert.equal((await h.submit()).body.code, "PICKUP_CLAIM_CONFLICT");
});

test("concurrent claims dispatch once", async () => {
  for (const [other, code] of [[{ pickupTime: "15:00:00" }, "PICKUP_DUPLICATE"], [{ shipmentIds: [51] }, "PICKUP_DUPLICATE"], [{ pickupDate: LATER }, "PICKUP_SHIPMENT_ALREADY_CLAIMED"]]) {
    const h = harness();
    const results = await Promise.all([h.submit(), h.submit(other)]);
    assert.deepEqual(results.map((r) => r.httpStatus).sort(), [201, 409]);
    assert.ok(results.some((r) => r.body.code === code));
    assert.equal(h.calls.length, 1);
    assert.equal(h.db.pickups.length, 1);
  }
});

async function held(respond, code) {
  const h = harness({ respond });
  const result = await h.submit();
  assert.equal(result.httpStatus, 409);
  assert.equal(result.body.requestStatus, "reconciliation_required");
  assert.equal(result.body.reconciliationRequired, true);
  assert.equal(result.body.providerReference, null);
  assert.equal(result.body.retried, false);
  if (code) assert.equal(result.body.code, code);
  assert.equal(h.db.pickups[0].request_status, "reconciliation_required");
  assert.equal(h.db.pickups[0].provider_reference, null);
  assert.equal((await h.submit()).body.code, "PICKUP_DUPLICATE");
  assert.equal((await h.submit({ shipmentIds: [51] })).body.code, "PICKUP_DUPLICATE");
  assert.equal((await h.submit({ pickupDate: LATER })).body.code, "PICKUP_SHIPMENT_ALREADY_CLAIMED");
  assert.equal(h.calls.length, 1);
  return { h, result };
}

test("provider duplicate responses keep the claim in reconciliation", async () => {
  const { h, result } = await held(() => reply(DUPLICATE), "PICKUP_DUPLICATE");
  assert.equal(result.body.existingPickupId, "800001");
  assert.equal(result.body.created, false);
  assert.deepEqual(h.db.pickupAttempts.at(-1), { pickup_request_id: 10, attempt_status: "reconciliation_required", error_code: "PICKUP_DUPLICATE:800001" });
  for (const payload of [{ pr_exist: true }, { pr_exist: "true", pickup_id: 5 }, { error: { code: 669 } }, { error: "Pickup request already exists" }, { success: false, pickup_id: 5 }]) {
    await held(() => reply(payload), "PICKUP_DUPLICATE");
  }
  await held(() => reply({ message: "A Pickup Request Already Exist" }, 400), "PICKUP_DUPLICATE");
});

test("timeouts and ambiguous responses keep the claim without retry", async () => {
  await held(() => { throw Object.assign(new Error("aborted"), { name: "AbortError" }); }, "DELHIVERY_TIMEOUT");
  await held(() => { throw Object.assign(new Error("late"), { code: "DELHIVERY_LIVE_BLOCKED" }); });
  await held(() => reply({ success: true }), "PICKUP_RESPONSE_AMBIGUOUS");
  await held(() => reply({}, 503));
  for (const payload of [{ pickup_id: {} }, { pickup_id: true }, { pickup_id: 0 }, { pickup_id: 5, success: "false" }, { pickup_id: 5, error: "bad" }]) {
    assert.notEqual(classifyPickupResponse(payload).outcome, "requested");
  }
});

test("a claim is released only when nothing reached the provider", async () => {
  const h = harness();
  h.deps.providerTransport = undefined;
  const result = await h.submit();
  assert.equal(result.body.code, "DELHIVERY_LIVE_BLOCKED");
  assert.equal(h.db.pickups[0].request_status, "failed");
});

test("protected records stay protected", async () => {
  const rename = (n) => (h) => { h.one.order.order_number = h.one.shipment.order_number = n; };
  await refused(rename("106"), "ORDER_106_BLOCKED");
  await refused(rename("108"), "PICKUP_HISTORICAL_HOLD");
  await refused((h) => { h.one.order.order_number = "108"; }, "PICKUP_HISTORICAL_HOLD");
  await refused((h) => { h.one.shipment.awb_number = HELD_AWB; }, "PICKUP_HISTORICAL_HOLD");
  await refused((h) => { h.db.manifests[0].manifest_reference = HELD_MANIFEST; }, "PICKUP_HISTORICAL_HOLD", { manifestReference: HELD_MANIFEST });
  await refused((h) => claim(h, "failed", { ref: HELD_REQUEST }), "PICKUP_HISTORICAL_HOLD");
  assert.equal(pickupHoldRefusal({ requestReference: HELD_REQUEST }).code, "PICKUP_HISTORICAL_HOLD");
  const actions = describeAllowedPickupReconciliationActions({ id: 1, requestReference: HELD_REQUEST, requestStatus: "reconciliation_required" });
  assert.equal(actions.protectedHold, true);
  assert.equal(actions.canRetryPickup || actions.canPersistReconciliation || actions.canReleaseClaimBlindly, false);
  const persisted = await persistPickupReconciliation(async () => assert.fail("no write"), 1, {}, { adminId: 7 });
  assert.equal(persisted.ok, false);
});

test("runtime gates stay independent", async () => {
  for (const flags of [{}, { [AUTO]: "true" }, { [MANUAL]: "true", [AUTO]: "true", [KILL]: "true" }]) {
    const h = harness({ flags });
    assert.equal((await h.submit()).body.code, "PICKUP_EXECUTION_DISABLED");
    assert.equal((await h.preview()).body.executionEnabled, false);
    assert.equal(isAutomaticPickupEnabled(env(flags)), false);
  }
  const h = harness();
  assert.equal(isPickupExecutionEnabled(h.deps.env), true);
  assert.equal(startProductionDelhiveryPickupScheduler({ env: h.deps.env, query: h.query, runTransaction: h.deps.runTransaction }).started, false);
  assert.equal(isAutomaticPickupEnabled(env({ [MANUAL]: "true", [AUTO]: "true" })), true);
});

test("scheduler skips occupied dates and past windows", async () => {
  const dates = await loadOccupiedPickupDates(async () => [{ pickupDate: new Date(2027, 0, 5) }, { pickupDate: "2027-01-06" }], FACILITY);
  assert.deepEqual(dates, ["2027-01-05", "2027-01-06"]);
  const morning = new Date("2027-01-05T03:00:00Z");
  assert.equal(nextAutomaticPickupDate({ now: morning }), "2027-01-05");
  assert.equal(nextAutomaticPickupDate({ now: morning, occupiedDates: dates }), "2027-01-07");
  assert.equal(nextAutomaticPickupDate({ now: new Date("2027-01-05T09:00:00Z") }), "2027-01-06");
});
