/**
 * STEP 29-F61 — Controlled production pickup activation (fake-only).
 * No production DB, provider network, SQL, commit, or real pickup submission.
 */

import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
} from "../services/delhivery-live-booking-adapter.js";
import {
  DELHIVERY_AUTHORIZED_PICKUP_AWB,
  DELHIVERY_AUTHORIZED_PICKUP_DATE,
  DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE,
  DELHIVERY_AUTHORIZED_PICKUP_PACKAGE_COUNT,
  DELHIVERY_AUTHORIZED_PICKUP_SHIPMENT_ID,
  DELHIVERY_AUTHORIZED_PICKUP_TIME,
  DELHIVERY_AUTHORIZED_PICKUP_TIMEZONE,
  DELHIVERY_PICKUP_CONTRACT,
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
  DELHIVERY_PICKUP_GATE_CLOSED_ENV,
  DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV,
  ISOLATED_FAKE_PICKUP,
  assertControlledPickupActivationScope,
  classifyPickupResponse,
  createPickupRequest,
  describeControlledPickupGateClosure,
  formatPickupAttemptErrorCode,
  isPickupExecutionEnabled,
  addIstCalendarDays,
  istPickupCalendarDate,
} from "../services/delhivery-pickup.js";
import {
  DELHIVERY_TRACKING_PERSIST_ENABLED,
  DELHIVERY_ORDER_STATUS_SYNC_ENABLED,
  DELHIVERY_TRACKING_SCHEDULER_ENABLED,
  DELHIVERY_NOTIFICATION_DISPATCH_ENABLED,
} from "../services/delhivery-lifecycle.js";
import { DELHIVERY_ACCOUNTS_POSTING_ENABLED } from "../services/delhivery-accounts.js";
import { DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED } from "../services/delhivery-release-candidate.js";
import { DELHIVERY_CANCELLATION_EXECUTION_ENABLED } from "../services/delhivery-shipment-lifecycle.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY } from "../services/delhivery-serviceability.js";
import {
  buildProductionPickupRequestDeps,
  runAdminDelhiveryPickup,
} from "../services/delhivery-admin-pickup-flow.js";
import { legacyEligibilityRows } from "./delhivery-pickup-eligibility-fixtures.js";

const FACILITY = REGISTERED_DELHIVERY_PICKUP_FACILITY;
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FUTURE_MANIFEST_REFERENCE = "GC-MF-FUTURE-001";
const FUTURE_PICKUP_DATE = addIstCalendarDays(istPickupCalendarDate(), 1);
const FUTURE_PICKUP_TIME = "13:30:00";
const FUTURE_SHIPMENT_ID = 44;
const FUTURE_ORDER_NUMBER = "122";
const FUTURE_AWB = "48351010009999";

function admin() {
  return { id: 7, role: "operations", permissions: ["shipping"] };
}

function fakeEnv() {
  return {
    NODE_ENV: "production",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "production",
    DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
    DELHIVERY_PRODUCTION_API_TOKEN: "fake-production-token-f61",
    DELHIVERY_STAGING_API_TOKEN: "fake-staging-token-f61",
    DELHIVERY_ORIGIN_PIN: "122001",
    DELHIVERY_PICKUP_LOCATION: FACILITY,
    DELHIVERY_TIMEOUT_MS: "10000",
  };
}

function authorizedBody(overrides = {}) {
  return {
    pickupLocation: FACILITY,
    pickupDate: FUTURE_PICKUP_DATE,
    pickupTime: FUTURE_PICKUP_TIME,
    manifestReference: FUTURE_MANIFEST_REFERENCE,
    shipmentIds: [FUTURE_SHIPMENT_ID],
    ...overrides,
  };
}

