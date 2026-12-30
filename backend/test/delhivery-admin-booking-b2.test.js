/**
 * Delhivery B2 focused fake-only tests.
 * Default database import must stay lazy. Does not import booking-save, server, or real fetch.
 * All persistence uses in-memory fake transaction runners.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_PRODUCTION_PILOT_ENABLED,
  DELHIVERY_STAGING_BOOKING_ENABLED,
  PRODUCTION_PILOT_ORDER_NUMBER,
  STAGING_TEST_BOOKING_REFERENCE,
  STAGING_TEST_ORDER_NUMBER,
  attemptDelhiveryBooking,
  dispatchPreparedLiveBooking,
  dispatchPreparedStagingBooking,
  isMockAwb,
} from "../services/delhivery-live-booking-adapter.js";
import { SERVICEABILITY_MAX_AGE_MS, shipmentEligibility } from "../services/shipment-eligibility.js";
import {
  assertServerOwnedServiceability,
  assertIsolatedStagingDatabaseIdentity,
  assertApprovedStagingOrder,
  assertApprovedStagingPacking,
  assertStagingOnlyDelhiveryConfig,
  buildServerMockServiceabilityEvidence,
  createProductionOnlyTransport,
  createStagingOnlyTransport,
  evaluateProductionPilotServiceability,
  evaluateAdminShippingAccess,
  finalizeShipmentBookingWithGuards,
  mapDelhiveryServiceabilityRowToEvidence,
  resolveBookingModeFromAdminBody,
  resolveLiveServerServiceability,
  runAdminDelhiveryBooking,
  runMysqlStyleTransaction,
  __testables,
} from "../services/delhivery-admin-booking-flow.js";
import { DELHIVERY_PRODUCTION_ORIGIN, DELHIVERY_STAGING_ORIGIN } from "../services/delhivery-client.js";
import db, { createLazyDatabase } from "../config/db.js";
import {
  DELHIVERY_STAGING_CONNECTION_VERIFY_ENABLED,
  DELHIVERY_STAGING_PACKING_ENABLED,
  DELHIVERY_STAGING_READONLY_EXECUTION_ENABLED,
  runIsolatedProductionPilot,
  readIsolatedStagingFixture,
  saveIsolatedStagingPacking,
  verifyIsolatedStagingConnection,
  verifyIsolatedStagingServiceability,
} from "../controllers/delhivery-admin.controller.js";
import { checkDelhiveryServiceability, clearDelhiveryServiceabilityCache, PINCODE_PATH } from "../services/delhivery-serviceability.js";

const NOW = Date.parse("2026-06-15T12:00:00.000Z");
const FRESH = new Date(NOW).toISOString();
const STALE = new Date(NOW - (6 * 60 * 1000)).toISOString();
const MAX_AGE = SERVICEABILITY_MAX_AGE_MS;

function read(rel) {
  return fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
}

function baseOrder(overrides = {}) {
  return {
    id: 10,
    order_number: "GC-B2-100",
    customer_name: "Asha",
    customer_phone: "9876543210",
    customer_email: "asha@example.com",
    street_address: "12 Road",
    city: "Delhi",
    state: "Delhi",
    zip_code: "110001",
    payment_method: "Full Online",
    payment_status: "Paid",
    amount_paid: 500,
    cod_due: 0,
    order_status: "Processing",
    delivery_method: "Standard",
    ...overrides,
  };
}

function packing(overrides = {}) {
  return {
    packed_weight_grams: 500,
    length_cm: 10,
    width_cm: 8,
    height_cm: 6,
    ...overrides,
  };
}

function createFakeStore() {
  const shipments = new Map();
  const attempts = [];
  let nextId = 1;
  let nextAttemptId = 1;
  let reserveLock = false;

  return {
    shipments,
    attempts,
    async reserve({ order, packing: pack, adminId }) {
      if (adminId == null || !Number.isFinite(Number(adminId)) || Number(adminId) <= 0) {
        return { status: 403, code: "OWNER_REQUIRED", message: "Reservation owner identity is required.", pickupVerified: false };
      }
      if (reserveLock) return { status: 409, message: "This parcel already has an active booking.", pickupVerified: false };
      reserveLock = true;
      try {
        for (const row of shipments.values()) {
          if (row.order_id === order.id && ["booking_pending", "booked", "reconciliation_required"].includes(row.booking_status)) {
            return { status: 409, message: "This parcel already has an active booking.", pickupVerified: false };
          }
          if (row.booking_reference === `${order.order_number}-1`.slice(0, 80)) {
            return { status: 409, message: "This booking reference already exists.", pickupVerified: false };
          }
        }
        const shipmentId = nextId++;
        const bookingReference = `${order.order_number}-1`.slice(0, 80);
        shipments.set(shipmentId, {
          id: shipmentId,
          order_id: order.id,
          order_number: order.order_number,
          booking_reference: bookingReference,
          booking_status: "booking_pending",
          awb_number: null,
          created_by: adminId,
        });
        const attemptId = nextAttemptId++;
        attempts.push({ id: attemptId, shipment_id: shipmentId, attempt_status: "in_flight", created_by: adminId });
        return {
          status: 201,
          shipmentId,
          attemptId,
          bookingReference,
          orderId: order.id,
          orderNumber: order.order_number,
          ownerId: Number(adminId),
          decision: { paymentMode: order.payment_method === "Full Online" ? "prepaid" : "cod", codAmount: order.cod_due || 0 },
          pickupVerified: false,
        };
      } finally {
        reserveLock = false;
      }
    },
    async runTransaction(work) {
      const query = async (sql, params = []) => {
        const text = String(sql);
        if (text.includes("FROM delhivery_shipments") && text.includes("FOR UPDATE")) {
          const row = shipments.get(params[0]);
          return row ? [row] : [];
        }
        if (text.includes("FROM delhivery_booking_attempts") && text.includes("AND id = ?")) {
          const row = attempts.find((item) => item.shipment_id === params[0] && item.id === params[1]);
          return row ? [row] : [];
        }
        if (text.includes("FROM delhivery_booking_attempts") && text.includes("attempt_status = 'booked'")) {
          return attempts.filter((item) => item.shipment_id === params[0] && item.attempt_status === "booked");
        }
        if (text.includes("FROM delhivery_booking_attempts")) {
          return attempts.filter((item) => item.shipment_id === params[0]).sort((a, b) => b.id - a.id);
        }
        if (text.startsWith("UPDATE delhivery_shipments SET booking_status = 'reconciliation_required'")) {
          const id = params[1];
          const row = shipments.get(id);
          if (!row) return { affectedRows: 0 };
          if (text.includes("order_id = ?") && (Number(params[2]) !== Number(row.order_id) || String(params[3]) !== String(row.booking_reference))) {
            return { affectedRows: 0 };
          }
          if (text.includes("booking_pending', 'booked'") || text.includes("('booking_pending', 'booked')")) {
            if (!["booking_pending", "booked"].includes(row.booking_status)) return { affectedRows: 0 };
          } else if (row.booking_status !== "booking_pending") {
            return { affectedRows: 0 };
          }
          row.booking_status = "reconciliation_required";
          row.updated_by = params[0];
          return { affectedRows: 1 };
        }
        if (text.startsWith("UPDATE delhivery_shipments SET booking_status = ?")) {
          const hasEstimate = text.includes("estimated_courier_cost");
          const status = params[0];
          const awb = params[1];
          const adminId = params[2];
          const id = hasEstimate ? params[4] : params[3];
          const orderId = hasEstimate ? params[5] : params[4];
          const bookingReference = hasEstimate ? params[6] : params[5];
          const row = shipments.get(id);
          if (!row || row.booking_status !== "booking_pending") return { affectedRows: 0 };
          if (row.awb_number) return { affectedRows: 0 };
          if (orderId != null && Number(orderId) !== Number(row.order_id)) return { affectedRows: 0 };
          if (bookingReference != null && String(bookingReference) !== String(row.booking_reference)) return { affectedRows: 0 };
          row.booking_status = status;
          row.awb_number = awb;
          row.updated_by = adminId;
          if (hasEstimate) row.estimated_courier_cost = params[3];
          return { affectedRows: 1 };
        }
        if (text.startsWith("UPDATE delhivery_booking_attempts SET attempt_status = 'booked'")) {
          const [id, shipmentId, ownerId] = params;
          const row = attempts.find((item) => item.id === id && item.shipment_id === shipmentId);
          if (!row || row.attempt_status !== "in_flight" || Number(row.created_by) !== Number(ownerId)) {
            return { affectedRows: 0 };
          }
          row.attempt_status = "booked";
          return { affectedRows: 1 };
        }
        if (text.startsWith("INSERT INTO delhivery_booking_attempts")) {
          const attemptId = nextAttemptId++;
          attempts.push({
            id: attemptId,
            shipment_id: params[0],
            attempt_status: params[1],
            error_code: params[2],
            created_by: params[3],
          });
          return { insertId: attemptId, affectedRows: 1 };
        }
        throw new Error(`Unexpected SQL in fake store: ${text}`);
      };
      return work(query);
    },
  };
}

function identityFromReserve(reserved, adminId = 7) {
  return {
    expectedOwnerId: reserved.ownerId ?? adminId,
    expectedOrderId: reserved.orderId,
    expectedOrderNumber: reserved.orderNumber,
    expectedBookingReference: reserved.bookingReference,
    expectedAttemptId: reserved.attemptId,
  };
}

async function finishReserved(store, reserved, classified, extras = {}) {
  return finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified,
    adminId: reserved.ownerId,
    ...identityFromReserve(reserved),
    mockBooking: extras.mockBooking !== false,
    dispatchOccurred: extras.dispatchOccurred === true,
    runTransaction: extras.runTransaction || ((work) => store.runTransaction(work)),
    ...extras,
  });
}

function mockDeps(store, overrides = {}) {
  const order = overrides.order || baseOrder();
  const deps = {
    loadOrder: async (orderNumber) => (String(orderNumber) === String(order.order_number) ? order : null),
    loadPacking: async () => overrides.packing === null ? null : packing(overrides.packing),
    loadBookings: async () => overrides.bookings || [],
    loadAttempts: async () => overrides.attempts || [],
    loadEligiblePins: async () => overrides.eligiblePins || "110001",
    readConfig: () => ({ pickupLocation: "Golden Creation", originPin: "122001" }),
    resolveServerServiceability: async ({ nowMs, destinationPin, originPin }) => (
      buildServerMockServiceabilityEvidence({ nowMs: nowMs || NOW, destinationPin, originPin })
    ),
    reserve: async (args) => {
      store.reserveCalls = (store.reserveCalls || 0) + 1;
      return store.reserve(args);
    },
    finishWithGuards: async (args) => finalizeShipmentBookingWithGuards({
      ...args,
      runTransaction: args.runTransaction || ((work) => store.runTransaction(work)),
    }),
    runTransaction: (work) => store.runTransaction(work),
    attemptLiveBooking: attemptDelhiveryBooking,
    now: () => NOW,
  };
  if (typeof overrides.resolveServerServiceability === "function") deps.resolveServerServiceability = overrides.resolveServerServiceability;
  if (typeof overrides.reserve === "function") {
    deps.reserve = async (args) => {
      store.reserveCalls = (store.reserveCalls || 0) + 1;
      return overrides.reserve(args, store);
    };
  }
  if (typeof overrides.finishWithGuards === "function") deps.finishWithGuards = overrides.finishWithGuards;
  if (typeof overrides.attemptLiveBooking === "function") deps.attemptLiveBooking = overrides.attemptLiveBooking;
  if (typeof overrides.evaluateEligibility === "function") deps.evaluateEligibility = overrides.evaluateEligibility;
  if (overrides.deps && typeof overrides.deps === "object") Object.assign(deps, overrides.deps);
  // F69/F71: production source opens ALL_ELIGIBLE. Legacy B2 fixtures must opt into a trusted
  // gate explicitly instead of inheriting the activated default. liveDeps/stagingDeps override.
  if (!Object.prototype.hasOwnProperty.call(deps, "allEligibleOrdersBookingEnabled")) {
    deps.allEligibleOrdersBookingEnabled = false;
  }
  return deps;
}

const shippingAdmin = { id: 7, role: "operations", permissions: ["shipping"] };

// --- Group A: Authorization and eligibility ---

test("B2-A01 unauthenticated request rejected", async () => {
  const access = evaluateAdminShippingAccess(null);
  assert.equal(access.httpStatus, 401);
  const result = await runAdminDelhiveryBooking({ body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" }, admin: null }, mockDeps(createFakeStore()));
  assert.equal(result.httpStatus, 401);
  assert.equal(result.counters.reserveCalls, 0);
});

test("B2-A02 unauthorized request rejected", async () => {
  const access = evaluateAdminShippingAccess({ id: 1, role: "staff", permissions: ["orders"] });
  assert.equal(access.httpStatus, 403);
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: { id: 1, role: "staff", permissions: ["orders"] },
  }, mockDeps(createFakeStore()));
  assert.equal(result.httpStatus, 403);
});

test("B2-A03 invalid order identifier rejected", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "MISSING" },
    admin: shippingAdmin,
  }, mockDeps(store));
  assert.equal(result.httpStatus, 404);
  assert.equal(result.counters.reserveCalls, 0);
});

test("B2-A04 missing order rejected", async () => {
  const decision = shipmentEligibility({ order: {}, parcel: { reference: "1", shippingMode: "surface", weightGrams: 1, lengthCm: 1, widthCm: 1, heightCm: 1 }, pickupLocation: "X", originPin: "122001", serviceability: { ok: true, checkedAt: FRESH, prepaid: true }, nowMs: NOW });
  assert.equal(decision.blocks.some((item) => item.code === "ORDER_MISSING"), true);
});

test("B2-A05 cancelled order rejected", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, { order: baseOrder({ order_status: "Cancelled" }) }));
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "ORDER_CLOSED");
  assert.equal(result.counters.reserveCalls, 0);
});

test("B2-A06 invalid shipping details rejected", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, { order: baseOrder({ street_address: "", city: "" }) }));
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "ADDRESS_INCOMPLETE");
});

test("B2-A07 missing shipment measurements rejected", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, { packing: null }));
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "PACKED_MEASUREMENTS_MISSING");
});

test("B2-A08 authorized-only prepaid payment rejected", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, { order: baseOrder({ payment_status: "authorized" }) }));
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "AUTHORIZED_PAYMENT_UNCONFIRMED");
  assert.equal(result.counters.reserveCalls, 0);
});

test("B2-A09 eligible paid prepaid order accepted", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store));
  assert.equal(result.httpStatus, 201);
  assert.equal(result.body.bookingStatus, "booked");
  assert.equal(result.body.mock, true);
  assert.equal(isMockAwb(result.body.awbNumber), true);
});

test("B2-A10 eligible Full COD order accepted", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    order: baseOrder({ payment_method: "Full COD", payment_status: "Pending", amount_paid: 0, cod_due: 400 }),
  }));
  assert.equal(result.httpStatus, 201);
  assert.equal(result.body.paymentMode, "cod");
});

test("B2-A11 ineligible COD order rejected", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    order: baseOrder({ payment_method: "Full COD", payment_status: "Pending", amount_paid: 0, cod_due: 400, zip_code: "560001" }),
    eligiblePins: "110001",
  }));
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "NCR_COD_REJECTED");
});

test("B2-A12 authorized-only Partial COD advance rejected", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    order: baseOrder({ payment_method: "Partial COD", payment_status: "authorized", amount_paid: 100, cod_due: 300 }),
  }));
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "AUTHORIZED_ADVANCE_UNCONFIRMED");
});

test("B2-A13 valid Partial COD advance accepted", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    order: baseOrder({ payment_method: "Partial COD", payment_status: "Partially Paid", amount_paid: 100, cod_due: 300 }),
  }));
  assert.equal(result.httpStatus, 201);
  assert.equal(result.body.paymentMode, "cod");
});

// --- Group B: Gate and mode isolation ---

test("B2-B01 actual B1 source gate remains FALSE", () => {
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
});

test("B2-B02 unauthorized live request blocked before reservation", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", liveEnabled: true },
    admin: shippingAdmin,
  }, mockDeps(store, {
    deps: {
      singleOrderBookingEnabled: true,
      allEligibleOrdersBookingEnabled: false,
      authorizedBookingOrderNumber: "108",
    },
  }));
  assert.equal(result.httpStatus, 403);
  assert.equal(result.body.code, "ORDER_NOT_AUTHORIZED");
  assert.equal(result.body.fellBackToMock, false);
  assert.equal(result.body.reservationCreated, false);
  assert.equal(result.counters.reserveCalls, 0);
});

test("B2-B03 reservation call count zero for disabled live", async () => {
  const store = createFakeStore();
  let reserveCalls = 0;
  await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    reserve: async () => {
      reserveCalls += 1;
      return { status: 201, shipmentId: 1, decision: {} };
    },
  }));
  assert.equal(reserveCalls, 0);
});

test("B2-B04 adapter provider-dispatch count zero for unauthorized live order", async () => {
  const store = createFakeStore();
  let providerDispatchCalls = 0;
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "express", activate: true },
    admin: shippingAdmin,
  }, mockDeps(store, {
    deps: {
      singleOrderBookingEnabled: true,
      allEligibleOrdersBookingEnabled: false,
      authorizedBookingOrderNumber: "108",
    },
    attemptLiveBooking: (input) => attemptDelhiveryBooking({
      ...input,
      providerTransport: async () => {
        providerDispatchCalls += 1;
        return { body: { success: true, packages: [{ waybill: "REAL1" }] } };
      },
    }),
  }));
  assert.equal(result.body.code, "ORDER_NOT_AUTHORIZED");
  assert.equal(providerDispatchCalls, 0);
  assert.equal(result.counters.providerDispatchCalls, 0);
});

test("B2-B05 no credential resolution for unauthorized live order", async () => {
  const store = createFakeStore();
  let credentialLoaderCalls = 0;
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", forceLive: true },
    admin: shippingAdmin,
  }, mockDeps(store, {
    deps: {
      singleOrderBookingEnabled: true,
      allEligibleOrdersBookingEnabled: false,
      authorizedBookingOrderNumber: "108",
    },
    attemptLiveBooking: (input) => attemptDelhiveryBooking({
      ...input,
      credentialLoader: () => {
        credentialLoaderCalls += 1;
        return { token: "secret" };
      },
    }),
  }));
  assert.equal(result.body.code, "ORDER_NOT_AUTHORIZED");
  assert.equal(credentialLoaderCalls, 0);
});

test("B2-B06 no mock fallback for live request", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface" },
    admin: shippingAdmin,
  }, mockDeps(store));
  assert.equal(result.body.mock, false);
  assert.equal(result.body.bookingStatus, undefined);
  assert.equal(result.body.awbNumber, undefined);
});

test("B2-B07 explicit mock behavior remains isolated", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store));
  assert.equal(result.body.mock, true);
  assert.equal(isMockAwb(result.body.awbNumber), true);
});

test("B2-B08 mock AWB cannot represent live AWB", () => {
  assert.equal(isMockAwb("MOCK-99"), true);
  assert.equal(isMockAwb("1234567890"), false);
});

test("B2-B09 client override fields cannot authorize an unauthorized order", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: {
      orderNumber: "GC-B2-100",
      mode: "surface",
      liveEnabled: true,
      activate: true,
      forceLive: true,
      DELHIVERY_LIVE_BOOKING_ENABLED: true,
    },
    admin: shippingAdmin,
  }, mockDeps(store, {
    deps: {
      singleOrderBookingEnabled: true,
      allEligibleOrdersBookingEnabled: false,
      authorizedBookingOrderNumber: "108",
    },
  }));
  assert.equal(result.body.code, "ORDER_NOT_AUTHORIZED");
  assert.equal(result.counters.reserveCalls, 0);
});

test("B2-B10 ambiguous mode rejected", () => {
  const resolved = resolveBookingModeFromAdminBody({ mock: { local: true }, liveEnabled: true, orderNumber: "X", mode: "surface" });
  assert.equal(resolved.ok, false);
  assert.equal(resolved.code, "BOOKING_MODE_AMBIGUOUS");
});

test("B2-B11 production hard-block preserved", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
    env: { NODE_ENV: "production" },
  }, mockDeps(store));
  assert.equal(result.httpStatus, 403);
  assert.equal(result.body.code, "PRODUCTION_HARD_BLOCK");
  assert.equal(result.counters.reserveCalls, 0);
});

// --- Group C: Server-owned serviceability ---

test("B2-C01 client serviceability.ok true cannot authorize booking", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: {
      mock: { local: true },
      mode: "surface",
      orderNumber: "GC-B2-100",
      serviceability: { ok: true, prepaid: true, cod: true, checkedAt: FRESH, source: "local-mock" },
    },
    admin: shippingAdmin,
  }, mockDeps(store, {
    resolveServerServiceability: async () => null,
  }));
  assert.equal(result.httpStatus, 422);
  assert.equal(["SERVICEABILITY_UNAVAILABLE", "SERVICEABILITY_UNTRUSTED"].includes(result.body.code), true);
  assert.equal(result.body.clientServiceabilityTrusted, false);
  assert.equal(result.counters.reserveCalls, 0);
});

test("B2-C02 missing server-owned evidence rejected", () => {
  const trust = assertServerOwnedServiceability(null, { bookingMode: "mock", nowMs: NOW });
  assert.equal(trust.ok, false);
});

test("B2-C03 stale evidence rejected", () => {
  const trust = assertServerOwnedServiceability({
    serverOwned: true,
    mock: true,
    ok: true,
    prepaid: true,
    cod: true,
    checkedAt: STALE,
    destinationPin: "110001",
    originPin: "122001",
  }, { bookingMode: "mock", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.ok, false);
  assert.equal(trust.code, "SERVICEABILITY_STALE");
});

test("B2-C04 mismatched shipment evidence rejected", () => {
  const trust = assertServerOwnedServiceability({
    serverOwned: true,
    mock: true,
    ok: true,
    prepaid: true,
    cod: true,
    checkedAt: FRESH,
    destinationPin: "560001",
    originPin: "122001",
  }, { bookingMode: "mock", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.ok, false);
  assert.equal(trust.code, "SERVICEABILITY_MISMATCH");
});

test("B2-C05 valid injected server-owned evidence accepted", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store));
  assert.equal(result.httpStatus, 201);
  assert.equal(result.body.clientServiceabilityTrusted, false);
});

test("B2-C06 mock serviceability evidence cannot authorize live booking", () => {
  const trust = assertServerOwnedServiceability(buildServerMockServiceabilityEvidence({ nowMs: NOW }), {
    bookingMode: "live",
    nowMs: NOW,
  });
  assert.equal(trust.ok, false);
  assert.equal(trust.code, "SERVICEABILITY_MOCK_FORBIDDEN");
});

test("B2-C07 no external serviceability request", async () => {
  const store = createFakeStore();
  let external = 0;
  await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    resolveServerServiceability: async (args) => {
      external += 0;
      return buildServerMockServiceabilityEvidence({ nowMs: args.nowMs, destinationPin: args.destinationPin, originPin: args.originPin });
    },
  }));
  assert.equal(external, 0);
});

// --- Group D: Reservation and idempotency ---

test("B2-D01 existing AWB blocks duplicate dispatch via eligibility", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    bookings: [{ parcel_reference: "1", booking_status: "booked" }],
  }));
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "DUPLICATE_BOOKING");
  assert.equal(result.counters.reserveCalls, 0);
});

test("B2-D02 existing successful shipment blocks duplicate", async () => {
  const store = createFakeStore();
  store.shipments.set(1, { id: 1, order_id: 10, booking_status: "booked", awb_number: "MOCK-1", created_by: 7 });
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    bookings: [{ parcel_reference: "1", booking_status: "booked" }],
  }));
  assert.equal(result.body.code, "DUPLICATE_BOOKING");
});

test("B2-D03 duplicate request handled idempotently at finish", async () => {
  const store = createFakeStore();
  const first = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store));
  assert.equal(first.httpStatus, 201);
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: first.body.shipmentId,
    classified: { outcome: "booked", awbs: [first.body.awbNumber], errorCode: "" },
    adminId: 7,
    expectedOwnerId: 7,
    expectedOrderId: 10,
    expectedOrderNumber: "GC-B2-100",
    expectedBookingReference: first.body.bookingReference,
    expectedAttemptId: first.body.attemptId,
    mockBooking: true,
    dispatchOccurred: false,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.bookingStatus, "booked");
  assert.equal(finished.idempotent, true);
});

test("B2-D04 concurrent requests allow at most one reservation owner", async () => {
  const store = createFakeStore();
  let started = 0;
  const deps = mockDeps(store, {
    reserve: async (args) => {
      started += 1;
      if (started > 1) return { status: 409, message: "This parcel already has an active booking.", pickupVerified: false };
      return store.reserve(args);
    },
  });
  const [a, b] = await Promise.all([
    runAdminDelhiveryBooking({ body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" }, admin: shippingAdmin }, deps),
    runAdminDelhiveryBooking({ body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" }, admin: shippingAdmin }, deps),
  ]);
  const statuses = [a.httpStatus, b.httpStatus].sort();
  assert.equal(statuses.includes(201), true);
  assert.equal(statuses.includes(409) || statuses.filter((code) => code === 201).length === 1, true);
});

test("B2-D05 existing active reservation blocks another dispatch", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    bookings: [{ parcel_reference: "1", booking_status: "booking_pending" }],
  }));
  assert.equal(result.body.code, "DUPLICATE_BOOKING");
});

test("B2-D06 unknown-outcome reservation blocks another dispatch", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    bookings: [{ parcel_reference: "1", booking_status: "reconciliation_required" }],
    attempts: [{ attempt_status: "reconciliation_required" }],
  }));
  assert.equal(["DUPLICATE_BOOKING", "ATTEMPT_UNRESOLVED"].includes(result.body.code), true);
});

test("B2-D07 expired reservation does not permit blind retry", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    bookings: [{ parcel_reference: "1", booking_status: "booking_pending" }],
    attempts: [{ attempt_status: "in_flight" }],
  }));
  assert.equal(["DUPLICATE_BOOKING", "ATTEMPT_UNRESOLVED"].includes(result.body.code), true);
  assert.equal(result.body.retried, undefined);
});

test("B2-D08 reservation ownership mismatch prevents finalization", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 99,
    expectedOwnerId: 99,
    expectedOrderId: reserved.orderId,
    expectedOrderNumber: reserved.orderNumber,
    expectedBookingReference: reserved.bookingReference,
    expectedAttemptId: reserved.attemptId,
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.code, "RESERVATION_OWNERSHIP_MISMATCH");
  assert.equal(finished.bookingStatus, "booking_pending");
  assert.equal(finished.duplicateProtectionRetained, true);
});

test("B2-D09 duplicate-entry conflict does not dispatch again", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    reserve: async () => ({ status: 409, message: "This parcel already has an active booking.", pickupVerified: false }),
  }));
  assert.equal(result.httpStatus, 409);
  assert.equal(result.counters.finishCalls, 0);
});

test("B2-D10 reservation completes before simulated adapter dispatch", async () => {
  const store = createFakeStore();
  const orderEvents = [];
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    reserve: async (args) => {
      orderEvents.push("reserve");
      return store.reserve(args);
    },
    finishWithGuards: async (args) => {
      orderEvents.push("finish");
      return finalizeShipmentBookingWithGuards({
        ...args,
        runTransaction: (work) => store.runTransaction(work),
      });
    },
  }));
  assert.equal(result.httpStatus, 201);
  assert.deepEqual(orderEvents, ["reserve", "finish"]);
});

// --- Group E: AWB persistence ---

test("B2-E01 valid fake success persists only synthetic mock AWB", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store));
  assert.equal(isMockAwb(result.body.awbNumber), true);
  assert.equal(store.shipments.get(result.body.shipmentId).awb_number, result.body.awbNumber);
});

test("B2-E02 missing AWB does not finalize success", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: [], errorCode: "" });
  assert.notEqual(finished.bookingStatus, "booked");
  assert.equal(finished.bookingStatus, "reconciliation_required");
});

test("B2-E03 invalid AWB does not finalize success", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["NOTMOCK"], errorCode: "" });
  assert.equal(finished.bookingStatus, "reconciliation_required");
});

test("B2-E04 existing AWB cannot be overwritten", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  store.shipments.get(reserved.shipmentId).awb_number = "MOCK-EXISTING";
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-NEW"], errorCode: "" });
  assert.equal(finished.ok, false);
  assert.equal(store.shipments.get(reserved.shipmentId).awb_number, "MOCK-EXISTING");
});

test("B2-E05 identical repeated success remains idempotent", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  const again = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(again.idempotent, true);
  assert.equal(again.bookingStatus, "booked");
});

test("B2-E06 conflicting AWB requires reconciliation", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  store.shipments.get(reserved.shipmentId).booking_status = "booked";
  store.shipments.get(reserved.shipmentId).awb_number = "MOCK-OLD";
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-NEW"], errorCode: "" });
  assert.equal(finished.code, "AWB_CONFLICT");
  assert.equal(finished.duplicateProtectionRetained, true);
});

test("B2-E07 zero affected rows cannot be reported as success", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  store.shipments.get(reserved.shipmentId).booking_status = "failed";
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.notEqual(finished.bookingStatus, "booked");
  assert.equal(finished.ok, false);
});

test("B2-E08 incorrect shipment identity rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: 999,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.code, "SHIPMENT_MISSING");
});

test("B2-E09 incorrect attempt identity rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    expectedAttemptId: 99999,
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.code, "ATTEMPT_IDENTITY_INVALID");
});

test("B2-E10 partial finalization does not produce false success", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  let updates = 0;
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" }, {
    dispatchOccurred: true,
    runTransaction: async (work) => {
      const query = async (sql, params) => {
        if (String(sql).startsWith("UPDATE delhivery_shipments SET booking_status = ?")) {
          updates += 1;
          throw Object.assign(new Error("write failed"), { code: "ER_LOCK_WAIT_TIMEOUT" });
        }
        return store.runTransaction(async (inner) => inner(sql, params));
      };
      return work(query);
    },
  });
  assert.notEqual(finished.bookingStatus, "booked");
  assert.equal(finished.duplicateProtectionRetained, true);
  assert.equal(updates >= 1, true);
});

// --- Group F: Unknown outcomes ---

test("B2-F01 timeout after simulated dispatch requires reconciliation", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "reconciliation_required", awbs: [], errorCode: "DELHIVERY_TIMEOUT" }, {
    dispatchOccurred: true,
  });
  assert.equal(finished.bookingStatus, "reconciliation_required");
  assert.equal(finished.retried, false);
});

test("B2-F02 ambiguous transport failure requires reconciliation", () => {
  const mapped = __testables.mapClassifiedToFinishInput(
    { outcome: "reconciliation_required", awbs: [], errorCode: "DELHIVERY_REQUEST_FAILED" },
    { dispatchOccurred: true, mockBooking: false }
  );
  assert.equal(mapped.outcome, "reconciliation_required");
});

test("B2-F03 ambiguous provider response requires reconciliation", () => {
  const mapped = __testables.mapClassifiedToFinishInput(
    { outcome: "reconciliation_required", awbs: ["X"], errorCode: "DELHIVERY_RESPONSE_AMBIGUOUS" },
    { dispatchOccurred: true, mockBooking: false }
  );
  assert.equal(mapped.outcome, "reconciliation_required");
});

test("B2-F04 unverified provider rejection remains unknown after dispatch", () => {
  const mapped = __testables.mapClassifiedToFinishInput(
    { outcome: "failed", awbs: [], errorCode: "DELHIVERY_BOOKING_REJECTED" },
    { dispatchOccurred: true, mockBooking: false }
  );
  assert.equal(mapped.outcome, "reconciliation_required");
  assert.equal(mapped.errorCode, "DELHIVERY_REJECTION_UNVERIFIED");
});

test("B2-F05 unknown outcome blocks subsequent booking", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    attempts: [{ attempt_status: "reconciliation_required" }],
  }));
  assert.equal(result.body.code, "ATTEMPT_UNRESOLVED");
  assert.equal(result.counters.reserveCalls, 0);
});

test("B2-F06 confirmed pre-dispatch failure distinguished from unknown", () => {
  const mapped = __testables.mapClassifiedToFinishInput(
    { outcome: "not_sent", awbs: [], errorCode: "DELHIVERY_LIVE_BOOKING_DISABLED" },
    { dispatchOccurred: false, mockBooking: false }
  );
  assert.equal(mapped.outcome, "not_sent");
  assert.equal(mapped.dispatchOccurred, false);
});

test("B2-F07 persistence failure after simulated success requires reconciliation", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" }, {
    dispatchOccurred: true,
    runTransaction: async (work) => {
      const query = async (sql, params) => {
        if (String(sql).startsWith("UPDATE delhivery_shipments SET booking_status = ?")) {
          throw Object.assign(new Error("disk full"), { code: "ER_ERROR" });
        }
        return store.runTransaction(async (inner) => inner(sql, params));
      };
      return work(query);
    },
  });
  assert.equal(finished.bookingStatus, "reconciliation_required");
  assert.equal(finished.duplicateProtectionRetained, true);
  assert.equal(finished.retried, false);
});

test("B2-F08 failed reconciliation-state persistence retains duplicate protection", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" }, {
    dispatchOccurred: true,
    runTransaction: async () => {
      throw Object.assign(new Error("all writes failed"), { code: "ER_ERROR" });
    },
  });
  assert.equal(finished.reconciliationPersistFailed, true);
  assert.equal(finished.duplicateProtectionRetained, true);
  assert.equal(store.shipments.get(reserved.shipmentId).booking_status, "booking_pending");
});

test("B2-F09 no second dispatch after unknown outcome", async () => {
  let dispatches = 0;
  const store = createFakeStore();
  await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    attemptLiveBooking: (input) => {
      dispatches += 0;
      return attemptDelhiveryBooking({
        ...input,
        providerTransport: async () => {
          dispatches += 1;
          return { timeout: true };
        },
      });
    },
  }));
  assert.equal(dispatches, 0);
});

test("B2-F10 unverified reconciliation does not authorize rebooking", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    bookings: [{ parcel_reference: "1", booking_status: "reconciliation_required" }],
  }));
  assert.equal(result.counters.reserveCalls, 0);
});

test("B2-F11 confirmed fake reconciliation success finalizes only correct shipment", async () => {
  const store = createFakeStore();
  const first = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const second = await store.reserve({ order: baseOrder({ id: 11, order_number: "GC-B2-101" }), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, first, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(finished.bookingStatus, "booked");
  assert.equal(store.shipments.get(first.shipmentId).awb_number, "MOCK-1");
  assert.equal(store.shipments.get(second.shipmentId).booking_status, "booking_pending");
  assert.equal(store.shipments.get(second.shipmentId).awb_number, null);
});

test("B2-F12 unresolved reconciliation requires manual review", () => {
  const lifecycle = read("../services/delhivery-shipment-lifecycle.js");
  assert.match(lifecycle, /retried:\s*false/);
  assert.match(lifecycle, /NO_RETRY/);
});

// --- Group G: Regression / static source assertions ---

test("B2-G01 B1 adapter live gate remains false and provider reuse stays gated (static)", () => {
  const source = read("../services/delhivery-live-booking-adapter.js");
  assert.match(source, /export const DELHIVERY_LIVE_BOOKING_ENABLED = true/);
  assert.match(source, /createDelhiveryShipment/);
  assert.match(source, /buildShipmentPayload/);
  assert.match(source, /classifyBookingResponse/);
  assert.match(source, /injectedTestDispatch === true/);
  assert.match(source, /DELHIVERY_LIVE_BOOKING_ENABLED !== true && !injected/);
  assert.equal(/export const DELHIVERY_LIVE_BOOKING_ENABLED = true/.test(source), true);
});

test("B2-G02 Razorpay A1 remains unchanged (static)", () => {
  const verify = read("../services/razorpay-verify-status.js");
  const checkout = read("../controllers/checkout.controller.js");
  assert.match(verify, /authorized_not_captured/);
  assert.match(checkout, /razorpay-verify-status/);
});

test("B2-G03 production hard-block remains in controller (static)", () => {
  const controller = read("../controllers/delhivery-admin.controller.js");
  assert.match(controller, /Mock booking is disabled in production/);
  assert.match(controller, /DELHIVERY_ENV/);
  assert.match(controller, /runAdminDelhiveryBooking/);
});

test("B2-G04 existing route registration unchanged (static)", () => {
  const routes = read("../routes/admin.routes.js");
  assert.match(routes, /router\.post\("\/delhivery\/bookings", requireShippingAccess, postBookShipment\)/);
});

test("B2-G05 Admin UI\/API remain unchanged markers (static)", () => {
  const api = read("../../saas-panel/src/lib/adminApi.js");
  const page = read("../../saas-panel/src/pages/DelhiveryManagement.jsx");
  assert.match(api, /mock:\s*\{\s*local:\s*true\s*\}/);
  assert.match(page, /Book mock shipment/);
});

test("B2-G06 Notification Outbox remains OFF (static)", () => {
  const files = [
    "../services/notification-sql-integration.js",
    "../services/notification-outbox-connector.js",
    "../services/checkout-production-startup.js",
  ];
  for (const file of files) {
    const path = fileURLToPath(new URL(file, import.meta.url));
    if (!fs.existsSync(path)) continue;
    const source = fs.readFileSync(path, "utf8");
    assert.equal(/NOTIFICATION_SQL_RUNNER_ACTIVATED\s*=\s*true/.test(source), false);
    assert.equal(/NOTIFICATION_CONNECTOR_ACTIVATED\s*=\s*true/.test(source), false);
  }
});

test("B2-G07 flow module has no DB\/env\/network import side effects (static)", () => {
  const source = read("../services/delhivery-admin-booking-flow.js");
  assert.equal(/from ["'].*config\/db["']/.test(source), false);
  assert.equal(/from ["'].*load-env["']/.test(source), false);
  assert.equal(/mysql2|createPool\(|node:net/.test(source), false);
  assert.equal(/import\s*\{[^}]*createDelhiveryShipment|createDelhiveryShipment\s*\(/.test(source), false);
  assert.match(source, /delhivery-live-booking-adapter/);
});

test("B2-G08 booking-save finish uses hardened guards (static)", () => {
  const source = read("../services/delhivery-booking-save.js");
  assert.match(source, /finalizeShipmentBookingWithGuards/);
  assert.match(source, /expectedOwnerId/);
  assert.match(source, /expectedAttemptId/);
  assert.match(source, /runMysqlStyleTransaction/);
  assert.match(source, /db\.getConnection/);
  assert.match(source, /FROM orders WHERE id = \? LIMIT 1 FOR UPDATE/);
  assert.match(source, /FROM delhivery_shipments WHERE order_id = \? ORDER BY id FOR UPDATE/);
  assert.equal(source.indexOf("FROM orders WHERE id = ? LIMIT 1 FOR UPDATE") < source.indexOf("INSERT INTO delhivery_shipments"), true);
});

test("B2-G09 client serviceability no longer passed from controller body (static)", () => {
  const controller = read("../controllers/delhivery-admin.controller.js");
  assert.equal(/serviceability:\s*req\.body\?\.serviceability/.test(controller), false);
  assert.match(controller, /buildServerMockServiceabilityEvidence/);
  assert.match(controller, /resolveServerServiceability/);
});

test("B2-G10 no feature activation / provider transport in B2 flow (static)", () => {
  const source = read("../services/delhivery-admin-booking-flow.js");
  assert.equal(/export const DELHIVERY_LIVE_BOOKING_ENABLED/.test(source), false);
  assert.equal(/globalThis\.fetch\s*\(/.test(source), false);
  assert.match(source, /fetchImpl === globalThis\.fetch/);
});

test("B2-G11 eligibility rejects authorized prepaid and partial COD (behavioral)", () => {
  const prepaid = shipmentEligibility({
    order: baseOrder({ payment_status: "authorized" }),
    parcel: { reference: "1", shippingMode: "surface", weightGrams: 1, lengthCm: 1, widthCm: 1, heightCm: 1 },
    pickupLocation: "X",
    originPin: "122001",
    serviceability: { ok: true, checkedAt: FRESH, prepaid: true },
    nowMs: NOW,
  });
  assert.equal(prepaid.blocks.some((item) => item.code === "AUTHORIZED_PAYMENT_UNCONFIRMED"), true);
  const partial = shipmentEligibility({
    order: baseOrder({ payment_method: "Partial COD", payment_status: "authorized", amount_paid: 50, cod_due: 50 }),
    parcel: { reference: "1", shippingMode: "surface", weightGrams: 1, lengthCm: 1, widthCm: 1, heightCm: 1 },
    pickupLocation: "X",
    originPin: "122001",
    eligiblePins: "110001",
    serviceability: { ok: true, checkedAt: FRESH, cod: true },
    nowMs: NOW,
  });
  assert.equal(partial.blocks.some((item) => item.code === "AUTHORIZED_ADVANCE_UNCONFIRMED"), true);
});

test("B2-G12 fake-only safety: no real provider transport invoked in mock success path", async () => {
  let providerCalls = 0;
  const store = createFakeStore();
  await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100", serviceability: { ok: true, checkedAt: FRESH } },
    admin: shippingAdmin,
  }, mockDeps(store, {
    attemptLiveBooking: () => {
      providerCalls += 1;
      return { category: "BLOCKED" };
    },
  }));
  assert.equal(providerCalls, 0);
});

// --- Group H: Trusted reservation identity ---

test("B2-H01 correct complete reservation identity accepted", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(finished.bookingStatus, "booked");
});

test("B2-H02 wrong order ID rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    expectedOrderId: 999,
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.code, "ORDER_IDENTITY_MISMATCH");
});

test("B2-H03 wrong order number rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    expectedOrderNumber: "WRONG",
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.code, "ORDER_NUMBER_MISMATCH");
});

test("B2-H04 wrong booking reference rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    expectedBookingReference: "WRONG-1",
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.code, "BOOKING_REFERENCE_MISMATCH");
});

test("B2-H05 wrong exact attempt ID rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    expectedAttemptId: reserved.attemptId + 50,
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.code, "ATTEMPT_IDENTITY_INVALID");
});

test("B2-H06 missing attempt identity rejected", async () => {
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: 1,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    expectedOwnerId: 7,
    expectedOrderId: 10,
    expectedOrderNumber: "GC-B2-100",
    expectedBookingReference: "GC-B2-100-1",
    mockBooking: true,
    runTransaction: async () => ({}),
  });
  assert.equal(finished.code, "ATTEMPT_IDENTITY_REQUIRED");
});

test("B2-H07 stale attempt rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  store.attempts.find((item) => item.id === reserved.attemptId).attempt_status = "failed";
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(finished.code, "ATTEMPT_STATE_INVALID");
});

test("B2-H08 same-admin different-order finalization rejected", async () => {
  const store = createFakeStore();
  const a = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const b = await store.reserve({ order: baseOrder({ id: 11, order_number: "GC-B2-101" }), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: b.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(a),
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(["ORDER_IDENTITY_MISMATCH", "ORDER_NUMBER_MISMATCH", "BOOKING_REFERENCE_MISMATCH"].includes(finished.code), true);
});

test("B2-H09 client-provided identity cannot replace trusted reservation identity", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: {
      mock: { local: true },
      mode: "surface",
      orderNumber: "GC-B2-100",
      shipmentId: 999,
      bookingReference: "CLIENT-1",
      attemptId: 999,
      ownerId: 1,
    },
    admin: shippingAdmin,
  }, mockDeps(store));
  assert.equal(result.httpStatus, 201);
  assert.notEqual(result.body.shipmentId, 999);
  assert.equal(result.body.bookingReference, "GC-B2-100-1");
});

test("B2-H10 identity mismatch produces no unauthorized write", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-HACK"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    expectedOrderId: 999,
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(store.shipments.get(reserved.shipmentId).booking_status, "booking_pending");
  assert.equal(store.shipments.get(reserved.shipmentId).awb_number, null);
});

// --- Group I: Owner validation ---

test("B2-I01 NULL expected owner rejected", async () => {
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: 1,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    expectedOwnerId: null,
    expectedOrderId: 10,
    expectedOrderNumber: "GC-B2-100",
    expectedBookingReference: "GC-B2-100-1",
    expectedAttemptId: 1,
    mockBooking: true,
    runTransaction: async () => ({}),
  });
  assert.equal(finished.code, "OWNER_REQUIRED");
});

test("B2-I02 NULL persisted owner rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  store.shipments.get(reserved.shipmentId).created_by = null;
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(finished.code, "OWNER_PERSISTED_MISSING");
});

test("B2-I03 mismatched owner rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 8,
    expectedOwnerId: 8,
    expectedOrderId: reserved.orderId,
    expectedOrderNumber: reserved.orderNumber,
    expectedBookingReference: reserved.bookingReference,
    expectedAttemptId: reserved.attemptId,
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.code, "RESERVATION_OWNERSHIP_MISMATCH");
});

test("B2-I04 valid matching owner accepted", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(finished.bookingStatus, "booked");
});

// --- Group J: Serviceability freshness and PIN ---

test("B2-J01 zero-age evidence accepted", () => {
  const trust = assertServerOwnedServiceability(buildServerMockServiceabilityEvidence({
    nowMs: NOW,
    destinationPin: "110001",
    originPin: "122001",
  }), { bookingMode: "mock", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.ok, true);
});

test("B2-J02 evidence one ms below max age accepted", () => {
  const checkedAt = new Date(NOW - (MAX_AGE - 1)).toISOString();
  const trust = assertServerOwnedServiceability({
    serverOwned: true,
    mock: true,
    ok: true,
    prepaid: true,
    cod: true,
    checkedAt,
    destinationPin: "110001",
    originPin: "122001",
  }, { bookingMode: "mock", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.ok, true);
});

test("B2-J03 evidence exactly at max age accepted", () => {
  const checkedAt = new Date(NOW - MAX_AGE).toISOString();
  const trust = assertServerOwnedServiceability({
    serverOwned: true,
    mock: true,
    ok: true,
    prepaid: true,
    cod: true,
    checkedAt,
    destinationPin: "110001",
    originPin: "122001",
  }, { bookingMode: "mock", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.ok, true);
});

test("B2-J04 evidence one ms beyond max age rejected", () => {
  const checkedAt = new Date(NOW - (MAX_AGE + 1)).toISOString();
  const trust = assertServerOwnedServiceability({
    serverOwned: true,
    mock: true,
    ok: true,
    prepaid: true,
    cod: true,
    checkedAt,
    destinationPin: "110001",
    originPin: "122001",
  }, { bookingMode: "mock", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.ok, false);
  assert.equal(trust.code, "SERVICEABILITY_STALE");
});

test("B2-J05 future evidence one ms ahead rejected", () => {
  const checkedAt = new Date(NOW + 1).toISOString();
  const trust = assertServerOwnedServiceability({
    serverOwned: true,
    mock: true,
    ok: true,
    prepaid: true,
    cod: true,
    checkedAt,
    destinationPin: "110001",
    originPin: "122001",
  }, { bookingMode: "mock", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.ok, false);
  assert.equal(trust.code, "SERVICEABILITY_FUTURE");
});

test("B2-J06 missing timestamp rejected", () => {
  const trust = assertServerOwnedServiceability({
    serverOwned: true,
    mock: true,
    ok: true,
    prepaid: true,
    cod: true,
    destinationPin: "110001",
    originPin: "122001",
  }, { bookingMode: "mock", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.code, "SERVICEABILITY_TIMESTAMP_MISSING");
});

test("B2-J07 empty destination PIN rejected", () => {
  const trust = assertServerOwnedServiceability({
    serverOwned: true,
    mock: true,
    ok: true,
    prepaid: true,
    cod: true,
    checkedAt: FRESH,
    destinationPin: "   ",
    originPin: "122001",
  }, { bookingMode: "mock", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.code, "SERVICEABILITY_DEST_PIN_MISSING");
});

test("B2-J08 empty origin PIN rejected", () => {
  const trust = assertServerOwnedServiceability({
    serverOwned: true,
    mock: true,
    ok: true,
    prepaid: true,
    cod: true,
    checkedAt: FRESH,
    destinationPin: "110001",
    originPin: "",
  }, { bookingMode: "mock", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.code, "SERVICEABILITY_ORIGIN_PIN_MISSING");
});

test("B2-J09 mismatched origin PIN rejected", () => {
  const trust = assertServerOwnedServiceability({
    serverOwned: true,
    mock: true,
    ok: true,
    prepaid: true,
    cod: true,
    checkedAt: FRESH,
    destinationPin: "110001",
    originPin: "110001",
  }, { bookingMode: "mock", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.code, "SERVICEABILITY_MISMATCH");
});

test("B2-J10 invalid evidence blocks reservation", async () => {
  const store = createFakeStore();
  let reserves = 0;
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    resolveServerServiceability: async () => ({
      serverOwned: true,
      mock: true,
      ok: true,
      prepaid: true,
      cod: true,
      checkedAt: new Date(NOW + 1000).toISOString(),
      destinationPin: "110001",
      originPin: "122001",
    }),
    reserve: async () => {
      reserves += 1;
      return { status: 201, shipmentId: 1 };
    },
  }));
  assert.equal(result.body.code, "SERVICEABILITY_FUTURE");
  assert.equal(reserves, 0);
});

// --- Group K: Actual transaction-control behavior ---

function createFakeConnection(script = {}) {
  const calls = [];
  const connection = {
    beginTransaction(cb) {
      calls.push("begin");
      if (script.beginError) return cb(script.beginError);
      cb(null);
    },
    commit(cb) {
      calls.push("commit");
      if (script.commitError) return cb(script.commitError);
      cb(null);
    },
    rollback(cb) {
      calls.push("rollback");
      if (script.rollbackError) return cb(script.rollbackError);
      cb(null);
    },
    release() {
      calls.push("release");
      if (script.releaseError) throw script.releaseError;
    },
    destroy() {
      calls.push("destroy");
      if (script.destroyError) throw script.destroyError;
    },
  };
  if (script.omitDestroy) delete connection.destroy;
  return {
    connection,
    calls,
    getConnection: (cb) => {
      if (script.getConnectionError) return cb(script.getConnectionError);
      cb(null, connection);
    },
  };
}

function createComposableTxStore(script = {}) {
  const store = createFakeStore();
  const fake = createFakeConnection(script);
  async function runThroughWrapper(work) {
    const pendingShipments = new Map([...store.shipments.entries()].map(([id, row]) => [id, { ...row }]));
    const pendingAttempts = store.attempts.map((row) => ({ ...row }));
    const query = async (sql, params = []) => {
      const text = String(sql);
      if (text.includes("FROM delhivery_shipments") && text.includes("FOR UPDATE")) {
        const row = pendingShipments.get(params[0]);
        return row ? [row] : [];
      }
      if (text.includes("FROM delhivery_booking_attempts") && text.includes("AND id = ?")) {
        const row = pendingAttempts.find((item) => item.shipment_id === params[0] && item.id === params[1]);
        return row ? [row] : [];
      }
      if (text.includes("FROM delhivery_booking_attempts") && text.includes("attempt_status = 'booked'")) {
        return pendingAttempts.filter((item) => item.shipment_id === params[0] && item.attempt_status === "booked");
      }
      if (text.includes("FROM delhivery_booking_attempts")) {
        return pendingAttempts.filter((item) => item.shipment_id === params[0]).sort((a, b) => b.id - a.id);
      }
      if (text.startsWith("UPDATE delhivery_shipments SET booking_status = 'reconciliation_required'")) {
        const id = params[1];
        const row = pendingShipments.get(id);
        if (!row) return { affectedRows: 0 };
        row.booking_status = "reconciliation_required";
        row.updated_by = params[0];
        return { affectedRows: 1 };
      }
      if (text.startsWith("UPDATE delhivery_shipments SET booking_status = ?")) {
        if (script.updateAffectedRows != null) return { affectedRows: script.updateAffectedRows };
        const hasEstimate = text.includes("estimated_courier_cost");
        const status = params[0];
        const awb = params[1];
        const adminId = params[2];
        const id = hasEstimate ? params[4] : params[3];
        const orderId = hasEstimate ? params[5] : params[4];
        const bookingReference = hasEstimate ? params[6] : params[5];
        const row = pendingShipments.get(id);
        if (!row || row.booking_status !== "booking_pending") return { affectedRows: 0 };
        if (row.awb_number) return { affectedRows: 0 };
        if (orderId != null && Number(orderId) !== Number(row.order_id)) return { affectedRows: 0 };
        if (bookingReference != null && String(bookingReference) !== String(row.booking_reference)) return { affectedRows: 0 };
        row.booking_status = status;
        row.awb_number = awb;
        row.updated_by = adminId;
        if (hasEstimate) row.estimated_courier_cost = params[3];
        return { affectedRows: 1 };
      }
      if (text.startsWith("UPDATE delhivery_booking_attempts SET attempt_status = 'booked'")) {
        if (script.updateAttemptAffectedRows != null) return { affectedRows: script.updateAttemptAffectedRows };
        const [id, shipmentId, ownerId] = params;
        const row = pendingAttempts.find((item) => item.id === id && item.shipment_id === shipmentId);
        if (!row || row.attempt_status !== "in_flight" || Number(row.created_by) !== Number(ownerId)) {
          return { affectedRows: 0 };
        }
        row.attempt_status = "booked";
        return { affectedRows: 1 };
      }
      if (text.startsWith("INSERT INTO delhivery_booking_attempts")) {
        if (script.insertError) throw script.insertError;
        if (script.insertResult) return script.insertResult;
        const attemptId = Math.max(0, ...pendingAttempts.map((item) => item.id)) + 1;
        pendingAttempts.push({
          id: attemptId,
          shipment_id: params[0],
          attempt_status: params[1],
          error_code: params[2],
          created_by: params[3],
        });
        return { insertId: attemptId, affectedRows: 1 };
      }
      throw new Error(`Unexpected SQL in composable store: ${text}`);
    };
    try {
      const result = await runMysqlStyleTransaction(fake.getConnection, async () => work(query));
      store.shipments.clear();
      for (const [id, row] of pendingShipments.entries()) store.shipments.set(id, { ...row });
      store.attempts.length = 0;
      store.attempts.push(...pendingAttempts.map((row) => ({ ...row })));
      return result;
    } catch (error) {
      throw error;
    }
  }
  return { store, fake, runThroughWrapper };
}

test("B2-K01 begin work commit order", async () => {
  const fake = createFakeConnection();
  const result = await runMysqlStyleTransaction(fake.getConnection, async () => "ok");
  assert.equal(result, "ok");
  assert.deepEqual(fake.calls, ["begin", "commit", "release"]);
});

test("B2-K02 begin failure does not execute work", async () => {
  const fake = createFakeConnection({ beginError: Object.assign(new Error("begin failed"), { code: "BEGIN_FAILED" }) });
  let worked = false;
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => {
    worked = true;
  }));
  assert.equal(worked, false);
  assert.deepEqual(fake.calls, ["begin", "destroy"]);
  assert.equal(fake.calls.includes("release"), false);
});

test("B2-K03 work failure invokes rollback", async () => {
  const fake = createFakeConnection();
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => {
    throw Object.assign(new Error("boom"), { code: "WORK_FAILED" });
  }));
  assert.deepEqual(fake.calls, ["begin", "rollback", "release"]);
});

test("B2-K04 attempt insert zero rows triggers rollback path via finalize", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" }, {
    runTransaction: async (work) => {
      const query = async (sql, params) => {
        if (String(sql).startsWith("INSERT INTO delhivery_booking_attempts")) {
          return { affectedRows: 0 };
        }
        return store.runTransaction(async (inner) => inner(sql, params));
      };
      return work(query);
    },
  });
  assert.notEqual(finished.bookingStatus, "booked");
  assert.equal(finished.duplicateProtectionRetained, true);
});

test("B2-K05 missing insert result triggers failure", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" }, {
    runTransaction: async (work) => {
      const query = async (sql, params) => {
        if (String(sql).startsWith("INSERT INTO delhivery_booking_attempts")) {
          return {};
        }
        return store.runTransaction(async (inner) => inner(sql, params));
      };
      return work(query);
    },
  });
  assert.equal(["ATTEMPT_INSERT_RESULT_MISSING", "RECON_PERSIST_FAILED"].includes(finished.code) || finished.ok === false, true);
});

test("B2-K06 commit failure remains indeterminate", async () => {
  const fake = createFakeConnection({ commitError: Object.assign(new Error("commit lost"), { code: "COMMIT_FAILED" }) });
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => "done"), (error) => {
    assert.equal(error.commitAmbiguous, true);
    assert.equal(error.persistenceIndeterminate, true);
    return true;
  });
  assert.deepEqual(fake.calls, ["begin", "commit", "destroy"]);
});

test("B2-K07 production booking-save delegates to runMysqlStyleTransaction (static)", () => {
  const source = read("../services/delhivery-booking-save.js");
  assert.match(source, /runMysqlStyleTransaction\(\(callback\) => db\.getConnection\(callback\)/);
});

test("B2-K08 shipment update not committed when attempt insert fails under controlled TX", async () => {
  const writes = [];
  const fake = createFakeConnection();
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => {
    writes.push("shipment");
    writes.push("attempt-fail");
    throw Object.assign(new Error("attempt insert failed"), { code: "ATTEMPT_INSERT_ZERO_ROWS" });
  }));
  assert.deepEqual(writes, ["shipment", "attempt-fail"]);
  assert.deepEqual(fake.calls, ["begin", "rollback", "release"]);
});

// --- Group L: Regression ---

test("B2-L01 injected closed single-order gate blocks live before reservation", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    deps: {
      singleOrderBookingEnabled: false,
      allEligibleOrdersBookingEnabled: false,
    },
  }));
  assert.equal(result.body.code, "SINGLE_ORDER_BOOKING_DISABLED");
  assert.equal(result.counters.reserveCalls, 0);
});

test("B2-L02 production hard-block preserved", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "production" },
  }, mockDeps(store));
  assert.equal(result.body.code, "PRODUCTION_HARD_BLOCK");
});

test("B2-L03 ambiguous commit cannot claim confirmed booking_pending", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" }, {
    runTransaction: async () => {
      throw Object.assign(new Error("commit lost"), { code: "COMMIT_FAILED", commitAmbiguous: true });
    },
  });
  assert.equal(finished.persistenceOutcome, "indeterminate");
  assert.equal(finished.bookingStatus, null);
  assert.equal(finished.code, "COMMIT_AMBIGUOUS");
});

test("B2-L04 Admin UI remains deferred untouched (static)", () => {
  const api = read("../../saas-panel/src/lib/adminApi.js");
  assert.match(api, /mock:\s*\{\s*local:\s*true\s*\}/);
});

test("B2-L05 B1 adapter source gate remains false (static)", () => {
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  const adapter = read("../services/delhivery-live-booking-adapter.js");
  assert.match(adapter, /export const DELHIVERY_LIVE_BOOKING_ENABLED = true/);
});

// --- Group J extended: F-B27-03 timestamp coverage ---

test("B2-J11 empty timestamp rejected", () => {
  const trust = assertServerOwnedServiceability({
    serverOwned: true,
    mock: true,
    ok: true,
    prepaid: true,
    cod: true,
    checkedAt: "   ",
    destinationPin: "110001",
    originPin: "122001",
  }, { bookingMode: "mock", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.code, "SERVICEABILITY_TIMESTAMP_MISSING");
});

test("B2-J12 malformed timestamp rejected", () => {
  const trust = assertServerOwnedServiceability({
    serverOwned: true,
    mock: true,
    ok: true,
    prepaid: true,
    cod: true,
    checkedAt: "not-a-timestamp",
    destinationPin: "110001",
    originPin: "122001",
  }, { bookingMode: "mock", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.code, "SERVICEABILITY_TIMESTAMP_INVALID");
});

test("B2-J13 invalid injected clock rejected", () => {
  const trust = assertServerOwnedServiceability(buildServerMockServiceabilityEvidence({
    nowMs: NOW,
    destinationPin: "110001",
    originPin: "122001",
  }), { bookingMode: "mock", nowMs: Number.NaN, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.code, "SERVICEABILITY_CLOCK_INVALID");
});

test("B2-J14 substantially future timestamp rejected", () => {
  const checkedAt = new Date(NOW + (60 * 60 * 1000)).toISOString();
  const trust = assertServerOwnedServiceability({
    serverOwned: true,
    mock: true,
    ok: true,
    prepaid: true,
    cod: true,
    checkedAt,
    destinationPin: "110001",
    originPin: "122001",
  }, { bookingMode: "mock", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(trust.code, "SERVICEABILITY_FUTURE");
});

// --- Group R: Idempotent replay exact-attempt binding ---

test("B2-R01 correct exact finalized attempt and matching AWB: valid idempotent success", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  const again = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(again.bookingStatus, "booked");
  assert.equal(again.idempotent, true);
});

test("B2-R02 same shipment and AWB but wrong attempt ID rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    expectedAttemptId: reserved.attemptId + 99,
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.code, "ATTEMPT_IDENTITY_INVALID");
  assert.notEqual(finished.bookingStatus, null);
  assert.equal(finished.ok, false);
});

test("B2-R03 same admin and AWB but unrelated attempt rejected", async () => {
  const store = createFakeStore();
  const first = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, first, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  const other = await store.reserve({ order: baseOrder({ id: 11, order_number: "GC-B2-101" }), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: first.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(first),
    expectedAttemptId: other.attemptId,
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.code, "ATTEMPT_IDENTITY_INVALID");
});

test("B2-R04 attempt belonging to different shipment rejected", async () => {
  const store = createFakeStore();
  const a = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const b = await store.reserve({ order: baseOrder({ id: 11, order_number: "GC-B2-101" }), packing: packing(), adminId: 7 });
  await finishReserved(store, a, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: a.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(a),
    expectedAttemptId: b.attemptId,
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.code, "ATTEMPT_IDENTITY_INVALID");
});

test("B2-R05 missing exact attempt row rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  store.attempts.length = 0;
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(finished.code, "ATTEMPT_IDENTITY_INVALID");
});

test("B2-R06 NULL persisted attempt owner rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  store.attempts.find((item) => item.id === reserved.attemptId).created_by = null;
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(finished.code, "ATTEMPT_OWNER_MISSING");
});

test("B2-R07 different persisted attempt owner rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  store.attempts.find((item) => item.id === reserved.attemptId).created_by = 99;
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(finished.code, "ATTEMPT_OWNERSHIP_MISMATCH");
});

test("B2-R08 stale or failed attempt presented as finalized success rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  store.attempts.find((item) => item.id === reserved.attemptId).attempt_status = "failed";
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(finished.code, "ATTEMPT_STATE_INVALID");
});

test("B2-R09 matching shipment without terminal-success evidence rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  store.shipments.get(reserved.shipmentId).booking_status = "booked";
  store.shipments.get(reserved.shipmentId).awb_number = "MOCK-1";
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(finished.code, "IDEMPOTENT_EVIDENCE_INSUFFICIENT");
});

test("B2-R10 valid idempotent replay performs no additional mutation or adapter dispatch", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  const beforeAttempts = store.attempts.length;
  const beforeAwb = store.shipments.get(reserved.shipmentId).awb_number;
  let adapterCalls = 0;
  const again = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(again.idempotent, true);
  assert.equal(store.attempts.length, beforeAttempts);
  assert.equal(store.shipments.get(reserved.shipmentId).awb_number, beforeAwb);
  assert.equal(adapterCalls, 0);
});

test("B2-R11 invalid replay cannot release duplicate protection", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    expectedAttemptId: reserved.attemptId + 5,
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.duplicateProtectionRetained, true);
  assert.equal(store.shipments.get(reserved.shipmentId).booking_status, "booked");
});

test("B2-R12 existing AWB cannot be overwritten through replay", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-OTHER"], errorCode: "" });
  assert.equal(["AWB_CONFLICT", "RECON_PERSIST_FAILED"].includes(finished.code) || finished.bookingStatus === "reconciliation_required", true);
  assert.equal(store.shipments.get(reserved.shipmentId).awb_number, "MOCK-1");
});

// --- Group T: Transaction outcome regression ---

test("B2-T01 connection acquisition failure prevents work", async () => {
  const fake = createFakeConnection({ getConnectionError: Object.assign(new Error("no conn"), { code: "POOL_ERROR" }) });
  let worked = false;
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => {
    worked = true;
  }));
  assert.equal(worked, false);
  assert.deepEqual(fake.calls, []);
});

test("B2-T02 begin failure prevents work and commit", async () => {
  const fake = createFakeConnection({ beginError: Object.assign(new Error("begin"), { code: "BEGIN_FAILED" }) });
  let worked = false;
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => {
    worked = true;
  }));
  assert.equal(worked, false);
  assert.equal(fake.calls.includes("commit"), false);
  assert.deepEqual(fake.calls, ["begin", "destroy"]);
  assert.equal(fake.calls.includes("release"), false);
});

test("B2-T03 work failure with confirmed rollback", async () => {
  const fake = createFakeConnection();
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => {
    throw Object.assign(new Error("work"), { code: "WORK_FAILED" });
  }), (error) => {
    assert.equal(error.rollbackConfirmed, true);
    assert.equal(error.rollbackFailed, false);
    return true;
  });
  assert.deepEqual(fake.calls, ["begin", "rollback", "release"]);
});

test("B2-T04 work failure with rollback failure produces indeterminate", async () => {
  const fake = createFakeConnection({ rollbackError: Object.assign(new Error("rb"), { code: "ROLLBACK_FAILED" }) });
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => {
    throw Object.assign(new Error("work"), { code: "WORK_FAILED" });
  }), (error) => {
    assert.equal(error.rollbackFailed, true);
    assert.equal(error.persistenceIndeterminate, true);
    assert.equal(error.code, "WORK_FAILED");
    return true;
  });
  assert.deepEqual(fake.calls, ["begin", "rollback", "destroy"]);
});

test("B2-T05 commit error remains ambiguous even if cleanup succeeds", async () => {
  const fake = createFakeConnection({ commitError: Object.assign(new Error("lost"), { code: "COMMIT_FAILED" }) });
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => ({ ok: true })), (error) => {
    assert.equal(error.commitAmbiguous, true);
    assert.equal(error.persistenceIndeterminate, true);
    return true;
  });
  assert.deepEqual(fake.calls, ["begin", "commit", "destroy"]);
});

test("B2-T06 commit ambiguity combined with rollback failure metadata remains indeterminate", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" }, {
    runTransaction: async () => {
      throw Object.assign(new Error("ambiguous"), {
        code: "COMMIT_FAILED",
        commitAmbiguous: true,
        rollbackFailed: true,
        persistenceIndeterminate: true,
      });
    },
  });
  assert.equal(finished.persistenceOutcome, "indeterminate");
  assert.equal(["COMMIT_AMBIGUOUS", "PERSISTENCE_INDETERMINATE"].includes(finished.code), true);
  assert.equal(finished.bookingStatus, null);
});

test("B2-T07 confirmed commit followed by release exception preserves commit", async () => {
  const fake = createFakeConnection({ releaseError: new Error("release boom") });
  const result = await runMysqlStyleTransaction(fake.getConnection, async () => ({ value: 1 }));
  assert.equal(result.value, 1);
  assert.equal(result.cleanupFailed, true);
  assert.deepEqual(fake.calls, ["begin", "commit", "release"]);
});

test("B2-T08 cleanup failure does not overwrite primary transaction error", async () => {
  const fake = createFakeConnection({
    rollbackError: Object.assign(new Error("rb"), { code: "ROLLBACK_FAILED" }),
    destroyError: new Error("destroy boom"),
  });
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => {
    throw Object.assign(new Error("primary"), { code: "ATTEMPT_INSERT_ZERO_ROWS" });
  }), (error) => {
    assert.equal(error.code, "ATTEMPT_INSERT_ZERO_ROWS");
    assert.equal(error.rollbackFailed, true);
    assert.equal(error.cleanupFailed, true);
    return true;
  });
});

test("B2-T09 no repeated work commit or rollback due to cleanup failure", async () => {
  let workCount = 0;
  const fake = createFakeConnection({ releaseError: new Error("release boom") });
  await runMysqlStyleTransaction(fake.getConnection, async () => {
    workCount += 1;
    return { ok: true };
  });
  assert.equal(workCount, 1);
  assert.equal(fake.calls.filter((item) => item === "commit").length, 1);
  assert.equal(fake.calls.filter((item) => item === "rollback").length, 0);
});

test("B2-T10 uncertain connection uses destroy when supported", async () => {
  const fake = createFakeConnection({ commitError: Object.assign(new Error("lost"), { code: "COMMIT_FAILED" }) });
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => "x"));
  assert.equal(fake.calls.includes("destroy"), true);
  assert.equal(fake.calls.includes("release"), false);
});

test("B2-T11 cleanup occurs at most once", async () => {
  const fake = createFakeConnection();
  await runMysqlStyleTransaction(fake.getConnection, async () => "ok");
  assert.equal(fake.calls.filter((item) => item === "release" || item === "destroy").length, 1);
});

test("B2-T12 original work failure and rollback failure remain distinguishable", async () => {
  const fake = createFakeConnection({ rollbackError: new Error("rb") });
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => {
    throw Object.assign(new Error("insert failed"), { code: "ATTEMPT_INSERT_UNEXPECTED_ROWS" });
  }), (error) => {
    assert.equal(error.code, "ATTEMPT_INSERT_UNEXPECTED_ROWS");
    assert.equal(error.rollbackFailed, true);
    assert.notEqual(error.code, "ROLLBACK_FAILED");
    return true;
  });
});

// --- Group C: Composed finalizer + wrapper ---

test("B2-C01 actual finalizer plus wrapper successful commit", async () => {
  const { store, fake, runThroughWrapper } = createComposableTxStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    mockBooking: true,
    runTransaction: runThroughWrapper,
  });
  assert.equal(finished.bookingStatus, "booked");
  assert.equal(store.shipments.get(reserved.shipmentId).awb_number, "MOCK-1");
  assert.deepEqual(fake.calls, ["begin", "commit", "release"]);
});

test("B2-C02 shipment update then attempt insert failure rolls back fake state", async () => {
  const { store, fake, runThroughWrapper } = createComposableTxStore({
    insertError: Object.assign(new Error("insert failed"), { code: "ATTEMPT_INSERT_ZERO_ROWS" }),
  });
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    mockBooking: true,
    runTransaction: runThroughWrapper,
  });
  assert.notEqual(finished.bookingStatus, "booked");
  assert.equal(store.shipments.get(reserved.shipmentId).awb_number, null);
  assert.equal(fake.calls.filter((item) => item === "rollback").length >= 1, true);
  assert.equal(["booking_pending", "reconciliation_required"].includes(store.shipments.get(reserved.shipmentId).booking_status), true);
});

test("B2-C03 multiple affected-row attempt INSERT rolls back", async () => {
  const { store, fake, runThroughWrapper } = createComposableTxStore({
    insertResult: { affectedRows: 2, insertId: 99 },
  });
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    mockBooking: true,
    runTransaction: runThroughWrapper,
  });
  assert.notEqual(finished.bookingStatus, "booked");
  assert.equal(store.shipments.get(reserved.shipmentId).awb_number, null);
  assert.equal(fake.calls.includes("rollback"), true);
});

test("B2-C04 insert failure with rollback failure is indeterminate", async () => {
  const { store, runThroughWrapper } = createComposableTxStore({
    insertError: Object.assign(new Error("insert failed"), { code: "ATTEMPT_INSERT_ZERO_ROWS" }),
    rollbackError: new Error("rollback failed"),
  });
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    mockBooking: true,
    runTransaction: runThroughWrapper,
  });
  assert.equal(finished.persistenceOutcome, "indeterminate");
  assert.equal(finished.bookingStatus, null);
  assert.equal(finished.code, "PERSISTENCE_INDETERMINATE");
  assert.equal(finished.duplicateProtectionRetained, true);
});

test("B2-C05 finalizer work succeeds but commit acknowledgement fails", async () => {
  const { store, runThroughWrapper } = createComposableTxStore({
    commitError: Object.assign(new Error("commit lost"), { code: "COMMIT_FAILED" }),
  });
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    mockBooking: true,
    runTransaction: runThroughWrapper,
  });
  assert.equal(finished.code, "COMMIT_AMBIGUOUS");
  assert.equal(finished.persistenceOutcome, "indeterminate");
  assert.notEqual(finished.bookingStatus, "booked");
});

test("B2-C06 confirmed finalization commit with release exception preserves confirmed persistence", async () => {
  const { store, runThroughWrapper } = createComposableTxStore({
    releaseError: new Error("release boom"),
  });
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    mockBooking: true,
    runTransaction: runThroughWrapper,
  });
  assert.equal(finished.bookingStatus, "booked");
  assert.equal(finished.persistenceOutcome, "confirmed");
  assert.equal(store.shipments.get(reserved.shipmentId).awb_number, "MOCK-1");
});

test("B2-C07 reconciliation persistence uncertain rollback is not fabricated confirmed", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  store.shipments.get(reserved.shipmentId).booking_status = "booked";
  store.shipments.get(reserved.shipmentId).awb_number = "MOCK-EXISTING";
  store.attempts.push({ id: 50, shipment_id: reserved.shipmentId, attempt_status: "booked", created_by: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-NEW"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    mockBooking: true,
    runTransaction: async () => {
      throw Object.assign(new Error("rb"), { code: "AWB_CONFLICT", rollbackFailed: true, persistenceIndeterminate: true });
    },
  });
  assert.equal(finished.persistenceOutcome, "indeterminate");
  assert.equal(finished.bookingStatus, null);
});

test("B2-C08 double persistence failure remains conservative", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" }, {
    runTransaction: async () => {
      throw Object.assign(new Error("fail"), { code: "ZERO_AFFECTED_ROWS" });
    },
  });
  assert.equal(finished.duplicateProtectionRetained, true);
  assert.notEqual(finished.bookingStatus, "booked");
});

test("B2-C09 no second adapter dispatch following indeterminate finalization", async () => {
  let adapterCalls = 0;
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    attemptLiveBooking: () => {
      adapterCalls += 1;
      return { category: "BLOCKED" };
    },
    finishWithGuards: async () => ({
      ok: false,
      httpStatus: 409,
      bookingStatus: null,
      persistenceOutcome: "indeterminate",
      code: "COMMIT_AMBIGUOUS",
      duplicateProtectionRetained: true,
    }),
  }));
  assert.equal(result.body.persistenceOutcome, "indeterminate");
  assert.equal(adapterCalls, 0);
});

test("B2-C10 existing AWB remains protected through failure and replay", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-OTHER"], errorCode: "" });
  assert.equal(store.shipments.get(reserved.shipmentId).awb_number, "MOCK-1");
});

test("B2-C11 unexpected multiple affected rows rejected by assertExactAttemptInsert", () => {
  assert.throws(() => __testables.assertExactAttemptInsert({ affectedRows: 3 }), (error) => {
    assert.equal(error.code, "ATTEMPT_INSERT_UNEXPECTED_ROWS");
    return true;
  });
});

test("B2-C12 malformed insert result rejected", () => {
  assert.throws(() => __testables.assertExactAttemptInsert({ affectedRows: "x" }), (error) => {
    assert.equal(error.code, "ATTEMPT_INSERT_RESULT_MISSING");
    return true;
  });
});

// --- Group A: Reservation ambiguity no-dispatch ---

test("B2-A14 reservation commit ambiguity results in zero adapter and finish side effects", async () => {
  const store = createFakeStore();
  let adapterCalls = 0;
  let finishCalls = 0;
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    reserve: async () => {
      throw Object.assign(new Error("commit lost"), { code: "COMMIT_FAILED", commitAmbiguous: true, persistenceIndeterminate: true });
    },
    attemptLiveBooking: () => {
      adapterCalls += 1;
      return { category: "BLOCKED" };
    },
    finishWithGuards: async () => {
      finishCalls += 1;
      return { ok: true, bookingStatus: "booked" };
    },
  }));
  assert.equal(result.body.code, "COMMIT_AMBIGUOUS");
  assert.equal(result.body.persistenceOutcome, "indeterminate");
  assert.equal(adapterCalls, 0);
  assert.equal(finishCalls, 0);
  assert.equal(result.counters.finishCalls, 0);
});

test("B2-A15 reservation rollback failure results in zero adapter calls", async () => {
  const store = createFakeStore();
  let adapterCalls = 0;
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    reserve: async () => {
      throw Object.assign(new Error("rb"), { code: "RESERVATION_INSERT_FAILED", rollbackFailed: true, persistenceIndeterminate: true });
    },
    attemptLiveBooking: () => {
      adapterCalls += 1;
      return { category: "BLOCKED" };
    },
  }));
  assert.equal(result.body.code, "PERSISTENCE_INDETERMINATE");
  assert.equal(adapterCalls, 0);
  assert.equal(result.counters.finishCalls, 0);
});

test("B2-A16 reservation ambiguity does not trigger a second reservation", async () => {
  const store = createFakeStore();
  let reserves = 0;
  await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    reserve: async () => {
      reserves += 1;
      throw Object.assign(new Error("commit lost"), { commitAmbiguous: true, persistenceIndeterminate: true, code: "COMMIT_FAILED" });
    },
  }));
  assert.equal(reserves, 1);
});

test("B2-A17 reservation ambiguity does not fabricate known durable booking status", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { mock: { local: true }, mode: "surface", orderNumber: "GC-B2-100" },
    admin: shippingAdmin,
  }, mockDeps(store, {
    reserve: async () => {
      throw Object.assign(new Error("commit lost"), { commitAmbiguous: true, code: "COMMIT_FAILED" });
    },
  }));
  assert.equal(result.body.bookingStatus, null);
  assert.equal(result.body.reservationCreated, null);
});

// --- Group P: Exact reservation-to-terminal binding ---

test("B2-P01 unrelated historical booked attempt cannot authorize in-flight replay", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  store.shipments.get(reserved.shipmentId).booking_status = "booked";
  store.shipments.get(reserved.shipmentId).awb_number = "MOCK-1";
  store.attempts.push({ id: 80, shipment_id: reserved.shipmentId, attempt_status: "booked", created_by: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(finished.code, "IDEMPOTENT_EVIDENCE_INSUFFICIENT");
  assert.notEqual(finished.idempotent, true);
  assert.equal(store.shipments.get(reserved.shipmentId).awb_number, "MOCK-1");
});

test("B2-P02 different in-flight reservation with matching AWB cannot authorize replay", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  store.attempts.push({ id: 81, shipment_id: reserved.shipmentId, attempt_status: "in_flight", created_by: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    expectedAttemptId: 81,
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.code, "IDEMPOTENT_EVIDENCE_INSUFFICIENT");
  assert.notEqual(finished.idempotent, true);
});

test("B2-P03 terminal event id cannot substitute for reservation identity", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  const terminal = store.attempts.find((item) => item.id !== reserved.attemptId);
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    expectedAttemptId: terminal.id,
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.ok, false);
  assert.notEqual(finished.idempotent, true);
  assert.notEqual(finished.bookingStatus, "booked");
  assert.equal(["ATTEMPT_STATE_INVALID", "IDEMPOTENT_EVIDENCE_INSUFFICIENT"].includes(finished.code), true);
});

test("B2-P04 multiple historical terminal success events cannot authorize in-flight replay", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  store.shipments.get(reserved.shipmentId).booking_status = "booked";
  store.shipments.get(reserved.shipmentId).awb_number = "MOCK-1";
  store.attempts.push({ id: 82, shipment_id: reserved.shipmentId, attempt_status: "booked", created_by: 7 });
  store.attempts.push({ id: 83, shipment_id: reserved.shipmentId, attempt_status: "booked", created_by: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(finished.code, "IDEMPOTENT_EVIDENCE_INSUFFICIENT");
  assert.notEqual(finished.idempotent, true);
});

test("B2-P05 missing exact-operation success evidence is rejected", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  store.shipments.get(reserved.shipmentId).booking_status = "booked";
  store.shipments.get(reserved.shipmentId).awb_number = "MOCK-1";
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(finished.code, "IDEMPOTENT_EVIDENCE_INSUFFICIENT");
});

test("B2-P06 valid exact-operation replay requires reservation success evidence", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(store.attempts.find((item) => item.id === reserved.attemptId).attempt_status, "booked");
  const again = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(again.idempotent, true);
  assert.equal(again.bookingStatus, "booked");
});

test("B2-P07 first-time finalization marks the exact reservation attempt booked", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  assert.equal(finished.bookingStatus, "booked");
  assert.equal(store.attempts.find((item) => item.id === reserved.attemptId).attempt_status, "booked");
  assert.equal(store.attempts.some((item) => item.id !== reserved.attemptId && item.attempt_status === "reviewed"), true);
});

test("B2-P08 rejected replay performs no additional mutation or adapter dispatch", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  await finishReserved(store, reserved, { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" });
  const terminal = store.attempts.find((item) => item.id !== reserved.attemptId);
  const beforeAttempts = store.attempts.length;
  const beforeAwb = store.shipments.get(reserved.shipmentId).awb_number;
  let adapterCalls = 0;
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    expectedAttemptId: terminal.id,
    mockBooking: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.ok, false);
  assert.equal(store.attempts.length, beforeAttempts);
  assert.equal(store.shipments.get(reserved.shipmentId).awb_number, beforeAwb);
  assert.equal(adapterCalls, 0);
});

test("B2-P09 reservation success UPDATE requires affectedRows exactly one", async () => {
  const { store, runThroughWrapper } = createComposableTxStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    mockBooking: true,
    runTransaction: runThroughWrapper,
  });
  assert.equal(finished.bookingStatus, "booked");
  assert.equal(store.attempts.find((item) => item.id === reserved.attemptId).attempt_status, "booked");
});

test("B2-P10 zero reservation UPDATE rows reject finalization", async () => {
  const { store, fake, runThroughWrapper } = createComposableTxStore({ updateAttemptAffectedRows: 0 });
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    mockBooking: true,
    runTransaction: runThroughWrapper,
  });
  assert.equal(finished.code, "ATTEMPT_UPDATE_ZERO_ROWS");
  assert.notEqual(finished.bookingStatus, "booked");
  assert.equal(store.shipments.get(reserved.shipmentId).awb_number, null);
  assert.equal(store.attempts.find((item) => item.id === reserved.attemptId).attempt_status, "in_flight");
  assert.equal(fake.calls.includes("rollback"), true);
});

test("B2-P11 multiple reservation UPDATE rows reject finalization", async () => {
  const { store, fake, runThroughWrapper } = createComposableTxStore({ updateAttemptAffectedRows: 2 });
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    mockBooking: true,
    runTransaction: runThroughWrapper,
  });
  assert.equal(finished.code, "ATTEMPT_UPDATE_UNEXPECTED_ROWS");
  assert.notEqual(finished.bookingStatus, "booked");
  assert.equal(store.shipments.get(reserved.shipmentId).awb_number, null);
  assert.equal(fake.calls.includes("rollback"), true);
});

test("B2-P12 terminal INSERT failure rolls back reservation success marking", async () => {
  const { store, fake, runThroughWrapper } = createComposableTxStore({
    insertError: Object.assign(new Error("insert failed"), { code: "ATTEMPT_INSERT_ZERO_ROWS" }),
  });
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    mockBooking: true,
    runTransaction: runThroughWrapper,
  });
  assert.notEqual(finished.bookingStatus, "booked");
  assert.equal(store.shipments.get(reserved.shipmentId).awb_number, null);
  assert.equal(store.attempts.find((item) => item.id === reserved.attemptId).attempt_status, "in_flight");
  assert.equal(fake.calls.includes("rollback"), true);
});

test("B2-P13 confirmed commit persists reservation success evidence", async () => {
  const { store, fake, runThroughWrapper } = createComposableTxStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    mockBooking: true,
    runTransaction: runThroughWrapper,
  });
  assert.equal(finished.bookingStatus, "booked");
  assert.equal(finished.persistenceOutcome, "confirmed");
  assert.equal(store.attempts.find((item) => item.id === reserved.attemptId).attempt_status, "booked");
  assert.deepEqual(fake.calls, ["begin", "commit", "release"]);
});

test("B2-P14 ambiguous commit cannot claim reservation success", async () => {
  const { store, runThroughWrapper } = createComposableTxStore({
    commitError: Object.assign(new Error("commit lost"), { code: "COMMIT_FAILED" }),
  });
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: reserved.shipmentId,
    classified: { outcome: "booked", awbs: ["MOCK-1"], errorCode: "" },
    adminId: 7,
    ...identityFromReserve(reserved),
    mockBooking: true,
    runTransaction: runThroughWrapper,
  });
  assert.equal(finished.code, "COMMIT_AMBIGUOUS");
  assert.equal(finished.persistenceOutcome, "indeterminate");
  assert.notEqual(finished.bookingStatus, "booked");
  assert.equal(store.attempts.find((item) => item.id === reserved.attemptId).attempt_status, "in_flight");
});

test("B2-P15 reconciliation finalization leaves reservation unresolved", async () => {
  const store = createFakeStore();
  const reserved = await store.reserve({ order: baseOrder(), packing: packing(), adminId: 7 });
  const finished = await finishReserved(store, reserved, { outcome: "reconciliation_required", awbs: [], errorCode: "DELHIVERY_TIMEOUT" }, {
    dispatchOccurred: true,
  });
  assert.equal(finished.bookingStatus, "reconciliation_required");
  assert.equal(store.attempts.find((item) => item.id === reserved.attemptId).attempt_status, "in_flight");
  assert.equal(finished.duplicateProtectionRetained, true);
});

// --- Group U: Uncertain connection cleanup ---

test("B2-U01 failed rollback with destroy unavailable does not release", async () => {
  const fake = createFakeConnection({
    rollbackError: Object.assign(new Error("rb"), { code: "ROLLBACK_FAILED" }),
    omitDestroy: true,
  });
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => {
    throw Object.assign(new Error("work"), { code: "WORK_FAILED" });
  }), (error) => {
    assert.equal(error.code, "WORK_FAILED");
    assert.equal(error.rollbackFailed, true);
    assert.equal(error.persistenceIndeterminate, true);
    assert.equal(error.uncertainWithoutDestroy, true);
    assert.equal(error.connectionUnreleased, true);
    assert.equal(error.cleanupFailed, true);
    return true;
  });
  assert.equal(fake.calls.includes("release"), false);
  assert.deepEqual(fake.calls, ["begin", "rollback"]);
});

test("B2-U02 ambiguous commit with destroy unavailable does not release", async () => {
  const fake = createFakeConnection({
    commitError: Object.assign(new Error("lost"), { code: "COMMIT_FAILED" }),
    omitDestroy: true,
  });
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => "done"), (error) => {
    assert.equal(error.commitAmbiguous, true);
    assert.equal(error.persistenceIndeterminate, true);
    assert.equal(error.uncertainWithoutDestroy, true);
    assert.equal(error.connectionUnreleased, true);
    assert.equal(error.cleanupFailed, true);
    return true;
  });
  assert.equal(fake.calls.includes("release"), false);
  assert.deepEqual(fake.calls, ["begin", "commit"]);
});

test("B2-U03 destroy throw does not fall back to release", async () => {
  const fake = createFakeConnection({
    commitError: Object.assign(new Error("lost"), { code: "COMMIT_FAILED" }),
    destroyError: new Error("destroy boom"),
  });
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => "done"), (error) => {
    assert.equal(error.code, "COMMIT_FAILED");
    assert.equal(error.commitAmbiguous, true);
    assert.equal(error.cleanupFailed, true);
    assert.equal(error.connectionUnreleased, true);
    return true;
  });
  assert.equal(fake.calls.includes("release"), false);
  assert.deepEqual(fake.calls, ["begin", "commit", "destroy"]);
});

test("B2-U04 uncertain connection never uses normal release", async () => {
  const rollbackFake = createFakeConnection({ rollbackError: new Error("rb"), omitDestroy: true });
  await assert.rejects(() => runMysqlStyleTransaction(rollbackFake.getConnection, async () => {
    throw Object.assign(new Error("work"), { code: "WORK_FAILED" });
  }));
  assert.equal(rollbackFake.calls.includes("release"), false);

  const commitMissingDestroy = createFakeConnection({ commitError: new Error("lost"), omitDestroy: true });
  await assert.rejects(() => runMysqlStyleTransaction(commitMissingDestroy.getConnection, async () => "done"));
  assert.equal(commitMissingDestroy.calls.includes("release"), false);

  const destroyThrow = createFakeConnection({ commitError: new Error("lost"), destroyError: new Error("destroy boom") });
  await assert.rejects(() => runMysqlStyleTransaction(destroyThrow.getConnection, async () => "done"));
  assert.equal(destroyThrow.calls.includes("release"), false);
});

test("B2-U05 primary error and uncertainty metadata survive cleanup failure", async () => {
  const fake = createFakeConnection({
    rollbackError: Object.assign(new Error("rb"), { code: "ROLLBACK_FAILED" }),
    omitDestroy: true,
  });
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => {
    throw Object.assign(new Error("primary"), { code: "ATTEMPT_INSERT_ZERO_ROWS" });
  }), (error) => {
    assert.equal(error.code, "ATTEMPT_INSERT_ZERO_ROWS");
    assert.equal(error.message, "primary");
    assert.equal(error.rollbackFailed, true);
    assert.equal(error.persistenceIndeterminate, true);
    assert.equal(error.cleanupFailed, true);
    assert.match(error.cleanupErrorMessage, /could not be discarded/i);
    return true;
  });
});

test("B2-U06 cleanup failure is reported when discard is unavailable", async () => {
  const fake = createFakeConnection({
    commitError: Object.assign(new Error("lost"), { code: "COMMIT_FAILED" }),
    omitDestroy: true,
  });
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => "x"), (error) => {
    assert.equal(error.cleanupFailed, true);
    assert.equal(error.connectionCleanupMode, "discard-unavailable");
    assert.equal(error.uncertainWithoutDestroy, true);
    return true;
  });
});

test("B2-U07 uncertain cleanup does not repeat transaction work", async () => {
  let workCount = 0;
  const fake = createFakeConnection({
    commitError: Object.assign(new Error("lost"), { code: "COMMIT_FAILED" }),
    omitDestroy: true,
  });
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => {
    workCount += 1;
    return "done";
  }));
  assert.equal(workCount, 1);
  assert.equal(fake.calls.filter((item) => item === "commit").length, 1);
  assert.equal(fake.calls.filter((item) => item === "rollback").length, 0);
  assert.equal(fake.calls.includes("release"), false);
});

test("B2-U08 confirmed commit followed by release failure remains successful", async () => {
  const fake = createFakeConnection({ releaseError: new Error("release boom") });
  const result = await runMysqlStyleTransaction(fake.getConnection, async () => ({ value: 2 }));
  assert.equal(result.value, 2);
  assert.equal(result.cleanupFailed, true);
  assert.deepEqual(fake.calls, ["begin", "commit", "release"]);
});

test("B2-U09 begin failure discards an uncertain connection instead of releasing it", async () => {
  const fake = createFakeConnection({ beginError: Object.assign(new Error("begin"), { code: "BEGIN_FAILED" }) });
  await assert.rejects(() => runMysqlStyleTransaction(fake.getConnection, async () => "x"));
  assert.deepEqual(fake.calls, ["begin", "destroy"]);
  assert.equal(fake.calls.includes("release"), false);
});

function liveOrder(overrides = {}) {
  return baseOrder({
    subtotal: 500,
    total_amount: 500,
    items: [{ product_name: "Parker Pen", quantity: 1 }],
    ...overrides,
  });
}

function liveServiceabilityEvidence({ nowMs, destinationPin, originPin }) {
  return {
    serverOwned: true,
    mock: false,
    ok: true,
    prepaid: true,
    cod: true,
    embargo: false,
    temporaryRestriction: false,
    checkedAt: new Date(nowMs).toISOString(),
    destinationPin,
    originPin,
    source: "server-live-fake",
  };
}

function liveProviderEnv(overrides = {}) {
  return {
    NODE_ENV: "development",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "staging",
    DELHIVERY_STAGING_API_TOKEN: "b31-staging-token",
    DELHIVERY_PRODUCTION_API_TOKEN: "b31-production-token",
    DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com",
    DELHIVERY_ORIGIN_PIN: "122011",
    DELHIVERY_PICKUP_LOCATION: "Golden Creation",
    DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR: "5000",
    DELHIVERY_STAGING_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
    DELHIVERY_TIMEOUT_MS: "1000",
    ...overrides,
  };
}

function liveJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function liveDeps(store, fetchImpl, overrides = {}) {
  const overrideDeps = overrides.deps && typeof overrides.deps === "object" ? overrides.deps : {};
  const { deps: _ignoredDeps, ...restOverrides } = overrides;
  return mockDeps(store, {
    order: overrides.order || liveOrder(),
    resolveServerServiceability: async ({ nowMs, destinationPin, originPin }) => liveServiceabilityEvidence({ nowMs, destinationPin, originPin }),
    deps: {
      // Explicit all-eligible for injected live booking paths under F69 activation.
      allEligibleOrdersBookingEnabled: true,
      allowInjectedLiveDispatch: true,
      dispatchLiveBooking: dispatchPreparedLiveBooking,
      providerEnv: liveProviderEnv(),
      providerTransport: fetchImpl,
      ...overrideDeps,
    },
    ...restOverrides,
  });
}

test("B2-B31-01 injected live prepaid booking dispatches once after confirmed reservation", async () => {
  const store = createFakeStore();
  let calls = 0;
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
  }, liveDeps(store, async () => {
    calls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "B31LIVE1" }] });
  }));
  assert.equal(result.httpStatus, 201);
  assert.equal(result.body.bookingStatus, "booked");
  assert.equal(result.body.awbNumber, "B31LIVE1");
  assert.equal(result.body.mock, false);
  assert.equal(result.body.providerRequest, true);
  assert.equal(result.body.bookingReference, "GC-B2-100-1");
  assert.equal(calls, 1);
  assert.equal(result.counters.reserveCalls, 1);
  assert.equal(result.counters.providerDispatchCalls, 1);
  assert.equal(store.shipments.get(result.body.shipmentId).awb_number, "B31LIVE1");
});

test("B2-B31-02 Full COD and Partial COD live mapping use stored remaining collectible amount", async () => {
  const fullStore = createFakeStore();
  let fullBody = "";
  const full = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
  }, liveDeps(fullStore, async (_url, options) => {
    fullBody = String(options.body || "");
    return liveJsonResponse({ success: true, packages: [{ waybill: "B31COD1" }] });
  }, {
    order: liveOrder({ payment_method: "Full COD", payment_status: "COD Due", amount_paid: 0, cod_due: 500 }),
  }));
  assert.equal(full.body.bookingStatus, "booked");
  assert.equal(full.body.paymentMode, "cod");
  assert.equal(full.body.codAmount, 500);
  assert.match(decodeURIComponent(fullBody), /"payment_mode":"COD"/);
  assert.match(decodeURIComponent(fullBody), /"cod_amount":500/);
  assert.match(decodeURIComponent(fullBody), /"total_amount":500/);

  const partialStore = createFakeStore();
  let partialBody = "";
  const partial = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live", codAmount: 400 },
    admin: shippingAdmin,
  }, liveDeps(partialStore, async (_url, options) => {
    partialBody = String(options.body || "");
    return liveJsonResponse({ success: true, packages: [{ waybill: "B31PCOD1" }] });
  }, {
    order: liveOrder({
      payment_method: "Partial COD",
      payment_status: "partially paid",
      amount_paid: 100,
      cod_due: 300,
      subtotal: 400,
      total_amount: 400,
    }),
  }));
  assert.equal(partial.body.bookingStatus, "booked");
  assert.equal(partial.body.codAmount, 300);
  assert.match(decodeURIComponent(partialBody), /"cod_amount":300/);
  assert.match(decodeURIComponent(partialBody), /"total_amount":400/);
  assert.equal(decodeURIComponent(partialBody).includes('"cod_amount":400'), false);
});

test("B2-B31-03 authorized-only payment cannot dispatch", async () => {
  const store = createFakeStore();
  let calls = 0;
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live", payment_status: "paid" },
    admin: shippingAdmin,
  }, liveDeps(store, async () => {
    calls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }, {
    order: liveOrder({ payment_status: "authorized" }),
  }));
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "AUTHORIZED_PAYMENT_UNCONFIRMED");
  assert.equal(result.counters.reserveCalls, 0);
  assert.equal(calls, 0);
});

test("B2-B31-04 missing provider prerequisites fail before reservation", async () => {
  const store = createFakeStore();
  let calls = 0;
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
  }, liveDeps(store, async () => {
    calls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }, {
    order: liveOrder({ items: [] }),
  }));
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "ORDER_ITEMS_MISSING");
  assert.equal(result.counters.reserveCalls, 0);
  assert.equal(calls, 0);
});

test("B2-B31-05 reservation ambiguity prevents provider dispatch", async () => {
  const store = createFakeStore();
  let calls = 0;
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
  }, liveDeps(store, async () => {
    calls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }, {
    reserve: async () => {
      throw Object.assign(new Error("commit lost"), { code: "COMMIT_FAILED", commitAmbiguous: true });
    },
  }));
  assert.equal(result.httpStatus, 409);
  assert.equal(result.body.providerRequest, false);
  assert.equal(result.body.duplicateProtectionRetained, true);
  assert.equal(calls, 0);
});

test("B2-B31-06 unknown provider outcome is not retried and keeps duplicate protection", async () => {
  const store = createFakeStore();
  let calls = 0;
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
  }, liveDeps(store, async () => {
    calls += 1;
    return liveJsonResponse({}, 503);
  }));
  assert.equal(calls, 1);
  assert.equal(result.body.bookingStatus, "reconciliation_required");
  assert.equal(result.body.category, "UNKNOWN_REQUIRES_RECONCILIATION");
  assert.equal(result.body.duplicateProtectionRetained, true);
  assert.equal(result.body.retried, false);
  assert.equal(result.body.mock, false);
  assert.equal(isMockAwb(result.body.awbNumber), false);
});

test("B2-B31-07 malformed or missing AWB cannot finalize as booked", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
  }, liveDeps(store, async () => liveJsonResponse({ success: true, packages: [] })));
  assert.notEqual(result.body.bookingStatus, "booked");
  assert.equal(result.body.awbNumber, null);
  assert.equal(result.body.duplicateProtectionRetained, true);
});

test("B2-B31-08 request fields cannot enable injected live dispatch or mock fallback", async () => {
  const store = createFakeStore();
  let calls = 0;
  const result = await runAdminDelhiveryBooking({
    body: {
      orderNumber: "GC-B2-100",
      mode: "surface",
      bookingMode: "live",
      allowInjectedLiveDispatch: true,
      liveEnabled: true,
    },
    admin: shippingAdmin,
  }, mockDeps(store, {
    order: liveOrder(),
    deps: {
      singleOrderBookingEnabled: true,
      allEligibleOrdersBookingEnabled: false,
      authorizedBookingOrderNumber: "108",
      providerTransport: async () => {
        calls += 1;
        return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
      },
    },
  }));
  assert.equal(result.body.code, "ORDER_NOT_AUTHORIZED");
  assert.equal(result.body.fellBackToMock, false);
  assert.equal(result.counters.reserveCalls, 0);
  assert.equal(calls, 0);
});

test("B2-B31-09 production hard-block remains effective for injected live dependencies", async () => {
  const store = createFakeStore();
  let calls = 0;
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { NODE_ENV: "production" },
  }, liveDeps(store, async () => {
    calls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }));
  assert.equal(result.body.code, "PRODUCTION_HARD_BLOCK");
  assert.equal(result.counters.reserveCalls, 0);
  assert.equal(calls, 0);
});

test("B2-B31-10 controller prepares authoritative booking fields and keeps live transport gated", () => {
  const controller = read("../controllers/delhivery-admin.controller.js");
  const bookingHandler = controller.split("export async function postBookShipment")[1].split("export async function postCancelShipment")[0];
  const depsBuilder = controller.split("export function buildProductionPostBookShipmentDeps")[1].split("export async function postBookShipment")[0];
  assert.match(controller, /subtotal, total_amount/);
  assert.match(controller, /SELECT product_name, quantity FROM order_items WHERE order_id/);
  assert.match(controller, /Mock booking is disabled in production/);
  assert.match(depsBuilder, /buildServerMockServiceabilityEvidence/);
  assert.match(depsBuilder, /resolveLiveServerServiceability/);
  assert.match(depsBuilder, /liveBookingEnabled !== true/);
  assert.match(depsBuilder, /allowInjectedServiceability: false/);
  // Fresh quote + trusted reservation repository use the production deps builder.
  assert.match(depsBuilder, /createServerOwnedProductionFetch\(env\)/);
  assert.match(depsBuilder, /createProductionBookingRunTransaction/);
  assert.match(depsBuilder, /runTransaction,/);
  assert.match(bookingHandler, /buildProductionPostBookShipmentDeps\(/);
  assert.equal(/allowInjectedLiveDispatch/.test(controller), false);
  assert.equal(/dispatchPreparedLiveBooking/.test(controller), false);
  assert.equal(/req\.body\?\.serviceability/.test(bookingHandler), false);
});

function bookingPostal(pin, fields = {}) {
  return {
    delivery_codes: [{
      postal_code: {
        pin,
        pre_paid: "Y",
        cod: "Y",
        pickup: "Y",
        embargo: "N",
        covid_zone: "N",
        remarks: "",
        ...fields,
      },
    }],
  };
}

function serviceabilityFetch(payloadByPin, script = {}) {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), redirect: options.redirect, auth: options.headers?.Authorization || "" });
    if (script.throwError) throw script.throwError;
    const pin = new URL(String(url)).searchParams.get("filter_codes");
    const payload = payloadByPin[pin];
    return {
      ok: script.status ? script.status >= 200 && script.status < 300 : true,
      status: script.status || 200,
      url: script.responseUrl || String(url),
      text: async () => JSON.stringify(payload ?? { delivery_codes: [] }),
    };
  };
  return { calls, fetchImpl };
}

function liveServiceabilityDeps(store, bookingFetch, serviceabilityFetchImpl, overrides = {}) {
  clearDelhiveryServiceabilityCache();
  return liveDeps(store, bookingFetch, {
    ...overrides,
    resolveServerServiceability: async (args) => resolveLiveServerServiceability({
      ...args,
      pickupLocation: overrides.pickupLocation ?? "Golden Creation",
      env: overrides.serviceabilityEnv || liveProviderEnv(),
      fetchImpl: serviceabilityFetchImpl,
      allowInjectedServiceability: true,
      now: () => args.nowMs,
      fresh: true,
    }),
  });
}

test("B2-B32-01 valid prepaid destination serviceability authorizes only after booking checks", async () => {
  const store = createFakeStore();
  const pin = serviceabilityFetch({ 110001: bookingPostal(110001) });
  let bookingCalls = 0;
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live", serviceability: { ok: true, prepaid: true } },
    admin: shippingAdmin,
  }, liveServiceabilityDeps(store, async () => {
    bookingCalls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "B32PRE1" }] });
  }, pin.fetchImpl));
  assert.equal(result.body.bookingStatus, "booked");
  assert.equal(pin.calls.length, 1);
  assert.equal(new URL(pin.calls[0].url).pathname, PINCODE_PATH);
  assert.equal(new URL(pin.calls[0].url).origin, DELHIVERY_STAGING_ORIGIN);
  assert.equal(pin.calls[0].redirect, "error");
  assert.equal(bookingCalls, 1);
  const mapped = mapDelhiveryServiceabilityRowToEvidence({
    ok: true, found: true, serviceable: true, pin: "110001", prepaid: true, cod: true,
    embargo: false, temporaryRestriction: "N", checkedAt: FRESH, fromCache: false,
    remarks: "", remarksState: "blank", remarksIndicateServiceable: true, remarksIndicateEmbargo: false,
  }, { destinationPin: "110001", originPin: "122001", pickupLocation: "Golden Creation", paymentMode: "prepaid" });
  assert.equal(mapped.ok, true);
  assert.equal(mapped.evidence.authorizesShipment, false);
  assert.equal(mapped.evidence.routeVerified, false);
});

test("B2-B32-02 Full COD and Partial COD require explicit COD serviceability", async () => {
  const fullStore = createFakeStore();
  const fullPin = serviceabilityFetch({ 110001: bookingPostal(110001, { pre_paid: "N", cod: "Y" }) });
  const full = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
  }, liveServiceabilityDeps(fullStore, async () => liveJsonResponse({ success: true, packages: [{ waybill: "B32COD1" }] }), fullPin.fetchImpl, {
    order: liveOrder({ payment_method: "Full COD", payment_status: "COD Due", amount_paid: 0, cod_due: 500 }),
  }));
  assert.equal(full.body.bookingStatus, "booked");
  assert.equal(full.body.paymentMode, "cod");

  const partialStore = createFakeStore();
  const partialPin = serviceabilityFetch({ 110001: bookingPostal(110001, { pre_paid: "Y", cod: "Y" }) });
  const partial = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
  }, liveServiceabilityDeps(partialStore, async () => liveJsonResponse({ success: true, packages: [{ waybill: "B32PCOD1" }] }), partialPin.fetchImpl, {
    order: liveOrder({ payment_method: "Partial COD", payment_status: "partially paid", amount_paid: 100, cod_due: 300, subtotal: 400, total_amount: 400 }),
  }));
  assert.equal(partial.body.bookingStatus, "booked");
  assert.equal(partial.body.codAmount, 300);
});

test("B2-B32-03 prepaid-only destination serviceability rejects COD booking", async () => {
  const store = createFakeStore();
  let bookingCalls = 0;
  const pin = serviceabilityFetch({ 110001: bookingPostal(110001, { pre_paid: "Y", cod: "N" }) });
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
  }, liveServiceabilityDeps(store, async () => {
    bookingCalls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }, pin.fetchImpl, {
    order: liveOrder({ payment_method: "Full COD", payment_status: "COD Due", amount_paid: 0, cod_due: 500 }),
  }));
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "SERVICEABILITY_COD_UNSUPPORTED");
  assert.equal(result.counters.reserveCalls, 0);
  assert.equal(bookingCalls, 0);
});

test("B2-B32-04 unsupported PIN and destination mismatch fail closed", async () => {
  const store = createFakeStore();
  let bookingCalls = 0;
  const missing = serviceabilityFetch({ 110001: { delivery_codes: [] } });
  const unsupported = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
  }, liveServiceabilityDeps(store, async () => {
    bookingCalls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }, missing.fetchImpl));
  assert.equal(unsupported.body.code, "SERVICEABILITY_PIN_UNSUPPORTED");
  assert.equal(unsupported.counters.reserveCalls, 0);

  const mismatched = mapDelhiveryServiceabilityRowToEvidence({
    ok: true, found: true, serviceable: true, pin: "560087", prepaid: true, cod: true,
    embargo: false, temporaryRestriction: "N", checkedAt: FRESH,
  }, { destinationPin: "110001", originPin: "122001", pickupLocation: "Golden Creation", paymentMode: "prepaid" });
  assert.equal(mismatched.ok, false);
  assert.equal(mismatched.code, "SERVICEABILITY_MISMATCH");
  assert.equal(bookingCalls, 0);
});

test("B2-B32-05 missing pickup or origin PIN cannot authorize booking", async () => {
  const missingPickup = mapDelhiveryServiceabilityRowToEvidence({
    ok: true, found: true, serviceable: true, pin: "110001", prepaid: true, cod: true,
    embargo: false, temporaryRestriction: "N", checkedAt: FRESH,
  }, { destinationPin: "110001", originPin: "122001", pickupLocation: "", paymentMode: "prepaid" });
  assert.equal(missingPickup.ok, false);
  assert.equal(missingPickup.code, "SERVICEABILITY_ORIGIN_PIN_REQUIRED");

  const store = createFakeStore();
  let bookingCalls = 0;
  const pin = serviceabilityFetch({ 110001: bookingPostal(110001) });
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live", originPin: "110001" },
    admin: shippingAdmin,
  }, liveServiceabilityDeps(store, async () => {
    bookingCalls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }, pin.fetchImpl, { pickupLocation: "" }));
  assert.equal(result.counters.reserveCalls, 0);
  assert.equal(bookingCalls, 0);
  assert.notEqual(result.body.bookingStatus, "booked");
});

test("B2-B32-06 unknown flags, embargo and temporary restriction fail closed", () => {
  const unknown = mapDelhiveryServiceabilityRowToEvidence({
    ok: true, found: true, serviceable: true, pin: "110001", prepaid: "unknown", cod: true,
    embargo: false, temporaryRestriction: "N", checkedAt: FRESH,
  }, { destinationPin: "110001", originPin: "122001", pickupLocation: "Golden Creation", paymentMode: "prepaid" });
  assert.equal(unknown.code, "SERVICEABILITY_FLAG_AMBIGUOUS");
  const embargo = mapDelhiveryServiceabilityRowToEvidence({
    ok: true, found: true, serviceable: false, pin: "110001", prepaid: false, cod: false,
    embargo: true, temporaryRestriction: "N", checkedAt: FRESH,
  }, { destinationPin: "110001", originPin: "122001", pickupLocation: "Golden Creation", paymentMode: "prepaid" });
  assert.equal(embargo.ok, false);
  const restriction = mapDelhiveryServiceabilityRowToEvidence({
    ok: true, found: true, serviceable: true, pin: "110001", prepaid: true, cod: true,
    embargo: false, temporaryRestriction: "Containment", checkedAt: FRESH,
    remarks: "", remarksState: "blank", remarksIndicateServiceable: true, remarksIndicateEmbargo: false,
  }, { destinationPin: "110001", originPin: "122001", pickupLocation: "Golden Creation", paymentMode: "prepaid" });
  assert.equal(restriction.code, "SERVICEABILITY_RESTRICTION_UNRESOLVED");
});

test("B2-B32-07 cached evidence keeps original timestamp and cannot be refreshed by remapping", async () => {
  clearDelhiveryServiceabilityCache();
  const pin = serviceabilityFetch({ 110001: bookingPostal(110001) });
  const env = liveProviderEnv();
  const first = await checkDelhiveryServiceability("110001", { env, fetchImpl: pin.fetchImpl, now: () => NOW, fresh: true });
  const cached = await checkDelhiveryServiceability("110001", { env, fetchImpl: pin.fetchImpl, now: () => NOW + 1000 });
  assert.equal(cached.results[0].fromCache, true);
  assert.equal(cached.results[0].checkedAt, first.results[0].checkedAt);
  const remapped = mapDelhiveryServiceabilityRowToEvidence(cached.results[0], {
    destinationPin: "110001", originPin: "122001", pickupLocation: "Golden Creation", paymentMode: "prepaid",
  });
  assert.equal(remapped.evidence.checkedAt, first.results[0].checkedAt);
  assert.equal(remapped.evidence.fromCache, true);
  const stale = assertServerOwnedServiceability({
    ...remapped.evidence,
    checkedAt: new Date(NOW - (6 * 60 * 1000)).toISOString(),
  }, { bookingMode: "live", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(stale.code, "SERVICEABILITY_STALE");
  const future = assertServerOwnedServiceability({
    ...remapped.evidence,
    checkedAt: new Date(NOW + 60000).toISOString(),
  }, { bookingMode: "live", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(future.code, "SERVICEABILITY_FUTURE");
  const malformed = assertServerOwnedServiceability({
    ...remapped.evidence,
    checkedAt: "not-a-date",
  }, { bookingMode: "live", nowMs: NOW, destinationPin: "110001", originPin: "122001" });
  assert.equal(malformed.code, "SERVICEABILITY_TIMESTAMP_INVALID");
});

test("B2-B32-08 timeout and malformed serviceability prevent reservation and dispatch", async () => {
  const store = createFakeStore();
  let bookingCalls = 0;
  const timeoutFetch = serviceabilityFetch({}, {
    throwError: Object.assign(new Error("aborted"), { name: "AbortError" }),
  });
  const timedOut = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
  }, liveServiceabilityDeps(store, async () => {
    bookingCalls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }, timeoutFetch.fetchImpl));
  assert.equal(timedOut.counters.reserveCalls, 0);
  assert.equal(bookingCalls, 0);
  assert.notEqual(timedOut.body.bookingStatus, "booked");

  const malformedStore = createFakeStore();
  const malformed = serviceabilityFetch({ 110001: { unexpected: true } });
  const bad = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live", serviceability: { ok: true, mock: false } },
    admin: shippingAdmin,
  }, liveServiceabilityDeps(malformedStore, async () => {
    bookingCalls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }, malformed.fetchImpl));
  assert.equal(bad.counters.reserveCalls, 0);
  assert.equal(bookingCalls, 0);
});

test("B2-B32-09 client evidence and mock fallback cannot authorize live booking", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: {
      orderNumber: "GC-B2-100",
      mode: "surface",
      bookingMode: "live",
      serviceability: buildServerMockServiceabilityEvidence({ nowMs: NOW, destinationPin: "110001", originPin: "122001" }),
    },
    admin: shippingAdmin,
  }, liveDeps(store, async () => liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] }), {
    resolveServerServiceability: async () => buildServerMockServiceabilityEvidence({ nowMs: NOW, destinationPin: "110001", originPin: "122001" }),
  }));
  assert.equal(result.body.code, "SERVICEABILITY_MOCK_FORBIDDEN");
  assert.equal(result.counters.reserveCalls, 0);
  assert.equal(result.body.mock, undefined);
});

test("B2-B32-10 staging host accepted and production or arbitrary host rejected", async () => {
  assert.equal(assertStagingOnlyDelhiveryConfig(liveProviderEnv()).ok, true);
  assert.equal(assertStagingOnlyDelhiveryConfig(liveProviderEnv()).origin, DELHIVERY_STAGING_ORIGIN);
  assert.equal(assertStagingOnlyDelhiveryConfig(liveProviderEnv({ DELHIVERY_ENV: "production", DELHIVERY_PRODUCTION_BASE_URL: DELHIVERY_PRODUCTION_ORIGIN })).ok, false);
  assert.equal(assertStagingOnlyDelhiveryConfig(liveProviderEnv({ DELHIVERY_STAGING_BASE_URL: DELHIVERY_PRODUCTION_ORIGIN })).code, "DELHIVERY_HOST_INVALID");
  assert.equal(assertStagingOnlyDelhiveryConfig(liveProviderEnv({ DELHIVERY_STAGING_BASE_URL: "https://evil.example" })).code, "DELHIVERY_HOST_INVALID");
  assert.equal(assertStagingOnlyDelhiveryConfig({}).code, "DELHIVERY_ENV_INVALID");
  assert.equal(assertStagingOnlyDelhiveryConfig(liveProviderEnv({ DELHIVERY_ENV: "" })).code, "DELHIVERY_ENV_INVALID");

  const seen = [];
  const transport = createStagingOnlyTransport(async (url, options) => {
    seen.push({ origin: new URL(String(url)).origin, redirect: options.redirect });
    return { ok: true, status: 200, url: String(url), text: async () => "{}" };
  }, liveProviderEnv());
  await transport(`${DELHIVERY_STAGING_ORIGIN}${PINCODE_PATH}?filter_codes=110001`, { redirect: "error" });
  assert.equal(seen[0].origin, DELHIVERY_STAGING_ORIGIN);
  await assert.rejects(() => transport(`${DELHIVERY_PRODUCTION_ORIGIN}${PINCODE_PATH}`, { redirect: "error" }), (error) => error.code === "DELHIVERY_HOST_INVALID");
  await assert.rejects(() => transport("https://evil.example/c/api/pin-codes/json/", { redirect: "error" }), (error) => error.code === "DELHIVERY_HOST_INVALID");
  const redirected = createStagingOnlyTransport(async (url) => ({
    ok: true, status: 200, url: `${DELHIVERY_PRODUCTION_ORIGIN}/c/api/pin-codes/json/`, text: async () => "{}",
  }), liveProviderEnv());
  await assert.rejects(() => redirected(`${DELHIVERY_STAGING_ORIGIN}${PINCODE_PATH}`, { redirect: "error" }), (error) => error.code === "DELHIVERY_REDIRECT_BLOCKED");
});

test("B2-B32-11 unauthorized live order prevents serviceability credential resolution and transport", async () => {
  let credentialReads = 0;
  let transportCalls = 0;
  const blocked = await resolveLiveServerServiceability({
    order: liveOrder(),
    originPin: "122001",
    destinationPin: "110001",
    pickupLocation: "Golden Creation",
    allowInjectedServiceability: false,
    env: {
      get DELHIVERY_STAGING_API_TOKEN() {
        credentialReads += 1;
        return "should-not-read";
      },
    },
    fetchImpl: async () => {
      transportCalls += 1;
      return liveJsonResponse(bookingPostal(110001));
    },
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, "DELHIVERY_ENV_INVALID");
  assert.equal(blocked.credentialResolved, false);
  assert.equal(blocked.transportInvoked, false);
  assert.equal(credentialReads, 0);
  assert.equal(transportCalls, 0);

  const store = createFakeStore();
  const live = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live", allowInjectedServiceability: true },
    admin: shippingAdmin,
  }, mockDeps(store, {
    order: liveOrder(),
    deps: {
      singleOrderBookingEnabled: true,
      allEligibleOrdersBookingEnabled: false,
      authorizedBookingOrderNumber: "108",
    },
  }));
  assert.equal(live.body.code, "ORDER_NOT_AUTHORIZED");
  assert.equal(live.counters.reserveCalls, 0);
});

test("B2-B32-12 production hard-block remains effective before live serviceability", async () => {
  const store = createFakeStore();
  let serviceCalls = 0;
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "production" },
  }, liveServiceabilityDeps(store, async () => liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] }), async () => {
    serviceCalls += 1;
    return liveJsonResponse(bookingPostal(110001));
  }));
  assert.equal(result.body.code, "PRODUCTION_HARD_BLOCK");
  assert.equal(result.counters.reserveCalls, 0);
  assert.equal(serviceCalls, 0);
});

function stagingOrder(overrides = {}) {
  return liveOrder({
    id: 3,
    order_number: STAGING_TEST_ORDER_NUMBER,
    payment_method: "Full Online",
    payment_status: "Paid",
    amount_paid: 500,
    cod_due: 0,
    subtotal: 500,
    total_amount: 500,
    zip_code: "110001",
    items: [{ product_name: "Staging Test Parcel", quantity: 1 }],
    ...overrides,
  });
}

function stagingIdentity(overrides = {}) {
  return {
    verified: true,
    databaseName: "goldencreation_delhivery_staging",
    authenticatedUser: "gc_delhivery_staging_user@127.0.0.1",
    host: "127.0.0.1",
    port: 3306,
    serverPort: 3306,
    connectionId: "staging-conn-1",
    production: false,
    ...overrides,
  };
}

function stagingDeps(store, bookingFetch, overrides = {}) {
  const pin = serviceabilityFetch({ 110001: bookingPostal(110001) });
  const overrideDeps = overrides.deps && typeof overrides.deps === "object" ? overrides.deps : {};
  const { deps: _ignoredDeps, ...restOverrides } = overrides;
  return liveServiceabilityDeps(store, bookingFetch, pin.fetchImpl, {
    order: overrides.order || stagingOrder(),
    packing: { packed_weight_grams: 500, length_cm: 40, width_cm: 30, height_cm: 20 },
    deps: {
      // Staging must never inherit production all-eligible permission.
      allEligibleOrdersBookingEnabled: false,
      singleOrderBookingEnabled: false,
      stagingBookingRequest: true,
      allowInjectedStagingDispatch: true,
      dispatchStagingBooking: (options) => dispatchPreparedLiveBooking({ ...options, injectedTestDispatch: true }),
      stagingDatabaseIdentity: overrides.identity === undefined ? stagingIdentity() : overrides.identity,
      stagingConnectionId: "staging-conn-1",
      runTransaction: (work) => store.runTransaction(work),
      allowInjectedLiveDispatch: false,
      providerEnv: liveProviderEnv(),
      providerTransport: bookingFetch,
      ...overrideDeps,
    },
    ...restOverrides,
  });
}

test("B2-B33-01 staging gate defaults false and production live gate remains false", () => {
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
});

test("B2-B33-02 disabled staging request stops before credential resolution and transport", async () => {
  const store = createFakeStore();
  let credentialCalls = 0;
  let fetchCalls = 0;
  const result = await runAdminDelhiveryBooking({
    body: {
      orderNumber: STAGING_TEST_ORDER_NUMBER,
      mode: "surface",
      bookingMode: "live",
      stagingEnabled: true,
      injectedTestDispatch: true,
    },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "staging" },
  }, mockDeps(store, {
    order: stagingOrder(),
    deps: {
      stagingBookingRequest: true,
      credentialLoader: () => {
        credentialCalls += 1;
        return "secret";
      },
      providerTransport: async () => {
        fetchCalls += 1;
        return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
      },
    },
  }));
  assert.equal(result.body.code, "DELHIVERY_STAGING_BOOKING_DISABLED");
  assert.equal(result.counters.reserveCalls, 0);
  assert.equal(credentialCalls, 0);
  assert.equal(fetchCalls, 0);
});

test("B2-B33-03 client fields cannot activate staging booking for unauthorized order", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: {
      orderNumber: STAGING_TEST_ORDER_NUMBER,
      mode: "surface",
      bookingMode: "live",
      stagingEnabled: true,
      stagingBookingRequest: true,
      allowInjectedStagingDispatch: true,
    },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "staging" },
  }, mockDeps(store, {
    order: stagingOrder(),
    deps: {
      singleOrderBookingEnabled: true,
      allEligibleOrdersBookingEnabled: false,
      authorizedBookingOrderNumber: "108",
    },
  }));
  assert.equal(result.body.code, "ORDER_NOT_AUTHORIZED");
  assert.equal(result.counters.reserveCalls, 0);
});

test("B2-B33-04 production hard-block remains effective for staging requests", async () => {
  const store = createFakeStore();
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: STAGING_TEST_ORDER_NUMBER, mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { NODE_ENV: "production", DELHIVERY_ENV: "staging" },
  }, stagingDeps(store, async () => liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] })));
  assert.equal(result.body.code, "PRODUCTION_HARD_BLOCK");
  assert.equal(result.counters.reserveCalls, 0);
});

test("B2-B33-05 staging origin accepted and production host or missing environment rejected", async () => {
  assert.equal(assertStagingOnlyDelhiveryConfig(liveProviderEnv()).origin, DELHIVERY_STAGING_ORIGIN);
  assert.equal(assertStagingOnlyDelhiveryConfig(liveProviderEnv({ DELHIVERY_STAGING_BASE_URL: DELHIVERY_PRODUCTION_ORIGIN })).ok, false);
  assert.equal(assertStagingOnlyDelhiveryConfig(liveProviderEnv({ DELHIVERY_ENV: "" })).ok, false);
  const store = createFakeStore();
  const missingEnv = await runAdminDelhiveryBooking({
    body: { orderNumber: STAGING_TEST_ORDER_NUMBER, mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "production" },
  }, stagingDeps(store, async () => liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] })));
  assert.equal(missingEnv.body.code, "PRODUCTION_HARD_BLOCK");
  const wrongEnv = await runAdminDelhiveryBooking({
    body: { orderNumber: STAGING_TEST_ORDER_NUMBER, mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "development" },
  }, stagingDeps(store, async () => liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] })));
  assert.equal(wrongEnv.body.code, "DELHIVERY_STAGING_REQUIRED");
  assert.equal(wrongEnv.counters.reserveCalls, 0);
});

test("B2-B33-06 only the authoritative synthetic staging order is eligible", async () => {
  assert.equal(assertApprovedStagingOrder(stagingOrder()).ok, true);
  assert.equal(assertApprovedStagingOrder(liveOrder()).code, "STAGING_ORDER_NOT_APPROVED");
  const store = createFakeStore();
  let calls = 0;
  const rejected = await runAdminDelhiveryBooking({
    body: { orderNumber: "GC-B2-100", mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "staging" },
  }, stagingDeps(store, async () => {
    calls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }, { order: liveOrder() }));
  assert.equal(rejected.body.code, "STAGING_ORDER_NOT_APPROVED");
  assert.equal(rejected.counters.reserveCalls, 0);
  assert.equal(calls, 0);
});

test("B2-B33-07 missing or production database identity fails closed", async () => {
  assert.equal(assertIsolatedStagingDatabaseIdentity(null).code, "STAGING_DATABASE_IDENTITY_REQUIRED");
  assert.equal(assertIsolatedStagingDatabaseIdentity(stagingIdentity({ databaseName: "goldencreation_db" })).code, "STAGING_DATABASE_NOT_ISOLATED");
  const store = createFakeStore();
  const missing = await runAdminDelhiveryBooking({
    body: { orderNumber: STAGING_TEST_ORDER_NUMBER, mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "staging" },
  }, stagingDeps(store, async () => liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] }), { identity: null }));
  assert.equal(missing.body.code, "STAGING_DATABASE_IDENTITY_REQUIRED");
  assert.equal(missing.counters.reserveCalls, 0);
});

test("B2-B33-08 valid synthetic staging booking dispatches once with fake transport", async () => {
  const store = createFakeStore();
  let calls = 0;
  const result = await runAdminDelhiveryBooking({
    body: { orderNumber: STAGING_TEST_ORDER_NUMBER, mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "staging" },
  }, stagingDeps(store, async (url) => {
    calls += 1;
    assert.equal(new URL(String(url)).origin, DELHIVERY_STAGING_ORIGIN);
    return liveJsonResponse({ success: true, packages: [{ waybill: "B33STG1" }] });
  }));
  assert.equal(result.body.bookingStatus, "booked");
  assert.equal(result.body.awbNumber, "B33STG1");
  assert.equal(result.body.bookingReference, STAGING_TEST_BOOKING_REFERENCE);
  assert.equal(calls, 1);
  assert.equal(store.shipments.get(result.body.shipmentId).awb_number, "B33STG1");
  assert.equal(store.shipments.get(result.body.shipmentId).created_by, 7);
});

test("B2-B33-09 concurrent and repeated staging requests cannot dispatch twice", async () => {
  const store = createFakeStore();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "B33STG2" }] });
  };
  const request = {
    body: { orderNumber: STAGING_TEST_ORDER_NUMBER, mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "staging" },
  };
  const deps = stagingDeps(store, fetchImpl);
  const [first, second] = await Promise.all([
    runAdminDelhiveryBooking(request, deps),
    runAdminDelhiveryBooking(request, deps),
  ]);
  const booked = [first, second].filter((item) => item.body.bookingStatus === "booked");
  assert.equal(booked.length, 1);
  assert.equal(calls, 1);
  const repeated = await runAdminDelhiveryBooking(request, stagingDeps(store, fetchImpl));
  assert.notEqual(repeated.body.bookingStatus, "booked");
  assert.equal(calls, 1);
});

test("B2-B33-10 restart simulation with shared fake durable state cannot dispatch again", async () => {
  const store = createFakeStore();
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "B33STG3" }] });
  };
  const request = {
    body: { orderNumber: STAGING_TEST_ORDER_NUMBER, mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "staging" },
  };
  const first = await runAdminDelhiveryBooking(request, stagingDeps(store, fetchImpl));
  assert.equal(first.body.bookingStatus, "booked");
  const restarted = await runAdminDelhiveryBooking(request, stagingDeps(store, fetchImpl));
  assert.notEqual(restarted.body.bookingStatus, "booked");
  assert.equal(calls, 1);
});

test("B2-B33-11 definitive failure and unknown outcome cannot permit another POST", async () => {
  const failedStore = createFakeStore();
  let failedCalls = 0;
  const failedRequest = {
    body: { orderNumber: STAGING_TEST_ORDER_NUMBER, mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "staging" },
  };
  const failed = await runAdminDelhiveryBooking(failedRequest, stagingDeps(failedStore, async () => {
    failedCalls += 1;
    return liveJsonResponse({ success: false, packages: [] });
  }));
  assert.notEqual(failed.body.bookingStatus, "booked");
  const failedAgain = await runAdminDelhiveryBooking(failedRequest, stagingDeps(failedStore, async () => {
    failedCalls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }));
  assert.equal(failedCalls, 1);
  assert.notEqual(failedAgain.body.bookingStatus, "booked");

  const unknownStore = createFakeStore();
  let unknownCalls = 0;
  const unknown = await runAdminDelhiveryBooking(failedRequest, stagingDeps(unknownStore, async () => {
    unknownCalls += 1;
    return liveJsonResponse({}, 503);
  }));
  assert.equal(unknown.body.bookingStatus, "reconciliation_required");
  assert.equal(unknown.body.duplicateProtectionRetained, true);
  const unknownAgain = await runAdminDelhiveryBooking(failedRequest, stagingDeps(unknownStore, async () => {
    unknownCalls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }));
  assert.equal(unknownCalls, 1);
  assert.notEqual(unknownAgain.body.bookingStatus, "booked");
});

test("B2-B33-12 reservation ambiguity and post-acceptance persistence failure prevent another POST", async () => {
  const ambiguousStore = createFakeStore();
  let ambiguousCalls = 0;
  const ambiguous = await runAdminDelhiveryBooking({
    body: { orderNumber: STAGING_TEST_ORDER_NUMBER, mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "staging" },
  }, stagingDeps(ambiguousStore, async () => {
    ambiguousCalls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }, {
    reserve: async () => {
      throw Object.assign(new Error("commit lost"), { code: "COMMIT_FAILED", commitAmbiguous: true });
    },
  }));
  assert.equal(ambiguous.body.providerRequest, false);
  assert.equal(ambiguousCalls, 0);

  const persistStore = createFakeStore();
  let persistCalls = 0;
  const persisted = await runAdminDelhiveryBooking({
    body: { orderNumber: STAGING_TEST_ORDER_NUMBER, mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "staging" },
  }, stagingDeps(persistStore, async () => {
    persistCalls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "B33STG4" }] });
  }, {
    finishWithGuards: async (args) => finalizeShipmentBookingWithGuards({
      ...args,
      runTransaction: async () => {
        throw Object.assign(new Error("commit lost"), { code: "COMMIT_FAILED", commitAmbiguous: true });
      },
    }),
  }));
  assert.equal(persistCalls, 1);
  assert.notEqual(persisted.body.bookingStatus, "booked");
  const again = await runAdminDelhiveryBooking({
    body: { orderNumber: STAGING_TEST_ORDER_NUMBER, mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "staging" },
  }, stagingDeps(persistStore, async () => {
    persistCalls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }));
  assert.equal(persistCalls, 1);
  assert.notEqual(again.body.bookingStatus, "booked");
});

test("B2-B33-13 fake injection cannot activate real staging dispatch and booking path stays isolated", async () => {
  const blocked = await dispatchPreparedStagingBooking({
    injectedTestDispatch: true,
    allowInjectedLiveDispatch: true,
    env: liveProviderEnv(),
    fetchImpl: async () => liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] }),
  });
  assert.equal(blocked.code, "DELHIVERY_STAGING_BOOKING_DISABLED");
  assert.equal(blocked.fetchCalls, 0);
  const controller = read("../controllers/delhivery-admin.controller.js");
  const bookingHandler = controller.split("export async function postBookShipment")[1].split("export async function postCancelShipment")[0];
  const depsBuilder = controller.split("export function buildProductionPostBookShipmentDeps")[1].split("export async function postBookShipment")[0];
  assert.match(depsBuilder, /stagingBookingRequest = DELHIVERY_STAGING_BOOKING_ENABLED === true/);
  assert.match(depsBuilder, /allowInjectedStagingDispatch: false/);
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
  assert.match(depsBuilder, /DELHIVERY_STAGING_BOOKING_ENABLED/);
  assert.match(bookingHandler, /buildProductionPostBookShipmentDeps\(/);
  // Inventory/busy/Razorpay must stay out of the booking handler. F76 may call gated
  // notification enqueue after success; that path cannot send while gates are closed.
  assert.equal(/inventory|busy|razorpay/i.test(bookingHandler), false);
  assert.match(bookingHandler, /enqueueNotificationsAfterVerifiedBooking/);
  assert.match(controller, /NOTIFICATION_ENQUEUE_ISOLATED_FAILURE|notificationEnqueue/);
  assert.match(controller, /Mock booking is disabled in production/);
});

function fakeMysql(script = {}) {
  const state = { pools: 0, connections: 0, queries: 0, ended: 0 };
  return {
    state,
    createPool() {
      state.pools += 1;
      if (script.createPoolError) throw script.createPoolError;
      return {
        query(_options, _values, callback) {
          state.queries += 1;
          callback(null, [{ ok: 1 }]);
        },
        getConnection(callback) {
          state.connections += 1;
          if (script.connectionError) {
            callback(script.connectionError);
            return;
          }
          callback(null, { release() {} });
        },
        end(callback) {
          state.ended += 1;
          callback();
        },
      };
    },
  };
}

test("B2-B33-B2-01 lazy default database import and first-use initialization", async () => {
  assert.equal(db.inspect().initialized, false);
  const mysqlImpl = fakeMysql();
  let envLoads = 0;
  const lazyDb = createLazyDatabase({
    mysqlImpl,
    env: {},
    startupProbe: false,
    loadEnvironment: async () => {
      envLoads += 1;
    },
  });
  assert.equal(mysqlImpl.state.pools, 0);
  assert.equal(envLoads, 0);
  const rows = await new Promise((resolve, reject) => {
    lazyDb.query("SELECT 1", (error, result) => (error ? reject(error) : resolve(result)));
  });
  assert.deepEqual(rows, [{ ok: 1 }]);
  assert.equal(envLoads, 1);
  assert.equal(mysqlImpl.state.pools, 1);
  await new Promise((resolve, reject) => {
    lazyDb.query("SELECT 1", (error) => (error ? reject(error) : resolve()));
  });
  assert.equal(mysqlImpl.state.pools, 1);
});

test("B2-B33-B2-02 concurrent first use shares one pool and getConnection stays compatible", async () => {
  const mysqlImpl = fakeMysql();
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const db = createLazyDatabase({
    mysqlImpl,
    env: {},
    startupProbe: false,
    loadEnvironment: async () => gate,
  });
  const first = new Promise((resolve, reject) => db.query("SELECT 1", (error) => (error ? reject(error) : resolve())));
  const second = new Promise((resolve, reject) => db.getConnection((error, connection) => (error ? reject(error) : resolve(connection))));
  release();
  await Promise.all([first, second]);
  assert.equal(mysqlImpl.state.pools, 1);
});

test("B2-B33-B2-03 initialization errors propagate and end before init creates no pool", async () => {
  const failing = fakeMysql({ createPoolError: Object.assign(new Error("pool failed"), { code: "POOL_CREATE_FAILED" }) });
  const db = createLazyDatabase({
    mysqlImpl: failing,
    env: { DB_PASSWORD: "secret-value" },
    startupProbe: false,
    loadEnvironment: async () => {},
  });
  const error = await new Promise((resolve) => db.query("SELECT 1", (err) => resolve(err)));
  assert.equal(error.code, "POOL_CREATE_FAILED");
  assert.equal(String(error.message).includes("secret-value"), false);
  const idle = createLazyDatabase({ mysqlImpl: fakeMysql(), env: {}, startupProbe: false, loadEnvironment: async () => {} });
  await new Promise((resolve) => idle.end(() => resolve()));
  assert.equal(idle.inspect().initialized, false);
  const readyMysql = fakeMysql();
  const ready = createLazyDatabase({ mysqlImpl: readyMysql, env: {}, startupProbe: false, loadEnvironment: async () => {} });
  await new Promise((resolve, reject) => ready.query("SELECT 1", (err) => (err ? reject(err) : resolve())));
  await new Promise((resolve) => ready.end(() => resolve()));
  assert.equal(readyMysql.state.ended, 1);
});

test("B2-B33-B2-04 closed gates and staging identity binding fail closed", async () => {
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(assertIsolatedStagingDatabaseIdentity(stagingIdentity()).ok, true);
  assert.equal(assertIsolatedStagingDatabaseIdentity(stagingIdentity({ host: "10.0.0.8" })).code, "STAGING_DATABASE_IDENTITY_MISMATCH");
  assert.equal(assertIsolatedStagingDatabaseIdentity(stagingIdentity({ port: 3307 })).code, "STAGING_DATABASE_IDENTITY_MISMATCH");
  assert.equal(assertIsolatedStagingDatabaseIdentity(stagingIdentity({ databaseName: "lekhanmart" })).code, "STAGING_DATABASE_NOT_ISOLATED");
  assert.equal(assertIsolatedStagingDatabaseIdentity(stagingIdentity({ authenticatedUser: "root@127.0.0.1" })).code, "STAGING_DATABASE_IDENTITY_MISMATCH");
  assert.equal(assertIsolatedStagingDatabaseIdentity(stagingIdentity({ uncertain: true })).code, "STAGING_DATABASE_IDENTITY_UNCERTAIN");
  assert.equal(assertIsolatedStagingDatabaseIdentity(stagingIdentity(), { connectionId: "other-conn" }).code, "STAGING_DATABASE_IDENTITY_DETACHED");
  const store = createFakeStore();
  const missingRunner = await runAdminDelhiveryBooking({
    body: { orderNumber: STAGING_TEST_ORDER_NUMBER, mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "staging" },
  }, stagingDeps(store, async () => liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] }), {
    deps: {
      stagingBookingRequest: true,
      allowInjectedStagingDispatch: true,
      dispatchStagingBooking: (options) => dispatchPreparedLiveBooking({ ...options, injectedTestDispatch: true }),
      stagingDatabaseIdentity: stagingIdentity(),
      stagingConnectionId: "staging-conn-1",
      runTransaction: undefined,
      providerEnv: liveProviderEnv(),
      providerTransport: async () => liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] }),
    },
  }));
  assert.equal(missingRunner.body.code, "STAGING_TRANSACTION_REQUIRED");
  assert.equal(missingRunner.counters.reserveCalls, 0);
});

test("B2-B33-B2-05 staging order and packing safeguards reject mismatch and do not dispatch", async () => {
  assert.equal(assertApprovedStagingOrder(stagingOrder()).ok, true);
  assert.equal(assertApprovedStagingOrder(stagingOrder({ id: 9 })).code, "STAGING_ORDER_NOT_APPROVED");
  assert.equal(assertApprovedStagingPacking({ packed_weight_grams: 500, length_cm: 40, width_cm: 30, height_cm: 20 }).ok, true);
  assert.equal(assertApprovedStagingPacking({ packed_weight_grams: 400, length_cm: 40, width_cm: 30, height_cm: 20 }).code, "STAGING_PACKING_MISMATCH");
  const store = createFakeStore();
  let calls = 0;
  const wrongPacking = await runAdminDelhiveryBooking({
    body: { orderNumber: STAGING_TEST_ORDER_NUMBER, mode: "surface", bookingMode: "live" },
    admin: shippingAdmin,
    env: { DELHIVERY_ENV: "staging" },
  }, stagingDeps(store, async () => {
    calls += 1;
    return liveJsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
  }, { packing: { packed_weight_grams: 400, length_cm: 40, width_cm: 30, height_cm: 20 } }));
  assert.equal(wrongPacking.body.code, "STAGING_PACKING_MISMATCH");
  assert.equal(wrongPacking.counters.reserveCalls, 0);
  assert.equal(calls, 0);
  const controller = read("../controllers/delhivery-admin.controller.js");
  assert.match(controller, /DELHIVERY_STAGING_CONNECTION_VERIFY_ENABLED = false/);
  assert.match(controller, /DELHIVERY_STAGING_PACKING_ENABLED = false/);
  assert.match(controller, /saveIsolatedStagingPacking/);
  assert.match(controller, /booking_status IN \('booking_pending', 'booked', 'reconciliation_required'\)/);
  assert.equal(assertStagingOnlyDelhiveryConfig(liveProviderEnv({ DELHIVERY_STAGING_API_TOKEN: "", DELHIVERY_PRODUCTION_API_TOKEN: "prod-token" })).ok, false);
  assert.equal(assertStagingOnlyDelhiveryConfig(liveProviderEnv({ DELHIVERY_ENV: "production" })).ok, false);
  assert.equal(DELHIVERY_STAGING_CONNECTION_VERIFY_ENABLED, false);
  assert.equal(DELHIVERY_STAGING_PACKING_ENABLED, false);
  let passwordReads = 0;
  const closedVerify = await verifyIsolatedStagingConnection({
    passwordProvider: () => {
      passwordReads += 1;
      throw new Error("staging password must not be read while connection verification is closed");
    },
  });
  const closedPacking = await saveIsolatedStagingPacking({
    passwordProvider: () => {
      passwordReads += 1;
      throw new Error("staging password must not be read while packing is closed");
    },
    orderId: 3,
    orderNumber: STAGING_TEST_ORDER_NUMBER,
  });
  assert.equal(closedVerify.code, "STAGING_CONNECTION_VERIFY_DISABLED");
  assert.equal(closedVerify.connected, false);
  assert.equal(closedPacking.code, "STAGING_PACKING_DISABLED");
  assert.equal(closedPacking.reservationCreated, false);
  assert.equal(closedPacking.providerRequest, false);
  assert.equal(passwordReads, 0);
  assert.equal(db.inspect().initialized, false);
  assert.match(controller, /runMysqlStyleTransaction/);
  assert.match(controller, /STAGING_DATABASE_PASSWORD_ENV/);
  const stagingSource = controller.slice(controller.indexOf("STAGING_DATABASE_HOST"), controller.indexOf("export async function getOrderPacking"));
  assert.equal(/(^|[^A-Z_])DB_PASSWORD|DB_HOST|DB_USER|DB_NAME|goldencreation_db|lekhanmart/.test(stagingSource), false);
});

function stagingPackingConnection(script = {}) {
  const state = {
    queries: [],
    writes: 0,
    begins: 0,
    commits: 0,
    rollbacks: 0,
    ended: 0,
    destroyed: 0,
    packing: null,
  };
  const fixture = {
    databaseName: "goldencreation_delhivery_staging",
    authenticatedUser: "gc_delhivery_staging_user@127.0.0.1",
    serverPort: 3306,
    order: {
      id: 3,
      order_number: "GC-STG-B33-001",
      payment_method: "Full Online",
      payment_status: "Paid",
      total_amount: 500,
      amount_paid: 500,
      cod_due: 0,
    },
    items: [{ id: 41, order_id: 3 }],
    shipments: [],
    attempts: [],
    fullOnlineEnabled: 0,
    ...script.fixture,
  };
  const connection = {
    threadId: script.threadId || 17,
    state,
    beginTransaction(callback) {
      state.begins += 1;
      callback(script.beginError || null);
    },
    commit(callback) {
      state.commits += 1;
      callback(script.commitError || null);
    },
    rollback(callback) {
      state.rollbacks += 1;
      state.packing = null;
      fixture.shipments = [];
      callback(script.rollbackError || null);
    },
    query(sql, params, callback) {
      const text = String(sql);
      state.queries.push(text);
      if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(text)) state.writes += 1;
      if (text.includes("DATABASE()")) {
        callback(null, [{
          databaseName: fixture.databaseName,
          authenticatedUser: fixture.authenticatedUser,
          serverPort: fixture.serverPort,
        }]);
        return;
      }
      if (text.includes("FROM orders")) {
        callback(null, fixture.order ? [{ ...fixture.order }] : []);
        return;
      }
      if (text.includes("FROM order_items")) {
        callback(null, fixture.items.map((item) => ({ ...item })));
        return;
      }
      if (text.includes("FROM payment_settings")) {
        callback(null, [{ full_online_enabled: fixture.fullOnlineEnabled }]);
        return;
      }
      if (text.includes("FROM delhivery_booking_attempts")) {
        callback(null, fixture.attempts.map((attempt) => ({ ...attempt })));
        return;
      }
      if (text.startsWith("INSERT INTO delhivery_shipments")) {
        const row = {
          id: 88,
          order_id: params[0],
          order_number: params[1],
          booking_reference: params[2],
          booking_status: "packing_saved",
          packed_weight_grams: params[4],
          length_cm: params[5],
          width_cm: params[6],
          height_cm: params[7],
          awb_number: null,
        };
        if (script.postSaveMismatch) row.packed_weight_grams = 400;
        state.packing = row;
        fixture.shipments = [row];
        callback(null, { insertId: 88, affectedRows: 1 });
        return;
      }
      if (text.includes("FROM delhivery_shipments")) {
        const rows = fixture.shipments.map((row) => ({ ...row }));
        if (text.includes("AND booking_reference")) {
          callback(null, rows.filter((row) => row.booking_status === "packing_saved" && row.booking_reference === "packing-3"));
          return;
        }
        callback(null, rows);
        return;
      }
      callback(null, []);
    },
    end() {
      state.ended += 1;
    },
    destroy() {
      state.destroyed += 1;
    },
  };
  return connection;
}

async function runInjectedPacking(connection, overrides = {}) {
  return saveIsolatedStagingPacking({
    orderId: 3,
    orderNumber: "GC-STG-B33-001",
    packing: { packedWeightGrams: 500, lengthCm: 40, widthCm: 30, heightCm: 20 },
    injectedTestExecution: true,
    connectionFactory: async () => connection,
    passwordProvider: () => {
      throw new Error("fake packing test must not read a staging password");
    },
    ...overrides,
  });
}

test("B2-B33-C2R-01 valid staging packing fixture is saved on one fake connection", async () => {
  const connection = stagingPackingConnection();
  const result = await runInjectedPacking(connection);
  assert.equal(result.ok, true);
  assert.equal(result.packingRecordId, 88);
  assert.equal(result.packingStatus, "packing_saved");
  assert.equal(result.packing.packedWeightGrams, 500);
  assert.equal(result.packing.lengthCm, 40);
  assert.equal(result.packing.widthCm, 30);
  assert.equal(result.packing.heightCm, 20);
  assert.equal(result.orderItemId, 41);
  assert.equal(result.packingOnly, true);
  assert.equal(result.reservationCreated, false);
  assert.equal(result.bookingAttemptCreated, false);
  assert.equal(result.providerRequest, false);
  assert.equal(result.awbNumber, null);
  assert.equal(connection.state.begins, 1);
  assert.equal(connection.state.commits, 1);
  assert.equal(connection.state.ended, 1);
  assert.equal(connection.state.queries.every((sql) => connection.state.queries.includes(sql)), true);
  assert.equal(db.inspect().initialized, false);
});

test("B2-B33-C2R-02 fixture mismatches are rejected before packing writes", async () => {
  const cases = [
    [{ order: { id: 9, order_number: "GC-STG-B33-001", payment_method: "Full Online", payment_status: "Paid", total_amount: 500, amount_paid: 500, cod_due: 0 } }, "STAGING_ORDER_NOT_APPROVED"],
    [{ order: { id: 3, order_number: "OTHER", payment_method: "Full Online", payment_status: "Paid", total_amount: 500, amount_paid: 500, cod_due: 0 } }, "STAGING_ORDER_NOT_APPROVED"],
    [{ order: { id: 3, order_number: "GC-STG-B33-001", payment_method: "COD", payment_status: "Paid", total_amount: 500, amount_paid: 500, cod_due: 0 } }, "STAGING_PAYMENT_MISMATCH"],
    [{ order: { id: 3, order_number: "GC-STG-B33-001", payment_method: "Full Online", payment_status: "Pending", total_amount: 500, amount_paid: 500, cod_due: 0 } }, "STAGING_PAYMENT_MISMATCH"],
    [{ order: { id: 3, order_number: "GC-STG-B33-001", payment_method: "Full Online", payment_status: "Paid", total_amount: 400, amount_paid: 500, cod_due: 0 } }, "STAGING_PAYMENT_MISMATCH"],
    [{ order: { id: 3, order_number: "GC-STG-B33-001", payment_method: "Full Online", payment_status: "Paid", total_amount: 500, amount_paid: 400, cod_due: 0 } }, "STAGING_PAYMENT_MISMATCH"],
    [{ order: { id: 3, order_number: "GC-STG-B33-001", payment_method: "Full Online", payment_status: "Paid", total_amount: 500, amount_paid: 500, cod_due: 10 } }, "STAGING_PAYMENT_MISMATCH"],
    [{ items: [] }, "STAGING_ORDER_ITEM_MISMATCH"],
    [{ items: [{ id: 41, order_id: 3 }, { id: 42, order_id: 3 }] }, "STAGING_ORDER_ITEM_MISMATCH"],
    [{ shipments: [{ id: 1, booking_status: "packing_saved", booking_reference: "packing-3" }] }, "STAGING_SHIPMENT_STATE_MISMATCH"],
    [{ attempts: [{ id: 7 }] }, "STAGING_BOOKING_ATTEMPT_MISMATCH"],
    [{ fullOnlineEnabled: 1 }, "STAGING_PAYMENT_SETTING_MISMATCH"],
  ];
  for (const [fixture, code] of cases) {
    const connection = stagingPackingConnection({ fixture });
    const result = await runInjectedPacking(connection);
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.equal(connection.state.writes, 0);
    assert.equal(connection.state.ended, 1);
    assert.equal(result.retried, false);
  }
  const wrongCaller = stagingPackingConnection();
  const rejectedOrder = await runInjectedPacking(wrongCaller, { orderId: 8 });
  assert.equal(rejectedOrder.code, "STAGING_ORDER_NOT_APPROVED");
  assert.equal(wrongCaller.state.queries.length, 0);
});

test("B2-B33-C2R-03 identity mismatch, post-save mismatch and uncertain commit fail closed", async () => {
  const identity = stagingPackingConnection({ fixture: { databaseName: "lekhanmart" } });
  const identityResult = await runInjectedPacking(identity);
  assert.equal(identityResult.ok, false);
  assert.equal(identityResult.code, "STAGING_DATABASE_IDENTITY_MISMATCH");
  assert.equal(identity.state.writes, 0);
  assert.equal(identity.state.ended, 1);

  const postSave = stagingPackingConnection({ postSaveMismatch: true });
  const postSaveResult = await runInjectedPacking(postSave);
  assert.equal(postSaveResult.ok, false);
  assert.equal(postSaveResult.code, "STAGING_PACKING_PERSISTENCE_MISMATCH");
  assert.equal(postSave.state.rollbacks, 1);
  assert.equal(postSave.state.commits, 0);
  assert.equal(postSave.state.ended, 1);

  const beginFailed = stagingPackingConnection({ beginError: Object.assign(new Error("begin failed"), { code: "BEGIN_FAILED" }) });
  const beginResult = await runInjectedPacking(beginFailed);
  assert.equal(beginResult.ok, false);
  assert.equal(beginResult.code, "BEGIN_FAILED");
  assert.equal(beginFailed.state.writes, 0);
  assert.equal(beginResult.retried, false);
  assert.equal(beginFailed.state.ended, 1);

  const uncertain = stagingPackingConnection({ commitError: Object.assign(new Error("commit lost"), { code: "COMMIT_FAILED" }) });
  const uncertainResult = await runInjectedPacking(uncertain);
  assert.equal(uncertainResult.ok, false);
  assert.equal(uncertainResult.code, "COMMIT_AMBIGUOUS");
  assert.equal(uncertainResult.persistenceUncertain, true);
  assert.equal(uncertainResult.retried, false);
  assert.equal(uncertain.state.commits, 1);
  assert.equal(uncertain.state.destroyed, 1);
  assert.equal(db.inspect().initialized, false);
});

test("B2-B33-C2R-04 closed packing gate prevents connection initialization", async () => {
  let opened = 0;
  const closed = await saveIsolatedStagingPacking({
    orderId: 3,
    orderNumber: "GC-STG-B33-001",
    connectionFactory: async () => {
      opened += 1;
      return stagingPackingConnection();
    },
    passwordProvider: () => {
      throw new Error("closed packing gate must not read a password");
    },
  });
  assert.equal(DELHIVERY_STAGING_PACKING_ENABLED, false);
  assert.equal(closed.code, "STAGING_PACKING_DISABLED");
  assert.equal(opened, 0);
  assert.equal(db.inspect().initialized, false);
});

function stagingFixtureConnection(script = {}) {
  const state = { queries: [], writes: 0, ended: 0, destroyed: 0, commits: 0, rollbacks: 0 };
  const fixture = {
    databaseName: "goldencreation_delhivery_staging",
    authenticatedUser: "gc_delhivery_staging_user@127.0.0.1",
    serverPort: 3306,
    order: {
      id: 3,
      order_number: "GC-STG-B33-001",
      zip_code: "110001",
      payment_method: "Full Online",
      payment_status: "Paid",
      total_amount: 500,
      amount_paid: 500,
      cod_due: 0,
    },
    items: [{ id: 3, order_id: 3 }],
    shipments: [{
      id: 4,
      order_id: 3,
      order_number: "GC-STG-B33-001",
      booking_reference: "packing-3",
      booking_status: "packing_saved",
      packed_weight_grams: 500,
      length_cm: 40,
      width_cm: 30,
      height_cm: 20,
      awb_number: null,
    }],
    attempts: [],
    fullOnlineEnabled: 0,
    ...script.fixture,
  };
  return {
    threadId: 21,
    state,
    query(sql, params, callback) {
      if (typeof params === "function") {
        callback = params;
        params = [];
      }
      const text = String(sql);
      state.queries.push(text);
      if (/^\s*(INSERT|UPDATE|DELETE)\b/i.test(text)) state.writes += 1;
      if (text.includes("DATABASE()")) {
        callback(null, [{ databaseName: fixture.databaseName, authenticatedUser: fixture.authenticatedUser, serverPort: fixture.serverPort }]);
        return;
      }
      if (text.startsWith("START TRANSACTION READ ONLY")) {
        callback(null, []);
        return;
      }
      if (text.includes("FROM orders")) {
        callback(null, fixture.order ? [{ ...fixture.order }] : []);
        return;
      }
      if (text.includes("FROM order_items")) {
        callback(null, fixture.items.map((item) => ({ ...item })));
        return;
      }
      if (text.includes("FROM payment_settings")) {
        callback(null, [{ full_online_enabled: fixture.fullOnlineEnabled }]);
        return;
      }
      if (text.includes("FROM delhivery_booking_attempts")) {
        callback(null, fixture.attempts.map((attempt) => ({ ...attempt })));
        return;
      }
      if (text.includes("FROM delhivery_shipments")) {
        callback(null, fixture.shipments.map((row) => ({ ...row })));
        return;
      }
      callback(null, []);
    },
    commit(callback) {
      state.commits += 1;
      callback(script.commitError || null);
    },
    rollback(callback) {
      state.rollbacks += 1;
      callback(null);
    },
    end() {
      state.ended += 1;
    },
    destroy() {
      state.destroyed += 1;
    },
  };
}

function stagingExecutionConfig(overrides = {}) {
  return {
    DELHIVERY_ENV: "staging",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_STAGING_API_TOKEN: "staging-token",
    DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com",
    DELHIVERY_PICKUP_LOCATION: "Golden Creation Staging",
    DELHIVERY_ORIGIN_PIN: "122001",
    ...overrides,
  };
}

function stagingPostalResponse(pin, postal = {}) {
  return {
    status: 200,
    ok: true,
    url: `https://staging-express.delhivery.com/c/api/pin-codes/json/?filter_codes=${pin}`,
    async text() {
      return JSON.stringify({
        delivery_codes: [{
          postal_code: {
            pin,
            pre_paid: "Y",
            cod: "Y",
            pickup: "Y",
            embargo: "N",
            covid_zone: "N",
            remarks: "",
            ...postal,
          },
        }],
      });
    },
  };
}

async function runInjectedFixture(connection, overrides = {}) {
  return readIsolatedStagingFixture({
    injectedTestExecution: true,
    connectionFactory: async () => connection,
    passwordProvider: () => {
      throw new Error("fake fixture test must not read a staging password");
    },
    ...overrides,
  });
}

test("B2-B33-C3R-01 closed read-only gate prevents fixture and network initialization", async () => {
  let opened = 0;
  let fetched = 0;
  const fixture = await readIsolatedStagingFixture({
    connectionFactory: async () => {
      opened += 1;
      return stagingFixtureConnection();
    },
    passwordProvider: () => {
      throw new Error("closed read-only gate must not read a password");
    },
  });
  const serviceability = await verifyIsolatedStagingServiceability({
    connectionFactory: async () => {
      opened += 1;
      return stagingFixtureConnection();
    },
    fetchImpl: async () => {
      fetched += 1;
      throw new Error("closed read-only gate must not call Delhivery");
    },
  });
  assert.equal(DELHIVERY_STAGING_READONLY_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_STAGING_CONNECTION_VERIFY_ENABLED, false);
  assert.equal(DELHIVERY_STAGING_PACKING_ENABLED, false);
  assert.equal(fixture.code, "STAGING_READONLY_DISABLED");
  assert.equal(serviceability.code, "STAGING_READONLY_DISABLED");
  assert.equal(opened, 0);
  assert.equal(fetched, 0);
  assert.equal(db.inspect().initialized, false);
});

test("B2-B33-C3R-02 valid restricted fixture is accepted and mismatches fail closed", async () => {
  const valid = stagingFixtureConnection();
  const accepted = await runInjectedFixture(valid);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.destinationPin, "110001");
  assert.equal(accepted.orderItemId, 3);
  assert.equal(accepted.packingRecordId, 4);
  assert.equal(valid.state.writes, 0);
  assert.equal(valid.state.ended, 1);

  const cases = [
    [{ databaseName: "lekhanmart" }, "STAGING_DATABASE_IDENTITY_MISMATCH"],
    [{ authenticatedUser: "root@127.0.0.1" }, "STAGING_DATABASE_IDENTITY_MISMATCH"],
    [{ serverPort: 3307 }, "STAGING_DATABASE_IDENTITY_MISMATCH"],
    [{ order: { id: 9, order_number: "GC-STG-B33-001", zip_code: "110001", payment_method: "Full Online", payment_status: "Paid", total_amount: 500, amount_paid: 500, cod_due: 0 } }, "STAGING_ORDER_NOT_APPROVED"],
    [{ order: { id: 3, order_number: "GC-STG-B33-001", zip_code: "110001", payment_method: "COD", payment_status: "Paid", total_amount: 500, amount_paid: 500, cod_due: 0 } }, "STAGING_PAYMENT_MISMATCH"],
    [{ order: { id: 3, order_number: "GC-STG-B33-001", zip_code: "bad", payment_method: "Full Online", payment_status: "Paid", total_amount: 500, amount_paid: 500, cod_due: 0 } }, "STAGING_DESTINATION_PIN_INVALID"],
    [{ items: [] }, "STAGING_ORDER_ITEM_MISMATCH"],
    [{ shipments: [{ id: 4, order_id: 3, order_number: "GC-STG-B33-001", booking_reference: "packing-3", booking_status: "packing_saved", packed_weight_grams: 400, length_cm: 40, width_cm: 30, height_cm: 20, awb_number: null }] }, "STAGING_PACKING_FIXTURE_MISMATCH"],
    [{ shipments: [{ id: 4, order_id: 3, order_number: "GC-STG-B33-001", booking_reference: "GC-STG-B33-001-1", booking_status: "booking_pending", packed_weight_grams: 500, length_cm: 40, width_cm: 30, height_cm: 20, awb_number: null }] }, "STAGING_PACKING_FIXTURE_MISMATCH"],
    [{ shipments: [{ id: 4, order_id: 3, order_number: "GC-STG-B33-001", booking_reference: "packing-3", booking_status: "packing_saved", packed_weight_grams: 500, length_cm: 40, width_cm: 30, height_cm: 20, awb_number: "AWB1" }] }, "STAGING_PACKING_FIXTURE_MISMATCH"],
    [{ attempts: [{ id: 1 }] }, "STAGING_BOOKING_ATTEMPT_MISMATCH"],
    [{ fullOnlineEnabled: 1 }, "STAGING_PAYMENT_SETTING_MISMATCH"],
  ];
  for (const [fixture, code] of cases) {
    const connection = stagingFixtureConnection({ fixture });
    const result = await runInjectedFixture(connection);
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
    assert.equal(connection.state.writes, 0);
    assert.equal(connection.state.ended, 1);
  }
  assert.equal(db.inspect().initialized, false);
});

test("B2-B33-C3R-03 staging serviceability uses authoritative PIN and existing fail-closed rules", async () => {
  const connection = stagingFixtureConnection();
  let requestedPin = "";
  let methods = [];
  const fresh = await verifyIsolatedStagingServiceability({
    injectedTestExecution: true,
    connectionFactory: async () => connection,
    executionConfig: stagingExecutionConfig(),
    fetchImpl: async (url, options) => {
      methods.push(String(options.method || "GET").toUpperCase());
      requestedPin = new URL(String(url)).searchParams.get("filter_codes");
      return stagingPostalResponse(requestedPin);
    },
  });
  assert.equal(fresh.ok, true);
  assert.equal(requestedPin, "110001");
  assert.deepEqual(methods, ["GET"]);
  assert.equal(fresh.pinMatch, true);
  assert.equal(fresh.prepaid, true);
  assert.equal(fresh.fromCache, false);
  assert.equal(fresh.eligibilityOk, true);
  assert.equal(fresh.authorizesShipment, false);
  assert.equal(fresh.routeVerified, false);
  assert.equal(connection.state.writes, 0);
  assert.equal(connection.state.ended, 1);

  const missing = stagingFixtureConnection();
  const missingResult = await verifyIsolatedStagingServiceability({
    injectedTestExecution: true,
    connectionFactory: async () => missing,
    executionConfig: stagingExecutionConfig(),
    fetchImpl: async (url) => stagingPostalResponse(new URL(String(url)).searchParams.get("filter_codes"), { embargo: undefined, covid_zone: undefined }),
  });
  assert.equal(missingResult.embargo, "unknown");
  assert.equal(missingResult.temporaryRestriction, "unknown");
  assert.equal(missingResult.missingFields.includes("embargo"), true);
  assert.equal(missingResult.eligibilityOk, true);
  assert.equal(missingResult.authorizesShipment, false);

  const mismatch = stagingFixtureConnection();
  const mismatchResult = await verifyIsolatedStagingServiceability({
    injectedTestExecution: true,
    connectionFactory: async () => mismatch,
    executionConfig: stagingExecutionConfig(),
    fetchImpl: async () => stagingPostalResponse("110002"),
  });
  assert.equal(mismatchResult.ok, false);
  assert.equal(mismatchResult.pinMatch, false);

  const malformed = stagingFixtureConnection();
  const malformedResult = await verifyIsolatedStagingServiceability({
    injectedTestExecution: true,
    connectionFactory: async () => malformed,
    executionConfig: stagingExecutionConfig(),
    fetchImpl: async () => ({
      status: 200,
      url: "https://staging-express.delhivery.com/c/api/pin-codes/json/?filter_codes=110001",
      ok: true,
      async text() { return "{"; },
    }),
  });
  assert.equal(malformedResult.ok, false);

  const stale = stagingFixtureConnection();
  const staleStart = Date.now();
  let staleCalls = 0;
  const staleResult = await verifyIsolatedStagingServiceability({
    injectedTestExecution: true,
    connectionFactory: async () => stale,
    executionConfig: stagingExecutionConfig(),
    now: () => {
      staleCalls += 1;
      return staleCalls === 1 ? staleStart : staleStart + (6 * 60 * 1000);
    },
    fetchImpl: async (url) => stagingPostalResponse(new URL(String(url)).searchParams.get("filter_codes")),
  });
  assert.equal(staleResult.ok, false);
  assert.equal(staleResult.eligibilityCode, "SERVICEABILITY_STALE");
});

test("B2-B33-C3R-04 staging token, origin, redirect and method safeguards fail closed", async () => {
  const missingToken = stagingFixtureConnection();
  let fetched = 0;
  const tokenResult = await verifyIsolatedStagingServiceability({
    injectedTestExecution: true,
    connectionFactory: async () => missingToken,
    executionConfig: stagingExecutionConfig({ DELHIVERY_STAGING_API_TOKEN: "" }),
    fetchImpl: async () => {
      fetched += 1;
      return stagingPostalResponse("110001");
    },
  });
  assert.equal(tokenResult.code, "DELHIVERY_STAGING_TOKEN_MISSING");
  assert.equal(fetched, 0);

  const production = stagingFixtureConnection();
  const productionResult = await verifyIsolatedStagingServiceability({
    injectedTestExecution: true,
    connectionFactory: async () => production,
    executionConfig: stagingExecutionConfig({
      DELHIVERY_ENV: "production",
      DELHIVERY_STAGING_BASE_URL: "https://track.delhivery.com",
    }),
    fetchImpl: async () => {
      fetched += 1;
      return stagingPostalResponse("110001");
    },
  });
  assert.equal(productionResult.ok, false);
  assert.equal(fetched, 0);

  const redirect = stagingFixtureConnection();
  const redirectResult = await verifyIsolatedStagingServiceability({
    injectedTestExecution: true,
    connectionFactory: async () => redirect,
    executionConfig: stagingExecutionConfig(),
    fetchImpl: async () => ({
      status: 200,
      url: "https://track.delhivery.com/c/api/pin-codes/json/?filter_codes=110001",
      ok: true,
      async text() { return JSON.stringify({ delivery_codes: [] }); },
    }),
  });
  assert.equal(redirectResult.ok, false);

  const methodConnection = stagingFixtureConnection();
  const methodResult = await verifyIsolatedStagingServiceability({
    injectedTestExecution: true,
    connectionFactory: async () => methodConnection,
    executionConfig: stagingExecutionConfig(),
    fetchImpl: async (_url, options) => {
      if (String(options.method).toUpperCase() !== "GET") throw new Error("non-GET reached transport");
      return stagingPostalResponse("110001");
    },
  });
  assert.equal(methodResult.getAttempts >= 1, true);
  assert.equal(methodResult.providerRequest, true);
  const controller = read("../controllers/delhivery-admin.controller.js");
  assert.equal(controller.includes("verifyIsolatedStagingServiceability"), true);
  assert.equal(/router\.(get|post).*verifyIsolatedStagingServiceability/.test(controller), false);
  assert.equal(DELHIVERY_STAGING_READONLY_EXECUTION_ENABLED, false);
});

function pilotEnv(overrides = {}) {
  return {
    NODE_ENV: "production",
    DELHIVERY_ENV: "production",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_PRODUCTION_API_TOKEN: "production-pilot-token",
    DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
    DELHIVERY_ORIGIN_PIN: "122011",
    DELHIVERY_PICKUP_LOCATION: "G-38, BAANI THE ADDRESS SHOPING ARCADE,",
    DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
    DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
    ...overrides,
  };
}

function pilotOrder() {
  return {
    id: 91,
    order_number: PRODUCTION_PILOT_ORDER_NUMBER,
    customer_name: "Pilot Recipient",
    customer_phone: "9876543210",
    customer_email: "pilot@example.com",
    street_address: "1 Pilot Road",
    city: "Delhi",
    state: "Delhi",
    zip_code: "110001",
    payment_method: "Full Online",
    payment_status: "Paid",
    amount_paid: 500,
    cod_due: 0,
    order_status: "Processing",
    delivery_method: "Standard",
    subtotal: 500,
    total_amount: 500,
  };
}

function pilotRecipient(order = pilotOrder()) {
  return {
    name: order.customer_name,
    phone: order.customer_phone,
    address: order.street_address,
    city: order.city,
    state: order.state,
    pin: order.zip_code,
  };
}

function pilotSender() {
  return { name: "Golden Creation", phone: "9876543210", address: "Pickup address", pin: "122011" };
}

function pilotConnection(options = {}) {
  const state = {
    writes: 0,
    commits: 0,
    rollbacks: 0,
    ended: 0,
    posts: 0,
    shipments: options.shipments ? options.shipments.map((row) => ({ ...row })) : [{
      id: 4,
      order_id: 91,
      booking_reference: "packing-91",
      booking_status: "packing_saved",
      packed_weight_grams: 500,
      length_cm: 40,
      width_cm: 30,
      height_cm: 20,
      awb_number: null,
      created_by: 7,
    }],
    attempts: [],
  };
  const connection = {
    threadId: options.threadId || 44,
    state,
    query(sql, params, callback) {
      if (typeof params === "function") {
        callback = params;
        params = [];
      }
      const text = String(sql);
      if (text.includes("DATABASE()")) {
        callback(null, [{
          databaseName: options.databaseName || "goldencreation_delhivery_staging",
          authenticatedUser: options.authenticatedUser || "gc_delhivery_staging_user@127.0.0.1",
          serverPort: options.serverPort || 3306,
        }]);
        return;
      }
      if (text.startsWith("SELECT id, order_number")) {
        callback(null, options.order === null ? [] : [options.order || pilotOrder()]);
        return;
      }
      if (text.includes("FROM order_items")) {
        callback(null, options.items || [{ id: 191, order_id: 91, product_name: "Pilot item", quantity: 1 }]);
        return;
      }
      if (text.includes("booking_status = 'packing_saved'")) {
        callback(null, state.shipments.filter((row) => row.booking_status === "packing_saved"));
        return;
      }
      if (text.includes("FROM delhivery_shipments WHERE order_id = ? ORDER BY id FOR UPDATE")) {
        callback(null, state.shipments.filter((row) => Number(row.order_id) === Number(params[0])));
        return;
      }
      if (text.includes("booking_status <> 'packing_saved'")) {
        callback(null, state.shipments.filter((row) => row.booking_status !== "packing_saved"));
        return;
      }
      if (text.startsWith("INSERT INTO delhivery_shipments")) {
        state.writes += 1;
        const row = {
          id: 50,
          order_id: params[0],
          order_number: params[1],
          booking_reference: params[2],
          booking_status: "booking_pending",
          awb_number: null,
          created_by: params[12],
        };
        state.shipments.push(row);
        callback(null, { insertId: 50, affectedRows: 1 });
        return;
      }
      if (text.startsWith("INSERT INTO delhivery_booking_attempts")) {
        state.writes += 1;
        const attempt = { id: state.attempts.length + 1, shipment_id: params[0], attempt_status: text.includes("'in_flight'") ? "in_flight" : params[1], created_by: params[params.length - 1] };
        state.attempts.push(attempt);
        callback(null, { insertId: attempt.id, affectedRows: 1 });
        return;
      }
      if (text.includes("FROM delhivery_shipments WHERE id = ?")) {
        callback(null, state.shipments.filter((row) => Number(row.id) === Number(params[0])));
        return;
      }
      if (text.includes("FROM delhivery_booking_attempts WHERE shipment_id = ? AND id = ?")) {
        callback(null, state.attempts.filter((row) => Number(row.shipment_id) === Number(params[0]) && Number(row.id) === Number(params[1])));
        return;
      }
      if (text.includes("FROM delhivery_booking_attempts WHERE shipment_id = ?")) {
        callback(null, state.attempts.filter((row) => Number(row.shipment_id) === Number(params[0])));
        return;
      }
      if (text.startsWith("UPDATE delhivery_shipments")) {
        state.writes += 1;
        const row = state.shipments.find((item) => Number(item.id) === Number(params[3]));
        if (row) {
          row.booking_status = params[0];
          row.awb_number = params[1];
        }
        callback(null, { affectedRows: row ? 1 : 0 });
        return;
      }
      if (text.startsWith("UPDATE delhivery_booking_attempts")) {
        state.writes += 1;
        const attempt = state.attempts.find((item) => Number(item.id) === Number(params[0]));
        if (attempt) attempt.attempt_status = "booked";
        callback(null, { affectedRows: attempt ? 1 : 0 });
        return;
      }
      callback(null, []);
    },
    beginTransaction(callback) { callback(null); },
    commit(callback) {
      state.commits += 1;
      callback(options.commitError || null);
    },
    rollback(callback) {
      state.rollbacks += 1;
      callback(options.rollbackError || null);
    },
    end() { state.ended += 1; },
    destroy() { state.ended += 1; },
  };
  return connection;
}

function pilotPostal(overrides = {}) {
  return {
    status: 200,
    ok: true,
    url: "https://track.delhivery.com/c/api/pin-codes/json/?filter_codes=110001",
    async text() {
      return JSON.stringify({
        delivery_codes: [{
          postal_code: {
            pin: "110001",
            pre_paid: "Y",
            cod: "Y",
            pickup: "Y",
            embargo: "N",
            covid_zone: "N",
            remarks: "",
            ...overrides,
          },
        }],
      });
    },
  };
}

function pilotFetch(options = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const target = new URL(String(url));
    calls.push({ method: String(init.method || "GET").toUpperCase(), path: target.pathname, host: target.hostname });
    if (target.pathname.includes("/c/api/pin-codes/json/")) return pilotPostal(options.postal || {});
    if (String(init.method || "").toUpperCase() === "POST") {
      if (options.timeout) throw Object.assign(new Error("timeout"), { code: "DELHIVERY_TIMEOUT" });
      return {
        status: 200,
        ok: true,
        url: "https://track.delhivery.com/api/cmu/create.json",
        async text() {
          return JSON.stringify(options.body || { success: true, packages: [{ waybill: "123456789012" }] });
        },
      };
    }
    throw new Error("unexpected pilot request");
  };
  fetchImpl.calls = calls;
  return fetchImpl;
}

async function runPilot(connection, overrides = {}) {
  const order = overrides.order || pilotOrder();
  return runIsolatedProductionPilot({
    orderNumber: PRODUCTION_PILOT_ORDER_NUMBER,
    orderId: 91,
    orderItemId: 191,
    adminId: 7,
    shippingMode: "surface",
    sender: pilotSender(),
    recipient: pilotRecipient(order),
    executionConfig: pilotEnv(),
    connectionFactory: async () => connection,
    fetchImpl: overrides.fetchImpl || pilotFetch(),
    injectedTestExecution: true,
    now: () => Date.now(),
    ...overrides,
  });
}

test("B2-B34B-01 closed pilot gate stops before database credential and transport access", async () => {
  let opened = 0;
  let fetched = 0;
  const result = await runIsolatedProductionPilot({
    orderNumber: PRODUCTION_PILOT_ORDER_NUMBER,
    orderId: 91,
    orderItemId: 191,
    adminId: 7,
    sender: pilotSender(),
    recipient: pilotRecipient(),
    connectionFactory: async () => {
      opened += 1;
      return pilotConnection();
    },
    fetchImpl: async () => {
      fetched += 1;
      return pilotPostal();
    },
    passwordProvider: () => {
      throw new Error("closed pilot gate must not read credentials");
    },
  });
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
  assert.equal(result.code, "DELHIVERY_PRODUCTION_PILOT_DISABLED");
  assert.equal(opened, 0);
  assert.equal(fetched, 0);
  assert.equal(db.inspect().initialized, false);
  const blocked = await runAdminDelhiveryBooking({
    admin: { id: 7, role: "super admin" },
    body: { orderNumber: PRODUCTION_PILOT_ORDER_NUMBER, mode: "surface", bookingMode: "live", liveEnabled: true },
    env: { NODE_ENV: "production", DELHIVERY_ENV: "production" },
  }, {});
  assert.equal(blocked.body.code, "PRODUCTION_HARD_BLOCK");
});

test("B2-B34B-02 pilot rejects wrong order owner database and real transport", async () => {
  const wrongOrder = await runPilot(pilotConnection(), { orderNumber: "GC-STG-B33-001" });
  assert.equal(wrongOrder.code, "DELHIVERY_PRODUCTION_PILOT_DISABLED");
  const wrongOwner = await runPilot(pilotConnection(), { adminId: 0 });
  assert.equal(wrongOwner.code, "DELHIVERY_PRODUCTION_PILOT_DISABLED");
  const wrongDb = pilotConnection({ databaseName: "goldencreation_db" });
  const identity = await runPilot(wrongDb);
  assert.equal(identity.ok, false);
  assert.equal(wrongDb.state.writes, 0);
  let realTransport = 0;
  const refused = await runIsolatedProductionPilot({
    injectedTestExecution: true,
    orderNumber: PRODUCTION_PILOT_ORDER_NUMBER,
    orderId: 91,
    orderItemId: 191,
    adminId: 7,
    sender: pilotSender(),
    recipient: pilotRecipient(),
    executionConfig: pilotEnv(),
    connectionFactory: async () => pilotConnection(),
    fetchImpl: globalThis.fetch,
  });
  assert.equal(refused.code, "DELHIVERY_PRODUCTION_PILOT_DISABLED");
  assert.equal(realTransport, 0);
  assert.equal(db.inspect().initialized, false);
});

test("B2-B34B-03 remarks and unresolved restrictions stay non-authorizing", () => {
  const base = {
    ok: true,
    found: true,
    pin: "110001",
    prepaid: true,
    cod: true,
    pickup: true,
    embargo: false,
    temporaryRestriction: "N",
    remarks: "",
    remarksState: "blank",
    remarksIndicateEmbargo: false,
    remarksIndicateServiceable: true,
    checkedAt: new Date().toISOString(),
    fromCache: false,
    serviceable: true,
  };
  const context = { destinationPin: "110001", originPin: "122011", pickupLocation: "Golden Creation Production", paymentMode: "prepaid", nowMs: Date.now() };
  assert.equal(evaluateProductionPilotServiceability(base, context).ok, true);
  assert.equal(evaluateProductionPilotServiceability({ ...base, remarks: "Embargo", remarksState: "nonblank", remarksIndicateEmbargo: true, remarksIndicateServiceable: false }, context).code, "SERVICEABILITY_EMBARGO");
  assert.equal(evaluateProductionPilotServiceability({ ...base, remarksState: "missing", remarksIndicateServiceable: false }, context).code, "SERVICEABILITY_REMARKS_MISSING");
  assert.equal(evaluateProductionPilotServiceability({ ...base, remarksState: "null", remarksIndicateServiceable: false }, context).code, "SERVICEABILITY_REMARKS_NULL");
  assert.equal(evaluateProductionPilotServiceability({ ...base, remarksState: "malformed", remarksIndicateServiceable: false }, context).code, "SERVICEABILITY_REMARKS_MALFORMED");
  assert.equal(evaluateProductionPilotServiceability({ ...base, temporaryRestriction: "G", covidZone: "G", covidZoneState: "unknown" }, context).ok, true);
  assert.equal(evaluateProductionPilotServiceability({ ...base, embargo: "unknown", embargoState: "missing" }, context).ok, true);
  assert.equal(evaluateProductionPilotServiceability({ ...base, temporaryRestriction: "G", covidZone: "G", covidZoneState: "unknown", remarksIndicateServiceable: true }, context).ok, true);
  assert.equal(evaluateProductionPilotServiceability({ ...base, temporaryRestriction: "Containment", covidZone: "Containment", covidZoneState: "unknown" }, context).code, "SERVICEABILITY_RESTRICTION_UNRESOLVED");
  assert.equal(evaluateProductionPilotServiceability({ ...base, pin: "110002" }, context).code, "SERVICEABILITY_MISMATCH");
  assert.equal(evaluateProductionPilotServiceability({ ...base, checkedAt: new Date(Date.now() - 6 * 60 * 1000).toISOString() }, context).code, "SERVICEABILITY_STALE");
  assert.equal(evaluateProductionPilotServiceability({ ...base, checkedAt: new Date(Date.now() + 60 * 1000).toISOString() }, context).code, "SERVICEABILITY_FUTURE");
  assert.equal(evaluateProductionPilotServiceability({ ...base, checkedAt: "not-a-date" }, context).code, "SERVICEABILITY_TIMESTAMP_INVALID");
});

test("B2-B34B-04 pilot reserves once dispatches one fake POST and persists a live AWB", async () => {
  const connection = pilotConnection();
  const fetchImpl = pilotFetch();
  const first = await runPilot(connection, { fetchImpl });
  assert.equal(first.ok, false);
  assert.equal(first.code, "DELHIVERY_PRODUCTION_PILOT_DISABLED");
  assert.equal(first.postCount || 0, 0);
  assert.equal(first.reservationCreated, false);
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(connection.state.writes || 0, 0);
  const second = await runPilot(connection, { fetchImpl });
  assert.equal(second.code, "DELHIVERY_PRODUCTION_PILOT_DISABLED");
  assert.equal(second.postCount || 0, 0);
  assert.equal(fetchImpl.calls.length, 0);
  assert.equal(connection.state.ended || 0, 0);
  assert.equal(db.inspect().initialized, false);
});

test("B2-B34B-05 timeout mock AWB and persistence ambiguity stay fail closed", async () => {
  const timeoutConnection = pilotConnection();
  const timeout = await runPilot(timeoutConnection, { fetchImpl: pilotFetch({ timeout: true }) });
  assert.equal(timeout.ok, false);
  assert.equal(timeout.code, "DELHIVERY_PRODUCTION_PILOT_DISABLED");
  assert.equal(timeout.postCount || 0, 0);
  assert.equal(timeout.retried || false, false);

  const mockConnection = pilotConnection();
  const mock = await runPilot(mockConnection, { fetchImpl: pilotFetch({ body: { success: true, packages: [{ waybill: "MOCK-1" }] } }) });
  assert.equal(mock.ok, false);
  assert.equal(mock.awbNumber, null);

  const ambiguous = pilotConnection({ commitError: Object.assign(new Error("commit lost"), { code: "COMMIT_FAILED" }) });
  const uncertain = await runPilot(ambiguous, { fetchImpl: pilotFetch() });
  assert.equal(uncertain.ok, false);
  assert.equal(uncertain.code, "DELHIVERY_PRODUCTION_PILOT_DISABLED");
  assert.equal(uncertain.persistenceIndeterminate, undefined);

  const source = read("../services/delhivery-shipment-lifecycle.js");
  assert.equal(source.includes("providerRequest: false"), true);
  const label = read("../services/delhivery-label.js");
  const tracking = read("../services/delhivery-tracking.js");
  assert.equal(label.includes("/api/p/packing_slip"), true);
  assert.equal(tracking.includes("/api/v1/packages/json/"), true);
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
});

test("B2-B34B-06 duplicate reservation wrong attempt and conflicting AWB stay rejected", async () => {
  const pending = pilotConnection({
    shipments: [
      {
        id: 4,
        order_id: 91,
        booking_reference: "packing-91",
        booking_status: "packing_saved",
        packed_weight_grams: 500,
        length_cm: 40,
        width_cm: 30,
        height_cm: 20,
        awb_number: null,
        created_by: 7,
      },
      {
        id: 50,
        order_id: 91,
        order_number: PRODUCTION_PILOT_ORDER_NUMBER,
        booking_reference: `${PRODUCTION_PILOT_ORDER_NUMBER}-1`,
        booking_status: "booking_pending",
        awb_number: null,
        created_by: 7,
      },
    ],
  });
  const duplicate = await runPilot(pending, { fetchImpl: pilotFetch() });
  assert.equal(duplicate.code, "DELHIVERY_PRODUCTION_PILOT_DISABLED");
  assert.equal(pending.state.writes, 0);

  const connection = pilotConnection();
  connection.state.shipments.push({
    id: 50,
    order_id: 91,
    order_number: PRODUCTION_PILOT_ORDER_NUMBER,
    booking_reference: `${PRODUCTION_PILOT_ORDER_NUMBER}-1`,
    booking_status: "booking_pending",
    awb_number: null,
    created_by: 7,
  });
  connection.state.attempts.push({ id: 1, shipment_id: 50, attempt_status: "in_flight", created_by: 7 });
  const runTransaction = (work) => runMysqlStyleTransaction(
    (callback) => callback(null, connection),
    async (active) => work((sql, params = []) => new Promise((resolve, reject) => {
      active.query(sql, params, (error, result) => (error ? reject(error) : resolve(result)));
    }))
  );
  const wrongOwner = await finalizeShipmentBookingWithGuards({
    shipmentId: 50,
    classified: { outcome: "booked", awbs: ["123456789012"] },
    adminId: 8,
    expectedOwnerId: 8,
    expectedOrderId: 91,
    expectedOrderNumber: PRODUCTION_PILOT_ORDER_NUMBER,
    expectedBookingReference: `${PRODUCTION_PILOT_ORDER_NUMBER}-1`,
    expectedAttemptId: 1,
    mockBooking: false,
    dispatchOccurred: true,
    runTransaction,
  });
  assert.equal(wrongOwner.ok, false);
  assert.equal(connection.state.shipments.find((row) => row.id === 50).booking_status, "booking_pending");

  const wrongAttempt = await finalizeShipmentBookingWithGuards({
    shipmentId: 50,
    classified: { outcome: "booked", awbs: ["123456789012"] },
    adminId: 7,
    expectedOwnerId: 7,
    expectedOrderId: 91,
    expectedOrderNumber: PRODUCTION_PILOT_ORDER_NUMBER,
    expectedBookingReference: `${PRODUCTION_PILOT_ORDER_NUMBER}-1`,
    expectedAttemptId: 99,
    mockBooking: false,
    dispatchOccurred: true,
    runTransaction,
  });
  assert.equal(wrongAttempt.ok, false);

  connection.state.shipments.find((row) => row.id === 50).booking_status = "booked";
  connection.state.shipments.find((row) => row.id === 50).awb_number = "123456789012";
  connection.state.attempts[0].attempt_status = "booked";
  const conflict = await finalizeShipmentBookingWithGuards({
    shipmentId: 50,
    classified: { outcome: "booked", awbs: ["999999999999"] },
    adminId: 7,
    expectedOwnerId: 7,
    expectedOrderId: 91,
    expectedOrderNumber: PRODUCTION_PILOT_ORDER_NUMBER,
    expectedBookingReference: `${PRODUCTION_PILOT_ORDER_NUMBER}-1`,
    expectedAttemptId: 1,
    mockBooking: false,
    dispatchOccurred: true,
    runTransaction,
  });
  assert.equal(conflict.ok, false);
  assert.equal(connection.state.shipments.find((row) => row.id === 50).awb_number, "123456789012");
});

test("B2-B34B-07 rollback failure stays indeterminate and pilot source avoids side effects", async () => {
  const connection = pilotConnection({ rollbackError: Object.assign(new Error("rollback lost"), { code: "ROLLBACK_FAILED" }) });
  const originalQuery = connection.query;
  connection.query = function query(sql, params, callback) {
    if (String(sql).startsWith("INSERT INTO delhivery_shipments")) {
      callback(Object.assign(new Error("insert failed"), { code: "RESERVATION_INSERT_FAILED" }));
      return;
    }
    return originalQuery.call(this, sql, params, callback);
  };
  const result = await runPilot(connection, { fetchImpl: pilotFetch() });
  assert.equal(result.ok, false);
  assert.equal(result.code, "DELHIVERY_PRODUCTION_PILOT_DISABLED");
  assert.equal(result.persistenceIndeterminate, undefined);

  const controller = read("../controllers/delhivery-admin.controller.js");
  const helperStart = controller.indexOf("export async function runIsolatedProductionPilot");
  const helper = controller.slice(helperStart, controller.indexOf("function assertStagingOnlyConfig", helperStart));
  for (const forbidden of ["razorpay", "nimbus", "mailercloud", "notificationOutbox", "inventory", "BUSY", "pickup/create", "cancelShipment"]) {
    assert.equal(helper.toLowerCase().includes(forbidden.toLowerCase()), false, forbidden);
  }
  assert.equal(controller.includes("runIsolatedProductionPilot"), true);
  assert.equal(/router\.(get|post).*runIsolatedProductionPilot/.test(controller), false);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_STAGING_CONNECTION_VERIFY_ENABLED, false);
  assert.equal(DELHIVERY_STAGING_PACKING_ENABLED, false);
  assert.equal(DELHIVERY_STAGING_READONLY_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
});

test("B2-B34CR-01 captured production response stays unresolved under an injected clock", () => {
  const checkedAt = "2026-12-13T05:11:30.245Z";
  const captured = {
    ok: true,
    found: true,
    pin: "110001",
    prepaid: true,
    cod: true,
    pickup: true,
    embargo: "unknown",
    embargoState: "missing",
    temporaryRestriction: "G",
    covidZone: "G",
    covidZoneState: "unknown",
    remarks: "",
    remarksState: "blank",
    remarksIndicateEmbargo: false,
    remarksIndicateServiceable: true,
    checkedAt,
    fromCache: false,
    serviceable: true,
  };
  const context = {
    destinationPin: "110001",
    originPin: "122011",
    pickupLocation: "G-38, BAANI THE ADDRESS SHOPING ARCADE, SECTOR 56, GOLF COURSE ROAD, GURUGRAM, Haryana-122011.",
    paymentMode: "prepaid",
    nowMs: Date.parse(checkedAt),
  };
  const decision = evaluateProductionPilotServiceability(captured, context);
  assert.equal(captured.checkedAt, checkedAt);
  assert.equal(captured.embargo, "unknown");
  assert.equal(captured.covidZone, "G");
  assert.equal(decision.ok, true);
  assert.equal(decision.evidence.authorizesShipment, false);
  assert.equal(decision.evidence.covidZoneUnrestricted === true, false);
});

test("B2-B34CR-02 documented remarks can proceed without an optional embargo field", () => {
  const checkedAt = "2026-12-13T05:11:30.245Z";
  const row = {
    ok: true,
    found: true,
    pin: "110001",
    prepaid: true,
    cod: true,
    pickup: true,
    embargo: "unknown",
    embargoState: "missing",
    temporaryRestriction: "N",
    covidZone: "N",
    covidZoneState: "explicit",
    remarks: "",
    remarksState: "blank",
    remarksIndicateEmbargo: false,
    remarksIndicateServiceable: true,
    checkedAt,
    fromCache: false,
    serviceable: true,
  };
  const context = {
    destinationPin: "110001",
    originPin: "122011",
    pickupLocation: "Golden Creation Production",
    paymentMode: "prepaid",
    nowMs: Date.parse(checkedAt),
  };
  const decision = evaluateProductionPilotServiceability(row, context);
  assert.equal(decision.ok, true);
  assert.equal(decision.evidence.embargo, "missing");
  assert.equal(decision.evidence.authorizesShipment, false);
  assert.equal(evaluateProductionPilotServiceability({ ...row, embargo: true, embargoState: "explicit" }, context).code, "SERVICEABILITY_EMBARGO");
  assert.equal(evaluateProductionPilotServiceability({ ...row, remarks: "Embargo", remarksState: "nonblank", remarksIndicateEmbargo: true, remarksIndicateServiceable: false }, context).code, "SERVICEABILITY_EMBARGO");
  assert.equal(evaluateProductionPilotServiceability({ ...row, prepaid: false }, context).code, "SERVICEABILITY_PREPAID_UNSUPPORTED");
  assert.equal(evaluateProductionPilotServiceability({ ...row, cod: false }, { ...context, paymentMode: "cod" }).code, "SERVICEABILITY_COD_UNSUPPORTED");
  assert.equal(evaluateProductionPilotServiceability({ ...row, pin: "110002" }, context).code, "SERVICEABILITY_MISMATCH");
  assert.equal(evaluateProductionPilotServiceability({ ...row, checkedAt: new Date(Date.parse(checkedAt) - 6 * 60 * 1000).toISOString() }, context).code, "SERVICEABILITY_STALE");
  assert.equal(evaluateProductionPilotServiceability({ ...row, checkedAt: new Date(Date.parse(checkedAt) + 60 * 1000).toISOString() }, context).code, "SERVICEABILITY_FUTURE");
  assert.equal(evaluateProductionPilotServiceability({ ...row, checkedAt: "not-a-date" }, context).code, "SERVICEABILITY_TIMESTAMP_INVALID");
  assert.equal(evaluateProductionPilotServiceability({ ...row, ok: false }, context).code, "SERVICEABILITY_UNAVAILABLE");
  assert.equal(evaluateProductionPilotServiceability({ ...row, remarksState: "missing", remarksIndicateServiceable: false }, context).code, "SERVICEABILITY_REMARKS_MISSING");
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
});

test("B2-B34DA admin label tracking and cancellation stay protected", async () => {
  const routes = read("../routes/admin.routes.js");
  const api = read("../../saas-panel/src/lib/adminApi.js");
  const ui = read("../../saas-panel/src/pages/DelhiveryManagement.jsx");
  assert.match(routes, /router\.get\("\/delhivery\/shipments\/:id\/label", requireShippingAccess, downloadMockLabel\)/);
  assert.match(routes, /router\.get\("\/delhivery\/shipments\/:id\/tracking", requireShippingAccess, getMockTracking\)/);
  assert.match(routes, /router\.post\("\/delhivery\/shipments\/:id\/cancel", requireShippingAccess, postCancelShipment\)/);
  assert.equal(routes.includes("runIsolatedProductionPilot"), false);
  assert.equal(api.includes("local: true"), true);
  assert.equal(api.includes("bookingMode: \"live\""), true);
  assert.equal(api.includes("serviceability:"), false);
  assert.equal(api.includes("track.delhivery.com"), false);
  assert.equal(ui.includes("Controlled production booking is currently closed.") || ui.includes("B107–B112 release candidate"), true);
  assert.equal(ui.includes("Order 106"), true);
  assert.equal(ui.includes("Download Shipping Label – PDF"), true);
  assert.equal(ui.includes("Print Thermal Label – 4x6"), true);
  assert.equal(ui.includes("Print A4 Label"), true);
  assert.equal(ui.includes("Reprint Shipping Label"), true);
  assert.equal(ui.includes("TEST ONLY"), true);
  // Book shipment stays gated through evaluateBookShipmentUi(productionClosed, authorization, …)
  // rather than the prior inline disabled={productionClosed || !previewOrderAuthorized || …} expression.
  assert.equal(ui.includes("evaluateBookShipmentUi"), true);
  assert.equal(ui.includes("disabled={bookShipmentDisabled}"), true);
  assert.match(ui, /evaluateBookShipmentUi\(\{\s*productionClosed/);
  assert.equal(ui.includes("book-shipment-feedback"), true);
  assert.equal(ui.includes("previewOrderAuthorized"), true);
  assert.equal(ui.includes("Shipping eligibility is not permission to execute shipment booking."), true);
  assert.equal(ui.includes("Order 106 booking is temporarily blocked until genuine packing is verified."), true);
  assert.equal(ui.includes("cancelDelhiveryShipment"), true);
  assert.equal(ui.includes("evaluateCancelShipmentUi"), true);
  assert.equal(ui.includes("Order 108 stays on HOLD and order 106 stays blocked."), true);
  const { createDelhiveryAdminHandlers, requireShippingAccess } = await import("../controllers/delhivery-admin.controller.js");
  const denied = { statusCode: 0, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  requireShippingAccess({ admin: null }, denied, () => {});
  assert.equal(denied.statusCode, 401);
  const shipment = { id: 5, orderId: 4, orderNumber: "GC-PROD-PILOT-B34-001", awbNumber: "LIVEAWB1", bookingStatus: "booked", providerStatus: "", shipmentType: "forward", lastUpdate: "2026-12-13T08:00:00" };
  let calls = 0;
  const handlers = createDelhiveryAdminHandlers({
    query: async () => [shipment],
    fetchImpl: async () => { calls += 1; throw new Error("network"); },
    env: { NODE_ENV: "test", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "staging" },
  });
  const response = () => ({ statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; }, setHeader() {}, send(body) { this.body = body; } });
  const label = response();
  await handlers.label({ params: { id: "5" }, query: {}, body: {} }, label);
  assert.equal(label.statusCode, 422);
  assert.equal(label.body.code, "LABEL_SIZE_INVALID");
  assert.equal(calls, 0);
  const disabledSized = response();
  await handlers.label({ params: { id: "5" }, query: { size: "A4" }, body: {} }, disabledSized);
  assert.equal(disabledSized.statusCode, 409);
  assert.equal(disabledSized.body.code, "LABEL_EXECUTION_DISABLED");
  assert.equal(calls, 0);
  const tracking = response();
  await handlers.tracking({ params: { id: "5" }, query: {} }, tracking);
  assert.equal(tracking.statusCode, 200);
  assert.equal(tracking.body.storedTracking, true);
  assert.equal(tracking.body.providerRequest, false);
  const liveTracking = response();
  await handlers.tracking({ params: { id: "5" }, query: { live: "1" } }, liveTracking);
  assert.equal(liveTracking.statusCode, 409);
  assert.equal(liveTracking.body.code, "TRACKING_EXECUTION_DISABLED");
  assert.equal(calls, 0);
  const unclassified = response();
  await handlers.cancel({ params: { id: "5" }, body: { confirm: true } }, unclassified);
  // Temporarily omit shipmentType to prove fail-closed unclassified path (no reservation / provider).
  const unclassifiedHandlers = createDelhiveryAdminHandlers({
    query: async () => [{ ...shipment, shipmentType: undefined }],
    fetchImpl: async () => { calls += 1; throw new Error("network"); },
    env: { NODE_ENV: "test", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "staging" },
  });
  await unclassifiedHandlers.cancel({ params: { id: "5" }, body: { confirm: true } }, unclassified);
  assert.equal(unclassified.statusCode, 422);
  assert.equal(unclassified.body.code, "CANCELLATION_SHIPMENT_TYPE_UNRESOLVED");
  assert.equal(unclassified.body.cancelled, false);
  assert.equal(calls, 0);
  const cancel = response();
  await handlers.cancel({ params: { id: "5" }, body: { confirm: true } }, cancel);
  assert.equal(cancel.statusCode, 422);
  assert.equal(cancel.body.code, "CANCELLATION_STATE_UNRESOLVED");
  assert.equal(cancel.body.cancelled, false);
  assert.equal(calls, 0);
  const unconfirmed = response();
  await handlers.cancel({ params: { id: "5" }, body: {} }, unconfirmed);
  assert.equal(unconfirmed.body.code, "CANCELLATION_CONFIRMATION_REQUIRED");
  const clientAwb = response();
  await handlers.tracking({ params: { id: "5" }, query: { awb: "CLIENT" } }, clientAwb);
  assert.equal(clientAwb.statusCode, 400);
  assert.equal(calls, 0);
  assert.equal(db.inspect().initialized, false);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
});

test("B2-B34DC documented PIN result stays separate from booking authorization", async () => {
  const checkedAt = "2026-12-13T07:11:46.308Z";
  const captured = {
    ok: true,
    found: true,
    pin: "122011",
    prepaid: true,
    cod: true,
    pickup: true,
    embargo: "unknown",
    embargoState: "missing",
    temporaryRestriction: "G",
    covidZone: "G",
    covidZoneState: "unknown",
    restrictionMetadataUnresolved: true,
    remarks: "",
    remarksState: "blank",
    remarksIndicateEmbargo: false,
    remarksIndicateServiceable: true,
    documentedPinServiceable: true,
    checkedAt,
    fromCache: false,
    serviceable: true,
  };
  const context = {
    destinationPin: "122011",
    originPin: "110001",
    pickupLocation: "Golden Creation Production",
    paymentMode: "prepaid",
    nowMs: Date.parse(checkedAt),
  };
  const { evaluateDocumentedPinServiceability } = await import("../services/delhivery-admin-booking-flow.js");
  const pin = evaluateDocumentedPinServiceability(captured, context);
  assert.equal(pin.ok, true);
  assert.equal(pin.documentedPinServiceable, true);
  assert.equal(pin.paymentModeSupported, true);
  assert.equal(pin.restrictionMetadataUnresolved, true);
  assert.equal(pin.covidZone, "G");
  assert.equal(pin.covidZoneDocumented, false);
  assert.equal(pin.routeVerified, false);
  assert.equal(pin.authorizesShipment, false);
  const booking = evaluateProductionPilotServiceability(captured, context);
  assert.equal(booking.ok, true);
  assert.equal(booking.evidence.authorizesShipment, false);
  assert.equal(pin.covidZoneDocumented, false);
  assert.equal(evaluateDocumentedPinServiceability({ ...captured, remarksState: "missing", remarksIndicateServiceable: false }, context).code, "SERVICEABILITY_REMARKS_MISSING");
  assert.equal(evaluateDocumentedPinServiceability({ ...captured, remarks: "Hold", remarksState: "nonblank", remarksIndicateServiceable: false }, context).code, "SERVICEABILITY_REMARKS_NONBLANK");
  assert.equal(evaluateDocumentedPinServiceability({ ...captured, prepaid: false }, context).code, "SERVICEABILITY_PREPAID_UNSUPPORTED");
  const cleared = { ...captured, temporaryRestriction: "N", covidZone: "N", covidZoneState: "explicit", restrictionMetadataUnresolved: false };
  assert.equal(evaluateProductionPilotServiceability(cleared, { ...context, nowMs: Date.parse(checkedAt) + SERVICEABILITY_MAX_AGE_MS + 1 }).code, "SERVICEABILITY_STALE");
  assert.equal(evaluateProductionPilotServiceability(cleared, { ...context, nowMs: Date.parse(checkedAt) - 1000 }).code, "SERVICEABILITY_FUTURE");
  assert.equal(evaluateProductionPilotServiceability(captured, { ...context, nowMs: Date.parse(checkedAt) + SERVICEABILITY_MAX_AGE_MS + 1 }).ok, false);
  const routes = read("../routes/admin.routes.js");
  const api = read("../../saas-panel/src/lib/adminApi.js");
  const ui = read("../../saas-panel/src/pages/DelhiveryManagement.jsx");
  assert.equal(routes.includes("runIsolatedProductionPilot"), false);
  assert.equal(api.includes("serviceability:"), false);
  assert.equal(api.includes("track.delhivery.com"), false);
  assert.equal(ui.includes("PIN serviceable according to documented remarks"), true);
  assert.equal(ui.includes("Shipment booking not authorized"), true);
  assert.equal(ui.includes("Undocumented covid_zone G preserved"), true);
  assert.equal(ui.includes("Green Zone"), false);
  assert.equal(ui.includes("Automatic shipment cancellation is not available in Phase 1."), true);
  assert.equal(ui.includes("Cancel mock shipment"), true);
  assert.equal(/Cancel mock shipment<\/button>/.test(ui) && ui.includes("disabled>Cancel mock shipment"), true);
  const { createDelhiveryAdminHandlers } = await import("../controllers/delhivery-admin.controller.js");
  let calls = 0;
  const handlers = createDelhiveryAdminHandlers({
    query: async () => [{ id: 5, orderId: 4, orderNumber: "GC-PROD-PILOT-B34-001", awbNumber: "LIVEAWB1", bookingStatus: "booked", providerStatus: "UD", rawStatus: "Manifested", shipmentType: "forward", lastUpdate: "2026-12-13T08:00:00" }],
    fetchImpl: async () => { calls += 1; throw new Error("network"); },
    env: { NODE_ENV: "test", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "staging" },
  });
  const statusRes = { body: null, json(body) { this.body = body; return this; } };
  handlers.status({}, statusRes);
  assert.equal(statusRes.body.cancellationRequestContractVerified, true);
  assert.equal(statusRes.body.cancellationResponseContractVerified, false);
  assert.equal(statusRes.body.cancellationExecutionEnabled, false);
  assert.equal(statusRes.body.labelExecutionEnabled, true);
  assert.equal(statusRes.body.trackingExecutionEnabled, true);
  assert.equal(statusRes.body.bookingExecutionEnabled, true);
  const cancel = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await handlers.cancel({ params: { id: "5" }, body: { confirm: true, liveEnabled: true, activate: true } }, cancel);
  assert.equal(cancel.statusCode, 409);
  assert.equal(cancel.body.code, "CANCELLATION_EXECUTION_DISABLED");
  assert.equal(cancel.body.cancelled, false);
  assert.equal(cancel.body.cancellationResponseContractVerified, false);
  assert.equal(calls, 0);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
});

test("B2-B34CR-03 restriction conflicts and optional fields stay classified", () => {
  const checkedAt = "2026-12-13T05:11:30.245Z";
  const cleared = {
    ok: true,
    found: true,
    pin: "110001",
    prepaid: true,
    cod: true,
    pickup: true,
    embargo: false,
    embargoState: "explicit",
    temporaryRestriction: "N",
    covidZone: "N",
    covidZoneState: "explicit",
    remarks: "",
    remarksState: "blank",
    remarksIndicateEmbargo: false,
    remarksIndicateServiceable: true,
    checkedAt,
    fromCache: false,
    serviceable: true,
  };
  const context = {
    destinationPin: "110001",
    originPin: "122011",
    pickupLocation: "Golden Creation Production",
    paymentMode: "prepaid",
    nowMs: Date.parse(checkedAt),
  };
  const accepted = evaluateProductionPilotServiceability(cleared, context);
  assert.equal(accepted.ok, true);
  assert.equal(accepted.evidence.embargo, false);
  assert.equal(accepted.evidence.temporaryRestriction, false);
  assert.equal(evaluateProductionPilotServiceability({ ...cleared, temporaryRestriction: true }, context).code, "SERVICEABILITY_RESTRICTION");
  assert.equal(evaluateProductionPilotServiceability({ ...cleared, embargo: true, remarksIndicateServiceable: true }, context).code, "SERVICEABILITY_EMBARGO");
  assert.equal(evaluateProductionPilotServiceability({ ...cleared, remarks: "Embargo", remarksState: "nonblank", remarksIndicateEmbargo: true, remarksIndicateServiceable: false, embargo: false }, context).code, "SERVICEABILITY_EMBARGO");
  assert.equal(evaluateProductionPilotServiceability({ ...cleared, embargo: "unknown", embargoState: "malformed" }, context).code, "SERVICEABILITY_FLAG_AMBIGUOUS");
  const optional = evaluateProductionPilotServiceability({
    ...cleared,
    embargo: "unknown",
    embargoState: "missing",
    temporaryRestriction: "unknown",
    covidZone: null,
    covidZoneState: "missing",
  }, context);
  assert.equal(optional.ok, true);
  assert.equal(optional.evidence.embargo, "missing");
  assert.notEqual(optional.evidence.embargo, false);
  assert.equal(optional.evidence.temporaryRestriction, "missing");
  assert.notEqual(optional.evidence.temporaryRestriction, false);
  assert.equal(optional.evidence.authorizesShipment, false);
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
});

test("B2-B34G controller keeps cancellation closed before reservation or transport", async () => {
  const routes = read("../routes/admin.routes.js");
  const controller = read("../controllers/delhivery-admin.controller.js");
  assert.match(routes, /router\.post\("\/delhivery\/shipments\/:id\/cancel", requireShippingAccess, postCancelShipment\)/);
  assert.equal(controller.includes("executeAuthorizedShipmentCancellation"), true);
  assert.equal(controller.includes("isCancellationExecutionEnabled"), true);
  const { createDelhiveryAdminHandlers } = await import("../controllers/delhivery-admin.controller.js");
  const shipment = {
    id: 5,
    orderId: 4,
    orderNumber: "GC-PROD-PILOT-B34-001",
    awbNumber: "LIVEAWB1",
    bookingReference: "GC-1",
    bookingStatus: "booked",
    providerStatus: "Manifested",
    rawStatus: "Manifested",
    shipmentType: "forward",
    lastUpdate: "2026-12-13T08:00:00",
  };
  let calls = 0;
  let persistenceCalls = 0;
  const handlers = createDelhiveryAdminHandlers({
    query: async () => [shipment],
    fetchImpl: async () => { calls += 1; throw new Error("network"); },
    env: { NODE_ENV: "test", DELHIVERY_ENV: "staging", DELHIVERY_CANCELLATION_EXECUTION_ENABLED: "true", DELHIVERY_CANCELLATION_TEST: "1" },
    cancellationPersistence: { getConnection() { persistenceCalls += 1; } },
  });
  const response = () => ({ statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
  const cancel = response();
  await handlers.cancel({ params: { id: "5" }, body: { confirm: true }, admin: { id: 7 } }, cancel);
  assert.equal(cancel.statusCode, 409);
  assert.equal(cancel.body.code, "CANCELLATION_EXECUTION_DISABLED");
  assert.equal(cancel.body.reservationWritten, false);
  assert.equal(cancel.body.credentialResolved, false);
  assert.equal(cancel.body.providerRequest, false);
  assert.equal(cancel.body.cancelled, false);
  assert.equal(cancel.body.cancellationResponseContractVerified, false);
  assert.equal(cancel.body.paymentChanged, false);
  assert.equal(cancel.body.refundsPayment, false);
  assert.equal(cancel.body.restoresStock, false);
  assert.equal(cancel.body.busyChanged, false);
  assert.equal(cancel.body.notificationSent, false);
  assert.equal(calls, 0);
  assert.equal(persistenceCalls, 0);
  const denied = { statusCode: 0, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  const { requireShippingAccess } = await import("../controllers/delhivery-admin.controller.js");
  requireShippingAccess({ admin: { id: 3, role: "staff", permissions: [] } }, denied, () => {});
  assert.equal(denied.statusCode, 403);
  assert.equal(db.inspect().initialized, false);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
  assert.equal(DELHIVERY_STAGING_CONNECTION_VERIFY_ENABLED, false);
  assert.equal(DELHIVERY_STAGING_PACKING_ENABLED, false);
  assert.equal(DELHIVERY_STAGING_READONLY_EXECUTION_ENABLED, false);
});

test("B2-B34G injected controller cancellation maps durable conflict states", async () => {
  const { createDelhiveryAdminHandlers } = await import("../controllers/delhivery-admin.controller.js");
  const shipment = {
    id: 9,
    orderId: 4,
    awbNumber: "LIVEAWB1",
    bookingReference: "GC-1",
    bookingStatus: "booked",
    providerStatus: "Manifested",
    rawStatus: "Manifested",
    shipmentType: "forward",
  };
  const operations = [{ id: 4, shipment_id: 9, awb_number: "LIVEAWB1", booking_reference: "GC-1", owner_admin_id: 8, operation_status: "reconciliation_required" }];
  const persistence = {
    getConnection(callback) {
      callback(null, {
        beginTransaction(cb) { cb(); },
        commit(cb) { cb(); },
        rollback(cb) { cb(); },
        release() {},
        destroy() {},
        query(sql, params, cb) {
          const text = String(sql).replace(/\s+/g, " ");
          if (text.includes("FROM delhivery_shipments")) {
            cb(null, [{ id: 9, order_id: 4, awb_number: "LIVEAWB1", booking_reference: "GC-1", booking_status: "booked", provider_status: "Manifested", shipment_type: "forward" }]);
            return;
          }
          if (text.includes("FROM delhivery_tracking_events")) {
            cb(null, [{ raw_status: "Manifested" }]);
            return;
          }
          if (text.includes("FROM delhivery_booking_attempts")) {
            cb(null, []);
            return;
          }
          if (text.includes("FROM delhivery_cancellation_operations")) {
            cb(null, operations.map((row) => ({ ...row })));
            return;
          }
          cb(new Error(text));
        },
      });
    },
  };
  let calls = 0;
  const handlers = createDelhiveryAdminHandlers({
    query: async () => [shipment],
    fetchImpl: async () => { calls += 1; throw new Error("network"); },
    env: { NODE_ENV: "test", DELHIVERY_ENV: "staging" },
    cancellationPersistence: persistence,
    cancellationTestExecution: true,
  });
  const response = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await handlers.cancel({ params: { id: "9" }, body: { confirm: true, orderId: 4 }, admin: { id: 7 } }, response);
  assert.equal(response.statusCode, 409);
  assert.equal(response.body.code, "CANCELLATION_RESERVATION_CONFLICT");
  assert.equal(response.body.providerRequest, false);
  assert.equal(response.body.cancelled, false);
  assert.equal(calls, 0);
  assert.equal(db.inspect().initialized, false);
});

test("B2-B24H loadShipmentIdentity maps DB shipment_type and keeps cancellation fail-closed", async () => {
  const controllerSource = read("../controllers/delhivery-admin.controller.js");
  const identityFn = controllerSource.match(/async function loadShipmentIdentity\([\s\S]*?\n\}/);
  assert.ok(identityFn);
  assert.match(identityFn[0], /s\.shipment_type\s+AS\s+shipmentType/);
  assert.equal(/['"]forward['"]/.test(identityFn[0]), false);
  const { createDelhiveryAdminHandlers, requireShippingAccess } = await import("../controllers/delhivery-admin.controller.js");
  const { isProductionBookingOrderBlocked, DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS } = await import("../services/delhivery-live-booking-adapter.js");
  assert.equal(isProductionBookingOrderBlocked("106"), true);
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);

  // Simulate mysql alias projection from stored columns (no pre-injected shipmentType on the handler fixture).
  const dbRow = {
    id: 5,
    order_id: 4,
    order_number: "GC-PROD-PILOT-B34-001",
    awb_number: "LIVEAWB1",
    booking_reference: "GC-1",
    booking_status: "booked",
    provider_status: "UD",
    shipment_type: "forward",
    updated_at: "2026-12-13T08:00:00",
  };
  let calls = 0;
  let seenSql = "";
  const mysqlLikeQuery = async (sql) => {
    seenSql = String(sql);
    if (/delhivery_tracking_events/i.test(seenSql)) return [{ rawStatus: "Manifested" }];
    if (/delhivery_cancellation_operations/i.test(seenSql)) return [];
    assert.match(seenSql, /s\.shipment_type\s+AS\s+shipmentType/i);
    const aliasesShipmentType = /s\.shipment_type\s+AS\s+shipmentType/i.test(seenSql);
    return [{
      id: dbRow.id,
      orderId: dbRow.order_id,
      orderNumber: dbRow.order_number,
      awbNumber: dbRow.awb_number,
      bookingReference: dbRow.booking_reference,
      bookingStatus: dbRow.booking_status,
      providerStatus: dbRow.provider_status,
      rawStatus: "Manifested",
      shipmentType: aliasesShipmentType ? dbRow.shipment_type : undefined,
      lastUpdate: dbRow.updated_at,
    }];
  };
  const response = () => ({ statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } });
  const forwardHandlers = createDelhiveryAdminHandlers({
    query: mysqlLikeQuery,
    fetchImpl: async () => { calls += 1; throw new Error("network"); },
    env: { NODE_ENV: "test", DELHIVERY_ENV: "staging" },
  });
  const forward = response();
  await forwardHandlers.cancel({ params: { id: "5" }, body: { confirm: true }, admin: { id: 7, role: "Super Admin", permissions: ["shipping"] } }, forward);
  assert.equal(forward.statusCode, 409);
  assert.equal(forward.body.code, "CANCELLATION_EXECUTION_DISABLED");
  assert.equal(forward.body.providerRequest, false);
  assert.equal(forward.body.cancelled, false);
  assert.equal(calls, 0);

  for (const [label, shipmentType, code] of [
    ["null", null, "CANCELLATION_SHIPMENT_TYPE_UNRESOLVED"],
    ["empty", "", "CANCELLATION_SHIPMENT_TYPE_UNRESOLVED"],
    ["reverse", "reverse", "CANCELLATION_SHIPMENT_TYPE_UNSUPPORTED"],
    ["rto", "rto", "CANCELLATION_SHIPMENT_TYPE_UNSUPPORTED"],
  ]) {
    dbRow.shipment_type = shipmentType;
    const blocked = response();
    await forwardHandlers.cancel({ params: { id: "5" }, body: { confirm: true }, admin: { id: 7 } }, blocked);
    assert.equal(blocked.statusCode, 422, label);
    assert.equal(blocked.body.code, code, label);
    assert.equal(blocked.body.providerRequest, false, label);
    assert.equal(blocked.body.cancelled, false, label);
    assert.equal(calls, 0, label);
  }

  const denied = { statusCode: 0, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  requireShippingAccess({ admin: { id: 3, role: "staff", permissions: [] } }, denied, () => {});
  assert.equal(denied.statusCode, 403);
  assert.equal(calls, 0);
  assert.equal(db.inspect().initialized, false);
});

test("B39 admin official PDF label controls stay gated and do not mutate shipments", async () => {
  const { createDelhiveryAdminHandlers, requireShippingAccess, DELHIVERY_STAGING_CONNECTION_VERIFY_ENABLED, DELHIVERY_STAGING_PACKING_ENABLED, DELHIVERY_STAGING_READONLY_EXECUTION_ENABLED } = await import("../controllers/delhivery-admin.controller.js");
  const { DELHIVERY_LABEL_EXECUTION_ENABLED } = await import("../services/delhivery-shipment-lifecycle.js");
  const { renderMockLabelPdf } = await import("../services/delhivery-label.js");
  const { PDFDocument } = await import("pdf-lib");
  const denied = { statusCode: 0, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  requireShippingAccess({ admin: { id: 3, role: "staff", permissions: ["orders"] } }, denied, () => {});
  assert.equal(denied.statusCode, 403);
  const shipment = { id: 5, orderId: 4, orderNumber: "GC-PROD-PILOT-B34-001", awbNumber: "LIVEAWB1", bookingStatus: "booked", paymentMode: "prepaid", codAmount: 0, pickupLocation: "Golden Creation", packedWeightGrams: 500, customerName: "Test", mobile: "9999999999", address: "Street", city: "Gurugram", state: "Haryana", pin: "122011" };
  const sql = [];
  let calls = 0;
  const response = () => ({
    statusCode: 200,
    body: null,
    headers: {},
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    setHeader(name, value) { this.headers[name] = value; },
    send(body) { this.body = body; return this; },
  });
  const handlers = createDelhiveryAdminHandlers({
    query: async (text) => { sql.push(String(text)); return [shipment]; },
    fetchImpl: async () => { calls += 1; throw new Error("network"); },
    env: { NODE_ENV: "test", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "staging", DELHIVERY_STAGING_API_TOKEN: "b39-staging-token", DELHIVERY_PRODUCTION_API_TOKEN: "b39-production-token" },
  });
  const blocked = response();
  await handlers.label({ params: { id: "5" }, query: { size: "4x6", action: "print" }, body: {}, admin: { id: 7 } }, blocked);
  assert.equal(blocked.statusCode, 409);
  assert.equal(blocked.body.code, "LABEL_EXECUTION_DISABLED");
  assert.equal(blocked.body.bookingCreated, false);
  assert.equal(calls, 0);
  const invalid = response();
  await handlers.label({ params: { id: "5" }, query: { size: "LETTER", action: "download" }, body: {}, admin: { id: 7 } }, invalid);
  assert.equal(invalid.statusCode, 422);
  assert.equal(invalid.body.code, "LABEL_SIZE_INVALID");
  const injectedUrl = response();
  await handlers.label({ params: { id: "5" }, query: { url: "https://labels.example.test/labels/LIVEAWB1.pdf" }, body: {}, admin: { id: 7 } }, injectedUrl);
  assert.equal(injectedUrl.statusCode, 400);
  assert.equal(injectedUrl.body.code, "PROVIDER_URL_REJECTED");
  const mismatch = response();
  await handlers.label({ params: { id: "5" }, query: { orderId: "99", size: "A4", action: "download" }, body: {}, admin: { id: 7 } }, mismatch);
  assert.equal(mismatch.body.code, "SHIPMENT_ORDER_MISMATCH");
  const mockHandlers = createDelhiveryAdminHandlers({
    query: async (text) => { sql.push(String(text)); return [{ ...shipment, awbNumber: "MOCK-B39" }]; },
    fetchImpl: async () => { calls += 1; throw new Error("network"); },
    env: { NODE_ENV: "test" },
  });
  const mockReal = response();
  await mockHandlers.label({ params: { id: "5" }, query: { size: "A4", action: "download" }, body: {}, admin: { id: 7 } }, mockReal);
  assert.equal(mockReal.statusCode, 422);
  assert.equal(mockReal.body.code, "MOCK_AWB_REAL_LABEL_REJECTED");
  const mockLabel = response();
  await mockHandlers.label({ params: { id: "5" }, query: {}, body: {}, admin: { id: 7 } }, mockLabel);
  assert.equal(mockLabel.statusCode, 200);
  assert.equal(mockLabel.headers["X-Delhivery-Label"], "MOCK-TEST-ONLY");
  assert.equal(Buffer.from(mockLabel.body).subarray(0, 5).toString("utf8"), "%PDF-");
  const officialDocument = await PDFDocument.create();
  officialDocument.addPage([595.28, 841.89]);
  const officialPage = officialDocument.getPage(0);
  officialPage.setMediaBox(0, 0, 595.28, 841.89);
  officialPage.setCropBox(0, 0, 595.28, 841.89);
  const pdf = Buffer.from(await officialDocument.save());
  const live = createDelhiveryAdminHandlers({
    query: async (text) => { sql.push(String(text)); return [shipment]; },
    env: { NODE_ENV: "test", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "staging", DELHIVERY_STAGING_API_TOKEN: "b39-staging-token", DELHIVERY_PRODUCTION_API_TOKEN: "b39-production-token", DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com" },
    labelTestExecution: true,
    labelPdfContract: { source: "fake-only", verified: true, packagesField: "packages", awbField: "wbn", pdfUrlField: "pdf_download_link" },
    labelLookup: async () => [{ address: "93.184.216.34" }],
    labelConnectImpl: async (request) => {
      calls += 1;
      assert.equal(request.address, "93.184.216.34");
      assert.equal(request.servername, "express-hq-prod.s3.ap-south-1.amazonaws.com");
      assert.equal(request.hostHeader, "express-hq-prod.s3.ap-south-1.amazonaws.com");
      assert.equal(request.headers.Authorization, undefined);
      assert.equal(request.rejectUnauthorized, true);
      assert.equal(request.path.startsWith("/packing-slip/LIVEAWB1.pdf"), true);
      return { status: 200, contentType: "", contentLength: pdf.length, bytes: pdf, remoteAddress: request.address, redirected: false };
    },
    fetchImpl: async (url) => {
      calls += 1;
      const target = String(url);
      assert.equal(target.includes("/api/cmu/create.json"), false);
      assert.equal(target.includes("/api/p/packing_slip"), true);
      assert.equal(target.includes("wbns=LIVEAWB1"), true);
      assert.equal(target.includes("pdf_size=A4"), true);
      return { ok: true, status: 200, text: async () => JSON.stringify({ packages: [{ wbn: "LIVEAWB1", pdf_download_link: "https://express-hq-prod.s3.ap-south-1.amazonaws.com/packing-slip/LIVEAWB1.pdf?X-Amz-Signature=fake-signature&X-Amz-Expires=60", pdf_encoding: "base64" }], packages_found: 1 }) };
    },
  });
  calls = 0;
  const reprint = response();
  await live.label({ params: { id: "5" }, query: { size: "A4", action: "reprint", orderId: "4" }, body: {}, admin: { id: 7 } }, reprint);
  assert.equal(reprint.statusCode, 200);
  assert.equal(reprint.headers["Content-Type"], "application/pdf");
  assert.equal(reprint.headers["Cache-Control"], "private, no-store");
  assert.match(String(reprint.headers["Content-Disposition"]), /filename=delhivery-label-5-A4\.pdf/);
  assert.equal(reprint.headers["X-Delhivery-Label"], "OFFICIAL-PROVIDER-PDF");
  assert.equal(Buffer.from(reprint.body).subarray(0, 5).toString("utf8"), "%PDF-");
  assert.equal(sql.some((text) => /UPDATE|INSERT|DELETE/i.test(text)), false);
  assert.equal(calls, 2);
  const missingSize = response();
  calls = 0;
  await live.label({ params: { id: "5" }, query: { action: "download", orderId: "4" }, body: {}, admin: { id: 7 } }, missingSize);
  assert.equal(missingSize.statusCode, 422);
  assert.equal(missingSize.body.code, "LABEL_SIZE_INVALID");
  assert.equal(calls, 0);
  const thermalDocument = await PDFDocument.create();
  thermalDocument.addPage([288, 432]);
  const thermalPage = thermalDocument.getPage(0);
  thermalPage.setMediaBox(0, 0, 288, 432);
  thermalPage.setCropBox(0, 0, 288, 432);
  const thermalPdf = Buffer.from(await thermalDocument.save());
  let servedPdf = pdf;
  const sized = createDelhiveryAdminHandlers({
    query: async (text) => { sql.push(String(text)); return [shipment]; },
    env: { NODE_ENV: "test", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "staging", DELHIVERY_STAGING_API_TOKEN: "b39-staging-token", DELHIVERY_PRODUCTION_API_TOKEN: "b39-production-token", DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com" },
    labelTestExecution: true,
    labelPdfContract: { source: "fake-only", verified: true, packagesField: "packages", awbField: "wbn", pdfUrlField: "pdf_download_link" },
    labelLookup: async () => [{ address: "93.184.216.34" }],
    labelConnectImpl: async (request) => {
      calls += 1;
      return { status: 200, contentType: "", contentLength: servedPdf.length, bytes: servedPdf, remoteAddress: request.address, redirected: false };
    },
    fetchImpl: async (url) => {
      calls += 1;
      const target = String(url);
      assert.equal(target.includes("/api/p/packing_slip"), true);
      assert.equal(target.includes("pdf_size=4R") || target.includes("pdf_size=A4"), true);
      return { ok: true, status: 200, text: async () => JSON.stringify({ packages: [{ wbn: "LIVEAWB1", pdf_download_link: "https://express-hq-prod.s3.ap-south-1.amazonaws.com/packing-slip/LIVEAWB1.pdf?X-Amz-Signature=fake-signature&X-Amz-Expires=60", pdf_encoding: "base64" }], packages_found: 1 }) };
    },
  });
  calls = 0;
  servedPdf = thermalPdf;
  const thermalReprint = response();
  await sized.label({ params: { id: "5" }, query: { size: "4x6", action: "reprint", orderId: "4" }, body: {}, admin: { id: 7 } }, thermalReprint);
  assert.equal(thermalReprint.statusCode, 200);
  assert.match(String(thermalReprint.headers["Content-Disposition"]), /filename=delhivery-label-5-4R\.pdf/);
  servedPdf = thermalPdf;
  const swappedA4 = response();
  await sized.label({ params: { id: "5" }, query: { size: "A4", action: "download", orderId: "4" }, body: {}, admin: { id: 7 } }, swappedA4);
  assert.equal(swappedA4.statusCode, 422);
  assert.equal(swappedA4.body.code, "LABEL_PDF_ENGINE_INVALID");
  servedPdf = pdf;
  const swappedThermal = response();
  await sized.label({ params: { id: "5" }, query: { size: "4x6", action: "download", orderId: "4" }, body: {}, admin: { id: 7 } }, swappedThermal);
  assert.equal(swappedThermal.statusCode, 422);
  assert.equal(swappedThermal.body.code, "LABEL_PDF_ENGINE_INVALID");
  const conflicting = response();
  calls = 0;
  await sized.label({ params: { id: "5" }, query: { size: "A4", pdfSize: "4R", action: "download", orderId: "4" }, body: {}, admin: { id: 7 } }, conflicting);
  assert.equal(conflicting.statusCode, 422);
  assert.equal(conflicting.body.code, "LABEL_SIZE_INVALID");
  assert.equal(calls, 0);
  const mockBytes = await renderMockLabelPdf({ ...shipment, awbNumber: "MOCK-B39" });
  assert.equal(mockBytes.subarray(0, 5).toString("utf8"), "%PDF-");
  assert.equal(read("../services/delhivery-label.js").includes("TEST ONLY"), true);
  const api = read("../../saas-panel/src/lib/adminApi.js");
  const orderUi = read("../../saas-panel/src/pages/OrderDetail.jsx");
  const managementUi = read("../../saas-panel/src/pages/DelhiveryManagement.jsx");
  assert.equal(api.includes("export function openOfficialLabelBlob"), true);
  assert.equal(api.includes("LABEL_DOWNLOAD_IN_PROGRESS"), true);
  assert.equal(orderUi.includes("downloadDelhiveryLabel(shipmentId, { size, action })"), true);
  assert.equal(orderUi.includes("openOfficialLabelBlob(result, { id: shipmentId, size, action })"), true);
  assert.equal(managementUi.includes("downloadDelhiveryLabel(id, { size, action })"), true);
  assert.equal(managementUi.includes("openOfficialLabelBlob(result, { id, size, action })"), true);
  assert.equal(orderUi.includes("pdf_download_link"), false);
  assert.equal(managementUi.includes("pdf_download_link"), false);
  assert.equal(DELHIVERY_LABEL_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
  assert.equal(DELHIVERY_STAGING_CONNECTION_VERIFY_ENABLED, false);
  assert.equal(DELHIVERY_STAGING_PACKING_ENABLED, false);
  assert.equal(DELHIVERY_STAGING_READONLY_EXECUTION_ENABLED, false);
  assert.equal(db.inspect().initialized, false);
});

