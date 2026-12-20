import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE } from "../services/delhivery-production-quote.js";
import { SHIPPING_CHARGE_PATH } from "../services/delhivery-shipping-cost.js";
import { PINCODE_PATH } from "../services/delhivery-serviceability.js";
import { checkoutShippingDecision, resolveCodPinEligibility } from "../services/payment-policy.js";
import {
  createCheckoutDelhiveryFetch,
} from "../services/checkout-delhivery-fetch.js";
import { prepareProductionCheckoutStartup } from "../services/checkout-production-startup.js";
import {
  createSurfaceCheckoutQuoteProvider,
  getSurfaceCheckoutRegistration,
  resetSurfaceCheckoutRegistration,
} from "../services/delhivery-surface-checkout-provider.js";
import { createGuardedPinServiceabilityProvider } from "../services/checkout-pin-serviceability.js";
import { resolveCheckoutCommercialShipping } from "../services/delhivery-checkout-quote.js";

const NOW = Date.parse("2026-12-11T08:00:00.000Z");
const CHARGE = SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE.chargeRecord;
const TOKEN = "checkout-fetch-token-not-for-logs";
const ENV = {
  DELHIVERY_ENABLED: "true",
  DELHIVERY_CHECKOUT_ENABLED: "true",
  DELHIVERY_ENV: "production",
  DELHIVERY_PRODUCTION_API_TOKEN: TOKEN,
  DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
  DELHIVERY_ORIGIN_PIN: "122011",
  DELHIVERY_PICKUP_LOCATION: "G-38, BAANI THE ADDRESS SHOPING ARCADE,",
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  NODE_ENV: "production",
};

function chargeUrl() {
  return `https://track.delhivery.com${SHIPPING_CHARGE_PATH}?md=S&o_pin=122011&d_pin=476001`;
}

function pinUrl() {
  return `https://track.delhivery.com${PINCODE_PATH}?filter_codes=476001`;
}

function okResponse(body) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  };
}

test("startup passes the guarded fetch and does not call it while activation is off", async () => {
  resetSurfaceCheckoutRegistration();
  const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../server.js"), "utf8");
  assert.equal(server.includes("DELHIVERY_CHECKOUT_ACTIVATE"), true);
  assert.equal(server.includes("activate: true"), false);
  assert.equal(server.includes("createCheckoutDelhiveryFetch()"), true);
  assert.equal(server.includes("registerSurfaceCheckoutProvider"), false);
  let calls = 0;
  const fetchImpl = createCheckoutDelhiveryFetch({
    networkImpl: async () => {
      calls += 1;
      throw new Error("network");
    },
  });
  const withheld = prepareProductionCheckoutStartup({ env: ENV, activate: false, fetchImpl });
  const flagsOff = prepareProductionCheckoutStartup({
    env: { ...ENV, DELHIVERY_ENABLED: "false", DELHIVERY_CHECKOUT_ENABLED: "false" },
    activate: true,
    fetchImpl,
  });
  const incomplete = prepareProductionCheckoutStartup({
    env: { ...ENV, DELHIVERY_PRODUCTION_API_TOKEN: "" },
    activate: true,
    fetchImpl,
  });
  const missing = prepareProductionCheckoutStartup({ env: ENV, activate: true });
  const untrusted = prepareProductionCheckoutStartup({
    env: ENV,
    activate: true,
    fetchImpl: async () => { throw new Error("open fetch"); },
  });
  assert.equal(withheld.registered, false);
  assert.equal(withheld.reason, "source_activation_disabled");
  assert.equal(flagsOff.reason, "flags_required");
  assert.equal(incomplete.reason, "source_activation_disabled");
  assert.equal(missing.reason, "source_activation_disabled");
  assert.equal(untrusted.reason, "source_activation_disabled");
  assert.equal(calls, 0);
  assert.equal(getSurfaceCheckoutRegistration(), null);
  const legacy = checkoutShippingDecision({
    deliveryMethod: "Standard",
    subtotal: 999,
    merchandiseAfterDiscount: 999,
    delhiveryCheckoutEnabled: false,
  });
  assert.equal(legacy.fee, 99);
  assert.equal(legacy.shippingQuoteRequired, false);
});