function createPickupHarness(overrides = {}) {
  const state = {
    manifests: [{ id: 1, manifest_reference: FUTURE_MANIFEST_REFERENCE }],
    shipments: [{
      id: FUTURE_SHIPMENT_ID,
      order_id: 122,
      order_number: FUTURE_ORDER_NUMBER,
      awb_number: FUTURE_AWB,
      booking_status: "booked",
      pickup_location: FACILITY,
      parcel_reference: "1",
      current_status: "Manifested",
      dispatched: false,
      picked_up: false,
    }],
    pickups: [],
    pickupShipments: [],
    pickupAttempts: [],
    shipmentUpdates: [],
    nextPickupId: 1,
    ...overrides,
  };

  async function query(sql, params = []) {
    const text = String(sql);
    const eligibility = legacyEligibilityRows(state, text, params);
    if (eligibility) return eligibility;
    if (text.includes("FROM delhivery_manifests")) {
      return state.manifests.filter((row) => String(row.manifest_reference) === String(params[0]));
    }
    if (text.includes("FROM delhivery_shipments") && text.includes("id IN")) {
      const ids = params.map(Number);
      return state.shipments
        .filter((row) => ids.includes(Number(row.id)))
        .map((row) => ({
          id: row.id,
          orderId: row.order_id,
          orderNumber: row.order_number,
          awbNumber: row.awb_number,
          bookingStatus: row.booking_status,
          pickupLocation: row.pickup_location,
          parcelReference: row.parcel_reference,
        }));
    }
    if (text.includes("information_schema.COLUMNS")) {
      return [{ columnName: "active_facility_date_key" }];
    }
    if (text.includes("information_schema.STATISTICS")) {
      return [{ indexName: "uq_delhivery_pickup_active_facility_date" }];
    }
    if (text.includes("FROM delhivery_pickup_requests") && text.includes("request_status IN")) {
      return state.pickups
        .filter((row) => row.pickup_location === params[0]
          && String(row.pickup_date) === String(params[1])
          && ["requested", "reconciliation_required"].includes(row.request_status))
        .map((row) => ({
          id: row.id,
          requestReference: row.request_reference,
          requestStatus: row.request_status,
          providerReference: row.provider_reference,
          pickupLocation: row.pickup_location,
          pickupDate: row.pickup_date,
        }));
    }
    if (text.startsWith("INSERT INTO delhivery_pickup_requests")) {
      const id = state.nextPickupId++;
      state.pickups.push({
        id,
        request_reference: params[0],
        pickup_location: params[1],
        pickup_date: params[2],
        pickup_time: params[3],
        expected_package_count: params[4],
        manifest_reference: params[5],
        provider_reference: params[6],
        request_status: params[7],
        created_by: params[8],
      });
      return { insertId: id, affectedRows: 1 };
    }
    if (text.startsWith("INSERT INTO delhivery_pickup_shipments")) {
      state.pickupShipments.push({ pickup_request_id: params[0], shipment_id: params[1] });
      return { insertId: state.pickupShipments.length, affectedRows: 1 };
    }
    if (text.startsWith("INSERT INTO delhivery_pickup_attempts")) {
      state.pickupAttempts.push({
        pickup_request_id: params[0],
        attempt_status: params[1],
        error_code: params[2],
        created_by: params[3],
      });
      return { insertId: state.pickupAttempts.length, affectedRows: 1 };
    }
    if (text.startsWith("UPDATE delhivery_pickup_requests")) {
      const row = state.pickups.find((item) => Number(item.id) === Number(params[params.length - 1]));
      if (!row) return { affectedRows: 0 };
      if (text.includes("request_status = 'failed'")) {
        if (row.request_status !== "reconciliation_required" || row.provider_reference) return { affectedRows: 0 };
        row.request_status = "failed";
        row.provider_reference = null;
        return { affectedRows: 1 };
      }
      if (row.request_status !== "reconciliation_required" || row.provider_reference) return { affectedRows: 0 };
      row.request_status = params[0];
      row.provider_reference = params[1];
      return { affectedRows: 1 };
    }
    if (text.startsWith("UPDATE delhivery_shipments")) {
      state.shipmentUpdates.push({ sql: text, params });
      return { affectedRows: 1 };
    }
    throw new Error(`Unexpected F61 pickup SQL: ${text}`);
  }

  return {
    state,
    query,
    runTransaction: async (work) => work(query),
  };
}

function productionDeps(harness, fetchImpl) {
  return buildProductionPickupRequestDeps({
    env: fakeEnv(),
    query: harness.query,
    runTransaction: harness.runTransaction,
    readConfig: () => ({ pickupLocation: FACILITY }),
    pickupExecutionEnabled: true,
    isolatedFakePickup: ISOLATED_FAKE_PICKUP,
    providerTransport: fetchImpl,
  });
}

