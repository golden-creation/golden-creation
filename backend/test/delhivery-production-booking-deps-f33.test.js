import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildProductionPostBookShipmentDeps,
} from "../controllers/delhivery-admin.controller.js";
import {
  DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
  ISOLATED_FAKE_BOOKING,
} from "../services/delhivery-live-booking-adapter.js";
import { runAdminDelhiveryBooking } from "../services/delhivery-admin-booking-flow.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY } from "../services/delhivery-serviceability.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const controllerSource = fs.readFileSync(path.join(here, "../controllers/delhivery-admin.controller.js"), "utf8");
const bookingHandler = controllerSource
  .split("export async function postBookShipment")[1]
  .split("export async function postCancelShipment")[0];

const PICKUP = REGISTERED_DELHIVERY_PICKUP_FACILITY;
const AWB = "F33SYNTHAWB01";

function admin() {
  return { id: 7, role: "operations", permissions: ["shipping"] };
}

function productionEnv(overrides = {}) {
  return {
    NODE_ENV: "production",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "production",
    DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
    DELHIVERY_PRODUCTION_API_TOKEN: "fake-production-token-f33",
    DELHIVERY_STAGING_API_TOKEN: "fake-staging-token-f33",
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

function packing108() {
  return {
    id: 1,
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
  };
}

function routeEvidence() {
  // Reserve uses shipmentEligibility wall-clock Date.now(); keep evidence fresh.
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

/**
 * Fake MySQL connection covering reserve + claim + finish SQL used by the
 * production booking composition (real reserveShipmentBooking / claim / finalize).
 */
function createProductionSqlHarness(seed = {}) {
  const state = {
    order: { ...order108(), ...(seed.order || {}) },
    items: seed.items || [{ product_name: "SKU 40457", quantity: 1, sku: "40457" }],
    eligiblePins: seed.eligiblePins || "122001",
    shipments: seed.shipments ? seed.shipments.map((row) => ({ ...row })) : [packing108()],
    attempts: seed.attempts ? seed.attempts.map((row) => ({ ...row })) : [],
    nextShipmentId: seed.nextShipmentId || 9001,
    nextAttemptId: seed.nextAttemptId || 1,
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
      const id = state.nextShipmentId++;
      state.shipments.push({
        id,
        order_id: params[0],
        order_number: params[1],
        booking_reference: params[2],
        parcel_reference: "1",
        booking_status: "booking_pending",
        packed_weight_grams: params[8],
        length_cm: params[9],
        width_cm: params[10],
        height_cm: params[11],
        awb_number: null,
        created_by: params[12],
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
    throw new Error(`Unexpected F33 SQL: ${text}`);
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

function providerTransportFactory(options = {}) {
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
    if (options.reject) {
      return {
        ok: false,
        status: 400,
        url: "https://track.delhivery.com/api/cmu/create.json",
        text: async () => JSON.stringify({ success: false, error: [{ message: "Rejected by provider" }], rmq_uuid: null }),
      };
    }
    if (options.ambiguous) {
      return {
        ok: true,
        status: 200,
        url: "https://track.delhivery.com/api/cmu/create.json",
        text: async () => JSON.stringify({ success: true, packages: [{}] }),
      };
    }
    return {
      ok: true,
      status: 200,
      url: "https://track.delhivery.com/api/cmu/create.json",
      text: async () => JSON.stringify({
        success: true,
        packages: [{ waybill: options.awb || AWB }],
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
    // Module gate is open for F42 activation; synthetic exercise still injects fake booking.
    singleOrderBookingEnabled: true,
    controlledProductionBooking: true,
    authorizedBookingOrderNumber: "108",
    allEligibleOrdersBookingEnabled: false,
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    now: () => Date.now(),
    ...overrides,
  });
}

test("F33 production composition wires trusted reservation repository and quote transport", () => {
  assert.match(controllerSource, /export function createProductionBookingRunTransaction/);
  assert.match(controllerSource, /export function buildProductionPostBookShipmentDeps/);
  assert.match(controllerSource, /createProductionBookingRunTransaction\(getConnection\)/);
  assert.match(controllerSource, /createServerOwnedProductionFetch\(env\)/);
  assert.match(bookingHandler, /buildProductionPostBookShipmentDeps\(/);
  assert.equal(/runTransaction:\s*undefined/.test(bookingHandler), false);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, "108");
  assert.equal(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED, false);
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
});

test("F33 missing runTransaction fails closed before reservation", async () => {
  const harness = createProductionSqlHarness();
  const transport = providerTransportFactory();
  const deps = composeProductionDeps(harness, transport, { runTransaction: undefined });
  // Builder always sets runTransaction; force the production failure mode explicitly.
  deps.runTransaction = undefined;
  deps.reserve = async () => {
    throw new Error("reserve must not run without trusted repository");
  };
  const result = await runAdminDelhiveryBooking({
    admin: admin(),
    env: { DELHIVERY_ENV: "production", NODE_ENV: "production" },
    body: { bookingMode: "live", mode: "surface", orderNumber: "108" },
  }, deps);
  assert.equal(result.httpStatus, 503);
  assert.equal(result.body.code, "RESERVATION_REPOSITORY_REQUIRED");
  assert.equal(result.body.reservationCreated, false);
  assert.equal(result.counters.reserveCalls, 0);
  assert.equal(transport.calls.filter((call) => call.url.includes("/cmu/create")).length, 0);
});

test("F33 production deps composition books once, rejects duplicate, and handles provider failure cases (fake-only)", async () => {
  const harness = createProductionSqlHarness();
  const transport = providerTransportFactory();
  const deps = composeProductionDeps(harness, transport);

  assert.equal(typeof deps.runTransaction, "function");
  assert.equal(typeof deps.providerTransport, "function");

  const first = await runAdminDelhiveryBooking({
    admin: admin(),
    env: { DELHIVERY_ENV: "production", NODE_ENV: "production" },
    body: { bookingMode: "live", mode: "surface", orderNumber: "108" },
  }, deps);

  assert.equal(first.httpStatus, 201, `first booking failed: ${first.body?.code || first.body?.message} :: ${JSON.stringify(first.body)}`);
  assert.equal(first.body.bookingStatus, "booked");
  assert.equal(first.body.awbNumber, AWB);
  assert.equal(first.body.bookingReference, "108-1");
  assert.equal(first.body.orderNumber, "108");
  assert.equal(first.body.customerName, "Order 108 Buyer");
  assert.equal(typeof first.body.estimatedCourierCost, "number");
  assert.equal(first.body.actualCourierCost, null);
  assert.equal(first.body.providerRequest, true);
  const bookedRow = harness.state.shipments.find((row) => row.booking_status === "booked");
  assert.ok(bookedRow);
  assert.equal(typeof bookedRow.estimated_courier_cost, "number");
  assert.equal(first.counters.providerDispatchCalls, 1);
  assert.equal(
    transport.calls.filter((call) => call.url.includes("/cmu/create") || call.method === "POST").length,
    1,
  );
  assert.ok(transport.calls.some((call) => call.url.includes("/invoice/charges/")));

  const booked = harness.state.shipments.find((row) => row.booking_status === "booked");
  assert.ok(booked);
  assert.equal(booked.awb_number, AWB);

  const duplicate = await runAdminDelhiveryBooking({
    admin: admin(),
    env: { DELHIVERY_ENV: "production", NODE_ENV: "production" },
    body: { bookingMode: "live", mode: "surface", orderNumber: "108" },
  }, deps);
  assert.ok(
    duplicate.httpStatus === 409 || duplicate.httpStatus === 422,
    `duplicate status ${duplicate.httpStatus} code=${duplicate.body.code}`,
  );
  assert.ok(
    duplicate.body.code === "DUPLICATE_BOOKING" || /already has an active booking/i.test(duplicate.body.message || ""),
    `unexpected duplicate response ${duplicate.body.code}`,
  );
  assert.equal(duplicate.body.providerRequest, false);
  assert.equal(duplicate.counters.providerDispatchCalls, 0);
  assert.equal(
    transport.calls.filter((call) => call.url.includes("/cmu/create")).length,
    1,
    "duplicate must not issue a second provider booking call",
  );

  const rejectHarness = createProductionSqlHarness();
  const rejectTransport = providerTransportFactory({ reject: true });
  const rejected = await runAdminDelhiveryBooking({
    admin: admin(),
    env: { DELHIVERY_ENV: "production", NODE_ENV: "production" },
    body: { bookingMode: "live", mode: "surface", orderNumber: "108" },
  }, composeProductionDeps(rejectHarness, rejectTransport));
  assert.notEqual(rejected.body.bookingStatus, "booked");
  assert.equal(rejected.body.awbNumber == null || rejected.body.awbNumber === "", true);
  assert.ok(
    rejected.httpStatus === 409 || rejected.httpStatus === 422,
    `provider rejection status ${rejected.httpStatus}`,
  );
  assert.equal(
    rejectTransport.calls.filter((call) => call.url.includes("/cmu/create") || call.method === "POST").length,
    1,
  );

  const ambiguousHarness = createProductionSqlHarness();
  const ambiguousTransport = providerTransportFactory({ ambiguous: true });
  const ambiguous = await runAdminDelhiveryBooking({
    admin: admin(),
    env: { DELHIVERY_ENV: "production", NODE_ENV: "production" },
    body: { bookingMode: "live", mode: "surface", orderNumber: "108" },
  }, composeProductionDeps(ambiguousHarness, ambiguousTransport));
  assert.notEqual(ambiguous.body.bookingStatus, "booked");
  assert.ok(
    ambiguous.body.bookingStatus === "reconciliation_required"
      || ambiguous.body.category === "UNKNOWN_REQUIRES_RECONCILIATION"
      || /AMBIGUOUS|RECONCILIATION/i.test(String(ambiguous.body.code || "")),
    `expected ambiguous/reconciliation outcome, got ${ambiguous.body.code}/${ambiguous.body.bookingStatus}`,
  );
  assert.equal(ambiguous.body.awbNumber == null || ambiguous.body.awbNumber === "", true);
});
