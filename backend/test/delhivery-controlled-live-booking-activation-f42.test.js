/**
 * STEP 29-F42 — Controlled live booking activation candidate (fake-only).
 * Confirms recovered F40 orphan history does not block a fresh 108-1 reservation.
 * No database, .env, network, payment, label, tracking, or checkout activation.
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildProductionPostBookShipmentDeps,
} from "../controllers/delhivery-admin.controller.js";
import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
  ISOLATED_FAKE_BOOKING,
} from "../services/delhivery-live-booking-adapter.js";
import { runAdminDelhiveryBooking } from "../services/delhivery-admin-booking-flow.js";
import {
  assertF36RecoveredStateClearsRebookingBlocks,
} from "../services/delhivery-pre-dispatch-orphan-recovery.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY } from "../services/delhivery-serviceability.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const adapterSource = fs.readFileSync(path.join(here, "../services/delhivery-live-booking-adapter.js"), "utf8");
const PICKUP = REGISTERED_DELHIVERY_PICKUP_FACILITY;
const AWB = "F42SYNTHAWB01";

function admin() {
  return { id: 7, role: "operations", permissions: ["shipping"] };
}

function productionEnv(overrides = {}) {
  return {
    NODE_ENV: "production",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "production",
    DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
    DELHIVERY_PRODUCTION_API_TOKEN: "fake-production-token-f42",
    DELHIVERY_STAGING_API_TOKEN: "fake-staging-token-f42",
    DELHIVERY_ORIGIN_PIN: "122001",
    DELHIVERY_PICKUP_LOCATION: PICKUP,
    DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
    DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
    DELHIVERY_TIMEOUT_MS: "10000",
    ...overrides,
  };
}

function order108() {
  return {
    id: 108,
    order_number: "108",
    order_status: "processing",
    customer_name: "Order 108 Buyer",
    customer_phone: "9876543210",
    customer_email: "order108@example.com",
    street_address: "Sector 15",
    city: "Gurugram",
    state: "Haryana",
    zip_code: "122001",
    payment_method: "Full COD",
    payment_status: "Pending",
    cod_due: 2425,
    amount_paid: 0,
    subtotal: 2425,
    total_amount: 2425,
    shipping_fee: 89.21,
    delivery_method: "courier",
  };
}

/** Production evidence after F40 orphan recovery (active_parcel_key NULL, ref released). */
function recoveredHistoricalShipments() {
  return [
    {
      id: 2,
      order_id: 108,
      order_number: "108",
      booking_reference: "packing-108",
      parcel_reference: "1",
      booking_status: "packing_saved",
      packed_weight_grams: 300,
      length_cm: 22,
      width_cm: 10,
      height_cm: 6,
      awb_number: null,
      created_by: 7,
      active_parcel_key: null,
    },
    {
      id: 3,
      order_id: 108,
      order_number: "108",
      booking_reference: "108-1-abandoned-3",
      parcel_reference: "1",
      booking_status: "failed",
      packed_weight_grams: 300,
      length_cm: 22,
      width_cm: 10,
      height_cm: 6,
      awb_number: null,
      shipment_type: "forward",
      cod_amount: 2425,
      created_by: 7,
      active_parcel_key: null,
    },
  ];
}

function recoveredHistoricalAttempts() {
  return [
    {
      id: 1,
      shipment_id: 3,
      attempt_status: "failed",
      error_code: "RESERVATION_REPOSITORY_REQUIRED",
      provider_reference: null,
      created_by: 7,
    },
    {
      id: 2,
      shipment_id: 3,
      attempt_status: "not_sent",
      error_code: "PRE_DISPATCH_ORPHAN_RELEASE|orig_ref=108-1|cause=RESERVATION_REPOSITORY_REQUIRED",
      provider_reference: null,
      created_by: 7,
    },
  ];
}

function routeEvidence() {
  return {
    serverOwned: true,
    mock: false,
    ok: true,
    prepaid: false,
    cod: true,
    documentedPinServiceable: true,
    paymentModeSupported: true,
    authorizesShipment: true,
    routeVerified: true,
    routeAuthorizationSource: "documented_pin_serviceability",
    destinationPin: "122001",
    originPin: "122001",
    checkedAt: new Date(Date.now() - 30_000).toISOString(),
  };
}