test("F61-01 controlled pickup source gate is prepared; runtime stays OFF; authorized IST scope constants remain", () => {
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE, "GC-MF-20261216T09250");
  assert.equal(DELHIVERY_AUTHORIZED_PICKUP_SHIPMENT_ID, 4);
  assert.equal(DELHIVERY_AUTHORIZED_PICKUP_AWB, "48351010003194");
  assert.equal(DELHIVERY_AUTHORIZED_PICKUP_DATE, "2026-12-17");
  assert.equal(DELHIVERY_AUTHORIZED_PICKUP_TIME, "12:00:00");
  assert.equal(DELHIVERY_AUTHORIZED_PICKUP_PACKAGE_COUNT, 1);
  assert.equal(DELHIVERY_AUTHORIZED_PICKUP_TIMEZONE, "Asia/Kolkata");
  assert.equal(DELHIVERY_PICKUP_CONTRACT.timezone, "Asia/Kolkata");
  assert.equal(DELHIVERY_PICKUP_CONTRACT.retry, false);

  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED, true);
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
  assert.equal(DELHIVERY_TRACKING_PERSIST_ENABLED, true);
  assert.equal(DELHIVERY_ORDER_STATUS_SYNC_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_SCHEDULER_ENABLED, true);
  assert.equal(DELHIVERY_NOTIFICATION_DISPATCH_ENABLED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);

  const closure = describeControlledPickupGateClosure();
  assert.match(closure.immediate, /DELHIVERY_PICKUP_GATE_CLOSED/);
  assert.match(closure.durable, /DELHIVERY_PICKUP_EXECUTION_ENABLED = false/);
  assert.match(closure.immediate, /DELHIVERY_PICKUP_RUNTIME_ENABLED/);
  assert.equal(closure.reopenRequiresOwnerApproval, true);
  assert.equal(isPickupExecutionEnabled({}), false);
  assert.equal(isPickupExecutionEnabled({ [DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV]: "true" }), true);
  assert.equal(isPickupExecutionEnabled({ [DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV]: "true", [DELHIVERY_PICKUP_GATE_CLOSED_ENV]: "true" }), false);
});

test("F66 pickup attempt error codes retain HTTP status without provider secrets", async () => {
  const withStatus = formatPickupAttemptErrorCode({ code: "DELHIVERY_REQUEST_FAILED", statusCode: 400 });
  assert.equal(withStatus, "DELHIVERY_REQUEST_FAILED:HTTP_400");
  assert.ok(withStatus.length <= 80);
  assert.equal(formatPickupAttemptErrorCode({ code: "DELHIVERY_TIMEOUT" }), "DELHIVERY_TIMEOUT");

  let seenBody = null;
  const failed = await createPickupRequest({
    pickupLocation: FACILITY,
    pickupDate: FUTURE_PICKUP_DATE,
    pickupTime: DELHIVERY_AUTHORIZED_PICKUP_TIME,
    expectedPackageCount: 1,
    shipments: [{
      id: DELHIVERY_AUTHORIZED_PICKUP_SHIPMENT_ID,
      awbNumber: DELHIVERY_AUTHORIZED_PICKUP_AWB,
      bookingStatus: "booked",
      pickupLocation: FACILITY,
    }],
    activeRequest: false,
  }, {
    env: fakeEnv(),
    isolatedFakePickup: ISOLATED_FAKE_PICKUP,
    fetchImpl: async (_url, options = {}) => {
      seenBody = options.body;
      return {
        ok: false,
        status: 400,
        text: async () => JSON.stringify({
          pickup_location: ["Invalid Pickup Location ClientWarehouse matching query does not exist."],
          Authorization: "Token super-secret-token-value",
          phone: "9876543210",
          email: "customer@example.com",
        }),
      };
    },
  });
  assert.equal(failed.outcome, "reconciliation_required");
  assert.equal(failed.errorCode, "DELHIVERY_REQUEST_FAILED:HTTP_400");
  assert.ok(String(failed.errorCode).length <= 80);
  assert.equal(failed.httpStatus, 400);
  assert.equal(failed.retried, false);
  assert.match(failed.providerDetail, /Invalid Pickup Location|ClientWarehouse/i);
  assert.equal(failed.providerDetail.includes("super-secret-token-value"), false);
  assert.equal(failed.providerDetail.includes("9876543210"), false);
  assert.equal(failed.providerDetail.includes("customer@example.com"), false);
  assert.equal(String(seenBody || "").includes("pickup_location"), true);
  assert.equal(String(seenBody || "").includes("Token"), false);
});

