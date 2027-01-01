import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createCheckoutDelhiveryFetch } from "../services/checkout-delhivery-fetch.js";
import { prepareProductionCheckoutStartup } from "../services/checkout-production-startup.js";
import {
  getSurfaceCheckoutRegistration,
  resetSurfaceCheckoutRegistration,
} from "../services/delhivery-surface-checkout-provider.js";
import {
  assessPrivatePilotQuoteConfig,
  getPrivatePilotQuoteRegistration,
  preparePrivatePilotQuoteStartup,
  readPrivatePilotQuoteTransport,
  resetPrivatePilotQuoteRegistration,
} from "../services/delhivery-checkout-shipping-pilot-quote.js";
import { previewCheckoutShippingPilotQuote } from "../services/delhivery-checkout-shipping-pilot-preview.js";
import {
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
} from "../services/delhivery-shipping-policy.js";
import { resolveCheckoutCommercialShipping } from "../services/delhivery-checkout-quote.js";

const ENV = {
  DELHIVERY_ENABLED: "true",
  DELHIVERY_CHECKOUT_ENABLED: "false",
  DELHIVERY_ENV: "production",
  DELHIVERY_PRODUCTION_API_TOKEN: "fixture-token",
  DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
  DELHIVERY_ORIGIN_PIN: "122011",
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID: "161",
  NODE_ENV: "production",
};

const serverSource = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../server.js"), "utf8");
const controllerSource = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../controllers/checkout.controller.js"),
  "utf8"
);

function trustedFetch(calls) {
  return createCheckoutDelhiveryFetch({
    networkImpl: async (url) => {
      calls.push(String(url));
      return {
        ok: true,
        status: 200,
        headers: { get: () => null },
        text: async () => JSON.stringify([{
          charge_DL: 193.45,
          gross_amount: 193.45,
          total_amount: 228.27,
          tax_data: { IGST: 34.82 },
          zone: "C2",
          charged_weight: 2170,
        }]),
      };
    },
  });
}

test("quote-only pilot registration reuses the guarded adapter while global checkout stays off", () => {
  resetSurfaceCheckoutRegistration();
  resetPrivatePilotQuoteRegistration();
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  assert.equal(serverSource.includes("preparePrivatePilotQuoteStartup"), true);
  assert.equal(serverSource.includes("prepareProductionCheckoutStartup"), true);
  assert.equal(serverSource.includes("activate: true"), false);
  assert.equal(controllerSource.includes("readPrivatePilotQuoteTransport"), true);
  assert.equal(controllerSource.includes("checkoutQuoteOptions("), true);
  const pilotHandler = controllerSource.slice(
    controllerSource.indexOf("export async function createCheckoutShippingPilotQuote"),
    controllerSource.indexOf("export async function createCheckoutShippingPilotPaymentPreview")
  );
  assert.match(pilotHandler, /readPrivatePilotQuoteTransport/);
  assert.equal(pilotHandler.includes("checkoutQuoteOptions()"), false);
  assert.equal(assessPrivatePilotQuoteConfig(ENV).ok, true);

  const calls = [];
  const fetchImpl = trustedFetch(calls);
  const checkout = prepareProductionCheckoutStartup({ env: ENV, activate: false, fetchImpl });
  const pilot = preparePrivatePilotQuoteStartup({ env: ENV, fetchImpl });
  assert.equal(checkout.registered, false);
  assert.equal(checkout.reason, "flags_required");
  assert.equal(getSurfaceCheckoutRegistration(), null);
  assert.equal(pilot.registered, true);
  assert.equal(pilot.quoteOnly, true);
  assert.equal(pilot.booksShipment, false);
  assert.equal(pilot.orderCreationAllowed, false);
  assert.equal(pilot.paymentInitiationAllowed, false);
  assert.equal(pilot.automaticPickup, false);
  assert.equal(getPrivatePilotQuoteRegistration()?.quoteOnly, true);
  assert.equal(readPrivatePilotQuoteTransport().fetchImpl, fetchImpl);
  assert.equal(typeof readPrivatePilotQuoteTransport().serviceabilityProvider, "function");
  assert.equal(calls.length, 0);
});

test("quote-only registration fails closed for unsafe startup inputs and checkout activation", () => {
  resetPrivatePilotQuoteRegistration();
  const fetchImpl = trustedFetch([]);
  assert.equal(preparePrivatePilotQuoteStartup({ env: ENV, fetchImpl: globalThis.fetch }).reason, "global_fetch_forbidden");
  assert.equal(preparePrivatePilotQuoteStartup({ env: ENV, fetchImpl, body: { register: true } }).reason, "request_registration_forbidden");
  assert.equal(preparePrivatePilotQuoteStartup({ env: ENV, fetchImpl: async () => ({}) }).reason, "fetch_untrusted");
  assert.equal(
    preparePrivatePilotQuoteStartup({
      env: { ...ENV, DELHIVERY_CHECKOUT_ENABLED: "true" },
      fetchImpl,
    }).reason,
    "global_checkout_must_stay_off"
  );
  assert.equal(
    preparePrivatePilotQuoteStartup({
      env: { ...ENV, DELHIVERY_ENABLED: "false" },
      fetchImpl,
    }).reason,
    "config_incomplete"
  );
  assert.equal(getPrivatePilotQuoteRegistration(), null);
});

test("authorized quote-only fetch can price Surface and Express without booking", async () => {
  const calls = [];
  const fetchImpl = trustedFetch(calls);
  const surface = await resolveCheckoutCommercialShipping({
    mode: "surface",
    destinationPin: "711106",
    merchandiseAfterDiscount: 7,
    chargeableWeightGrams: 2170,
    paymentMode: "prepaid",
  }, { fetchImpl, env: ENV });
  const express = await resolveCheckoutCommercialShipping({
    mode: "express",
    destinationPin: "711106",
    merchandiseAfterDiscount: 7,
    chargeableWeightGrams: 2170,
    paymentMode: "prepaid",
    surfaceCost: surface.courierCharge,
  }, { fetchImpl, env: ENV });
  assert.equal(surface.ok, true);
  assert.equal(express.ok, true);
  assert.equal(surface.booksShipment, false);
  assert.equal(express.booksShipment, false);
  assert.equal(calls.length, 2);
  assert.equal(calls.every((url) => url.includes("/api/kinko/v1/invoice/charges/.json")), true);
  assert.equal(calls.some((url) => /cmu\/create|fm\/request|waybill/i.test(url)), false);
});

test("unauthorized private pilot requests still make zero provider calls", async () => {
  const calls = { count: 0 };
  await assert.rejects(
    () => previewCheckoutShippingPilotQuote({
      items: [{ productId: 4260, quantity: 1 }],
      customer: { state: "Haryana", city: "Gurugram", zipCode: "122001", phoneNumber: "9811111111" },
    }, null, {
      authenticatedCustomer: true,
      customerId: 166,
      approvedCustomerId: 161,
      env: ENV,
      fetchImpl: async () => {
        calls.count += 1;
        throw new Error("provider should not be called");
      },
    }),
    (error) => error.statusCode === 403 && error.reason === "customer_not_authorized"
  );
  assert.equal(calls.count, 0);
});