function createRecoveredSqlHarness() {
  const state = {
    order: order108(),
    items: [{ product_name: "SKU 40457", quantity: 1, sku: "40457" }],
    eligiblePins: "122001",
    shipments: recoveredHistoricalShipments(),
    attempts: recoveredHistoricalAttempts(),
    nextShipmentId: 9001,
    nextAttemptId: 3,
  };

  function handleQuery(sql, params = []) {
    const text = String(sql);
    if (text.startsWith("SET SESSION innodb_lock_wait_timeout")) return [];
    if (text.includes("FROM orders WHERE order_number = ?")) {
      return String(params[0]) === String(state.order.order_number) ? [state.order] : [];
    }
    if (text.includes("FROM orders WHERE id = ?")) {
      return Number(params[0]) === Number(state.order.id) ? [state.order] : [];
    }
    if (text.includes("FROM order_items WHERE order_id = ?")) {
      return Number(params[0]) === Number(state.order.id) ? state.items : [];
    }
    if (text.includes("FROM payment_settings")) {
      return [{ eligible_pins: state.eligiblePins }];
    }
    if (text.includes("booking_status = 'packing_saved'")) {
      return state.shipments.filter((row) => (
        Number(row.order_id) === Number(params[0]) && row.booking_status === "packing_saved"
      ));
    }
    if (text.includes("booking_status <> 'packing_saved'")) {
      return state.shipments
        .filter((row) => Number(row.order_id) === Number(params[0]) && row.booking_status !== "packing_saved")
        .map((row) => ({
          parcel_reference: row.parcel_reference || "1",
          booking_status: row.booking_status,
          awb_number: row.awb_number,
        }));
    }
    if (text.includes("FROM delhivery_booking_attempts a JOIN delhivery_shipments s")) {
      return state.attempts
        .filter((attempt) => {
          const shipment = state.shipments.find((row) => Number(row.id) === Number(attempt.shipment_id));
          return shipment
            && Number(shipment.order_id) === Number(params[0])
            && ["reconciliation_required", "in_flight"].includes(attempt.attempt_status);
        })
        .map((attempt) => ({ attempt_status: attempt.attempt_status }));
    }
    if (text.includes("FROM delhivery_shipments WHERE order_id = ? ORDER BY id FOR UPDATE")) {
      return state.shipments.filter((row) => Number(row.order_id) === Number(params[0]));
    }
    if (text.includes("FROM delhivery_booking_attempts a INNER JOIN delhivery_shipments s") && text.includes("FOR UPDATE")) {
      return state.attempts.filter((attempt) => {
        const shipment = state.shipments.find((row) => Number(row.id) === Number(attempt.shipment_id));
        return shipment && Number(shipment.order_id) === Number(params[0]);
      });
    }
    if (text.includes("FROM delhivery_shipments WHERE id = ?") && text.includes("FOR UPDATE")) {
      const row = state.shipments.find((item) => Number(item.id) === Number(params[0]));
      return row ? [row] : [];
    }
    if (text.includes("FROM delhivery_booking_attempts WHERE shipment_id = ? AND id = ?")) {
      const row = state.attempts.find((item) => (
        Number(item.shipment_id) === Number(params[0]) && Number(item.id) === Number(params[1])
      ));
      return row ? [row] : [];
    }
    if (text.includes("FROM delhivery_booking_attempts WHERE shipment_id = ?")) {
      return state.attempts.filter((item) => Number(item.shipment_id) === Number(params[0]));
    }
    if (text.startsWith("INSERT INTO delhivery_shipments")) {
      const bookingReference = String(params[2]);
      if (state.shipments.some((row) => String(row.booking_reference) === bookingReference)) {
        const error = new Error("Duplicate entry for key 'uq_delhivery_booking_reference'");
        error.code = "ER_DUP_ENTRY";
        throw error;
      }
      const id = state.nextShipmentId++;
      state.shipments.push({
        id,
        order_id: params[0],
        order_number: params[1],
        booking_reference: bookingReference,
        parcel_reference: "1",
        booking_status: "booking_pending",
        packed_weight_grams: params[8],
        length_cm: params[9],
        width_cm: params[10],
        height_cm: params[11],
        awb_number: null,
        created_by: params[12],
        active_parcel_key: `${params[0]}:1`,
      });
      return { insertId: id, affectedRows: 1 };
    }
    if (text.startsWith("INSERT INTO delhivery_booking_attempts")) {
      const id = state.nextAttemptId++;
      const attemptStatus = text.includes("'in_flight'")
        ? "in_flight"
        : (params[1] || "reviewed");
      state.attempts.push({
        id,
        shipment_id: params[0],
        attempt_status: attemptStatus,
        error_code: params[2] || "",
        created_by: params[params.length - 1],
      });
      return { insertId: id, affectedRows: 1 };
    }
    if (text.startsWith("UPDATE delhivery_booking_attempts SET attempt_status = ?")) {
      const [status, id, shipmentId, ownerId] = params;
      const attempt = state.attempts.find((item) => (
        Number(item.id) === Number(id) && Number(item.shipment_id) === Number(shipmentId)
      ));
      if (!attempt || attempt.attempt_status !== "in_flight" || Number(attempt.created_by) !== Number(ownerId)) {
        return { affectedRows: 0 };
      }
      attempt.attempt_status = status;
      return { affectedRows: 1 };
    }
    if (text.startsWith("UPDATE delhivery_booking_attempts SET attempt_status = 'booked'")) {
      const [id, shipmentId, ownerId] = params;
      const attempt = state.attempts.find((item) => (
        Number(item.id) === Number(id) && Number(item.shipment_id) === Number(shipmentId)
      ));
      if (
        !attempt
        || !["in_flight", "dispatch_granted"].includes(attempt.attempt_status)
        || Number(attempt.created_by) !== Number(ownerId)
      ) {
        return { affectedRows: 0 };
      }
      attempt.attempt_status = "booked";
      return { affectedRows: 1 };
    }
    if (text.startsWith("UPDATE delhivery_shipments SET booking_status = ?")) {
      const hasEstimate = text.includes("estimated_courier_cost");
      const status = params[0];
      const awb = params[1];
      const estimate = hasEstimate ? params[3] : null;
      const id = hasEstimate ? params[4] : params[3];
      const orderId = hasEstimate ? params[5] : params[4];
      const bookingReference = hasEstimate ? params[6] : params[5];
      const row = state.shipments.find((item) => Number(item.id) === Number(id));
      if (
        !row
        || row.booking_status !== "booking_pending"
        || Number(row.order_id) !== Number(orderId)
        || String(row.booking_reference) !== String(bookingReference)
      ) {
        return { affectedRows: 0 };
      }
      row.booking_status = status;
      row.awb_number = awb;
      if (hasEstimate) row.estimated_courier_cost = estimate;
      return { affectedRows: 1 };
    }
    if (text.startsWith("UPDATE delhivery_shipments SET booking_status = 'reconciliation_required'")) {
      const [, id, orderId, bookingReference] = params;
      const row = state.shipments.find((item) => Number(item.id) === Number(id));
      if (
        !row
        || !["booking_pending", "booked"].includes(row.booking_status)
        || Number(row.order_id) !== Number(orderId)
        || String(row.booking_reference) !== String(bookingReference)
      ) {
        return { affectedRows: 0 };
      }
      row.booking_status = "reconciliation_required";
      return { affectedRows: 1 };
    }
    throw new Error(`Unexpected F42 SQL: ${text}`);
  }

  const connection = {
    beginTransaction(callback) { callback(null); },
    commit(callback) { callback(null); },
    rollback(callback) { callback(null); },
    release() {},
    query(sql, params, callback) {
      if (typeof params === "function") {
        callback = params;
        params = [];
      }
      try {
        callback(null, handleQuery(sql, params));
      } catch (error) {
        callback(error);
      }
    },
  };

  return {
    state,
    query: async (sql, params = []) => handleQuery(sql, params),
    getConnection: (callback) => callback(null, connection),
  };
}

