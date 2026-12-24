/**
 * Fake-only controlled production booking tests.
 * No database, .env, network, payment, label, tracking, or checkout activation.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { checkoutEnabled } from "../services/delhivery-shipping-policy.js";
import { prepareProductionCheckoutStartup } from "../services/checkout-production-startup.js";
import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_PRODUCTION_PILOT_ENABLED,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
  DELHIVERY_STAGING_BOOKING_ENABLED,
  attemptDelhiveryBooking,
  assertControlledProductionOrder,
  assertIndependentProductionBookingBlock,
  assertProviderRouteAuthorization,
  consumeDispatchGrant,
  dispatchPreparedLiveBooking,
  ISOLATED_FAKE_BOOKING,
} from "../services/delhivery-live-booking-adapter.js";
import {
  DELHIVERY_CANCELLATION_EXECUTION_ENABLED,
  DELHIVERY_LABEL_EXECUTION_ENABLED,
  DELHIVERY_TRACKING_EXECUTION_ENABLED,
  describeAdminShipmentWorkflow,
} from "../services/delhivery-shipment-lifecycle.js";
import {
  assertProductionOnlyDelhiveryConfig,
  createServerOwnedProductionFetch,
  claimReservationDispatch,
  finalizeShipmentBookingWithGuards,
  mapDelhiveryServiceabilityRowToEvidence,
  runAdminDelhiveryBooking,
} from "../services/delhivery-admin-booking-flow.js";
import { assertSavedManualPacking, evaluatePackingMutation } from "../services/order-packing.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY } from "../services/delhivery-serviceability.js";
import { readDelhiveryConfig } from "../services/delhivery-client.js";
import { shipmentEligibility } from "../services/shipment-eligibility.js";
import { eligiblePinSet } from "../services/ncr-pins.js";

const NOW = Date.parse("2026-12-14T06:00:00.000Z");
const ORDER_NUMBER = "GC-B70-001";
const PICKUP = REGISTERED_DELHIVERY_PICKUP_FACILITY;

function productionEnv(overrides = {}) {
  return {
    NODE_ENV: "production",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "production",
    DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
    DELHIVERY_PRODUCTION_API_TOKEN: "fake-production-token",
    DELHIVERY_STAGING_API_TOKEN: "fake-staging-token",
    DELHIVERY_ORIGIN_PIN: "122011",
    DELHIVERY_PICKUP_LOCATION: PICKUP,
    DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
    DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
    DELHIVERY_TIMEOUT_MS: "10000",
    ...overrides,
  };
}

function orderRow(orderNumber = ORDER_NUMBER) {
  return {
    id: 501,
    order_number: orderNumber,
    order_status: "processing",
    customer_name: "A Buyer",
    customer_phone: "9876543210",
    customer_email: "buyer@example.com",
    street_address: "12 Market Road",
    city: "New Delhi",
    state: "Delhi",
    zip_code: "110001",
    payment_method: "Full Online",
    payment_status: "paid",
    cod_due: 0,
    amount_paid: 100,
    subtotal: 100,
    delivery_method: "courier",
    items: [{ product_name: "Packed item", quantity: 1 }],
  };
}

function savedPacking() {
  return {
    packed_weight_grams: 250,
    length_cm: 20,
    width_cm: 15,
    height_cm: 10,
  };
}

function evidence(extra = {}) {
  return {
    serverOwned: true,
    mock: false,
    ok: true,
    prepaid: true,
    cod: false,
    embargo: false,
    temporaryRestriction: false,
    checkedAt: new Date(NOW - 60_000).toISOString(),
    destinationPin: "110001",
    originPin: "122011",
    routeVerified: false,
    authorizesShipment: false,
    bookingAuthorized: false,
    ...extra,
  };
}

function routeEvidence() {
  return evidence({
    routeVerified: true,
    authorizesShipment: true,
    routeAuthorizationSource: "provider_route_document",
  });
}

function admin(extra = {}) {
  return { id: 7, role: "technical developer", permissions: ["shipping"], ...extra };
}

function createReservationStore(seed = {}) {
  const state = {
    shipment: {
      id: 90,
      order_id: 501,
      order_number: ORDER_NUMBER,
      booking_reference: `${ORDER_NUMBER}-1`,
      booking_status: "booking_pending",
      awb_number: null,
      created_by: 7,
      ...(seed.shipment || {}),
    },
    attempt: {
      id: 91,
      shipment_id: seed.attempt?.shipment_id || seed.shipment?.id || 90,
      attempt_status: "in_flight",
      created_by: 7,
      ...(seed.attempt || {}),
    },
  };
  let tail = Promise.resolve();
  return {
    state,
    runTransaction(work) {
      const previous = tail;
      let release;
      tail = new Promise((resolve) => {
        release = resolve;
      });
      return previous.then(() => work(async (sql, params = []) => {
        const text = String(sql);
        if (text.includes("FROM delhivery_shipments") && text.includes("FOR UPDATE")) {
          return Number(state.shipment.id) === Number(params[0]) ? [state.shipment] : [];
        }
        if (text.includes("FROM delhivery_booking_attempts") && text.includes("FOR UPDATE")) {
          const match = Number(state.attempt.shipment_id) === Number(params[0])
            && Number(state.attempt.id) === Number(params[1]);
          return match ? [state.attempt] : [];
        }
        if (text.startsWith("UPDATE delhivery_booking_attempts SET attempt_status = ?")) {
          const [status, id, shipmentId, ownerId] = params;
          if (Number(state.attempt.id) !== Number(id) || Number(state.attempt.shipment_id) !== Number(shipmentId)) {
            return { affectedRows: 0 };
          }
          if (state.attempt.attempt_status !== "in_flight" || Number(state.attempt.created_by) !== Number(ownerId)) {
            return { affectedRows: 0 };
          }
          state.attempt.attempt_status = status;
          return { affectedRows: 1 };
        }
        if (text.startsWith("UPDATE delhivery_shipments SET booking_status = ?")) {
          const hasEstimate = text.includes("estimated_courier_cost");
          const status = params[0];
          const awb = params[1];
          const id = hasEstimate ? params[4] : params[3];
          const orderId = hasEstimate ? params[5] : params[4];
          const bookingReference = hasEstimate ? params[6] : params[5];
          if (Number(state.shipment.id) !== Number(id) || state.shipment.booking_status !== "booking_pending") return { affectedRows: 0 };
          if (Number(state.shipment.order_id) !== Number(orderId) || state.shipment.booking_reference !== bookingReference) return { affectedRows: 0 };
          state.shipment.booking_status = status;
          state.shipment.awb_number = awb;
          if (hasEstimate) state.shipment.estimated_courier_cost = params[3];
          return { affectedRows: 1 };
        }
        if (text.startsWith("UPDATE delhivery_booking_attempts SET attempt_status = 'booked'")) {
          const [id, shipmentId, ownerId] = params;
          if (Number(state.attempt.id) !== Number(id) || Number(state.attempt.shipment_id) !== Number(shipmentId)) return { affectedRows: 0 };
          if (!["in_flight", "dispatch_granted"].includes(state.attempt.attempt_status) || Number(state.attempt.created_by) !== Number(ownerId)) {
            return { affectedRows: 0 };
          }
          state.attempt.attempt_status = "booked";
          return { affectedRows: 1 };
        }
        if (text.startsWith("INSERT INTO delhivery_booking_attempts")) {
          return { affectedRows: 1, insertId: 100 };
        }
        throw new Error(`Unexpected reservation SQL: ${text}`);
      })).finally(() => release());
    },
  };
}

async function book(options = {}) {
  const store = options.store || createReservationStore(options.storeSeed);
  const posts = [];
  const bookingFetch = options.fetchImpl || (async (url, init) => {
    posts.push({ url: String(url), method: init?.method, redirect: init?.redirect });
    return {
      ok: true,
      status: 200,
      url: "https://track.delhivery.com/api/cmu/create.json",
      text: async () => JSON.stringify(options.providerBody || {
        success: true,
        packages: [{ waybill: "123456789012" }],
      }),
    };
  });
  const fetchImpl = async (url, init) => {
    if (String(url).includes("/invoice/charges/")) {
      if (options.failQuote) return { ok: false, status: 503, url: String(url), text: async () => "" };
      return {
        ok: true,
        status: 200,
        url: String(url),
        text: async () => JSON.stringify([{ total_amount: 80, gross_amount: 80, zone: "D", status: "Delivered" }]),
      };
    }
    return bookingFetch(url, init);
  };
  let reserveCalls = 0;
  const result = await runAdminDelhiveryBooking({
    admin: options.admin === undefined ? admin() : options.admin,
    env: { DELHIVERY_ENV: options.requestEnvironment || "production" },
    body: {
      bookingMode: "live",
      mode: "surface",
      orderNumber: options.orderNumber || ORDER_NUMBER,
      liveEnabled: true,
      activate: true,
      fetchImpl: () => {
        throw new Error("request body transport must not run");
      },
      providerTransport: () => {
        throw new Error("request body transport must not run");
      },
      authorizedOrderNumber: "GC-BODY-OVERRIDE",
      ...(options.body || {}),
    },
  }, {
    now: () => NOW,
    allowInjectedLiveDispatch: options.allowInjected !== false,
    isolatedFakeBooking: options.isolated === false ? undefined : ISOLATED_FAKE_BOOKING,
    runTransaction: (work) => store.runTransaction(work),
    dispatchLiveBooking: async () => {
      throw new Error("legacy dispatcher must not run");
    },
    controlledProductionBooking: options.controlled !== false,
    singleOrderBookingEnabled: options.singleOrderEnabled !== false,
    // F69 opens source ALL_ELIGIBLE; this harness stays single-order-scoped unless a test opts in.
    allEligibleOrdersBookingEnabled: options.allEligibleOrdersBookingEnabled === true,
    authorizedBookingOrderNumber: options.authorizedOrderNumber === undefined ? ORDER_NUMBER : options.authorizedOrderNumber,
    readConfig: () => readDelhiveryConfig(options.configEnv || productionEnv()),
    providerEnv: options.providerEnv === undefined ? productionEnv() : options.providerEnv,
    providerTransport: options.providerTransport === undefined ? fetchImpl : async (url, init) => (
      String(url).includes("/invoice/charges/") ? fetchImpl(url, init) : options.providerTransport(url, init)
    ),
    loadOrder: async () => options.order === undefined ? orderRow(options.orderNumber || ORDER_NUMBER) : options.order,
    loadPacking: async () => options.packing === undefined ? savedPacking() : options.packing,
    loadBookings: async () => options.bookings || [],
    loadAttempts: async () => options.attempts || [],
    resolveServerServiceability: async () => options.serviceability === undefined ? routeEvidence() : options.serviceability,
    reserve: async () => {
      reserveCalls += 1;
      if (options.reserveImpl) return options.reserveImpl(store);
      return {
        status: 201,
        shipmentId: options.shipmentId === undefined ? store.state.shipment.id : options.shipmentId,
        attemptId: options.attemptId === undefined ? store.state.attempt.id : options.attemptId,
        bookingReference: options.bookingReference === undefined ? `${options.orderNumber || ORDER_NUMBER}-1` : options.bookingReference,
        orderId: options.orderId === undefined ? 501 : options.orderId,
        ownerId: options.ownerId === undefined ? 7 : options.ownerId,
        orderNumber: options.orderNumberField === undefined ? (options.orderNumber || ORDER_NUMBER) : options.orderNumberField,
        packedWeightGrams: 250,
        lengthCm: 20,
        widthCm: 15,
        heightCm: 10,
        packingReloaded: true,
        decision: { paymentMode: "prepaid", codAmount: 0 },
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
  });
  return { result, posts, reserveCalls };
}

test("only order 108 is authorized for controlled production booking", async () => {
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, "108");
  assert.equal(assertControlledProductionOrder({
    orderNumber: "106",
    order: orderRow("106"),
    admin: admin(),
    enabled: true,
    authorizedOrderNumber: "108",
    allEligibleOrdersEnabled: false,
  }).code, "ORDER_BOOKING_BLOCKED");
  assert.equal(assertControlledProductionOrder({
    orderNumber: "23",
    order: orderRow("23"),
    admin: admin(),
    enabled: true,
    authorizedOrderNumber: "108",
    allEligibleOrdersEnabled: false,
  }).code, "ORDER_NOT_AUTHORIZED");
  assert.equal(assertControlledProductionOrder({
    orderNumber: "108",
    order: orderRow("108"),
    admin: admin(),
    enabled: true,
    authorizedOrderNumber: "108",
    allEligibleOrdersEnabled: false,
  }).ok, true);
  assert.equal(assertControlledProductionOrder({
    orderNumber: "108",
    order: orderRow("108"),
    admin: admin(),
    enabled: false,
    authorizedOrderNumber: "108",
    allEligibleOrdersEnabled: false,
  }).code, "SINGLE_ORDER_BOOKING_DISABLED");
  const direct = await attemptDelhiveryBooking({ mode: "live", liveEnabled: true, activate: true, NODE_ENV: "production" });
  assert.equal(direct.errorCode, "RESERVATION_OWNERSHIP_REQUIRED");
  assert.equal(direct.fetchCalls, 0);
  assert.equal(direct.credentialLoaderCalls, 0);
  // Isolated single-order-closed deps still block Order 108 before reservation/provider.
  const result = await runAdminDelhiveryBooking({
    admin: admin(),
    body: { bookingMode: "live", orderNumber: "108", liveEnabled: true, activate: true },
  }, {
    now: () => NOW,
    allEligibleOrdersBookingEnabled: false,
    singleOrderBookingEnabled: false,
    loadOrder: async () => orderRow("108"),
    providerTransport: () => {
      throw new Error("provider transport must not run while the single-order gate is closed");
    },
  });
  assert.equal(result.httpStatus, 403);
  assert.equal(result.body.code, "SINGLE_ORDER_BOOKING_DISABLED");
  assert.equal(result.body.liveGateAloneAuthorizes, false);
  assert.equal(result.counters.providerDispatchCalls, 0);
  assert.equal(result.counters.reserveCalls, 0);
});

test("an unauthorized order is rejected", async () => {
  const { result, posts, reserveCalls } = await book({ orderNumber: "GC-OTHER-9" });
  assert.equal(result.httpStatus, 403);
  assert.equal(result.body.code, "ORDER_NOT_AUTHORIZED");
  assert.equal(result.body.liveGateAloneAuthorizes, false);
  assert.equal(posts.length, 0);
  assert.equal(reserveCalls, 0);
});

test("an admin without shipping permission cannot use the authorized order", async () => {
  const { result, posts } = await book({ admin: { id: 4, role: "viewer", permissions: [] } });
  assert.equal(result.httpStatus, 403);
  assert.equal(result.body.providerRequest, false);
  assert.equal(posts.length, 0);
  const restricted = assertControlledProductionOrder({
    orderNumber: ORDER_NUMBER,
    admin: { id: 4, role: "viewer", permissions: [] },
    enabled: true,
    authorizedOrderNumber: ORDER_NUMBER,
    allEligibleOrdersEnabled: false,
  });
  assert.equal(restricted.code, "ADMIN_UNAUTHORIZED");
});

test("the single-order restriction rejects every order while unconfigured", async () => {
  const { result, posts, reserveCalls } = await book({
    singleOrderEnabled: true,
    authorizedOrderNumber: "",
  });
  assert.equal(result.body.code, "SINGLE_ORDER_UNCONFIGURED");
  assert.equal(posts.length, 0);
  assert.equal(reserveCalls, 0);
});

test("manual packing books without a Packaging Master assignment", async () => {
  const packing = savedPacking();
  assert.equal(packing.packaging_id, undefined);
  const { result, posts, reserveCalls } = await book({
    packing,
    body: {},
  });
  assert.equal(reserveCalls, 1);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].method, "POST");
  assert.equal(posts[0].redirect, "error");
  assert.equal(String(posts[0].url).startsWith("https://track.delhivery.com/"), true);
  assert.equal(result.httpStatus, 201);
  assert.equal(result.body.category, "BOOKED");
  assert.equal(result.body.awbNumber, "123456789012");
  assert.equal(result.body.mock, false);
  assert.equal(result.body.retried, false);
  assert.equal(result.body.bookingReference, `${ORDER_NUMBER}-1`);
});

test("missing saved packing is rejected", async () => {
  const { result, posts, reserveCalls } = await book({ packing: null, serviceability: evidence() });
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "PACKED_MEASUREMENTS_MISSING");
  assert.equal(result.body.packagingAssignmentRequired, false);
  assert.equal(posts.length, 0);
  assert.equal(reserveCalls, 0);
});

test("submitted measurements that conflict with saved packing are rejected", async () => {
  const { result, posts } = await book({ body: { length_cm: 9 } });
  assert.equal(result.body.code, "PACKING_MEASUREMENT_CONFLICT");
  assert.equal(posts.length, 0);
});

test("a missing production token is rejected before reservation", async () => {
  const providerEnv = productionEnv({ DELHIVERY_PRODUCTION_API_TOKEN: "" });
  const { result, posts, reserveCalls } = await book({
    providerEnv,
    configEnv: providerEnv,
    serviceability: routeEvidence(),
  });
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "DELHIVERY_PRODUCTION_TOKEN_MISSING");
  assert.equal(result.body.reservationCreated, false);
  assert.equal(posts.length, 0);
  assert.equal(reserveCalls, 0);
  assert.throws(
    () => createServerOwnedProductionFetch(providerEnv),
    (error) => error.code === "DELHIVERY_PRODUCTION_TOKEN_MISSING",
  );
});

test("a pickup facility name mismatch is rejected", async () => {
  const configEnv = productionEnv({ DELHIVERY_PICKUP_LOCATION: "Displayed warehouse" });
  const { result, posts, reserveCalls } = await book({ configEnv });
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "PICKUP_FACILITY_MISMATCH");
  assert.equal(posts.length, 0);
  assert.equal(reserveCalls, 0);
});

test("stale serviceability is rejected", async () => {
  const { result, posts, reserveCalls } = await book({
    serviceability: evidence({ checkedAt: new Date(NOW - 6 * 60 * 1000).toISOString() }),
  });
  assert.equal(result.body.code, "SERVICEABILITY_STALE");
  assert.equal(posts.length, 0);
  assert.equal(reserveCalls, 0);
});

test("unresolved serviceability is rejected", async () => {
  const { result, posts } = await book({
    serviceability: evidence({ ok: false, code: "SERVICEABILITY_UNAVAILABLE" }),
  });
  assert.equal(result.body.code, "SERVICEABILITY_UNAVAILABLE");
  assert.equal(posts.length, 0);
});

function observedProductionPin(extra = {}) {
  return evidence({
    source: "delhivery-pin-api",
    paymentMode: "prepaid",
    pickupLocation: PICKUP,
    prepaid: true,
    cod: true,
    embargo: "unknown",
    embargoState: "missing",
    remarks: "",
    remarksState: "blank",
    remarksIndicateServiceable: true,
    remarksIndicateEmbargo: false,
    temporaryRestriction: "G",
    covidZone: "G",
    ...extra,
  });
}

test("the observed production PIN response authorizes one controlled booking", async () => {
  const mapped = mapDelhiveryServiceabilityRowToEvidence({
    ok: true,
    found: true,
    serviceable: true,
    pin: "110001",
    prepaid: true,
    cod: true,
    pickup: true,
    embargo: "unknown",
    embargoState: "missing",
    remarks: "",
    remarksState: "blank",
    remarksIndicateServiceable: true,
    remarksIndicateEmbargo: false,
    temporaryRestriction: "G",
    covidZone: "G",
    documentedPinDecision: "serviceable",
    checkedAt: new Date(NOW - 60_000).toISOString(),
  }, {
    destinationPin: "110001",
    originPin: "122011",
    pickupLocation: PICKUP,
    paymentMode: "prepaid",
  });
  assert.equal(mapped.ok, true);
  assert.equal(mapped.evidence.embargo, "missing");
  assert.notEqual(mapped.evidence.embargo, false);
  assert.equal(mapped.evidence.covidZone, "G");
  assert.equal(mapped.evidence.covidZoneUnrestricted, false);
  assert.equal(mapped.evidence.routeVerified, false);
  assert.equal(mapped.evidence.authorizesShipment, false);
  const decision = assertProviderRouteAuthorization(mapped.evidence);
  assert.equal(decision.ok, true);
  assert.equal(decision.routeVerified, false);
  assert.equal(decision.authorizesShipment, false);
  assert.equal(decision.covidZoneUnrestricted, false);
  const { result, posts, reserveCalls } = await book({ serviceability: mapped.evidence });
  assert.equal(reserveCalls, 1);
  assert.equal(posts.length, 1);
  assert.equal(result.httpStatus, 201);
  assert.equal(result.body.awbNumber, "123456789012");
  assert.equal(result.body.retried, false);
});

test("explicit embargo, nonblank remarks, and missing remarks do not authorize booking", async () => {
  assert.equal(assertProviderRouteAuthorization(observedProductionPin({ embargo: true })).code, "SERVICEABILITY_EMBARGO");
  const embargo = await book({ serviceability: observedProductionPin({ embargo: true }) });
  assert.equal(embargo.result.body.code, "RESTRICTION");
  assert.equal(embargo.posts.length, 0);
  assert.equal(embargo.reserveCalls, 0);
  assert.equal(assertProviderRouteAuthorization(observedProductionPin({ covidZone: "RED", temporaryRestriction: "RED" })).code, "SERVICEABILITY_RESTRICTION");
  const nonblank = await book({
    serviceability: observedProductionPin({
      remarks: "Delayed",
      remarksState: "nonblank",
      remarksIndicateServiceable: false,
    }),
  });
  assert.equal(nonblank.result.body.code, "SERVICEABILITY_REMARKS_NONBLANK");
  assert.equal(nonblank.posts.length, 0);
  const missing = await book({
    serviceability: observedProductionPin({
      remarks: "",
      remarksState: "missing",
      remarksIndicateServiceable: false,
      embargo: "unknown",
    }),
  });
  assert.equal(missing.result.body.code, "SERVICEABILITY_REMARKS_MISSING");
  assert.equal(missing.posts.length, 0);
});

test("a destination PIN that does not match the order is rejected", async () => {
  const { result, posts, reserveCalls } = await book({
    serviceability: observedProductionPin({ destinationPin: "560001" }),
  });
  assert.equal(result.body.code, "SERVICEABILITY_MISMATCH");
  assert.equal(posts.length, 0);
  assert.equal(reserveCalls, 0);
});

test("PIN serviceability and a rate quote do not authorize a route", async () => {
  const { result, posts, reserveCalls } = await book({
    serviceability: evidence({ routeAuthorizationSource: "rate_quote" }),
  });
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "ROUTE_AUTHORIZATION_MISSING");
  assert.equal(result.body.routeVerified, false);
  assert.equal(result.body.authorizesShipment, false);
  assert.deepEqual(result.body.missing, [
    "provider_route_confirmation",
    "shipment_authorization",
    "route_authorization_source",
  ]);
  assert.equal(posts.length, 0);
  assert.equal(reserveCalls, 0);
});

test("an existing active booking is rejected", async () => {
  const { result, posts, reserveCalls } = await book({
    bookings: [{ parcel_reference: "1", booking_status: "booked" }],
  });
  assert.equal(result.body.code, "DUPLICATE_BOOKING");
  assert.equal(posts.length, 0);
  assert.equal(reserveCalls, 0);
});

test("an ambiguous provider response stays unresolved after one POST", async () => {
  const shared = { posts: 0 };
  const fetchImpl = async (url, init) => {
    shared.posts += 1;
    assert.equal(init.method, "POST");
    assert.equal(init.redirect, "error");
    return {
      ok: true,
      status: 200,
      url: "https://track.delhivery.com/api/cmu/create.json",
      text: async () => JSON.stringify({ success: true }),
    };
  };
  const first = await book({ fetchImpl, providerTransport: fetchImpl });
  assert.equal(first.result.body.category, "UNKNOWN_REQUIRES_RECONCILIATION");
  assert.equal(first.result.body.retried, false);
  assert.equal(shared.posts, 1);
  const second = await book({
    fetchImpl,
    providerTransport: fetchImpl,
    attempts: [{ attempt_status: "reconciliation_required" }],
  });
  assert.equal(second.result.body.code, "ATTEMPT_UNRESOLVED");
  assert.equal(shared.posts, 1);
});

test("packing stays frozen after reservation, an unresolved attempt, or an AWB", () => {
  assert.equal(evaluatePackingMutation([{ booking_status: "booking_pending" }], []).code, "PACKING_RESERVATION_ACTIVE");
  assert.equal(evaluatePackingMutation([], [{ attempt_status: "reconciliation_required" }]).frozen, true);
  assert.equal(evaluatePackingMutation([{ awb_number: "123456789012" }], []).code, "PACKING_AWB_PRESENT");
});

test("checkout and the other live gates stay closed", () => {
  assert.equal(checkoutEnabled({}), false);
  const checkout = prepareProductionCheckoutStartup({});
  assert.equal(checkout.registered, false);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, "108");
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
  assert.equal(DELHIVERY_LABEL_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, false);
  assert.equal(assertProductionOnlyDelhiveryConfig(productionEnv()).ok, true);
  assert.equal(assertProductionOnlyDelhiveryConfig(productionEnv()).origin, "https://track.delhivery.com");
});

test("missing reservation ownership performs zero posts", async () => {
  const { result, posts, reserveCalls } = await book({
    reserveImpl: () => ({
      status: 201,
      shipmentId: 90,
      attemptId: 91,
      bookingReference: `${ORDER_NUMBER}-1`,
    }),
  });
  assert.equal(result.body.code, "RESERVATION_OWNERSHIP_MISSING");
  assert.equal(result.body.providerRequest, false);
  assert.equal(posts.length, 0);
  assert.equal(reserveCalls, 1);
});

test("a wrong reservation owner performs zero posts", async () => {
  const { result, posts } = await book({
    ownerId: 7,
    storeSeed: { shipment: { created_by: 8 }, attempt: { created_by: 8 } },
  });
  assert.equal(result.body.code, "RESERVATION_OWNERSHIP_MISMATCH");
  assert.equal(posts.length, 0);
});

test("a wrong reservation order performs zero posts", async () => {
  const { result, posts } = await book({
    orderId: 501,
    storeSeed: { shipment: { order_id: 999 } },
  });
  assert.equal(result.body.code, "ORDER_IDENTITY_MISMATCH");
  assert.equal(posts.length, 0);
});

test("a wrong shipment performs zero posts", async () => {
  const { result, posts } = await book({
    shipmentId: 90,
    storeSeed: { shipment: { id: 91 }, attempt: { shipment_id: 91 } },
  });
  assert.equal(result.body.code, "SHIPMENT_MISSING");
  assert.equal(posts.length, 0);
});

test("a wrong attempt performs zero posts", async () => {
  const { result, posts } = await book({
    attemptId: 91,
    storeSeed: { attempt: { id: 92 } },
  });
  assert.equal(result.body.code, "ATTEMPT_IDENTITY_INVALID");
  assert.equal(posts.length, 0);
});

test("a wrong booking reference performs zero posts", async () => {
  const { result, posts } = await book({
    bookingReference: `${ORDER_NUMBER}-1`,
    storeSeed: { shipment: { booking_reference: "GC-OTHER-1" } },
  });
  assert.equal(result.body.code, "BOOKING_REFERENCE_MISMATCH");
  assert.equal(posts.length, 0);
});

test("a caller boolean alone performs zero posts", async () => {
  let posts = 0;
  const direct = await attemptDelhiveryBooking({
    mode: "live",
    reservationCommitted: true,
    injectedTestDispatch: true,
    env: productionEnv(),
    fetchImpl: async () => {
      posts += 1;
      return { ok: true, status: 200, text: async () => "{}" };
    },
  });
  assert.equal(direct.errorCode, "RESERVATION_OWNERSHIP_REQUIRED");
  assert.equal(posts, 0);
  const flow = await book({
    isolated: false,
    allowInjected: false,
    orderNumber: "107",
    body: { reservationCommitted: true, injectedTestDispatch: true },
  });
  assert.equal(flow.result.body.code, "ORDER_NOT_AUTHORIZED");
  assert.equal(flow.posts.length, 0);
  assert.equal(flow.reserveCalls, 0);
  assert.equal(flow.result.body.providerRequest, false);
});

test("an existing AWB performs zero posts", async () => {
  const { result, posts } = await book({
    storeSeed: { shipment: { awb_number: "999000111222" } },
  });
  assert.equal(result.body.code, "AWB_EXISTS");
  assert.equal(posts.length, 0);
});

test("an unresolved reservation performs zero posts", async () => {
  const { result, posts } = await book({
    storeSeed: { shipment: { booking_status: "reconciliation_required" } },
  });
  assert.equal(result.body.code, "RESERVATION_STATE_INVALID");
  assert.equal(posts.length, 0);
});

test("concurrent dispatch attempts allow one post", async () => {
  const store = createReservationStore();
  let posts = 0;
  const fetchImpl = async (url, init) => {
    posts += 1;
    assert.equal(init.method, "POST");
    return {
      ok: true,
      status: 200,
      url: "https://track.delhivery.com/api/cmu/create.json",
      text: async () => JSON.stringify({ success: true, packages: [{ waybill: "123456789012" }] }),
    };
  };
  const [first, second] = await Promise.all([
    book({ store, fetchImpl, providerTransport: fetchImpl }),
    book({ store, fetchImpl, providerTransport: fetchImpl }),
  ]);
  assert.equal(posts, 1);
  const codes = [first.result.body.code, second.result.body.code];
  assert.equal(codes.includes("DISPATCH_CLAIM_CONFLICT") || codes.includes("ATTEMPT_NOT_ELIGIBLE"), true);
  assert.equal(store.state.attempt.attempt_status, "dispatch_granted");
});

test("a production injected test override performs zero posts", async () => {
  const priorNode = process.env.NODE_ENV;
  const priorCourier = process.env.DELHIVERY_ENV;
  process.env.NODE_ENV = "production";
  delete process.env.DELHIVERY_ENV;
  try {
    const { result, posts, reserveCalls } = await book({
      allowInjected: true,
      isolated: true,
      body: { reservationCommitted: true, injectedTestDispatch: true, allowInjectedLiveDispatch: true },
    });
    assert.equal(result.httpStatus, 403);
    assert.equal(result.body.code, "TEST_DISPATCH_REJECTED");
    assert.equal(result.body.providerRequest, false);
    assert.equal(posts.length, 0);
    assert.equal(reserveCalls, 0);
  } finally {
    if (priorNode == null) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = priorNode;
    if (priorCourier == null) delete process.env.DELHIVERY_ENV;
    else process.env.DELHIVERY_ENV = priorCourier;
  }
});

function authoritativeReservation() {
  return {
    shipmentId: 90,
    attemptId: 91,
    orderId: 501,
    ownerId: 7,
    orderNumber: ORDER_NUMBER,
    bookingReference: `${ORDER_NUMBER}-1`,
  };
}

function dispatchMapping() {
  return {
    order: orderRow(),
    packing: savedPacking(),
    pickupLocation: PICKUP,
    shippingMode: "surface",
    eligibility: { paymentMode: "prepaid", codAmount: 0 },
    bookingReference: `${ORDER_NUMBER}-1`,
  };
}

async function issueClaimedGrant() {
  const store = createReservationStore();
  const claim = await claimReservationDispatch({
    ...authoritativeReservation(),
    adminId: 7,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(claim.ok, true);
  return { store, grant: claim.grant };
}

function countingFetch(counter, body) {
  return async () => {
    counter.count += 1;
    if (body instanceof Error) throw body;
    return {
      ok: true,
      status: 200,
      url: "https://track.delhivery.com/api/cmu/create.json",
      text: async () => JSON.stringify(body),
    };
  };
}

test("a valid grant authorizes exactly one fake post", async () => {
  const { grant } = await issueClaimedGrant();
  const counter = { count: 0 };
  const first = await dispatchPreparedLiveBooking({
    dispatchGrant: grant,
    reservation: authoritativeReservation(),
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    env: productionEnv(),
    mappingInput: dispatchMapping(),
    fetchImpl: countingFetch(counter, { success: true, packages: [{ waybill: "123456789012" }] }),
  });
  assert.equal(first.category, "BOOKED");
  assert.equal(first.fetchCalls, 1);
  assert.equal(counter.count, 1);
});

test("sequential reuse of a dispatch grant performs zero additional posts", async () => {
  const { grant } = await issueClaimedGrant();
  const counter = { count: 0 };
  const fetchImpl = countingFetch(counter, { success: true, packages: [{ waybill: "123456789012" }] });
  const args = {
    dispatchGrant: grant,
    reservation: authoritativeReservation(),
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    env: productionEnv(),
    mappingInput: dispatchMapping(),
    fetchImpl,
  };
  await dispatchPreparedLiveBooking(args);
  const reused = await dispatchPreparedLiveBooking(args);
  assert.equal(counter.count, 1);
  assert.equal(reused.fetchCalls, 0);
  assert.equal(reused.code, "DISPATCH_GRANT_CONSUMED");
});

test("concurrent adapter calls sharing one grant perform one post", async () => {
  const { grant } = await issueClaimedGrant();
  const counter = { count: 0 };
  const args = {
    dispatchGrant: grant,
    reservation: authoritativeReservation(),
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    env: productionEnv(),
    mappingInput: dispatchMapping(),
    fetchImpl: countingFetch(counter, { success: true, packages: [{ waybill: "123456789012" }] }),
  };
  const [first, second] = await Promise.all([
    dispatchPreparedLiveBooking(args),
    dispatchPreparedLiveBooking(args),
  ]);
  assert.equal(counter.count, 1);
  assert.equal(first.fetchCalls + second.fetchCalls, 1);
});

test("a forged or copied grant performs zero posts", async () => {
  const { grant } = await issueClaimedGrant();
  const counter = { count: 0 };
  const fetchImpl = countingFetch(counter, { success: true, packages: [{ waybill: "123456789012" }] });
  const forged = await dispatchPreparedLiveBooking({
    dispatchGrant: { purpose: "provider-dispatch" },
    reservation: authoritativeReservation(),
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    env: productionEnv(),
    mappingInput: dispatchMapping(),
    fetchImpl,
  });
  const copied = await dispatchPreparedLiveBooking({
    dispatchGrant: { ...grant },
    reservation: authoritativeReservation(),
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    env: productionEnv(),
    mappingInput: dispatchMapping(),
    fetchImpl,
  });
  assert.equal(forged.fetchCalls, 0);
  assert.equal(copied.fetchCalls, 0);
  assert.equal(counter.count, 0);
  assert.equal(consumeDispatchGrant(grant, authoritativeReservation()).ok, true);
});

test("a mismatched reservation identity performs zero posts", async () => {
  const { grant } = await issueClaimedGrant();
  const counter = { count: 0 };
  const mismatched = await dispatchPreparedLiveBooking({
    dispatchGrant: grant,
    reservation: { ...authoritativeReservation(), ownerId: 8 },
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    env: productionEnv(),
    mappingInput: dispatchMapping(),
    fetchImpl: countingFetch(counter, { success: true, packages: [{ waybill: "123456789012" }] }),
  });
  const restored = await dispatchPreparedLiveBooking({
    dispatchGrant: grant,
    reservation: authoritativeReservation(),
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    env: productionEnv(),
    mappingInput: dispatchMapping(),
    fetchImpl: countingFetch(counter, { success: true, packages: [{ waybill: "123456789012" }] }),
  });
  assert.equal(mismatched.code, "DISPATCH_GRANT_MISMATCH");
  assert.equal(restored.code, "DISPATCH_GRANT_CONSUMED");
  assert.equal(counter.count, 0);
});

test("a provider timeout does not restore the dispatch grant", async () => {
  const { grant } = await issueClaimedGrant();
  const counter = { count: 0 };
  const timeout = Object.assign(new Error("aborted"), { name: "AbortError", code: "DELHIVERY_TIMEOUT" });
  const first = await dispatchPreparedLiveBooking({
    dispatchGrant: grant,
    reservation: authoritativeReservation(),
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    env: productionEnv(),
    mappingInput: dispatchMapping(),
    fetchImpl: countingFetch(counter, timeout),
  });
  const second = await dispatchPreparedLiveBooking({
    dispatchGrant: grant,
    reservation: authoritativeReservation(),
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    env: productionEnv(),
    mappingInput: dispatchMapping(),
    fetchImpl: countingFetch(counter, { success: true, packages: [{ waybill: "123456789012" }] }),
  });
  assert.equal(first.fetchCalls, 1);
  assert.equal(first.retried, false);
  assert.equal(second.fetchCalls, 0);
  assert.equal(counter.count, 1);
});

test("an ambiguous provider response does not permit a second post", async () => {
  const { grant } = await issueClaimedGrant();
  const counter = { count: 0 };
  const fetchImpl = countingFetch(counter, { success: true });
  const first = await dispatchPreparedLiveBooking({
    dispatchGrant: grant,
    reservation: authoritativeReservation(),
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    env: productionEnv(),
    mappingInput: dispatchMapping(),
    fetchImpl,
  });
  const second = await dispatchPreparedLiveBooking({
    dispatchGrant: grant,
    reservation: authoritativeReservation(),
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    env: productionEnv(),
    mappingInput: dispatchMapping(),
    fetchImpl,
  });
  assert.equal(first.category, "UNKNOWN_REQUIRES_RECONCILIATION");
  assert.equal(first.retried, false);
  assert.equal(second.fetchCalls, 0);
  assert.equal(counter.count, 1);
});

test("successful AWB finalization accepts a dispatch_granted attempt", async () => {
  const { store } = await issueClaimedGrant();
  assert.equal(store.state.attempt.attempt_status, "dispatch_granted");
  const finished = await finalizeShipmentBookingWithGuards({
    shipmentId: 90,
    classified: { outcome: "booked", awbs: ["123456789012"], errorCode: "" },
    adminId: 7,
    expectedOwnerId: 7,
    expectedOrderId: 501,
    expectedOrderNumber: ORDER_NUMBER,
    expectedBookingReference: `${ORDER_NUMBER}-1`,
    expectedAttemptId: 91,
    mockBooking: false,
    dispatchOccurred: true,
    runTransaction: (work) => store.runTransaction(work),
  });
  assert.equal(finished.bookingStatus, "booked");
  assert.equal(finished.awbNumber, "123456789012");
  assert.equal(store.state.shipment.booking_status, "booked");
  assert.equal(store.state.attempt.attempt_status, "booked");
});

test("a failed shipping quote blocks controlled booking before reservation or a shipment post", async () => {
  const { result, posts, reserveCalls } = await book({ failQuote: true });
  assert.equal(result.httpStatus, 422);
  assert.equal(result.body.code, "DELHIVERY_UNAVAILABLE");
  assert.equal(result.body.reservationCreated, false);
  assert.equal(result.body.bookingAuthorized, false);
  assert.equal(posts.length, 0);
  assert.equal(reserveCalls, 0);
});

function order108Row(overrides = {}) {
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
    delivery_method: "courier",
    items: [{ product_name: "SKU 40457", quantity: 1, sku: "40457" }],
    ...overrides,
  };
}

test("Order 108 stays authorized only when single-order gate is injected open; module SINGLE stays closed", async () => {
  assert.equal(DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, "108");
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED, true);
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
  assert.equal(assertControlledProductionOrder({
    orderNumber: "108",
    order: order108Row(),
    admin: admin(),
    allEligibleOrdersEnabled: false,
  }).code, "SINGLE_ORDER_BOOKING_DISABLED");
  assert.equal(assertControlledProductionOrder({
    orderNumber: "108",
    order: order108Row(),
    admin: admin(),
    enabled: true,
    allEligibleOrdersEnabled: false,
  }).ok, true);
  const closed = await book({
    orderNumber: "108",
    order: order108Row(),
    authorizedOrderNumber: "108",
    singleOrderEnabled: false,
    allEligibleOrdersBookingEnabled: false,
  });
  assert.equal(closed.result.httpStatus, 403);
  assert.equal(closed.result.body.code, "SINGLE_ORDER_BOOKING_DISABLED");
  assert.equal(closed.posts.length, 0);
  assert.equal(closed.reserveCalls, 0);
});

test("under isolated injected authorization only Order 108 qualifies", () => {
  assert.equal(assertControlledProductionOrder({
    orderNumber: "108",
    order: order108Row(),
    admin: admin(),
    enabled: true,
    authorizedOrderNumber: DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
    allEligibleOrdersEnabled: false,
  }).ok, true);
  assert.equal(assertControlledProductionOrder({
    orderNumber: "107",
    order: orderRow("107"),
    admin: admin(),
    enabled: true,
    authorizedOrderNumber: DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
    allEligibleOrdersEnabled: false,
  }).code, "ORDER_NOT_AUTHORIZED");
  assert.equal(assertControlledProductionOrder({
    orderNumber: "24",
    order: order108Row({ id: 24, order_number: "108" }),
    admin: admin(),
    enabled: true,
    authorizedOrderNumber: DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
    allEligibleOrdersEnabled: false,
  }).code, "ORDER_NOT_AUTHORIZED");
  assert.equal(assertControlledProductionOrder({
    orderNumber: "108",
    order: order108Row({ id: 24 }),
    admin: admin(),
    enabled: true,
    authorizedOrderNumber: DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
    allEligibleOrdersEnabled: false,
  }).ok, true);
});

test("Order 106 remains independently blocked while Order 108 is authorized", () => {
  assert.equal(assertIndependentProductionBookingBlock("106").code, "ORDER_BOOKING_BLOCKED");
  assert.equal(assertControlledProductionOrder({
    orderNumber: "106",
    order: orderRow("106"),
    admin: admin(),
    enabled: true,
    authorizedOrderNumber: "108",
    allEligibleOrdersEnabled: true,
  }).code, "ORDER_BOOKING_BLOCKED");
  const workflow = describeAdminShipmentWorkflow({
    orderNumber: "107",
    orderReceived: true,
    packingSaved: true,
    shippingMode: "surface",
    singleOrderBookingEnabled: true,
    allEligibleOrdersBookingEnabled: false,
  });
  assert.match(workflow.steps.find((step) => step.id === "booking").reason, /limited to order 108/);
  const blockedWorkflow = describeAdminShipmentWorkflow({
    orderNumber: "106",
    orderReceived: true,
    packingSaved: true,
    shippingMode: "surface",
    singleOrderBookingEnabled: true,
    allEligibleOrdersBookingEnabled: false,
  });
  assert.match(blockedWorkflow.steps.find((step) => step.id === "booking").reason, /Order 106 booking is temporarily blocked/);
});

test("client cannot override server authorization for Order 108", async () => {
  const { result, posts, reserveCalls } = await book({
    orderNumber: "107",
    order: orderRow("107"),
    authorizedOrderNumber: "108",
    singleOrderEnabled: true,
    allEligibleOrdersBookingEnabled: false,
    body: {
      authorizedOrderNumber: "107",
      authorizedBookingOrderNumber: "107",
      clearBookingBlock: true,
    },
  });
  assert.equal(result.httpStatus, 403);
  assert.equal(result.body.code, "ORDER_NOT_AUTHORIZED");
  assert.equal(posts.length, 0);
  assert.equal(reserveCalls, 0);
});

test("unauthorized admin cannot book Order 108", () => {
  assert.equal(assertControlledProductionOrder({
    orderNumber: "108",
    order: order108Row(),
    admin: { id: 4, role: "viewer", permissions: [] },
    enabled: true,
    authorizedOrderNumber: "108",
    allEligibleOrdersEnabled: false,
  }).code, "ADMIN_UNAUTHORIZED");
});

test("Order 108 stored COD due of 2425 is authoritative and client COD override is rejected", () => {
  const parcel = {
    reference: "108-1",
    shippingMode: "surface",
    weightGrams: 300,
    lengthCm: 22,
    widthCm: 10,
    heightCm: 6,
  };
  const serviceability = {
    ok: true,
    prepaid: true,
    cod: true,
    embargo: false,
    temporaryRestriction: false,
    checkedAt: new Date(NOW - 30_000).toISOString(),
  };
  const decision = shipmentEligibility({
    order: order108Row(),
    parcel,
    pickupLocation: PICKUP,
    originPin: "122011",
    serviceability,
    allowlist: eligiblePinSet(),
    nowMs: NOW,
  });
  assert.equal(decision.eligible, true);
  assert.equal(decision.paymentMode, "cod");
  assert.equal(decision.codAmount, 2425);
  const mismatch = shipmentEligibility({
    order: order108Row(),
    parcel,
    pickupLocation: PICKUP,
    originPin: "122011",
    serviceability,
    allowlist: eligiblePinSet(),
    nowMs: NOW,
    requestedCodAmount: 1,
  });
  assert.equal(mismatch.blocks.some((item) => item.code === "COD_AMOUNT_MISMATCH"), true);
  assert.equal(mismatch.codAmount, 2425);
});

test("Order 108 packing overrides are rejected and missing packing fails closed", () => {
  const saved = {
    packed_weight_grams: 300,
    length_cm: 22,
    width_cm: 10,
    height_cm: 6,
  };
  assert.equal(assertSavedManualPacking(saved, {}).ok, true);
  assert.equal(assertSavedManualPacking(saved, {
    packedWeightGrams: 999,
    lengthCm: 22,
    widthCm: 10,
    heightCm: 6,
  }).code, "PACKING_MEASUREMENT_CONFLICT");
  assert.equal(assertSavedManualPacking(null, {}).code, "PACKED_MEASUREMENTS_MISSING");
});

test("Order 108 existing AWB and unresolved attempts prevent another booking", async () => {
  const order108Prepaid = { ...orderRow("108"), id: 108 };
  const awb = await book({
    orderNumber: "108",
    order: order108Prepaid,
    orderId: 108,
    authorizedOrderNumber: "108",
    singleOrderEnabled: true,
    storeSeed: {
      shipment: {
        awb_number: "EXISTING-AWB-108",
        order_id: 108,
        order_number: "108",
        booking_reference: "108-1",
      },
    },
  });
  assert.equal(awb.result.body.code, "AWB_EXISTS");
  assert.equal(awb.posts.length, 0);
  const unresolved = await book({
    orderNumber: "108",
    order: order108Prepaid,
    orderId: 108,
    authorizedOrderNumber: "108",
    singleOrderEnabled: true,
    attempts: [{ attempt_status: "reconciliation_required" }],
  });
  assert.equal(unresolved.result.body.code, "ATTEMPT_UNRESOLVED");
  assert.equal(unresolved.posts.length, 0);
});