test("F61-02 production controller wires trusted transaction and server-owned transport", () => {
  const controllerPath = path.join(__dirname, "../controllers/delhivery-admin.controller.js");
  const source = fs.readFileSync(controllerPath, "utf8");
  const handler = source.split("async pickupRequest(req, res)")[1].split("dispatchPrepPreview")[0];
  assert.match(handler, /buildProductionPickupRequestDeps\(/);
  assert.match(handler, /createProductionBookingRunTransaction\(/);
  assert.match(handler, /createServerOwnedProductionFetch\(env\)/);
  assert.match(handler, /pickupExecutionEnabled:\s*isPickupExecutionEnabled\(env\)/);
});

test("F61-03 pickup scope accepts future eligible shipments and rejects protected holds", () => {
  const shipment = {
    id: FUTURE_SHIPMENT_ID,
    awbNumber: FUTURE_AWB,
    orderNumber: FUTURE_ORDER_NUMBER,
    bookingStatus: "booked",
  };
  assert.equal(assertControlledPickupActivationScope({
    manifestReference: FUTURE_MANIFEST_REFERENCE,
    pickupDate: FUTURE_PICKUP_DATE,
    pickupTime: FUTURE_PICKUP_TIME,
    shipmentIds: [FUTURE_SHIPMENT_ID],
    shipments: [shipment],
  }).ok, true);

  assert.equal(assertControlledPickupActivationScope({
    manifestReference: DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE,
    pickupDate: DELHIVERY_AUTHORIZED_PICKUP_DATE,
    pickupTime: DELHIVERY_AUTHORIZED_PICKUP_TIME,
    shipmentIds: [DELHIVERY_AUTHORIZED_PICKUP_SHIPMENT_ID],
    shipments: [{
      id: DELHIVERY_AUTHORIZED_PICKUP_SHIPMENT_ID,
      awbNumber: DELHIVERY_AUTHORIZED_PICKUP_AWB,
      orderNumber: "108",
      bookingStatus: "booked",
    }],
  }).code, "PICKUP_HISTORICAL_HOLD");

  assert.equal(assertControlledPickupActivationScope({
    manifestReference: FUTURE_MANIFEST_REFERENCE,
    pickupDate: "2026-12-32",
    pickupTime: FUTURE_PICKUP_TIME,
    shipmentIds: [FUTURE_SHIPMENT_ID],
    shipments: [shipment],
  }).code, "PICKUP_DATE_INVALID");

  assert.equal(assertControlledPickupActivationScope({
    manifestReference: FUTURE_MANIFEST_REFERENCE,
    pickupDate: FUTURE_PICKUP_DATE,
    pickupTime: FUTURE_PICKUP_TIME,
    shipmentIds: [99],
    shipments: [{ ...shipment, id: FUTURE_SHIPMENT_ID }],
  }).code, "PICKUP_SHIPMENT_NOT_AUTHORIZED");
});

test("F61-04 ambiguous provider response enters reconciliation without provider ref or retry", async () => {
  assert.equal(classifyPickupResponse({}).outcome, "reconciliation_required");
  assert.equal(classifyPickupResponse({ pickup_id: "" }).errorCode, "PICKUP_RESPONSE_AMBIGUOUS");

  const harness = createPickupHarness();
  let fetchCalls = 0;
  const result = await runAdminDelhiveryPickup({
    admin: admin(),
    body: authorizedBody(),
  }, productionDeps(harness, async () => {
    fetchCalls += 1;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ success: true, remark: "queued" }),
    };
  }));

  assert.equal(fetchCalls, 1);
  assert.equal(result.httpStatus, 409);
  assert.equal(result.body.code, "PICKUP_RESPONSE_AMBIGUOUS");
  assert.equal(result.body.requestStatus, "reconciliation_required");
  assert.equal(result.body.providerReference, null);
  assert.equal(result.body.retried, false);
  assert.equal(result.body.pickedUp, false);
  assert.equal(result.body.dispatched, false);
  assert.equal(result.body.changesOrder, false);
  assert.equal(harness.state.pickups.length, 1);
  assert.equal(harness.state.pickups[0].provider_reference, null);
  assert.equal(harness.state.pickups[0].request_status, "reconciliation_required");
  assert.equal(harness.state.shipmentUpdates.length, 0);
  assert.equal(harness.state.shipments[0].picked_up, false);
  assert.equal(harness.state.shipments[0].dispatched, false);
});