function providerTransportFactory() {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const href = String(url);
    const method = init.method || "GET";
    calls.push({ url: href, method });
    if (href.includes("/invoice/charges/")) {
      return {
        ok: true,
        status: 200,
        url: href,
        text: async () => JSON.stringify([{
          total_amount: 91.5,
          gross_amount: 91.5,
          charged_weight: 0.5,
          zone: "N",
          status: "Delivered",
          charge_DL: 70,
          tax_data: { CGST: 5.4, SGST: 5.4 },
        }]),
      };
    }
    return {
      ok: true,
      status: 200,
      url: "https://track.delhivery.com/api/cmu/create.json",
      text: async () => JSON.stringify({
        success: true,
        packages: [{ waybill: AWB }],
      }),
    };
  };
  return { fetchImpl, calls };
}

function composeProductionDeps(harness, transport, overrides = {}) {
  return buildProductionPostBookShipmentDeps({
    env: productionEnv(),
    query: harness.query,
    getConnection: harness.getConnection,
    providerTransport: transport.fetchImpl,
    resolveServerServiceability: async () => routeEvidence(),
    readConfig: () => ({ pickupLocation: PICKUP, originPin: "122001" }),
    singleOrderBookingEnabled: true,
    controlledProductionBooking: true,
    authorizedBookingOrderNumber: "108",
    allEligibleOrdersBookingEnabled: false,
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    now: () => Date.now(),
    ...overrides,
  });
}

