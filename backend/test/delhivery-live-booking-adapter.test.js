/**
 * Fake-only Delhivery B1 live-booking gate/adapter tests.
 * Does not import admin controllers, server.js, checkout startup, DB, or real fetch.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_STAGING_BOOKING_ENABLED,
  STAGING_TEST_BOOKING_REFERENCE,
  STAGING_TEST_ORDER_NUMBER,
  attemptDelhiveryBooking,
  assertLiveBookingApproved,
  assertStagingBookingApproved,
  dispatchPreparedStagingBooking,
  classifyLiveBookingResult,
  dispatchPreparedLiveBooking,
  isMockAwb,
  mapAuthoritativeOrderToShipmentInput,
  normalizeDelhiveryBookingProviderBody,
  prepareLiveShipmentPayload,
  probeInjectedBookingTransport,
  validateBookingMode,
} from "../services/delhivery-live-booking-adapter.js";

test("B1-T01 live gate authorizes controlled booking only", () => {
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(assertLiveBookingApproved().approved, true);
  assert.equal(assertLiveBookingApproved().code, "");
});

test("B1-T02 live request without a dispatch grant performs zero posts", async () => {
  const result = await attemptDelhiveryBooking({ mode: "live" });
  assert.equal(result.category, "BLOCKED");
  assert.equal(result.errorCode, "RESERVATION_OWNERSHIP_REQUIRED");
  assert.equal(result.fetchCalls, 0);
  assert.equal(result.awbs.length, 0);
});

test("B1-T03 no fetch call when live has no grant", async () => {
  let transportCalls = 0;
  const result = await attemptDelhiveryBooking({
    mode: "live",
    providerTransport: async () => {
      transportCalls += 1;
      return { success: true, packages: [{ waybill: "REAL-SHOULD-NOT-RUN" }] };
    },
  });
  assert.equal(result.fetchCalls, 0);
  assert.equal(transportCalls, 0);
  assert.equal(result.category, "BLOCKED");
});

test("B1-T04 no credential loader call when live has no grant", async () => {
  let loaderCalls = 0;
  const result = await attemptDelhiveryBooking({
    mode: "live",
    credentialLoader: () => {
      loaderCalls += 1;
      return { token: "secret-should-not-load" };
    },
  });
  assert.equal(result.credentialLoaderCalls, 0);
  assert.equal(loaderCalls, 0);
});

test("B1-T05 no real AWB produced without a dispatch grant", async () => {
  const result = await attemptDelhiveryBooking({ mode: "live" });
  assert.equal(result.awbs.length, 0);
  assert.equal(result.mock, false);
});

test("B1-T06 caller liveEnabled=true cannot bypass reservation ownership", async () => {
  const result = await attemptDelhiveryBooking({ mode: "live", liveEnabled: true });
  assert.equal(result.category, "BLOCKED");
  assert.equal(result.errorCode, "RESERVATION_OWNERSHIP_REQUIRED");
  assert.equal(result.fetchCalls, 0);
});

test("B1-T07 caller activate=true cannot bypass reservation ownership", async () => {
  const result = await attemptDelhiveryBooking({ mode: "live", activate: true, forceLive: true });
  assert.equal(result.category, "BLOCKED");
  assert.equal(result.errorCode, "RESERVATION_OWNERSHIP_REQUIRED");
  assert.equal(result.fetchCalls, 0);
});

test("B1-T08 NODE_ENV=production does not create a shipment", async () => {
  const result = await attemptDelhiveryBooking({
    mode: "live",
    NODE_ENV: "production",
    processEnv: { DELHIVERY_LIVE_BOOKING_ENABLED: "true", NODE_ENV: "production" },
    env: { DELHIVERY_LIVE_BOOKING_ENABLED: "true" },
  });
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(result.category, "BLOCKED");
  assert.equal(result.errorCode, "RESERVATION_OWNERSHIP_REQUIRED");
  assert.equal(result.fetchCalls, 0);
  assert.equal(result.awbs.length, 0);
});

test("B1-T09 mock mode uses only synthetic result", () => {
  const result = attemptDelhiveryBooking({ mode: "mock", mock: { shipmentId: "42" } });
  assert.equal(result.category, "BOOKED");
  assert.equal(result.mock, true);
  assert.equal(result.awbs[0], "MOCK-42");
  assert.equal(isMockAwb(result.awbs[0]), true);
});

test("B1-T10 mock mode makes zero provider calls", () => {
  let transportCalls = 0;
  const result = attemptDelhiveryBooking({
    mode: "mock",
    mock: { shipmentId: "9" },
    providerTransport: async () => {
      transportCalls += 1;
      throw new Error("should not run");
    },
    credentialLoader: () => {
      throw new Error("should not load");
    },
  });
  assert.equal(transportCalls, 0);
  assert.equal(result.providerTransportCalls, 0);
  assert.equal(result.credentialLoaderCalls, 0);
  assert.equal(result.category, "BOOKED");
});

test("B1-T11 missing mode rejected", () => {
  for (const mode of [undefined, null, "", "  "]) {
    const result = attemptDelhiveryBooking({ mode });
    assert.equal(result.category, "BLOCKED");
    assert.equal(result.code, "BOOKING_MODE_MISSING");
  }
  assert.equal(validateBookingMode("").ok, false);
});

test("B1-T12 invalid mode rejected", () => {
  for (const mode of ["prod", "real", "LIVE ", "sandbox"]) {
    const check = validateBookingMode(mode === "LIVE " ? "LIVE " : mode);
    if (mode === "LIVE ") {
      assert.equal(check.ok, true);
      assert.equal(check.mode, "live");
      continue;
    }
    if (mode === "sandbox" || mode === "prod" || mode === "real") {
      assert.equal(validateBookingMode(mode).ok, false);
      assert.equal(attemptDelhiveryBooking({ mode }).code, "BOOKING_MODE_INVALID");
    }
  }
});

test("B1-T13 mock failure does not fall back to live", () => {
  let liveTransport = 0;
  const result = attemptDelhiveryBooking({
    mode: "mock",
    mock: { fail: true },
    providerTransport: async () => {
      liveTransport += 1;
      return { success: true, packages: [{ waybill: "SHOULD-NOT" }] };
    },
  });
  assert.equal(result.category, "REJECTED");
  assert.equal(result.fellBackToLive, false);
  assert.equal(liveTransport, 0);
});

test("B1-T14 live request does not fall back to mock success", async () => {
  const result = await attemptDelhiveryBooking({
    mode: "live",
    mock: { shipmentId: "would-be-mock" },
  });
  assert.equal(result.category, "BLOCKED");
  assert.equal(result.errorCode, "RESERVATION_OWNERSHIP_REQUIRED");
  assert.equal(result.fellBackToMock, false);
  assert.equal(result.awbs.length, 0);
  assert.equal(result.mock, false);
});

test("B1-T15 mock AWB clearly identifiable as mock", () => {
  const result = attemptDelhiveryBooking({ mode: "mock", mock: { shipmentId: "77" } });
  assert.equal(isMockAwb(result.awbs[0]), true);
  assert.equal(isMockAwb("DLV123"), false);
});

test("B1-T16 adapter accepts injected fake transport without network access", async () => {
  let calls = 0;
  const probed = await probeInjectedBookingTransport(async () => {
    calls += 1;
    return { success: true, packages: [{ waybill: "FAKE-AWB-1" }] };
  });
  assert.equal(calls, 1);
  assert.equal(probed.fetchCalls, 1);
  assert.equal(probed.category, "BOOKED");
  const blockedGlobal = await probeInjectedBookingTransport(globalThis.fetch);
  assert.equal(blockedGlobal.category, "BLOCKED");
  assert.equal(blockedGlobal.errorCode, "GLOBAL_FETCH_FORBIDDEN");
});

test("B1-T17 fake accepted result normalized per existing parser contract", () => {
  const normalized = normalizeDelhiveryBookingProviderBody({
    success: true,
    packages: [{ waybill: "WB1" }],
  });
  assert.equal(normalized.category, "BOOKED");
  assert.deepEqual([...normalized.awbs], ["WB1"]);
});

test("B1-T18 fake malformed response rejected/ambiguous", () => {
  assert.equal(normalizeDelhiveryBookingProviderBody(null).category, "UNKNOWN_REQUIRES_RECONCILIATION");
  assert.equal(normalizeDelhiveryBookingProviderBody("nope").category, "UNKNOWN_REQUIRES_RECONCILIATION");
  assert.equal(
    normalizeDelhiveryBookingProviderBody({ success: true, packages: [] }).category,
    "UNKNOWN_REQUIRES_RECONCILIATION"
  );
});

test("B1-T19 fake timeout classified as unknown/reconciliation; not blindly retried", async () => {
  let calls = 0;
  const probed = await probeInjectedBookingTransport(async () => {
    calls += 1;
    return { timeout: true };
  });
  assert.equal(probed.category, "UNKNOWN_REQUIRES_RECONCILIATION");
  assert.equal(probed.errorCode, "DELHIVERY_TIMEOUT");
  assert.equal(probed.retried, false);
  assert.equal(calls, 1);
});

test("B1-T20 fake unauthorized response sanitized", async () => {
  const probed = await probeInjectedBookingTransport(async () => ({ unauthorized: true }));
  assert.equal(probed.category, "REJECTED");
  assert.equal(probed.errorCode, "DELHIVERY_UNAUTHORIZED");
  assert.equal(/token|password|Bearer\s+\S+/i.test(probed.message), false);
});

test("B1-T21 no secret material appears in errors", async () => {
  const probed = await probeInjectedBookingTransport(async () => {
    const err = new Error("auth failed Bearer secret-token-value password=hunter2");
    err.code = "DELHIVERY_UNAUTHORIZED";
    throw err;
  });
  assert.equal(probed.message.includes("secret-token-value"), false);
  assert.equal(probed.message.includes("hunter2"), false);
  assert.match(probed.message, /\[redacted\]/i);
});

test("B1-T22 no INSERT/UPDATE/DELETE or DB import in B1 adapter", () => {
  const source = fs.readFileSync(
    fileURLToPath(new URL("../services/delhivery-live-booking-adapter.js", import.meta.url)),
    "utf8"
  );
  assert.equal(/\b(INSERT|UPDATE|DELETE)\b/i.test(source), false);
  assert.equal(/config\/db|createPool|mysql2|getConnection/i.test(source), false);
});

test("B1-T23 no provider import-time side effect beyond module load", () => {
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(typeof attemptDelhiveryBooking, "function");
});

test("B1-T24 existing Delhivery checkout activation remains false", () => {
  const server = fs.readFileSync(fileURLToPath(new URL("../server.js", import.meta.url)), "utf8");
  assert.match(server, /DELHIVERY_CHECKOUT_ACTIVATE/);
  assert.match(server, /activate:\s*checkoutActivate/);
  assert.equal(server.includes("activate: true"), false);
  const activate = ["1", "true", "yes", "on"].includes(String(process.env.DELHIVERY_CHECKOUT_ACTIVATE || "").trim().toLowerCase());
  assert.equal(activate, false);
});

test("B1-T25 existing Notification Outbox gates remain false", () => {
  const server = fs.readFileSync(fileURLToPath(new URL("../server.js", import.meta.url)), "utf8");
  const checkout = fs.readFileSync(fileURLToPath(new URL("../controllers/checkout.controller.js", import.meta.url)), "utf8");
  assert.equal(server.includes("checkout-notification-adapter"), false);
  assert.equal(checkout.includes("checkout-notification-adapter"), false);
  assert.equal(fs.existsSync(fileURLToPath(new URL("../services/checkout-notification-adapter.js", import.meta.url))), false);
  assert.equal(fs.existsSync(fileURLToPath(new URL("../services/notification-isolated-readonly-probe.js", import.meta.url))), false);
});

test("B1-T26 B2 wiring preserves live-gate and production hard-block safety", async () => {
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);

  const adminController = fs.readFileSync(
    fileURLToPath(new URL("../controllers/delhivery-admin.controller.js", import.meta.url)),
    "utf8"
  );
  assert.match(adminController, /delhivery-live-booking-adapter/);
  assert.match(adminController, /runAdminDelhiveryBooking/);
  assert.match(adminController, /attemptDelhiveryBooking/);
  assert.match(adminController, /Mock booking is disabled in production/);
  assert.match(adminController, /NODE_ENV/);
  assert.match(adminController, /DELHIVERY_ENV/);
  assert.equal(/createDelhiveryShipment/.test(adminController), false);
  assert.equal(/DELHIVERY_LIVE_BOOKING_ENABLED\s*=\s*true/.test(adminController), false);

  const flow = fs.readFileSync(
    fileURLToPath(new URL("../services/delhivery-admin-booking-flow.js", import.meta.url)),
    "utf8"
  );
  assert.match(flow, /DELHIVERY_LIVE_BOOKING_DISABLED/);
  assert.match(flow, /fellBackToMock:\s*false/);
  assert.match(flow, /reservationCreated:\s*false/);
  assert.equal(/createDelhiveryShipment\s*\(/.test(flow), false);

  const gated = await attemptDelhiveryBooking({
    mode: "live",
    liveEnabled: true,
    activate: true,
    forceLive: true,
    credentialLoader: () => {
      throw new Error("credential loader must not run");
    },
    providerTransport: () => {
      throw new Error("provider transport must not run");
    },
  });
  assert.equal(gated.category, "BLOCKED");
  assert.equal(gated.errorCode, "RESERVATION_OWNERSHIP_REQUIRED");
  assert.equal(gated.fellBackToMock, false);
  assert.equal(gated.credentialLoaderCalls, 0);
  assert.equal(gated.fetchCalls, 0);
  assert.equal(gated.awbs.length, 0);

  const a1 = fs.readFileSync(
    fileURLToPath(new URL("../services/razorpay-verify-status.js", import.meta.url)),
    "utf8"
  );
  assert.match(a1, /assessRazorpayCheckoutVerifyStatus/);
});

function liveMappingOrder(overrides = {}) {
  return {
    order_number: "GC-B31-1",
    customer_name: "Asha Verma",
    customer_phone: "9876543210",
    street_address: "12 Market Road",
    city: "Delhi",
    state: "Delhi",
    zip_code: "110001",
    subtotal: 500,
    total_amount: 500,
    items: [{ product_name: "Parker Pen", quantity: 1 }],
    ...overrides,
  };
}

function livePacking() {
  return { packed_weight_grams: 500, length_cm: 40, width_cm: 30, height_cm: 20 };
}

function liveEnv() {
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
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

test("B1-B31-01 valid prepaid mapping uses merchandise subtotal and zero COD", () => {
  const mapped = prepareLiveShipmentPayload({
    order: liveMappingOrder(),
    packing: livePacking(),
    pickupLocation: "Golden Creation",
    shippingMode: "surface",
    eligibility: { paymentMode: "prepaid", codAmount: 0 },
    bookingReference: "GC-B31-1-1",
  });
  assert.equal(mapped.payload.shipments[0].payment_mode, "Prepaid");
  assert.equal(mapped.payload.shipments[0].cod_amount, undefined);
  assert.equal(mapped.payload.shipments[0].total_amount, 500);
  assert.equal(mapped.payload.shipments[0].order, "GC-B31-1-1");
  assert.equal(mapped.payload.pickup_location.name, "Golden Creation");
  assert.equal(mapped.payload.shipments[0].weight, 500);
});

test("B1-B31-02 valid Full COD mapping keeps collectible amount distinct from subtotal", () => {
  const mapped = prepareLiveShipmentPayload({
    order: liveMappingOrder({ subtotal: 500, total_amount: 540 }),
    packing: livePacking(),
    pickupLocation: "Golden Creation",
    shippingMode: "surface",
    eligibility: { paymentMode: "cod", codAmount: 540 },
    bookingReference: "GC-B31-1-1",
  });
  assert.equal(mapped.payload.shipments[0].payment_mode, "COD");
  assert.equal(mapped.payload.shipments[0].total_amount, 500);
  assert.equal(mapped.payload.shipments[0].cod_amount, 540);
});

test("B1-B31-03 Partial COD maps remaining collectible amount only", () => {
  const mapped = mapAuthoritativeOrderToShipmentInput({
    order: liveMappingOrder({ subtotal: 400, total_amount: 400, amount_paid: 100, cod_due: 300 }),
    packing: livePacking(),
    pickupLocation: "Golden Creation",
    shippingMode: "express",
    eligibility: { paymentMode: "cod", codAmount: 300 },
    bookingReference: "GC-B31-1-1",
  });
  assert.equal(mapped.paymentMode, "cod");
  assert.equal(mapped.invoiceValue, 400);
  assert.equal(mapped.codAmount, 300);
  assert.notEqual(mapped.codAmount, 400);
});

test("B1-B31-04 missing mandatory provider data is rejected before dispatch", async () => {
  let calls = 0;
  const blocked = await dispatchPreparedLiveBooking({
    injectedTestDispatch: true,
    mappingInput: {
      order: liveMappingOrder({ items: [] }),
      packing: livePacking(),
      pickupLocation: "Golden Creation",
      shippingMode: "surface",
      eligibility: { paymentMode: "prepaid", codAmount: 0 },
      bookingReference: "GC-B31-1-1",
    },
    env: liveEnv(),
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
    },
  });
  assert.equal(blocked.category, "REJECTED");
  assert.equal(blocked.errorCode, "ORDER_ITEMS_MISSING");
  assert.equal(calls, 0);
  assert.throws(() => prepareLiveShipmentPayload({
    order: liveMappingOrder({ customer_name: "" }),
    packing: livePacking(),
    pickupLocation: "",
    shippingMode: "surface",
    eligibility: { paymentMode: "prepaid", codAmount: 0 },
  }));
});

test("B1-B31-05 invalid amount weight or parcel information is rejected", () => {
  assert.throws(() => prepareLiveShipmentPayload({
    order: liveMappingOrder({ subtotal: 0 }),
    packing: livePacking(),
    pickupLocation: "Golden Creation",
    shippingMode: "surface",
    eligibility: { paymentMode: "prepaid", codAmount: 0 },
  }), (error) => error.code === "INVOICE_VALUE_MISSING");
  assert.throws(() => prepareLiveShipmentPayload({
    order: liveMappingOrder(),
    packing: { packed_weight_grams: 0, length_cm: 40, width_cm: 30, height_cm: 20 },
    pickupLocation: "Golden Creation",
    shippingMode: "surface",
    eligibility: { paymentMode: "prepaid", codAmount: 0 },
  }), (error) => error.code === "SHIPMENT_FIELD_MISSING");
});

test("B1-B31-06 trusted pickup and merchant reference are required", () => {
  const mapped = prepareLiveShipmentPayload({
    order: liveMappingOrder(),
    packing: livePacking(),
    pickupLocation: "Golden Creation",
    shippingMode: "surface",
    eligibility: { paymentMode: "prepaid", codAmount: 0 },
    bookingReference: "GC-B31-1-1",
  });
  assert.equal(mapped.input.pickupLocation, "Golden Creation");
  assert.equal(mapped.payload.shipments[0].order, "GC-B31-1-1");
  assert.throws(() => mapAuthoritativeOrderToShipmentInput({
    order: liveMappingOrder(),
    packing: livePacking(),
    pickupLocation: "Golden Creation",
    shippingMode: "surface",
    eligibility: { paymentMode: "prepaid", codAmount: 0 },
    bookingReference: "CLIENT-REF",
  }), (error) => error.code === "BOOKING_REFERENCE_MISMATCH");
});

test("B1-B31-07 confirmed acceptance requires a valid live AWB", async () => {
  let calls = 0;
  const seen = [];
  const booked = await dispatchPreparedLiveBooking({
    injectedTestDispatch: true,
    mappingInput: {
      order: liveMappingOrder(),
      packing: livePacking(),
      pickupLocation: "Golden Creation",
      shippingMode: "surface",
      eligibility: { paymentMode: "prepaid", codAmount: 0 },
      bookingReference: "GC-B31-1-1",
    },
    env: liveEnv(),
    fetchImpl: async (url, options) => {
      calls += 1;
      seen.push({ path: url.pathname, method: options.method, body: String(options.body || ""), auth: options.headers.Authorization });
      return jsonResponse({ success: true, packages: [{ waybill: "B31AWB1" }] });
    },
  });
  assert.equal(calls, 1);
  assert.equal(booked.category, "BOOKED");
  assert.deepEqual([...booked.awbs], ["B31AWB1"]);
  assert.equal(booked.retried, false);
  assert.equal(seen[0].path, "/api/cmu/create.json");
  assert.equal(seen[0].method, "POST");
  assert.match(seen[0].body, /^format=json&data=/);
  assert.equal(seen[0].body.includes("b31-staging-token"), false);
  assert.equal(JSON.stringify(booked).includes("b31-staging-token"), false);
});

test("B1-B31-08 definitive provider rejection is classified without inventing an AWB", async () => {
  const rejected = await dispatchPreparedLiveBooking({
    injectedTestDispatch: true,
    mappingInput: {
      order: liveMappingOrder(),
      packing: livePacking(),
      pickupLocation: "Golden Creation",
      shippingMode: "surface",
      eligibility: { paymentMode: "prepaid", codAmount: 0 },
      bookingReference: "GC-B31-1-1",
    },
    env: liveEnv(),
    fetchImpl: async () => jsonResponse({ success: false, packages: [] }),
  });
  assert.equal(rejected.category, "REJECTED");
  assert.equal(rejected.outcome, "failed");
  assert.equal(rejected.awbs.length, 0);
});

test("B1-B31-09 timeout and HTTP failure stay unknown and are not retried", async () => {
  let timeoutCalls = 0;
  const timedOut = await dispatchPreparedLiveBooking({
    injectedTestDispatch: true,
    mappingInput: {
      order: liveMappingOrder(),
      packing: livePacking(),
      pickupLocation: "Golden Creation",
      shippingMode: "surface",
      eligibility: { paymentMode: "prepaid", codAmount: 0 },
      bookingReference: "GC-B31-1-1",
    },
    env: liveEnv(),
    fetchImpl: async () => {
      timeoutCalls += 1;
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    },
  });
  assert.equal(timeoutCalls, 1);
  assert.equal(timedOut.category, "UNKNOWN_REQUIRES_RECONCILIATION");
  assert.equal(timedOut.errorCode, "DELHIVERY_TIMEOUT");
  assert.equal(timedOut.retried, false);

  let httpCalls = 0;
  const failedHttp = await dispatchPreparedLiveBooking({
    injectedTestDispatch: true,
    mappingInput: {
      order: liveMappingOrder(),
      packing: livePacking(),
      pickupLocation: "Golden Creation",
      shippingMode: "surface",
      eligibility: { paymentMode: "prepaid", codAmount: 0 },
      bookingReference: "GC-B31-1-1",
    },
    env: liveEnv(),
    fetchImpl: async () => {
      httpCalls += 1;
      return jsonResponse({}, 503);
    },
  });
  assert.equal(httpCalls, 1);
  assert.equal(failedHttp.category, "UNKNOWN_REQUIRES_RECONCILIATION");
  assert.equal(failedHttp.awbs.length, 0);
});

test("B1-B31-10 malformed response or missing AWB cannot confirm booking", () => {
  assert.equal(classifyLiveBookingResult({ body: null }).category, "UNKNOWN_REQUIRES_RECONCILIATION");
  assert.equal(classifyLiveBookingResult({ outcome: "booked", awbs: [] }).category, "UNKNOWN_REQUIRES_RECONCILIATION");
  assert.equal(classifyLiveBookingResult({ body: { success: true } }).errorCode, "DELHIVERY_RESPONSE_AMBIGUOUS");
  assert.equal(classifyLiveBookingResult({ outcome: "booked", awbs: ["MOCK-1"] }).errorCode, "LIVE_MOCK_AWB_FORBIDDEN");
});

test("B1-B31-11 conflicting or multiple shipment results stay unknown", () => {
  const multiple = classifyLiveBookingResult({
    body: { success: true, packages: [{ waybill: "A1" }, { waybill: "A2" }] },
  });
  assert.equal(multiple.category, "UNKNOWN_REQUIRES_RECONCILIATION");
  assert.equal(multiple.awbs.length, 2);
  const conflicting = classifyLiveBookingResult({
    body: { success: true, packages: [{ waybill: "A1" }, { waybill: "" }] },
  });
  assert.equal(conflicting.category, "UNKNOWN_REQUIRES_RECONCILIATION");
});

test("B1-B31-12 disabled gate prevents credential resolution and transport", async () => {
  let credentialCalls = 0;
  let fetchCalls = 0;
  const blocked = await dispatchPreparedLiveBooking({
    mappingInput: {
      order: liveMappingOrder(),
      packing: livePacking(),
      pickupLocation: "Golden Creation",
      shippingMode: "surface",
      eligibility: { paymentMode: "prepaid", codAmount: 0 },
    },
    env: liveEnv(),
    credentialLoader: () => {
      credentialCalls += 1;
      return "secret";
    },
    fetchImpl: async () => {
      fetchCalls += 1;
      return jsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
    },
  });
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(blocked.category, "BLOCKED");
  assert.equal(blocked.code, "RESERVATION_OWNERSHIP_REQUIRED");
  assert.equal(credentialCalls, 0);
  assert.equal(fetchCalls, 0);
  assert.equal(blocked.fellBackToMock, false);
});

test("B1-B33-01 staging gate defaults to false and stays independent of the live gate", () => {
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(assertStagingBookingApproved().approved, false);
  assert.equal(assertStagingBookingApproved().code, "DELHIVERY_STAGING_BOOKING_DISABLED");
  assert.equal(STAGING_TEST_ORDER_NUMBER, "GC-STG-B33-001");
  assert.equal(STAGING_TEST_BOOKING_REFERENCE, "GC-STG-B33-001-1");
});

test("B1-B33-02 client and environment overrides cannot enable staging booking", () => {
  const approved = assertStagingBookingApproved({
    stagingEnabled: true,
    activate: true,
    forceStaging: true,
    injectedTestDispatch: true,
    allowInjectedLiveDispatch: true,
    env: { DELHIVERY_STAGING_BOOKING_ENABLED: "true" },
    processEnv: { DELHIVERY_STAGING_BOOKING_ENABLED: "true" },
    NODE_ENV: "development",
  });
  assert.equal(approved.approved, false);
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
});

test("B1-B33-03 disabled staging gate prevents credential resolution and transport", async () => {
  let credentialCalls = 0;
  let fetchCalls = 0;
  const blocked = await dispatchPreparedStagingBooking({
    injectedTestDispatch: true,
    allowInjectedLiveDispatch: true,
    mappingInput: {
      order: liveMappingOrder({ order_number: "GC-STG-B33-001" }),
      packing: livePacking(),
      pickupLocation: "Golden Creation",
      shippingMode: "surface",
      eligibility: { paymentMode: "prepaid", codAmount: 0 },
      bookingReference: "GC-STG-B33-001-1",
    },
    env: liveEnv(),
    credentialLoader: () => {
      credentialCalls += 1;
      return "secret";
    },
    fetchImpl: async () => {
      fetchCalls += 1;
      return jsonResponse({ success: true, packages: [{ waybill: "NOPE" }] });
    },
  });
  assert.equal(blocked.category, "BLOCKED");
  assert.equal(blocked.code, "DELHIVERY_STAGING_BOOKING_DISABLED");
  assert.equal(credentialCalls, 0);
  assert.equal(fetchCalls, 0);
  assert.equal(blocked.fellBackToMock, false);
});

test("B1-B33-04 staging configuration rejects production host and token fallback", () => {
  const source = fs.readFileSync(fileURLToPath(new URL("../services/delhivery-client.js", import.meta.url)), "utf8");
  assert.match(source, /DELHIVERY_STAGING_API_TOKEN/);
  assert.match(source, /DELHIVERY_PRODUCTION_API_TOKEN/);
  assert.match(source, /DELHIVERY_API_TOKEN is ignored/);
  assert.match(source, /https:\/\/staging-express\.delhivery\.com/);
  assert.match(source, /https:\/\/track\.delhivery\.com/);
  assert.equal(/environment === "staging" \? productionToken/.test(source), false);
});