test("Surface charge and PIN serviceability are separate allowed GET requests", async () => {
  const calls = [];
  const fetchImpl = createCheckoutDelhiveryFetch({
    networkImpl: async (url) => {
      calls.push(String(url));
      if (String(url).includes(PINCODE_PATH)) {
        return okResponse({
          delivery_codes: [{
            postal_code: {
              pin: "476001",
              pre_paid: "Y",
              cod: "N",
              pickup: "Y",
              embargo: "N",
              covid_zone: "Green",
            },
          }],
        });
      }
      return okResponse([{ ...CHARGE, quoted_at: new Date(NOW - 60 * 1000).toISOString() }]);
    },
  });
  const prepared = createSurfaceCheckoutQuoteProvider({
    env: ENV,
    fetchImpl,
    now: () => NOW,
    serviceabilityEvidence: {
      source: "delhivery-pin",
      checkedAt: new Date(NOW).toISOString(),
      originPin: "122011",
      destinationPin: "476001",
      paymentMode: "prepaid",
      expiresAt: new Date(NOW + 15 * 60 * 1000).toISOString(),
      prepaid: true,
      embargo: false,
      temporaryRestriction: false,
    },
  });
  const quoted = await resolveCheckoutCommercialShipping({
    mode: "surface",
    destinationPin: "476001",
    merchandiseAfterDiscount: 999,
    chargeableWeightGrams: 500,
    paymentMode: "Full Online",
    cartItems: [{ productId: 11, variantId: 0, quantity: 1, itemType: "product" }],
    parcel: { packagingId: "BOX-S", measurementVersion: 2, packagingWeight: 20, packedDimensions: { length: 20, width: 15, height: 10, unit: "cm" } },
  }, { quoteProvider: prepared.quoteProvider, env: ENV, now: () => NOW });
  assert.equal(quoted.ok, true);
  assert.equal(quoted.customerShipping, "99.00");
  assert.equal(quoted.gcContribution, "-56.26");
  assert.equal(calls.some((url) => url.includes(SHIPPING_CHARGE_PATH)), true);
  assert.equal(calls.some((url) => url.includes(PINCODE_PATH)), false);

  const pins = createGuardedPinServiceabilityProvider({ env: ENV, fetchImpl });
  const checked = await pins.provider({ originPin: "122011", destinationPin: "476001", nowMs: NOW });
  assert.equal(checked.ok, true);
  assert.equal(checked.evidence.source, "delhivery-pin");
  assert.equal(checked.evidence.prepaid, true);
  assert.equal(calls.some((url) => url.includes(PINCODE_PATH)), true);
  const cod = resolveCodPinEligibility({
    pin: "476001",
    eligiblePins: ["122011"],
    providerServiceability: { prepaid: true },
  });
  assert.equal(cod.verifiedForCod, false);
  assert.equal(cod.providerServiceabilityAccepted, false);
});

test("disallowed endpoints, hosts, methods, and redirects never leave the guard", async () => {
  let calls = 0;
  const fetchImpl = createCheckoutDelhiveryFetch({
    networkImpl: async () => {
      calls += 1;
      return { status: 302, ok: false, headers: { get: () => "https://evil.example/steal" }, text: async () => TOKEN };
    },
  });
  const refused = [
    ["https://track.delhivery.com/api/cmu/create.json", "GET"],
    ["https://track.delhivery.com/fm/request/new/", "GET"],
    ["https://track.delhivery.com/waybill/api/bulk/json/", "GET"],
    ["https://track.delhivery.com/api/v1/packages/json/", "GET"],
    ["https://track.delhivery.com/api/p/update", "GET"],
    ["https://track.delhivery.com/api/p/packing_slip", "GET"],
    ["https://evil.example/api/kinko/v1/invoice/charges/.json", "GET"],
    ["http://track.delhivery.com/api/kinko/v1/invoice/charges/.json", "GET"],
    [chargeUrl(), "POST"],
  ];
  for (const [url, method] of refused) {
    await assert.rejects(fetchImpl(url, { method, headers: { Authorization: `Token ${TOKEN}` } }), (error) => {
      assert.equal(String(error.message).includes(TOKEN), false);
      assert.equal(String(error.stack).includes(TOKEN), false);
      return true;
    });
  }
  assert.equal(calls, 0);
  await assert.rejects(fetchImpl(pinUrl(), { method: "GET", headers: { Authorization: `Token ${TOKEN}` } }), (error) => {
    assert.equal(error.code, "CHECKOUT_REDIRECT_FORBIDDEN");
    assert.equal(String(error.message).includes(TOKEN), false);
    return true;
  });
  assert.equal(calls, 1);
  assert.throws(() => createCheckoutDelhiveryFetch({ body: { fetch: globalThis.fetch } }), { code: "CHECKOUT_REQUEST_FETCH_FORBIDDEN" });
  const source = fs.readFileSync(fileURLToPath(new URL("../services/checkout-delhivery-fetch.js", import.meta.url)), "utf8");
  assert.equal(source.includes("console."), false);
});