test("F42/F55 gates: SINGLE=false AUTH=108 ALL=false BLOCKED=[106]", () => {
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, "108");
  assert.equal(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED, false);
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
  assert.match(adapterSource, /export const DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED = false/);
  assert.match(adapterSource, /export const DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER = "108"/);
  assert.match(adapterSource, /export const DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED = false/);
});

test("F42 recovered historical records clear rebooking blockers for original 108-1", () => {
  const clearance = assertF36RecoveredStateClearsRebookingBlocks({
    shipment: recoveredHistoricalShipments().find((row) => row.id === 3),
    attempt: recoveredHistoricalAttempts().find((row) => row.id === 1),
    auditAttempt: recoveredHistoricalAttempts().find((row) => row.id === 2),
    packing: recoveredHistoricalShipments().find((row) => row.id === 2),
  });
  assert.equal(clearance.ok, true, clearance.code);
  assert.equal(clearance.activeParcelKeyHeld, false);
  assert.equal(clearance.originalBookingReferenceFree, true);
  assert.equal(clearance.attemptUnresolved, false);
  assert.equal(clearance.packingPreserved, true);
});

test("F42 recovered history does not block fresh fake reservation and booking for 108-1", async () => {
  const harness = createRecoveredSqlHarness();
  const transport = providerTransportFactory();
  const deps = composeProductionDeps(harness, transport);

  assert.equal(
    harness.state.shipments.some((row) => String(row.booking_reference) === "108-1"),
    false,
    "original reference must be free before fresh reservation",
  );

  const booked = await runAdminDelhiveryBooking({
    admin: admin(),
    env: { DELHIVERY_ENV: "production", NODE_ENV: "production" },
    body: { bookingMode: "live", mode: "surface", orderNumber: "108" },
  }, deps);

  assert.equal(booked.httpStatus, 201, `booking failed: ${booked.body?.code || booked.body?.message}`);
  assert.equal(booked.body.bookingStatus, "booked");
  assert.equal(booked.body.bookingReference, "108-1");
  assert.equal(booked.body.awbNumber, AWB);
  assert.equal(booked.body.providerRequest, true);
  assert.equal(booked.counters.providerDispatchCalls, 1);

  const fresh = harness.state.shipments.find((row) => String(row.booking_reference) === "108-1");
  assert.ok(fresh);
  assert.equal(fresh.booking_status, "booked");
  assert.equal(fresh.awb_number, AWB);
  assert.notEqual(Number(fresh.id), 3);

  const abandoned = harness.state.shipments.find((row) => Number(row.id) === 3);
  assert.equal(abandoned.booking_reference, "108-1-abandoned-3");
  assert.equal(abandoned.booking_status, "failed");
  assert.equal(abandoned.awb_number, null);

  const packing = harness.state.shipments.find((row) => Number(row.id) === 2);
  assert.equal(packing.booking_status, "packing_saved");
  assert.equal(packing.booking_reference, "packing-108");
});

test("F42 Order 106 remains independently blocked under open single-order gate", async () => {
  const harness = createRecoveredSqlHarness();
  harness.state.order = {
    ...order108(),
    id: 106,
    order_number: "106",
  };
  const transport = providerTransportFactory();
  const deps = composeProductionDeps(harness, transport);

  const blocked = await runAdminDelhiveryBooking({
    admin: admin(),
    env: { DELHIVERY_ENV: "production", NODE_ENV: "production" },
    body: { bookingMode: "live", mode: "surface", orderNumber: "106" },
  }, deps);

  assert.notEqual(blocked.httpStatus, 201);
  assert.equal(blocked.body.code, "ORDER_BOOKING_BLOCKED");
  assert.equal(blocked.body.providerRequest, false);
  assert.equal(
    transport.calls.filter((call) => call.url.includes("/cmu/create")).length,
    0,
  );
});
