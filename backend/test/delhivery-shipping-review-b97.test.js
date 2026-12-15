import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { createDelhiveryAdminHandlers } from "../controllers/delhivery-admin.controller.js";
import { DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, DELHIVERY_LIVE_BOOKING_ENABLED } from "../services/delhivery-live-booking-adapter.js";
import { checkoutEnabled } from "../services/delhivery-shipping-policy.js";
import { packedCartonChargeableWeight } from "../services/delhivery-shipping-cost.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY } from "../services/delhivery-serviceability.js";

const ORIGIN = "122011";
const DESTINATION = "600028";
const PICKUP = REGISTERED_DELHIVERY_PICKUP_FACILITY;

function productionEnv() {
  return {
    NODE_ENV: "production",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "production",
    DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
    DELHIVERY_PRODUCTION_API_TOKEN: "fake-production-token",
    DELHIVERY_STAGING_API_TOKEN: "fake-staging-token",
    DELHIVERY_ORIGIN_PIN: ORIGIN,
    DELHIVERY_PICKUP_LOCATION: PICKUP,
    DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
    DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
    DELHIVERY_TIMEOUT_MS: "10000",
  };
}

function order(extra = {}) {
  return {
    id: 106,
    order_number: "106",
    customer_name: "A Buyer",
    customer_phone: "9876543210",
    customer_email: "buyer@example.com",
    street_address: "12 Market Road",
    city: "Chennai",
    state: "Tamil Nadu",
    zip_code: DESTINATION,
    payment_method: "Full Online",
    payment_status: "Paid",
    amount_paid: 1100,
    cod_due: 0,
    shipping_fee: 40,
    order_status: "Processing",
    delivery_method: "Standard",
    ...extra,
  };
}

function packing(extra = {}) {
  return { packed_weight_grams: 250, length_cm: 20, width_cm: 10, height_cm: 5, ...extra };
}

function pinBody(extra = {}) {
  return {
    delivery_codes: [{
      postal_code: {
        pin: DESTINATION,
        pre_paid: "Y",
        cod: "Y",
        pickup: "Y",
        remarks: "",
        covid_zone: "G",
        ...extra,
      },
    }],
  };
}

function chargeBody() {
  return [{ total_amount: 80, gross_amount: 65.6, tax_data: { CGST: 7.2, SGST: 7.2 }, zone: "D" }];
}

