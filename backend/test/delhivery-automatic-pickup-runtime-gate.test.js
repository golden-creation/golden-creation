/**
 * Independent automatic pickup runtime gate.
 * Manual pickup runtime must never start automatic pickup.
 * Mocked repository and provider transport only.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import {
  DELHIVERY_AUTHORIZED_PICKUP_AWB,
  DELHIVERY_AUTHORIZED_PICKUP_DATE,
  DELHIVERY_AUTOMATIC_PICKUP_RUNTIME_ENABLED_ENV as AUTO,
  DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE,
  DELHIVERY_PICKUP_CONTRACT,
  DELHIVERY_PICKUP_GATE_CLOSED_ENV as KILL,
  DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV as MANUAL,
  addIstCalendarDays,
  isAutomaticPickupEnabled,
  isAutomaticPickupRuntimeEnabled,
  isPickupExecutionEnabled,
  istPickupCalendarDate,
} from "../services/delhivery-pickup.js";
import {
  describeAutomaticPickupGate,
  runAutomaticPickupCycle,
  startProductionDelhiveryPickupScheduler,
  stopProductionDelhiveryPickupScheduler,
} from "../services/delhivery-pickup-scheduler.js";
import {
  buildProductionPickupRequestDeps,
  runAdminDelhiveryPickup,
} from "../services/delhivery-admin-pickup-flow.js";
import { legacyEligibilityRows } from "./delhivery-pickup-eligibility-fixtures.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY as FACILITY } from "../services/delhivery-serviceability.js";
import { createDelhiveryAdminHandlers } from "../controllers/delhivery-admin.controller.js";
import { isCancellationExecutionEnabled } from "../services/delhivery-shipment-lifecycle.js";
import { isReverseExecutionEnabled } from "../services/delhivery-returns-operations-f80.js";
import { isNdrExecutionEnabled } from "../services/delhivery-ndr-execution-gate.js";
import { isFinanceImportExecutionEnabled } from "../services/delhivery-finance-execution-gate.js";

const DATE = addIstCalendarDays(istPickupCalendarDate(), 1);
const ADMIN = { id: 7, role: "operations", permissions: ["shipping"] };
const ACTIVE = ["requested", "reconciliation_required"];

function env(flags = {}) {
  return {
    NODE_ENV: "production",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "production",
    DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
    DELHIVERY_PRODUCTION_API_TOKEN: "fake-production-token-gate",
    DELHIVERY_ORIGIN_PIN: "122011",
    DELHIVERY_PICKUP_LOCATION: FACILITY,
    DELHIVERY_TIMEOUT_MS: "10000",
    ...flags,
  };
}
const manualOnly = () => env({ [MANUAL]: "true", DELHIVERY_PICKUP_PILOT_ORDER_NUMBER: "900", DELHIVERY_PICKUP_PILOT_DATE: DATE });
const autoOnly = () => env({ [AUTO]: "true" });
const both = () => env({ [MANUAL]: "true", [AUTO]: "true" });

function body(overrides = {}) {
  return {
    pickupLocation: FACILITY,
    pickupDate: DATE,
    pickupTime: "13:00:00",
    manifestReference: "GC-MF-GATE-TEST",
    shipmentIds: [50],
    ...overrides,
  };
}

function harness({ shipment = {}, response = { pickup_id: "900001" } } = {}) {
  const state = {
    writes: 0,
    calls: [],
    attempts: [],
    links: [],
    pickups: [{
      id: 1,
      requestReference: DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE,
      requestStatus: "reconciliation_required",
      providerReference: null,
      pickupLocation: FACILITY,
      pickupDate: DELHIVERY_AUTHORIZED_PICKUP_DATE,
    }],
  };
  const row = {
    id: 50,
    orderId: 900,
    orderNumber: "900",
    awbNumber: "48351010009950",
    bookingStatus: "booked",
    pickupLocation: FACILITY,
    parcelReference: "1",
    ...shipment,
  };
  async function query(sql, params = []) {
    const text = String(sql).trim();
    const eligibility = legacyEligibilityRows({
      manifests: [{ id: 5, manifest_reference: "GC-MF-GATE-TEST" }],
      shipments: [{ id: row.id, order_id: row.orderId, order_number: row.orderNumber, awb_number: row.awbNumber, booking_status: row.bookingStatus, pickup_location: row.pickupLocation, parcel_reference: row.parcelReference }],
      pickups: state.pickups.map((p) => ({ id: p.id, request_reference: p.requestReference, request_status: p.requestStatus })),
      pickupShipments: state.links,
      pickupAttempts: [],
    }, text, params);
    if (eligibility) return eligibility;
    if (text.includes("information_schema.COLUMNS")) return [{ columnName: "active_facility_date_key" }];
    if (text.includes("information_schema.STATISTICS")) return [{ indexName: "uq_delhivery_pickup_active_facility_date" }];
    if (text.includes("FROM delhivery_manifests")) return [{ id: 5, manifestReference: params[0] }];
    if (text.includes("FROM delhivery_shipments")) return [row];
    if (text.includes("FROM delhivery_pickup_requests")) {
      return state.pickups.filter((p) => p.pickupLocation === params[0] && p.pickupDate === params[1] && ACTIVE.includes(p.requestStatus));
    }
    state.writes += 1;
    if (text.startsWith("INSERT INTO delhivery_pickup_requests")) {
      const id = state.pickups.length + 1;
      state.pickups.push({ id, requestReference: params[0], pickupLocation: params[1], pickupDate: params[2], providerReference: params[6], requestStatus: params[7] });
      return { insertId: id, affectedRows: 1 };
    }
    if (text.startsWith("INSERT INTO delhivery_pickup_shipments")) {
      state.links.push({ pickup_request_id: params[0], shipment_id: params[1] });
      return { insertId: 1, affectedRows: 1 };
    }
    if (text.startsWith("INSERT INTO delhivery_pickup_attempts")) {
      state.attempts.push(params[1]);
      return { insertId: state.attempts.length, affectedRows: 1 };
    }
    if (text.startsWith("UPDATE delhivery_pickup_requests")) {
      const target = state.pickups.find((p) => p.id === params[params.length - 1]);
      assert.notEqual(target.id, 1, "held request must not be modified");
      if (params.length === 3) [target.requestStatus, target.providerReference] = params;
      else target.requestStatus = "failed";
      return { affectedRows: 1 };
    }
    throw new Error(`Unexpected SQL: ${text}`);
  }
  const deps = (flags) => buildProductionPickupRequestDeps({
    env: flags,
    query,
    runTransaction: async (work) => work(query),
    readConfig: () => ({ pickupLocation: FACILITY }),
    providerTransport: async (url, init) => {
      state.calls.push({ url: String(url), body: JSON.parse(init.body) });
      return { ok: true, status: 200, text: async () => JSON.stringify(response) };
    },
  });
  return { state, deps };
}

function status(flags, requestBody = {}) {
  const handlers = createDelhiveryAdminHandlers({ env: flags, query: async () => [] });
  const res = { body: null, json(value) { this.body = value; return this; } };
  handlers.status({ admin: { id: 1, role: "super admin" }, body: requestBody, query: requestBody }, res);
  return res.body;
}

test("automatic pickup runtime gate is independent and default OFF", () => {
  assert.equal(AUTO, "DELHIVERY_AUTOMATIC_PICKUP_RUNTIME_ENABLED");
  assert.notEqual(AUTO, MANUAL);
  assert.equal(isAutomaticPickupRuntimeEnabled({}), false);
  for (const value of [undefined, "", "false", "0", "off", "no", "enabled", "maybe"]) {
    const flags = env({ [MANUAL]: "true", [AUTO]: value });
    assert.equal(isPickupExecutionEnabled(flags), true);
    assert.equal(isAutomaticPickupEnabled(flags), false, String(value));
  }
  assert.equal(isAutomaticPickupEnabled({ [MANUAL]: "true", pickupExecutionEnabled: true, automaticPickupEnabled: true }), false);
});

test("automatic pickup needs both runtime flags and a clear kill-switch", () => {
  assert.equal(isAutomaticPickupEnabled(autoOnly()), false);
  assert.equal(isPickupExecutionEnabled(autoOnly()), false);
  assert.equal(isAutomaticPickupEnabled(both()), true);
  const killed = { ...both(), [KILL]: "true" };
  assert.equal(isAutomaticPickupEnabled(killed), false);
  assert.equal(isPickupExecutionEnabled(killed), false);
  const described = describeAutomaticPickupGate(manualOnly());
  assert.equal(described.automaticPickupSourceEnabled, true);
  assert.equal(described.automaticPickupRuntimeEnabled, false);
  assert.equal(described.automaticPickupEnabled, false);
  assert.equal(describeAutomaticPickupGate(both()).automaticPickupEnabled, true);
});

test("manual-only runtime never starts the scheduler or runs an automatic cycle", async () => {
  let touched = 0;
  const touch = async () => { touched += 1; return []; };
  for (const flags of [env(), manualOnly(), autoOnly(), { ...both(), [KILL]: "true" }]) {
    const scheduler = startProductionDelhiveryPickupScheduler({ env: flags, query: touch, runTransaction: touch, providerTransport: touch });
    assert.equal(scheduler.started, false);
    assert.equal(scheduler.reason, "disabled");
    const cycle = await runAutomaticPickupCycle({ env: flags, loadEligibleShipments: touch, requestPickup: touch });
    assert.equal(cycle.code, "AUTOMATIC_PICKUP_DISABLED");
    assert.equal(cycle.providerRequest, false);
  }
  assert.equal(touched, 0);
});

test("scheduler starts only when both flags are on", async () => {
  const scheduler = startProductionDelhiveryPickupScheduler({ env: both(), query: async () => [], runTransaction: async () => {} });
  try {
    assert.equal(scheduler.started, true);
    const cycle = await runAutomaticPickupCycle({ env: both(), loadEligibleShipments: async () => [], requestPickup: async () => assert.fail("no shipment") });
    assert.equal(cycle.code, "NO_ELIGIBLE_PACKED_SHIPMENTS");
  } finally {
    stopProductionDelhiveryPickupScheduler();
  }
});

test("server startup and admin status follow the independent gate", () => {
  const server = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  assert.match(server, /if \(isAutomaticPickupEnabled\(process\.env\)\)/);
  assert.doesNotMatch(server, /isPickupExecutionEnabled|isPickupRuntimeEnabled/);
  const result = status(manualOnly(), { [AUTO]: "true", automaticPickupEnabled: true });
  assert.equal(result.pickupExecutionEnabled, true);
  assert.equal(result.automaticPickupEnabled, false);
  assert.equal(status(both()).automaticPickupEnabled, true);
});

test("manual pickup submits once with manual-only runtime and keeps facility + IST date uniqueness", async () => {
  const { state, deps } = harness();
  const held = { ...state.pickups[0] };
  const first = await runAdminDelhiveryPickup({ admin: ADMIN, body: body() }, deps(manualOnly()));
  assert.equal(first.httpStatus, 201, first.body.code);
  assert.equal(first.body.providerReference, "900001");
  assert.equal(state.pickups[1].requestStatus, "requested");
  assert.ok(state.calls[0].url.endsWith(DELHIVERY_PICKUP_CONTRACT.path));
  assert.deepEqual(state.calls[0].body, { pickup_location: FACILITY, pickup_date: DATE, pickup_time: "13:00:00", expected_package_count: 1 });

  const again = await runAdminDelhiveryPickup({ admin: ADMIN, body: body({ pickupTime: "16:00:00" }) }, deps(manualOnly()));
  assert.equal(again.httpStatus, 409);
  assert.equal(again.body.code, "PICKUP_DUPLICATE");
  assert.equal(state.calls.length, 1);
  assert.deepEqual(state.pickups[0], held);
});

test("automatic flag alone or a closed kill-switch cannot submit a manual pickup", async () => {
  for (const flags of [env(), autoOnly(), { ...manualOnly(), [KILL]: "true" }]) {
    const { state, deps } = harness();
    const result = await runAdminDelhiveryPickup({ admin: ADMIN, body: body({ [MANUAL]: "true", pickupExecutionEnabled: true }) }, deps(flags));
    assert.equal(result.body.code, "PICKUP_EXECUTION_DISABLED");
    assert.equal(state.writes, 0);
    assert.equal(state.calls.length, 0);
  }
});

test("orders 106 and 108, held AWB and the held request stay excluded with manual-only runtime", async () => {
  const cases = [
    [{ orderNumber: "106" }, {}, "ORDER_106_BLOCKED"],
    [{ orderNumber: "108" }, {}, "PICKUP_HISTORICAL_HOLD"],
    [{ awbNumber: DELHIVERY_AUTHORIZED_PICKUP_AWB }, {}, "PICKUP_HISTORICAL_HOLD"],
    [{}, { pickupDate: DELHIVERY_AUTHORIZED_PICKUP_DATE }, "PICKUP_HISTORICAL_HOLD"],
  ];
  for (const [shipment, overrides, code] of cases) {
    const { state, deps } = harness({ shipment });
    const result = await runAdminDelhiveryPickup({ admin: ADMIN, body: body(overrides) }, deps(manualOnly()));
    assert.equal(result.body.code, code);
    assert.equal(state.writes, 0);
    assert.equal(state.calls.length, 0);
  }
});

test("ambiguous response with manual-only runtime holds the claim without retry", async () => {
  const { state, deps } = harness({ response: { success: true } });
  const result = await runAdminDelhiveryPickup({ admin: ADMIN, body: body() }, deps(manualOnly()));
  assert.equal(result.body.requestStatus, "reconciliation_required");
  assert.equal(result.body.retried, false);
  const again = await runAdminDelhiveryPickup({ admin: ADMIN, body: body() }, deps(manualOnly()));
  assert.equal(again.body.code, "PICKUP_DUPLICATE");
  assert.equal(state.calls.length, 1);
});

test("pickup runtime flags do not open other production gates", () => {
  for (const gate of [isCancellationExecutionEnabled, isReverseExecutionEnabled, isNdrExecutionEnabled, isFinanceImportExecutionEnabled]) {
    assert.equal(gate(both()), false);
  }
});