test("F61-05 confirmed acceptance persists provider reference only and never marks picked up", async () => {
  const harness = createPickupHarness();
  const result = await runAdminDelhiveryPickup({
    admin: admin(),
    body: authorizedBody(),
  }, productionDeps(harness, async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ pickup_id: "PU-PROD-F61" }),
  })));

  assert.equal(result.httpStatus, 201, result.body?.code || result.body?.message);
  assert.equal(result.body.ok, true);
  assert.equal(result.body.providerReference, "PU-PROD-F61");
  assert.equal(result.body.requestStatus, "requested");
  assert.equal(result.body.pickedUp, false);
  assert.equal(result.body.dispatched, false);
  assert.equal(result.body.timezone, "Asia/Kolkata");
  assert.equal(result.body.closeGateAfterAttempt, true);
  assert.equal(harness.state.pickups[0].provider_reference, "PU-PROD-F61");
  assert.equal(harness.state.shipmentUpdates.length, 0);
});

test("F61-06 rejects unrelated manifest, shipment and window before provider dispatch", async () => {
  const harness = createPickupHarness();
  let fetchCalls = 0;
  const deps = productionDeps(harness, async () => {
    fetchCalls += 1;
    return { ok: true, status: 200, text: async () => JSON.stringify({ pickup_id: "NOPE" }) };
  });

  const wrongManifest = await runAdminDelhiveryPickup({
    admin: admin(),
    body: authorizedBody({ manifestReference: "GC-MF-OTHER" }),
  }, deps);
  assert.equal(wrongManifest.body.code, "MANIFEST_NOT_FOUND");
  assert.equal(wrongManifest.body.pickedUp, false);

  const wrongWindow = await runAdminDelhiveryPickup({
    admin: admin(),
    body: authorizedBody({ pickupTime: "24:00:00" }),
  }, deps);
  assert.equal(wrongWindow.body.code, "PICKUP_TIME_INVALID");

  const wrongShipment = await runAdminDelhiveryPickup({
    admin: admin(),
    body: authorizedBody({ shipmentIds: [99] }),
  }, deps);
  assert.equal(wrongShipment.body.code, "SHIPMENT_SELECTION_INVALID");
  assert.equal(fetchCalls, 0);
  assert.equal(harness.state.pickups.length, 0);
});

test("F81 pickup readiness keeps order 108 on HOLD and order 106 blocked", async () => {
  const heldHarness = createPickupHarness({
    manifests: [{ id: 1, manifest_reference: DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE }],
    shipments: [{
      id: DELHIVERY_AUTHORIZED_PICKUP_SHIPMENT_ID,
      order_id: 108,
      order_number: "108",
      awb_number: DELHIVERY_AUTHORIZED_PICKUP_AWB,
      booking_status: "booked",
      pickup_location: FACILITY,
      parcel_reference: "1",
    }],
  });
  const held = await runAdminDelhiveryPickup({
    admin: admin(),
    body: {
      pickupLocation: FACILITY,
      pickupDate: DELHIVERY_AUTHORIZED_PICKUP_DATE,
      pickupTime: DELHIVERY_AUTHORIZED_PICKUP_TIME,
      manifestReference: DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE,
      shipmentIds: [DELHIVERY_AUTHORIZED_PICKUP_SHIPMENT_ID],
    },
  }, productionDeps(heldHarness, async () => {
    throw new Error("provider must not be called for held pickup");
  }));
  assert.equal(held.httpStatus, 403);
  assert.equal(held.body.code, "PICKUP_HISTORICAL_HOLD");
  assert.equal(heldHarness.state.pickups.length, 0);

  const blockedHarness = createPickupHarness({
    shipments: [{
      id: FUTURE_SHIPMENT_ID,
      order_id: 106,
      order_number: "106",
      awb_number: FUTURE_AWB,
      booking_status: "booked",
      pickup_location: FACILITY,
      parcel_reference: "1",
    }],
  });
  const blocked = await runAdminDelhiveryPickup({
    admin: admin(),
    body: authorizedBody(),
  }, productionDeps(blockedHarness, async () => {
    throw new Error("provider must not be called for blocked order 106");
  }));
  assert.equal(blocked.httpStatus, 403);
  assert.equal(blocked.body.code, "ORDER_106_BLOCKED");
  assert.equal(blockedHarness.state.pickups.length, 0);
});