function response() {
  return { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
}

async function review({ mode = "surface", orderRow = order(), packingRow = packing(), env = productionEnv(), query = {}, fetchImpl, serviceabilityNow } = {}) {
  const calls = [];
  const statements = [];
  const handlers = createDelhiveryAdminHandlers({
    env,
    serviceabilityNow,
    fetchImpl: fetchImpl || (async (url) => {
      const target = String(url);
      calls.push(target);
      const pin = new URL(target, "https://track.delhivery.com").searchParams.get("filter_codes") || DESTINATION;
      const body = target.includes("/invoice/charges/") ? chargeBody() : pinBody({ pin });
      return { ok: true, status: 200, url: target, text: async () => JSON.stringify(body) };
    }),
    query: async (sql) => {
      statements.push(sql);
      if (sql.includes("FROM orders")) return [orderRow];
      if (sql.includes("payment_settings")) return [{ eligible_pins: "110001,600028" }];
      if (sql.includes("packing_saved")) return packingRow ? [packingRow] : [];
      return [];
    },
  });
  const preview = response();
  await handlers.preview({
    admin: { id: 1, role: "super admin", permissions: ["shipping"] },
    query: { orderNumber: orderRow.order_number, parcel: "1", mode, ...query },
  }, preview);
  return { preview, calls, statements };
}

test("a surface review quotes the saved carton and stays read only", async () => {
  const { preview, calls, statements } = await review({ mode: "surface" });
  const body = preview.body;
  assert.equal(body.reviewComplete, true);
  assert.equal(body.shippingMode, "surface");
  assert.equal(body.originPin, ORIGIN);
  assert.equal(body.destinationPin, DESTINATION);
  assert.equal(body.serviceability, "Fresh");
  assert.equal(body.prepaidEligible, true);
  assert.equal(body.paymentMode, "prepaid");
  assert.equal(body.actualPackedWeightGrams, 250);
  assert.equal(body.volumetricWeightGrams, 200);
  assert.equal(body.chargeableWeightGrams, 250);
  assert.equal(body.estimatedCourierCharge, 80);
  assert.equal(body.gst, 14.4);
  assert.equal(body.customerShippingCollected, 40);
  assert.equal(body.estimatedShippingExpense, 40);
  assert.equal(typeof body.quotedAt, "string");
  assert.equal(body.bookingReadiness, "quote-ready");
  assert.equal(body.bookingAuthorized, false);
  assert.equal(body.bookingEnabled, false);
  assert.equal(body.changesOrder, false);
  assert.equal(body.routeVerified, false);
  assert.equal(body.finalBilledExpense, null);
  assert.equal(calls.some((url) => url.includes("md=S") && url.includes("cgm=250") && url.includes(`o_pin=${ORIGIN}`) && url.includes(`d_pin=${DESTINATION}`) && url.includes("pt=Pre-paid")), true);
  assert.equal(calls.some((url) => url.includes("/api/cmu/create.json")), false);
  assert.equal(statements.some((sql) => /\b(update|insert|delete)\b/i.test(sql)), false);
  assert.equal(JSON.stringify(body).includes("fake-production-token"), false);
});

test("an express review uses the express mode and the same chargeable weight", async () => {
  const { preview, calls } = await review({ mode: "express" });
  assert.equal(preview.body.reviewComplete, true);
  assert.equal(preview.body.shippingMode, "express");
  assert.equal(preview.body.chargeableWeightGrams, 250);
  assert.equal(calls.some((url) => url.includes("md=E") && url.includes("cgm=250")), true);
});

test("chargeable weight uses the saved carton and the volumetric divisor", () => {
  const weight = packedCartonChargeableWeight({ weightGrams: 250, lengthCm: 20, widthCm: 15, heightCm: 10, divisor: 5000 });
  assert.equal(weight.actualWeightGrams, 250);
  assert.equal(weight.volumetricWeightGrams, 600);
  assert.equal(weight.chargeableWeightGrams, 600);
});

test("a COD review maps the stored balance without inventing a rate", async () => {
  const { preview, calls } = await review({
    orderRow: order({ payment_method: "Full COD", payment_status: "Pending", cod_due: 1100, amount_paid: 0, zip_code: "110001" }),
  });
  assert.equal(preview.body.reviewComplete, true);
  assert.equal(preview.body.paymentMode, "cod");
  assert.equal(preview.body.codAmount, 1100);
  assert.equal(preview.body.codEligible, true);
  assert.equal(preview.body.destinationPin, "110001");
  assert.equal(calls.some((url) => url.includes("pt=COD") && url.includes("d_pin=110001")), true);
});

test("missing packing does not call the rate API", async () => {
  const { preview, calls } = await review({ packingRow: null });
  assert.equal(preview.body.reviewComplete, false);
  assert.equal(preview.body.reviewError, "PACKED_MEASUREMENTS_MISSING");
  assert.equal(preview.body.estimatedCourierCharge, null);
  assert.equal(preview.body.chargeableWeightGrams, null);
  assert.equal(calls.some((url) => url.includes("/invoice/charges/")), false);
});

test("invalid or stale serviceability does not call the rate API", async () => {
  const invalid = await review({
    fetchImpl: async (url) => ({
      ok: true,
      status: 200,
      url: String(url),
      text: async () => JSON.stringify(pinBody({ remarks: "Embargo" })),
    }),
  });
  assert.equal(invalid.preview.body.reviewComplete, false);
  assert.equal(invalid.calls.some((url) => url.includes("/invoice/charges/")), false);
  const stale = await review({ serviceabilityNow: () => Date.now() - (10 * 60 * 1000) });
  assert.equal(stale.preview.body.reviewComplete, false);
  assert.equal(stale.preview.body.reviewError, "SERVICEABILITY_UNAVAILABLE");
  assert.equal(stale.calls.some((url) => url.includes("/invoice/charges/")), false);
});

test("a provider quote failure is shown and is not a successful review", async () => {
  const { preview, calls } = await review({
    fetchImpl: async (url) => {
      const target = String(url);
      if (target.includes("/invoice/charges/")) return { ok: false, status: 503, url: target, text: async () => "" };
      return { ok: true, status: 200, url: target, text: async () => JSON.stringify(pinBody()) };
    },
  });
  assert.equal(preview.body.reviewComplete, false);
  assert.equal(preview.body.reviewError, "DELHIVERY_UNAVAILABLE");
  assert.equal(preview.body.estimatedCourierCharge, null);
  assert.equal(preview.body.gst, null);
  assert.equal(preview.body.bookingAuthorized, false);
  assert.equal(calls.some((url) => url.includes("/api/cmu/create.json")), false);
});

test("a changed packed weight invalidates the review before another quote", async () => {
  const { preview, calls } = await review({ query: { weightGrams: "999", lengthCm: "20", widthCm: "10", heightCm: "5" } });
  assert.equal(preview.body.reviewComplete, false);
  assert.equal(preview.body.reviewError, "PACKING_CHANGED");
  assert.equal(calls.some((url) => url.includes("/invoice/charges/")), false);
});

test("production hides mock controls and keeps checkout and polling off", () => {
  const handlers = createDelhiveryAdminHandlers({ env: productionEnv(), query: async () => [] });
  const status = response();
  handlers.status({}, status);
  assert.equal(status.body.mockControlsVisible, false);
  assert.equal(status.body.authorizedBookingOrderNumber, "108");
  const staging = response();
  createDelhiveryAdminHandlers({
    env: { ...productionEnv(), NODE_ENV: "development", DELHIVERY_ENV: "staging" },
    query: async () => [],
  }).status({}, staging);
  assert.equal(staging.body.mockControlsVisible, true);
  const orderDetail = fs.readFileSync(new URL("../../saas-panel/src/pages/OrderDetail.jsx", import.meta.url), "utf8");
  const management = fs.readFileSync(new URL("../../saas-panel/src/pages/DelhiveryManagement.jsx", import.meta.url), "utf8");
  assert.match(orderDetail, /mockControlsVisible \? <button/);
  assert.match(orderDetail, /Book mock shipment/);
  assert.match(orderDetail, /Open TEST ONLY label/);
  assert.match(orderDetail, /reviewFingerprint/);
  assert.match(orderDetail, /setBookingPreview\(null\)/);
  assert.match(orderDetail, /Save packing, review serviceability and shipping charges, book the shipment, generate the AWB, print the shipping label, then track the shipment/);
  assert.match(orderDetail, /authorizedBookingOrderNumber/);
  assert.match(management, /status\?\.mockControlsVisible === true \? <button/);
  assert.match(management, /Book mock shipment/);
  assert.match(management, /Print TEST ONLY label/);
  assert.match(management, /status\?\.labelExecutionEnabled === true \?/);
  assert.equal(DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, "108");
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(checkoutEnabled({}), false);
  const server = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  assert.equal(server.includes("runTrackingCycle"), false);
});
