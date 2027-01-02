import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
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

const NOW = Date.parse("2026-12-16T06:00:00.000Z");
const PICKUP = REGISTERED_DELHIVERY_PICKUP_FACILITY;

function admin() {
  return { id: 7, role: "operations", permissions: ["shipping"] };
}

function productionEnv(overrides = {}) {
  return {
    NODE_ENV: "production",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "production",
    DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
    DELHIVERY_PRODUCTION_API_TOKEN: "fake-production-token-f23",
    DELHIVERY_STAGING_API_TOKEN: "fake-staging-token-f23",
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
    items: [{ product_name: "SKU 40457", quantity: 1, sku: "40457" }],
  };
}

function packing108() {
  return {
    packed_weight_grams: 300,
    length_cm: 22,
    width_cm: 10,
    height_cm: 6,
  };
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
    checkedAt: new Date(NOW - 60_000).toISOString(),
  };
}

function fakeQuoteTransport() {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method || "GET" });
    if (String(url).includes("/invoice/charges/")) {
      return {
        ok: true,
        status: 200,
        url: String(url),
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
      text: async () => JSON.stringify({ success: true, packages: [{ waybill: "FAKE108QUOTE01" }] }),
    };
  };
  return { fetchImpl, calls };
}

function baseDeps(overrides = {}) {
  return {
    now: () => NOW,
    controlledProductionBooking: true,
    singleOrderBookingEnabled: true,
    authorizedBookingOrderNumber: "108",
    isolatedFakeBooking: ISOLATED_FAKE_BOOKING,
    providerEnv: productionEnv(),
    // Controlled live fails closed before reserve without a trusted reservation repository.
    runTransaction: async (work) => work(async () => []),
    readConfig: () => ({ pickupLocation: PICKUP, originPin: "122001" }),
    loadOrder: async () => order108(),
    loadPacking: async () => packing108(),
    loadBookings: async () => [],
    loadAttempts: async () => [],
    loadEligiblePins: async () => "122001",
    resolveServerServiceability: async () => routeEvidence(),
    ...overrides,
  };
}

test("F23 production postBookShipment wires providerTransport for fresh quotes", () => {
  assert.match(controllerSource, /export function buildProductionPostBookShipmentDeps/);
  assert.match(controllerSource, /createServerOwnedProductionFetch\(env\)/);
  assert.match(controllerSource, /Fresh pre-reservation quote requires the same server-owned production transport/);
  assert.match(bookingHandler, /buildProductionPostBookShipmentDeps\(/);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, "108");
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
});

test("F23 unusable quote transport fails closed before reservation", async () => {
  const result = await runAdminDelhiveryBooking({
    admin: admin(),
    env: { DELHIVERY_ENV: "production", NODE_ENV: "production" },
    body: { bookingMode: "live", mode: "surface", orderNumber: "108" },
  }, baseDeps({
    // globalThis.fetch is rejected; empty production token also prevents server-owned fallback.
    providerTransport: globalThis.fetch,
    providerEnv: productionEnv({ DELHIVERY_PRODUCTION_API_TOKEN: "" }),
    reserve: async () => {
      throw new Error("reserve must not run when quote transport is unavailable");
    },
  }));
  assert.equal(result.httpStatus, 422);
  assert.ok(
    result.body.code === "QUOTE_TRANSPORT_REQUIRED" || result.body.code === "DELHIVERY_PRODUCTION_TOKEN_MISSING",
    `expected fail-closed quote/config code, got ${result.body.code}`,
  );
  assert.equal(result.body.reservationCreated, false);
  assert.equal(result.counters.reserveCalls, 0);
});

test("F23 controller-style providerTransport clears QUOTE_TRANSPORT_REQUIRED for Order 108 Surface COD packing (fake-only)", async () => {
  const transport = fakeQuoteTransport();
  let reserveCalls = 0;
  const result = await runAdminDelhiveryBooking({
    admin: admin(),
    env: { DELHIVERY_ENV: "production", NODE_ENV: "production" },
    body: { bookingMode: "live", mode: "surface", orderNumber: "108" },
  }, baseDeps({
    // Mirror production postBookShipment wiring: server-owned-style transport for the fresh quote.
    providerTransport: transport.fetchImpl,
    reserve: async () => {
      reserveCalls += 1;
      return {
        status: 201,
        shipmentId: 9001,
        attemptId: 9002,
        bookingReference: "108-1",
        orderId: 108,
        ownerId: 7,
        orderNumber: "108",
        packedWeightGrams: 300,
        lengthCm: 22,
        widthCm: 10,
        heightCm: 6,
        packingReloaded: true,
        decision: { paymentMode: "cod", codAmount: 2425 },
      };
    },
    finishWithGuards: async ({ classified }) => ({
      httpStatus: classified?.outcome === "booked" ? 201 : 409,
      bookingStatus: classified?.outcome === "booked" ? "booked" : "reconciliation_required",
      awbNumber: classified?.awbs?.[0] || null,
      code: classified?.errorCode || "",
      duplicateProtectionRetained: true,
      persistenceOutcome: classified?.outcome === "booked" ? "confirmed" : "unconfirmed",
    }),
  }));

  assert.notEqual(result.body.code, "QUOTE_TRANSPORT_REQUIRED", `unexpected code ${result.body.code}`);
  assert.ok(
    transport.calls.some((call) => call.url.includes("/invoice/charges/")),
    `fresh quote must invoke invoice charges transport; code=${result.body.code} calls=${JSON.stringify(transport.calls)}`,
  );
  assert.ok(reserveCalls >= 1 || result.httpStatus === 201 || result.httpStatus === 409);
});