test("F61-07 duplicate open pickup is rejected without a second provider call", async () => {
  const harness = createPickupHarness();
  let fetchCalls = 0;
  const deps = productionDeps(harness, async () => {
    fetchCalls += 1;
    return { ok: true, status: 200, text: async () => JSON.stringify({ pickup_id: `PU-${fetchCalls}` }) };
  });

  const first = await runAdminDelhiveryPickup({ admin: admin(), body: authorizedBody() }, deps);
  assert.equal(first.httpStatus, 201, first.body?.code);

  const duplicate = await runAdminDelhiveryPickup({ admin: admin(), body: authorizedBody() }, deps);
  assert.equal(duplicate.httpStatus, 409);
  assert.equal(duplicate.body.code, "PICKUP_DUPLICATE");
  assert.equal(duplicate.body.pickedUp, false);
  assert.equal(fetchCalls, 1);
  assert.equal(harness.state.pickups.length, 1);
});

test("F61-08 concurrent claims: only one provider dispatch and second returns duplicate", async () => {
  const harness = createPickupHarness();
  let fetchCalls = 0;
  // Serialize claim transactions so the second caller observes the durable active row.
  let chain = Promise.resolve();
  const originalRun = harness.runTransaction;
  harness.runTransaction = (work) => {
    const next = chain.then(() => originalRun(work));
    chain = next.then(() => undefined, () => undefined);
    return next;
  };

  const deps = productionDeps(harness, async () => {
    fetchCalls += 1;
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { ok: true, status: 200, text: async () => JSON.stringify({ pickup_id: "PU-CONCURRENT" }) };
  });

  const [a, b] = await Promise.all([
    runAdminDelhiveryPickup({ admin: admin(), body: authorizedBody() }, deps),
    runAdminDelhiveryPickup({ admin: admin(), body: authorizedBody() }, deps),
  ]);

  const statuses = [a.httpStatus, b.httpStatus].sort((x, y) => x - y);
  assert.deepEqual(statuses, [201, 409]);
  assert.equal([a.body.code, b.body.code].includes("PICKUP_DUPLICATE"), true);
  assert.equal(fetchCalls, 1);
  assert.equal(harness.state.pickups.length, 1);
  assert.equal(a.body.pickedUp === true || b.body.pickedUp === true, false);
  assert.equal(a.body.retried === true || b.body.retried === true, false);
});

test("F61-09 kill-switch closes pickup immediately without source flag change", async () => {
  const harness = createPickupHarness();
  let fetchCalls = 0;
  const deps = buildProductionPickupRequestDeps({
    env: { ...fakeEnv(), [DELHIVERY_PICKUP_GATE_CLOSED_ENV]: "true" },
    query: harness.query,
    runTransaction: harness.runTransaction,
    readConfig: () => ({ pickupLocation: FACILITY }),
    providerTransport: async () => {
      fetchCalls += 1;
      return { ok: true, status: 200, text: async () => JSON.stringify({ pickup_id: "NOPE" }) };
    },
  });
  assert.equal(deps.pickupExecutionEnabled, false);
  const refused = await runAdminDelhiveryPickup({ admin: admin(), body: authorizedBody() }, deps);
  assert.equal(refused.httpStatus, 403);
  assert.equal(refused.body.code, "PICKUP_EXECUTION_DISABLED");
  assert.equal(fetchCalls, 0);
  assert.equal(harness.state.pickups.length, 0);
});
