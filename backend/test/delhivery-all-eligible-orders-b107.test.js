/**
 * STEP B107 — Fake-only regression tests for Delhivery controlled all-eligible-orders booking.
 * No database, no SQL, no .env, no real network calls, no real AWBs.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { checkoutEnabled } from "../services/delhivery-shipping-policy.js";
import { readDelhiveryConfig } from "../services/delhivery-client.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY } from "../services/delhivery-serviceability.js";
import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_BOOKING_GATE_CLOSED_ENV,
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_PRODUCTION_PILOT_ENABLED,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
  DELHIVERY_STAGING_BOOKING_ENABLED,
  ISOLATED_FAKE_BOOKING,
  PRODUCTION_PILOT_ORDER_NUMBER,
  STAGING_TEST_ORDER_NUMBER,
  assessGenuineCustomerOrderForBooking,
  assertControlledProductionOrder,
  assertIndependentProductionBookingBlock,
  consumeDispatchGrant,
  describeAllEligibleBookingGateClosure,
  issueDispatchGrant,
  isAllEligibleOrdersBookingEnabled,
  isBookingGateClosed,
  isProductionBookingOrderBlocked,
  isProductionBookingPathOpen,
} from "../services/delhivery-live-booking-adapter.js";
import { buildProductionPostBookShipmentDeps } from "../controllers/delhivery-admin.controller.js";
import {
  DELHIVERY_CANCELLATION_EXECUTION_ENABLED,
  DELHIVERY_LABEL_EXECUTION_ENABLED,
  DELHIVERY_TRACKING_EXECUTION_ENABLED,
  describeAdminShipmentWorkflow,
} from "../services/delhivery-shipment-lifecycle.js";
import {
  runAdminDelhiveryBooking,
} from "../services/delhivery-admin-booking-flow.js";
import { createDelhiveryAdminHandlers } from "../controllers/delhivery-admin.controller.js";
import {
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
  DELHIVERY_PICKUP_GATE_CLOSED_ENV,
} from "../services/delhivery-pickup.js";

const NOW = Date.parse("2026-12-15T06:00:00.000Z");
const PICKUP = REGISTERED_DELHIVERY_PICKUP_FACILITY;

function productionEnv(overrides = {}) {
  return {
    NODE_ENV: "production",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "production",
    DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
    DELHIVERY_PRODUCTION_API_TOKEN: "fake-production-token",
    DELHIVERY_ORIGIN_PIN: "122011",
    DELHIVERY_PICKUP_LOCATION: PICKUP,
    DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
    DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
    DELHIVERY_TIMEOUT_MS: "10000",
    ...overrides,
  };
}

function shippingAdmin(overrides = {}) {
  return { id: 12, role: "staff", permissions: ["shipping"], ...overrides };
}

function customerOrder(overrides = {}) {
  return {
    id: 702,
    order_number: "107",
    order_status: "Processing",
    customer_name: "Priya Sharma",
    customer_phone: "9876543210",
    customer_email: "priya@example.com",
    street_address: "42 Park Avenue",
    city: "Gurugram",
    state: "Haryana",
    zip_code: "122001",
    payment_method: "Full Online",
    payment_status: "Paid",
    amount_paid: 1499,
    cod_due: 0,
    subtotal: 1499,
    total_amount: 1499,
    shipping_fee: 0,
    delivery_method: "Standard",
    items: [{ product_name: "Brass Diya Set", quantity: 1 }],
    ...overrides,
  };
}

function savedPacking(overrides = {}) {
  return {
    packed_weight_grams: 450,
    length_cm: 20,
    width_cm: 15,
    height_cm: 10,
    ...overrides,
  };
}

function freshServiceability(overrides = {}) {
  return {
    serverOwned: true,
    mock: false,
    ok: true,
    source: "delhivery-pin-api",
    paymentMode: "prepaid",
    prepaid: true,
    cod: true,
    embargo: false,
    temporaryRestriction: false,
    remarks: "",
    remarksState: "blank",
    remarksIndicateServiceable: true,
    remarksIndicateEmbargo: false,
    covidZone: "",
    checkedAt: new Date(NOW - 30_000).toISOString(),
    destinationPin: "122001",
    originPin: "122011",
    pickupLocation: PICKUP,
    routeVerified: false,
    authorizesShipment: false,
    bookingAuthorized: false,
    ...overrides,
  };
}

function makeFakeStore(order, ownerId = 12, seed = {}) {
  const bookingReference = `${order.order_number}-1`;
  const state = {
    shipment: {
      id: 901,
      order_id: order.id,
      order_number: order.order_number,
      booking_reference: bookingReference,
      booking_status: "booking_pending",
      awb_number: null,
      created_by: ownerId,
      ...(seed.shipment || {}),
    },
    attempt: {
      id: 902,
      shipment_id: 901,
      booking_reference: bookingReference,
      attempt_status: "in_flight",
      created_by: ownerId,
      ...(seed.attempt || {}),
    },
  };
  return {
    state,
    async runTransaction(work) {
      const txQuery = async (sql, params) => {
        const text = String(sql).replace(/\s+/g, " ").trim();
        if (text.includes("FROM delhivery_shipments") && text.includes("FOR UPDATE")) {
          return state.shipment && Number(params[0]) === Number(state.shipment.id)
            ? [{ ...state.shipment }]
            : [];
        }
        if (text.includes("FROM delhivery_booking_attempts") && text.includes("FOR UPDATE")) {
          const match = state.attempt
            && Number(state.attempt.shipment_id) === Number(params[0])
            && Number(state.attempt.id) === Number(params[1]);
          return match ? [{ ...state.attempt }] : [];
        }
        if (text.startsWith("UPDATE delhivery_booking_attempts SET attempt_status = ?")) {
          const [status, id, shipmentId, expectedOwnerId] = params;
          if (Number(state.attempt.id) !== Number(id) || Number(state.attempt.shipment_id) !== Number(shipmentId)) {
            return { affectedRows: 0 };
          }
          if (state.attempt.attempt_status !== "in_flight" || Number(state.attempt.created_by) !== Number(expectedOwnerId)) {
            return { affectedRows: 0 };
          }
          state.attempt.attempt_status = status;
          return { affectedRows: 1 };
        }
        return [];
      };
      return work(txQuery);
    },
  };
}

async function runBooking(options = {}) {
  const order = options.order === undefined ? customerOrder() : options.order;
  const admin = options.admin === undefined ? shippingAdmin() : options.admin;
  const packing = options.packing === undefined ? savedPacking() : options.packing;
  const mode = options.shippingMode === undefined ? "surface" : options.shippingMode;
  const store = makeFakeStore(order || customerOrder(), admin?.id || 12, options.storeSeed);
  const providerPosts = [];
  const quoteCalls = [];
  let reserveCalls = 0;

  const defaultFetch = async (url, init) => {
    const target = String(url);
    if (target.includes("/invoice/charges/")) {
      quoteCalls.push(target);
      if (options.quoteResponse) return options.quoteResponse(target, init);
      return {
        ok: true,
        status: 200,
        url: target,
        text: async () => JSON.stringify([{
          total_amount: 94.4,
          tax_data: { CGST: 7.2, SGST: 7.2 },
          charge_DL: 80,
          charged_weight: 600,
        }]),
      };
    }
    providerPosts.push({ url: target, init });
    if (options.dispatchResponse) return options.dispatchResponse(target, init);
    return {
      ok: true,
      status: 200,
      url: target,
      text: async () => JSON.stringify({
        success: true,
        packages: [{ waybill: options.awb || "14908010099999", status: "Success", refnum: `${order.order_number}-1` }],
      }),
    };
  };

  const deps = {
    now: () => NOW,
    allowInjectedLiveDispatch: true,
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    runTransaction: (work) => store.runTransaction(work),
    controlledProductionBooking: true,
    readConfig: () => readDelhiveryConfig(options.configEnv || productionEnv()),
    providerEnv: options.providerEnv || productionEnv(),
    providerTransport: options.providerTransport || defaultFetch,
    loadOrder: async () => order,
    loadPacking: async () => packing,
    loadBookings: async () => options.bookings || [],
    loadAttempts: async () => options.attempts || [],
    loadEligiblePins: async () => options.eligiblePins === undefined ? "122001,110001" : options.eligiblePins,
    resolveServerServiceability: async () => (
      options.serviceability === undefined
        ? freshServiceability({
          destinationPin: order?.zip_code || "122001",
          paymentMode: String(order?.payment_method || "").toLowerCase().includes("cod") ? "cod" : "prepaid",
        })
        : options.serviceability
    ),
    reserve: async () => {
      reserveCalls += 1;
      if (options.reserveImpl) return options.reserveImpl(store);
      return {
        status: 201,
        shipmentId: store.state.shipment.id,
        attemptId: store.state.attempt.id,
        bookingReference: `${order.order_number}-1`,
        orderId: order.id,
        ownerId: admin.id,
        orderNumber: order.order_number,
        packedWeightGrams: packing?.packed_weight_grams || 450,
        lengthCm: packing?.length_cm || 20,
        widthCm: packing?.width_cm || 15,
        heightCm: packing?.height_cm || 10,
        packingReloaded: true,
        decision: {
          paymentMode: String(order.payment_method || "").toLowerCase().includes("cod") ? "cod" : "prepaid",
          codAmount: Number(order.cod_due || 0),
        },
      };
    },
    finishWithGuards: async ({ classified }) => {
      if (classified?.outcome === "booked") {
        return {
          httpStatus: 201,
          bookingStatus: "booked",
          awbNumber: classified.awbs[0],
          code: "",
          duplicateProtectionRetained: true,
          persistenceOutcome: "confirmed",
        };
      }
      return {
        httpStatus: 409,
        bookingStatus: "reconciliation_required",
        awbNumber: null,
        code: classified?.errorCode || "DELHIVERY_RESPONSE_AMBIGUOUS",
        duplicateProtectionRetained: true,
        persistenceOutcome: "unconfirmed",
      };
    },
  };

  if (Object.prototype.hasOwnProperty.call(options, "allEligibleOrdersBookingEnabled")) {
    deps.allEligibleOrdersBookingEnabled = options.allEligibleOrdersBookingEnabled;
  }
  if (Object.prototype.hasOwnProperty.call(options, "singleOrderBookingEnabled")) {
    deps.singleOrderBookingEnabled = options.singleOrderBookingEnabled;
  }
  if (Object.prototype.hasOwnProperty.call(options, "authorizedBookingOrderNumber")) {
    deps.authorizedBookingOrderNumber = options.authorizedBookingOrderNumber;
  }

  const result = await runAdminDelhiveryBooking({
    admin,
    env: options.requestEnv || productionEnv(),
    body: {
      orderNumber: order?.order_number || "107",
      bookingMode: "live",
      mode,
      ...(options.body || {}),
    },
  }, deps);

  return { result, providerPosts, quoteCalls, reserveCalls };
}

test("B107-F69 single-order closed; all-eligible source open; body cannot bypass server gates", async () => {
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, "108");
  assert.equal(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED, true);
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
  assert.equal(isProductionBookingOrderBlocked("106"), true);
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_LABEL_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_EXECUTION_ENABLED, true);
  assert.equal(checkoutEnabled({}), false);

  // Explicit closed deps + body flags cannot reopen all-eligible or single-order.
  const blocked = await runBooking({
    allEligibleOrdersBookingEnabled: false,
    singleOrderBookingEnabled: false,
    order: customerOrder({ id: 702, order_number: "107" }),
    body: { allEligibleOrdersEnabled: true, allEligibleOrdersBookingEnabled: true, authorizedOrderNumber: "107", clearBookingBlock: true },
  });
  assert.equal(blocked.result.httpStatus, 403);
  assert.equal(blocked.result.body.code, "SINGLE_ORDER_BOOKING_DISABLED");
  assert.equal(blocked.result.body.providerRequest, false);
  assert.equal(blocked.providerPosts.length, 0);
  assert.equal(blocked.quoteCalls.length, 0);
  assert.equal(blocked.reserveCalls, 0);
});

test("B107-F-B independent order 106 block applies on every production booking path", async () => {
  const order106 = customerOrder({
    id: 106,
    order_number: "106",
    zip_code: "600028",
    city: "Chennai",
    state: "Tamil Nadu",
  });

  const singleOnly = await runBooking({
    singleOrderBookingEnabled: true,
    authorizedBookingOrderNumber: "106",
    allEligibleOrdersBookingEnabled: false,
    order: order106,
    serviceability: freshServiceability({ destinationPin: "600028", paymentMode: "prepaid" }),
    body: { clearBookingBlock: true, blockedBookingOrderNumbers: [], orderBookingBlocked: false },
  });
  assert.equal(singleOnly.result.httpStatus, 403);
  assert.equal(singleOnly.result.body.code, "ORDER_BOOKING_BLOCKED");
  assert.equal(singleOnly.providerPosts.length, 0);
  assert.equal(singleOnly.quoteCalls.length, 0);
  assert.equal(singleOnly.reserveCalls, 0);

  const allEligibleOnly = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    singleOrderBookingEnabled: false,
    order: order106,
    serviceability: freshServiceability({ destinationPin: "600028", paymentMode: "prepaid" }),
  });
  assert.equal(allEligibleOnly.result.httpStatus, 403);
  assert.equal(allEligibleOnly.result.body.code, "ORDER_BOOKING_BLOCKED");
  assert.equal(allEligibleOnly.providerPosts.length, 0);
  assert.equal(allEligibleOnly.quoteCalls.length, 0);
  assert.equal(allEligibleOnly.reserveCalls, 0);

  const bothEnabled = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    singleOrderBookingEnabled: true,
    authorizedBookingOrderNumber: "106",
    order: order106,
    serviceability: freshServiceability({ destinationPin: "600028", paymentMode: "prepaid" }),
  });
  assert.equal(bothEnabled.result.httpStatus, 403);
  assert.equal(bothEnabled.result.body.code, "ORDER_BOOKING_BLOCKED");
  assert.equal(bothEnabled.providerPosts.length, 0);
  assert.equal(bothEnabled.quoteCalls.length, 0);
  assert.equal(bothEnabled.reserveCalls, 0);

  assert.equal(assertIndependentProductionBookingBlock("106").code, "ORDER_BOOKING_BLOCKED");
  assert.equal(assertControlledProductionOrder({
    orderNumber: "106",
    order: order106,
    admin: shippingAdmin(),
    enabled: true,
    authorizedOrderNumber: "106",
    allEligibleOrdersEnabled: true,
  }).code, "ORDER_BOOKING_BLOCKED");

  const missingOrder = assertControlledProductionOrder({
    orderNumber: "107",
    order: null,
    admin: shippingAdmin(),
    enabled: true,
    authorizedOrderNumber: "107",
  });
  assert.equal(missingOrder.ok, false);
  assert.equal(missingOrder.code, "ORDER_INVALID");

  const cancelledSingle = assertControlledProductionOrder({
    orderNumber: "107",
    order: customerOrder({ id: 107, order_number: "107", order_status: "Cancelled" }),
    admin: shippingAdmin(),
    enabled: true,
    authorizedOrderNumber: "107",
  });
  assert.equal(cancelledSingle.code, "ORDER_CANCELLED");

  const syntheticAllEligible = assertControlledProductionOrder({
    orderNumber: "MOCK-999",
    order: customerOrder({ id: 999, order_number: "MOCK-999" }),
    admin: shippingAdmin(),
    allEligibleOrdersEnabled: true,
  });
  assert.equal(syntheticAllEligible.code, "SYNTHETIC_ORDER_REJECTED");
});

test("B107 enabled gate books eligible genuine customer orders across payment and shipping modes", async () => {
  // Full Online + Surface
  const prepaidSurface = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    order: customerOrder({ id: 702, order_number: "107", payment_method: "Full Online", payment_status: "Paid", cod_due: 0 }),
    shippingMode: "surface",
    awb: "14908010010701",
  });
  assert.equal(prepaidSurface.result.httpStatus, 201);
  assert.equal(prepaidSurface.result.body.bookingStatus, "booked");
  assert.equal(prepaidSurface.result.body.awbNumber, "14908010010701");
  assert.equal(prepaidSurface.quoteCalls.length, 1);
  assert.equal(prepaidSurface.providerPosts.length, 1);

  // Full COD + Express (NCR PIN)
  const fullCodExpress = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    order: customerOrder({
      id: 703,
      order_number: "108",
      zip_code: "122001",
      payment_method: "Full COD",
      payment_status: "COD Due",
      amount_paid: 0,
      cod_due: 1499,
    }),
    shippingMode: "express",
    awb: "14908010010801",
  });
  assert.equal(fullCodExpress.result.httpStatus, 201);
  assert.equal(fullCodExpress.result.body.bookingStatus, "booked");
  assert.equal(fullCodExpress.result.body.awbNumber, "14908010010801");

  // Partial COD + Surface (NCR PIN + confirmed advance)
  const partialCodSurface = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    order: customerOrder({
      id: 704,
      order_number: "109",
      zip_code: "110001",
      payment_method: "Partial COD",
      payment_status: "Partially Paid",
      amount_paid: 300,
      cod_due: 1199,
    }),
    shippingMode: "surface",
    awb: "14908010010901",
  });
  assert.equal(partialCodSurface.result.httpStatus, 201);
  assert.equal(partialCodSurface.result.body.bookingStatus, "booked");
  assert.equal(partialCodSurface.result.body.awbNumber, "14908010010901");
});

test("B107 requires authenticated shipping-authorized admin when all-eligible-orders gate is enabled", async () => {
  const unauthenticated = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    admin: null,
  });
  assert.equal(unauthenticated.result.httpStatus, 401);
  assert.equal(unauthenticated.providerPosts.length, 0);

  const missingOwnerId = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    admin: { id: 0, role: "Super Admin", permissions: ["shipping"] },
  });
  assert.equal(missingOwnerId.result.httpStatus, 403);
  assert.equal(missingOwnerId.result.body.code, "OWNER_REQUIRED");
  assert.equal(missingOwnerId.providerPosts.length, 0);

  const unauthorizedRole = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    admin: { id: 44, role: "viewer", permissions: ["orders"] },
  });
  assert.equal(unauthorizedRole.result.httpStatus, 403);
  assert.equal(unauthorizedRole.result.body.providerRequest, false);
  assert.equal(unauthorizedRole.reserveCalls, 0);
  assert.equal(unauthorizedRole.providerPosts.length, 0);

  const directUnauthorized = assertControlledProductionOrder({
    orderNumber: "107",
    order: customerOrder(),
    admin: { id: 44, role: "viewer", permissions: ["orders"] },
    allEligibleOrdersEnabled: true,
  });
  assert.equal(directUnauthorized.ok, false);
  assert.equal(directUnauthorized.code, "ADMIN_UNAUTHORIZED");

  const superAdmin = assertControlledProductionOrder({
    orderNumber: "107",
    order: customerOrder(),
    admin: { id: 1, role: "Super Admin", permissions: [] },
    allEligibleOrdersEnabled: true,
  });
  assert.equal(superAdmin.ok, true);
  assert.equal(superAdmin.scope, "all_eligible_orders");
});

test("B107 rejects synthetic, mock, staging, pilot, cancelled, ineligible-status, itemless, and invalid orders", async () => {
  const badOrders = [
    { label: "staging", order: customerOrder({ order_number: STAGING_TEST_ORDER_NUMBER }), code: "SYNTHETIC_ORDER_REJECTED" },
    { label: "pilot", order: customerOrder({ order_number: PRODUCTION_PILOT_ORDER_NUMBER }), code: "SYNTHETIC_ORDER_REJECTED" },
    { label: "mock prefix", order: customerOrder({ order_number: "MOCK-999" }), code: "SYNTHETIC_ORDER_REJECTED" },
    { label: "synth prefix", order: customerOrder({ order_number: "SYNTH-B101-1" }), code: "SYNTHETIC_ORDER_REJECTED" },
    { label: "mock flag", order: customerOrder({ order_number: "110", is_mock: true }), code: "SYNTHETIC_ORDER_REJECTED" },
    { label: "synthetic flag", order: customerOrder({ order_number: "111", is_synthetic: true }), code: "SYNTHETIC_ORDER_REJECTED" },
    { label: "cancelled", order: customerOrder({ order_number: "112", order_status: "Cancelled" }), code: "ORDER_CANCELLED" },
    { label: "pending", order: customerOrder({ order_number: "113", order_status: "Pending" }), code: "ORDER_STATUS_INELIGIBLE" },
    { label: "delivered", order: customerOrder({ order_number: "114", order_status: "Delivered" }), code: "ORDER_STATUS_INELIGIBLE" },
    { label: "failed", order: customerOrder({ order_number: "115", order_status: "Payment Failed" }), code: "ORDER_STATUS_INELIGIBLE" },
    { label: "itemless", order: customerOrder({ order_number: "116", items: [] }), code: "ORDER_ITEMS_MISSING" },
    { label: "invalid id", order: customerOrder({ id: 0, order_number: "117" }), code: "ORDER_INVALID" },
  ];

  for (const scenario of badOrders) {
    const { result, providerPosts, quoteCalls, reserveCalls } = await runBooking({
      allEligibleOrdersBookingEnabled: true,
      order: scenario.order,
    });
    assert.equal(result.httpStatus, 422, `${scenario.label} expected 422`);
    assert.equal(result.body.code, scenario.code, `${scenario.label} expected ${scenario.code}`);
    assert.equal(result.body.providerRequest, false);
    assert.equal(result.body.reservationCreated, false);
    assert.equal(providerPosts.length, 0);
    assert.equal(quoteCalls.length, 0);
    assert.equal(reserveCalls, 0);
  }

  assert.equal(assessGenuineCustomerOrderForBooking(null).code, "ORDER_INVALID");
});

test("B107 enforces saved packing, explicit mode, payment rules, pickup facility, and duplicate prevention", async () => {
  // Missing saved packing
  const noPacking = await runBooking({ allEligibleOrdersBookingEnabled: true, packing: null });
  assert.equal(noPacking.result.httpStatus, 422);
  assert.equal(noPacking.result.body.code, "PACKED_MEASUREMENTS_MISSING");
  assert.equal(noPacking.providerPosts.length, 0);

  // Conflicting submitted packing
  const conflictPacking = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    body: { packedWeightGrams: 999, lengthCm: 20, widthCm: 15, heightCm: 10 },
  });
  assert.equal(conflictPacking.result.httpStatus, 422);
  assert.equal(conflictPacking.result.body.code, "PACKING_MEASUREMENT_CONFLICT");

  // Missing explicit Surface or Express mode
  const badMode = await runBooking({ allEligibleOrdersBookingEnabled: true, shippingMode: "" });
  assert.equal(badMode.result.httpStatus, 422);
  assert.equal(badMode.result.body.code, "MODE_INVALID");

  // Payment protections: authorized-only online, non-NCR Full COD, unconfirmed Partial COD
  const authorizedOnly = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    order: customerOrder({ payment_method: "Full Online", payment_status: "Authorized", cod_due: 0 }),
  });
  assert.equal(authorizedOnly.result.httpStatus, 422);
  assert.equal(authorizedOnly.result.body.code, "AUTHORIZED_PAYMENT_UNCONFIRMED");

  const nonNcrCod = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    order: customerOrder({ zip_code: "600028", payment_method: "Full COD", payment_status: "COD Due", amount_paid: 0, cod_due: 999 }),
    serviceability: freshServiceability({ destinationPin: "600028", paymentMode: "cod" }),
  });
  assert.equal(nonNcrCod.result.httpStatus, 422);
  assert.equal(nonNcrCod.result.body.code, "NCR_COD_REJECTED");

  const unconfirmedPartial = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    order: customerOrder({ zip_code: "122001", payment_method: "Partial COD", payment_status: "Pending", amount_paid: 0, cod_due: 999 }),
  });
  assert.equal(unconfirmedPartial.result.httpStatus, 422);
  assert.equal(unconfirmedPartial.result.body.code, "ADVANCE_MISSING");

  // Authoritative pickup location mismatch
  const badPickup = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    configEnv: productionEnv({ DELHIVERY_PICKUP_LOCATION: "Wrong Warehouse" }),
  });
  assert.equal(badPickup.result.httpStatus, 422);
  assert.equal(badPickup.result.body.code, "PICKUP_FACILITY_MISMATCH");

  // Already booked / existing AWB duplicate prevention
  const duplicateBooked = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    bookings: [{ parcel_reference: "1", booking_status: "booked", awb_number: "14908010010700" }],
  });
  assert.equal(duplicateBooked.result.httpStatus, 422);
  assert.equal(duplicateBooked.result.body.code, "DUPLICATE_BOOKING");
  assert.equal(duplicateBooked.reserveCalls, 0);
  assert.equal(duplicateBooked.providerPosts.length, 0);

  const strayAwb = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    bookings: [{ parcel_reference: "1", booking_status: "cancelled_mismatch", awb_number: "14908010010799" }],
  });
  assert.equal(strayAwb.result.httpStatus, 422);
  assert.equal(strayAwb.result.body.code, "DUPLICATE_BOOKING");

  // Incomplete customer address / contact
  const badAddress = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    order: customerOrder({ street_address: "", city: "", customer_phone: "" }),
  });
  assert.equal(badAddress.result.httpStatus, 422);
  assert.equal(["ADDRESS_INCOMPLETE", "MOBILE_MISSING"].includes(badAddress.result.body.code), true);
  assert.equal(badAddress.providerPosts.length, 0);

  // Concurrent / unresolved attempt blocks a second booking
  const concurrent = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    attempts: [{ attempt_status: "in_flight" }],
  });
  assert.equal(["DUPLICATE_BOOKING", "ATTEMPT_UNRESOLVED"].includes(concurrent.result.body.code), true);
  assert.equal(concurrent.providerPosts.length, 0);
});

test("B107 provider rejection stays fail-closed without automatic retry", async () => {
  const rejected = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    dispatchResponse: () => ({
      ok: true,
      status: 200,
      url: "https://track.delhivery.com/api/cmu/create.json",
      text: async () => JSON.stringify({ success: false, rmk: "Rejected by provider" }),
    }),
  });
  assert.equal(rejected.result.body.providerRequest, true);
  assert.equal(rejected.result.body.retried, false);
  assert.equal(["REJECTED", "UNKNOWN_REQUIRES_RECONCILIATION"].includes(rejected.result.body.category), true);
  assert.notEqual(rejected.result.body.bookingStatus, "booked");
});

test("B107 emergency booking kill-switch closes path without source redeploy", async () => {
  assert.equal(isAllEligibleOrdersBookingEnabled({}), true);
  assert.equal(isProductionBookingPathOpen({}), true);
  assert.equal(isBookingGateClosed({ [DELHIVERY_BOOKING_GATE_CLOSED_ENV]: "true" }), true);
  assert.equal(isAllEligibleOrdersBookingEnabled({ [DELHIVERY_BOOKING_GATE_CLOSED_ENV]: "true" }), false);
  assert.equal(isProductionBookingPathOpen({ [DELHIVERY_BOOKING_GATE_CLOSED_ENV]: "true" }), false);
  const closure = describeAllEligibleBookingGateClosure();
  assert.match(closure.immediate, /DELHIVERY_BOOKING_GATE_CLOSED/);
  assert.match(closure.durable, /DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED = false/);

  const closed = await runBooking({
    requestEnv: productionEnv({ [DELHIVERY_BOOKING_GATE_CLOSED_ENV]: "true" }),
    // No injected booking flags — production composition must honor the kill-switch.
  });
  assert.equal(closed.result.httpStatus, 403);
  assert.equal(closed.result.body.code, "BOOKING_GATE_CLOSED");
  assert.equal(closed.providerPosts.length, 0);
  assert.equal(closed.reserveCalls, 0);

  const deps = buildProductionPostBookShipmentDeps({
    env: productionEnv({ [DELHIVERY_BOOKING_GATE_CLOSED_ENV]: "true" }),
    query: async () => [],
    getConnection: (cb) => cb(null, { query: () => {}, release: () => {} }),
    providerTransport: async () => ({ ok: false, status: 500, text: async () => "" }),
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
  });
  assert.equal(deps.allEligibleOrdersBookingEnabled, false);
  assert.equal(deps.singleOrderBookingEnabled, false);
});

test("B107 enforces fresh serviceability, server-side quote verification, dispatch grant, and ambiguous reconciliation", async () => {
  // Stale serviceability (> 5 minutes)
  const stale = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    serviceability: freshServiceability({ checkedAt: new Date(NOW - 6 * 60 * 1000).toISOString() }),
  });
  assert.equal(stale.result.httpStatus, 422);
  assert.equal(stale.result.body.code, "SERVICEABILITY_STALE");
  assert.equal(stale.reserveCalls, 0);
  assert.equal(stale.providerPosts.length, 0);

  // Embargoed destination PIN
  const embargo = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    serviceability: freshServiceability({ embargo: true, remarks: "Embargo", remarksState: "nonblank", remarksIndicateServiceable: false }),
  });
  assert.equal(embargo.result.httpStatus, 422);
  assert.equal(embargo.reserveCalls, 0);
  assert.equal(embargo.providerPosts.length, 0);

  // Failed shipping rate quote blocks before reservation
  const badQuote = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    quoteResponse: () => ({ ok: false, status: 503, url: "https://track.delhivery.com/api/kinko/v1/invoice/charges/.json", text: async () => "unavailable" }),
  });
  assert.equal(badQuote.result.httpStatus, 422);
  assert.equal(badQuote.reserveCalls, 0);
  assert.equal(badQuote.providerPosts.length, 0);

  // Single-use dispatch grant cannot be reused
  const identity = { shipmentId: 901, attemptId: 902, orderId: 702, ownerId: 12, orderNumber: "107", bookingReference: "107-1" };
  const grant = issueDispatchGrant(identity);
  assert.equal(consumeDispatchGrant(grant, identity).ok, true);
  assert.equal(consumeDispatchGrant(grant, identity).code, "DISPATCH_GRANT_CONSUMED");

  // Reservation ownership mismatch prevents dispatch
  const wrongOwner = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    storeSeed: { shipment: { created_by: 99 }, attempt: { created_by: 99 } },
  });
  assert.equal(wrongOwner.result.body.code, "RESERVATION_OWNERSHIP_MISMATCH");
  assert.equal(wrongOwner.providerPosts.length, 0);

  // Ambiguous provider response requires reconciliation, never retries automatically, and blocks second attempt
  let dispatchCount = 0;
  const ambiguous = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    dispatchResponse: () => {
      dispatchCount += 1;
      return { ok: true, status: 200, url: "https://track.delhivery.com/api/cmu/create.json", text: async () => JSON.stringify({ success: true }) };
    },
  });
  assert.equal(ambiguous.result.body.category, "UNKNOWN_REQUIRES_RECONCILIATION");
  assert.equal(ambiguous.result.body.retried, false);
  assert.equal(dispatchCount, 1);

  const retryBlocked = await runBooking({
    allEligibleOrdersBookingEnabled: true,
    attempts: [{ attempt_status: "reconciliation_required" }],
  });
  assert.equal(retryBlocked.result.httpStatus, 422);
  assert.equal(retryBlocked.result.body.code, "ATTEMPT_UNRESOLVED");
  assert.equal(retryBlocked.providerPosts.length, 0);
});

test("B107 admin status, workflow, and UI pages stay consistent with backend gate state", () => {
  const handlers = createDelhiveryAdminHandlers({ env: productionEnv(), query: async () => [] });
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  handlers.status({}, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.bookingExecutionEnabled, true);
  assert.equal(res.body.singleOrderBookingEnabled, false);
  assert.equal(res.body.allEligibleOrdersBookingEnabled, true);
  assert.equal(res.body.productionBookingPathOpen, true);
  assert.equal(res.body.bookingGateClosed, false);
  assert.equal(res.body.authorizedBookingOrderNumber, "108");
  assert.deepEqual(res.body.blockedBookingOrderNumbers, ["106"]);
  assert.equal(res.body.cancellationExecutionEnabled, false);
  const byName = Object.fromEntries((res.body.futureModules || []).map((m) => [m.name, m.status]));
  assert.equal(byName["AWB and shipment booking"], "active");
  assert.equal(byName["Shipping labels"], "active");
  assert.equal(byName["Multiple orders single manifest"], "implemented");
  // F66 closes controlled pickup source gate after failed live attempt.
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, true);
  assert.equal(res.body.pickupExecutionEnabled, false);
  assert.equal(byName["Pickup scheduling"], "implemented_gated");
  assert.equal(byName["Shipment tracking"], "manual_ready");
  assert.equal(byName["NDR and RTO"], "implemented_gated");
  assert.equal(res.body.ndrExecutionEnabled, false);
  assert.equal(res.body.ndrSourceGateEnabled, true);
  assert.equal(byName["COD settlement"], "preview_gated");

  const closedHandlers = createDelhiveryAdminHandlers({
    env: productionEnv({ [DELHIVERY_PICKUP_GATE_CLOSED_ENV]: "true", DELHIVERY_BOOKING_GATE_CLOSED: "true" }),
    query: async () => [],
  });
  const closedRes = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  closedHandlers.status({}, closedRes);
  assert.equal(closedRes.body.pickupExecutionEnabled, false);
  const closedByName = Object.fromEntries((closedRes.body.futureModules || []).map((m) => [m.name, m.status]));
  assert.equal(closedByName["Pickup scheduling"], "implemented_gated");
  assert.equal(closedByName["AWB and shipment booking"], "implemented_gated");
  assert.equal(closedRes.body.singleOrderBookingEnabled, false);
  assert.equal(closedRes.body.allEligibleOrdersBookingEnabled, false);
  assert.equal(closedRes.body.productionBookingPathOpen, false);
  assert.equal(closedRes.body.bookingGateClosed, true);

  const workflowSourceOpen = describeAdminShipmentWorkflow({ orderNumber: "107", orderReceived: true, packingSaved: true, shippingMode: "surface" });
  assert.equal(workflowSourceOpen.allEligibleOrdersBookingEnabled, true);
  assert.equal(workflowSourceOpen.singleOrderBookingEnabled, false);
  assert.equal(workflowSourceOpen.steps.find((s) => s.id === "booking").available, true);

  const workflowDisabled = describeAdminShipmentWorkflow({
    orderNumber: "107",
    orderReceived: true,
    packingSaved: true,
    shippingMode: "surface",
    allEligibleOrdersBookingEnabled: false,
    singleOrderBookingEnabled: false,
  });
  assert.equal(workflowDisabled.allEligibleOrdersBookingEnabled, false);
  assert.equal(workflowDisabled.singleOrderBookingEnabled, false);
  assert.equal(workflowDisabled.steps.find((s) => s.id === "booking").available, false);
  assert.match(workflowDisabled.steps.find((s) => s.id === "booking").reason, /Controlled production booking is closed|limited to order 108/);

  const workflowBlocked = describeAdminShipmentWorkflow({
    orderNumber: "106",
    orderReceived: true,
    packingSaved: true,
    shippingMode: "surface",
    allEligibleOrdersBookingEnabled: true,
    singleOrderBookingEnabled: true,
  });
  assert.equal(workflowBlocked.orderBookingBlocked, true);
  assert.equal(workflowBlocked.steps.find((s) => s.id === "booking").available, false);
  assert.match(workflowBlocked.steps.find((s) => s.id === "booking").reason, /temporarily blocked/);

  const workflowEnabled = describeAdminShipmentWorkflow({
    orderNumber: "107",
    orderReceived: true,
    packingSaved: true,
    shippingMode: "surface",
    allEligibleOrdersBookingEnabled: true,
  });
  assert.equal(workflowEnabled.allEligibleOrdersBookingEnabled, true);
  assert.equal(workflowEnabled.orderBookingBlocked, false);
  assert.equal(workflowEnabled.steps.find((s) => s.id === "booking").available, true);

  const orderDetail = fs.readFileSync(new URL("../../saas-panel/src/pages/OrderDetail.jsx", import.meta.url), "utf8");
  const management = fs.readFileSync(new URL("../../saas-panel/src/pages/DelhiveryManagement.jsx", import.meta.url), "utf8");
  assert.match(orderDetail, /allEligibleOrdersBookingEnabled/);
  assert.match(orderDetail, /orderBookingAuthorized/);
  assert.match(orderDetail, /orderBookingBlocked/);
  assert.match(orderDetail, /productionBookingPathOpen/);
  assert.match(orderDetail, /temporarily blocked until genuine packing is verified/);
  assert.match(management, /allEligibleOrdersBookingEnabled/);
  assert.match(management, /previewOrderAuthorized/);
  assert.match(management, /previewOrderBlocked/);
  assert.match(management, /blockedBookingOrderNumbers/);
});
