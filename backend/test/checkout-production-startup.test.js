import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE } from "../services/delhivery-production-quote.js";
import {
  assertCheckoutPaymentReconciliation,
  resolveCheckoutCommercialShipping,
  serverCheckoutSnapshotForOrder,
} from "../services/delhivery-checkout-quote.js";
import { assertRazorpayInitiation } from "../services/razorpay-checkout-transport.js";
import { razorpayAmountPaise } from "../services/checkout-totals.js";
import { planCapturedPayment } from "../services/payment-finalizer.js";
import { resolveCodPinEligibility } from "../services/payment-policy.js";
import {
  extractCartPackagingScopes,
  revalidateServerPackagingAssignment,
} from "../services/packaging-eligibility.js";
import {
  assertCheckoutQuoteRequestAllowed,
  createSurfaceCheckoutQuoteProvider,
  getSurfaceCheckoutRegistration,
  resetSurfaceCheckoutRegistration,
} from "../services/delhivery-surface-checkout-provider.js";
import {
  createGuardedPinServiceabilityProvider,
  mapPinCheckToCheckoutEvidence,
} from "../services/checkout-pin-serviceability.js";
import {
  assessProductionCheckoutConfig,
  prepareProductionCheckoutStartup,
} from "../services/checkout-production-startup.js";

const NOW = Date.parse("2026-12-11T08:00:00.000Z");
const CHARGE = SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE.chargeRecord;
const ENV = {
  DELHIVERY_ENABLED: "true",
  DELHIVERY_CHECKOUT_ENABLED: "true",
  DELHIVERY_ENV: "production",
  DELHIVERY_PRODUCTION_API_TOKEN: "fixture-token",
  DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
  DELHIVERY_ORIGIN_PIN: "122011",
  DELHIVERY_PICKUP_LOCATION: "G-38, BAANI THE ADDRESS SHOPING ARCADE,",
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  NODE_ENV: "production",
};
const FLAG_OFF = { ...ENV, DELHIVERY_ENABLED: "false", DELHIVERY_CHECKOUT_ENABLED: "false" };

function evidence(pin = "476001") {
  return {
    source: "delhivery-pin",
    checkedAt: new Date(NOW).toISOString(),
    originPin: "122011",
    destinationPin: pin,
    paymentMode: "prepaid",
    expiresAt: new Date(NOW + 15 * 60 * 1000).toISOString(),
    prepaid: true,
    embargo: false,
    temporaryRestriction: false,
  };
}

function mockFetch(calls, quotedAt = new Date(NOW - 60 * 1000).toISOString()) {
  return async (url) => {
    calls.push(String(url));
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify([{ ...CHARGE, quoted_at: quotedAt }]),
    };
  };
}

function quoteInput(merchandise) {
  return {
    mode: "surface",
    destinationPin: "476001",
    merchandiseAfterDiscount: merchandise,
    discountAmount: 0,
    cartItems: [{ productId: 11, variantId: 0, quantity: 1, itemType: "product" }],
    parcel: {
      packagingId: "BOX-S",
      measurementVersion: 2,
      packagingWeight: 20,
      packedDimensions: { length: 20, width: 15, height: 10, unit: "cm" },
    },
    chargeableWeightGrams: 500,
    actualWeightGrams: 480,
    volumetricWeightGrams: 400,
    paymentMode: "Full Online",
  };
}

async function quoted(merchandise, { serviceabilityProvider, quotedAt } = {}) {
  const calls = [];
  const prepared = createSurfaceCheckoutQuoteProvider({
    env: ENV,
    fetchImpl: mockFetch(calls, quotedAt),
    now: () => NOW,
    serviceabilityProvider,
    serviceabilityEvidence: serviceabilityProvider ? undefined : evidence(),
  });
  const result = await resolveCheckoutCommercialShipping(quoteInput(merchandise), {
    quoteProvider: prepared.quoteProvider,
    env: ENV,
    now: () => NOW,
  });
  return { result, calls };
}

function asPaymentQuote(result, merchandise) {
  const shipping = Number(result.customerShipping);
  const total = Number((merchandise + shipping).toFixed(2));
  return {
    commercialShippingActive: true,
    surfaceCheckoutProvider: true,
    shippingVerified: true,
    shippingQuoteRequired: false,
    deliveryMethod: "Standard",
    mode: result.mode || "surface",
    surfaceCost: result.surfaceCost ?? result.courierCharge,
    discountedSubtotal: merchandise,
    taxAmount: 0,
    totalAmount: total,
    shippingFee: shipping,
    customerShipping: result.customerShipping,
    gcContribution: result.gcContribution,
    courierCharge: result.courierCharge,
    providerQuotedAt: result.providerQuotedAt,
    shippingQuoteExpiresAt: result.shippingQuoteExpiresAt,
    shippingFingerprint: result.shippingFingerprint,
    packagingId: result.packagingId,
    measurementVersion: result.measurementVersion,
    chargeableWeightGrams: result.chargeableWeightGrams,
    actualWeightGrams: result.actualWeightGrams,
    volumetricWeightGrams: result.volumetricWeightGrams,
    packedDimensions: result.packedDimensions,
    shippingChargeComponents: result.chargeComponents,
    serviceabilityEvidence: result.serviceabilityEvidence,
    originPin: result.originPin,
    destinationPin: result.destinationPin,
    paymentOptions: {
      fullOnline: { amountOnline: total, amountCod: 0 },
      fullCod: { enabled: false, amountCod: 0 },
    },
  };
}

test("flags off and missing startup dependencies do not register a provider", () => {
  resetSurfaceCheckoutRegistration();
  const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../server.js"), "utf8");
  assert.equal(server.includes("registerSurfaceCheckoutProvider"), false);
  assert.equal(server.includes("DELHIVERY_CHECKOUT_ACTIVATE"), true);
  assert.equal(server.includes("activate: true"), false);
  assert.equal(assessProductionCheckoutConfig({ ...ENV, DELHIVERY_PICKUP_LOCATION: "Golden Creation" }).missing.includes("pickup_location"), true);
  const off = prepareProductionCheckoutStartup({ env: FLAG_OFF, activate: true, fetchImpl: async () => { throw new Error("fetch"); } });
  assert.equal(off.registered, false);
  assert.equal(off.reason, "flags_required");
  assert.equal(getSurfaceCheckoutRegistration(), null);
  const incomplete = prepareProductionCheckoutStartup({
    env: { ...ENV, DELHIVERY_PRODUCTION_API_TOKEN: "" },
    activate: true,
    fetchImpl: async () => { throw new Error("fetch"); },
  });
  assert.equal(incomplete.registered, false);
  // Source activation/execution stay OFF for F81 — registration never reaches config checks.
  assert.equal(incomplete.reason, "source_activation_disabled");
  assert.equal(assessProductionCheckoutConfig(ENV).ok, true);
  assert.equal(assessProductionCheckoutConfig({ ...ENV, DELHIVERY_PRODUCTION_API_TOKEN: "" }).missing.includes("token"), true);
  const globalFetch = prepareProductionCheckoutStartup({ env: ENV, activate: true, fetchImpl: globalThis.fetch });
  assert.equal(globalFetch.reason, "global_fetch_forbidden");
  const fromRequest = prepareProductionCheckoutStartup({ env: ENV, activate: true, body: { register: true } });
  assert.equal(fromRequest.reason, "request_registration_forbidden");
  const setter = prepareProductionCheckoutStartup({ env: ENV, activate: true, useTestTransport: true });
  assert.equal(setter.reason, "test_setter_forbidden");
  const withheld = prepareProductionCheckoutStartup({ env: ENV, activate: false, fetchImpl: async () => { throw new Error("fetch"); } });
  assert.equal(withheld.registered, false);
  assert.equal(withheld.reason, "source_activation_disabled");
  assert.equal(getSurfaceCheckoutRegistration(), null);
});

test("a valid Surface quote keeps independent PIN evidence and the shipping policy", async () => {
  const pinCalls = [];
  const serviceability = createGuardedPinServiceabilityProvider({
    checkPins: async (pins) => {
      pinCalls.push(pins[0]);
      return [{
        ok: true,
        found: true,
        pin: pins[0],
        prepaid: true,
        embargo: false,
        temporaryRestriction: "green",
        checkedAt: new Date(NOW).toISOString(),
      }];
    },
  });
  const { result, calls } = await quoted(1500, { serviceabilityProvider: serviceability.provider });
  assert.equal(result.ok, true);
  assert.equal(result.mode, "surface");
  assert.equal(result.originPin, "122011");
  assert.equal(result.destinationPin, "476001");
  assert.equal(result.serviceabilityEvidence.source, "delhivery-pin");
  assert.equal(result.serviceabilityEvidence.prepaid, true);
  assert.equal(result.serviceabilityEvidence.embargo, false);
  assert.equal(result.customerShipping, "0.00");
  assert.equal(result.gcContribution, "42.74");
  assert.equal(pinCalls[0], "476001");
  assert.equal(calls.some((url) => url.includes("/api/kinko/")), true);
  assert.equal(calls.some((url) => url.includes("/c/api/pin-codes/")), false);

  const below = await quoted(999);
  const boundary = await quoted(1000);
  assert.equal(below.result.customerShipping, "42.74");
  assert.equal(below.result.gcContribution, "0.00");
  assert.equal(boundary.result.customerShipping, "42.74");
  assert.equal(boundary.result.gcContribution, "0.00");
});

test("missing embargo evidence, a stale rate, and the wrong PIN fail closed", async () => {
  const unknown = mapPinCheckToCheckoutEvidence({
    ok: true,
    found: true,
    pin: "476001",
    prepaid: true,
    embargo: "unknown",
    temporaryRestriction: "unknown",
    checkedAt: new Date(NOW).toISOString(),
  }, { originPin: "122011", destinationPin: "476001" });
  assert.equal(unknown.evidence.embargoChecked, false);
  const prepared = createGuardedPinServiceabilityProvider({
    checkPins: async () => [{
      ok: true,
      found: true,
      pin: "476001",
      prepaid: true,
      embargo: "unknown",
      temporaryRestriction: false,
      checkedAt: new Date(NOW).toISOString(),
    }],
  });
  const blocked = await prepared.provider({ originPin: "122011", destinationPin: "476001", nowMs: NOW });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "embargo_not_confirmed");

  const staleAt = new Date(NOW - 16 * 60 * 1000).toISOString();
  const stale = await quoted(1500, { quotedAt: staleAt });
  assert.equal(stale.result.ok, false);
  assert.equal(stale.result.reason, "provider_quoted_at_stale");

  const wrong = await quoted(1500, {
    serviceabilityProvider: async () => evidence("110001"),
  });
  assert.equal(wrong.result.reason, "serviceability_pin_mismatch");
});

test("the stored snapshot, COD allowlist, and Razorpay paise come from the server quote", async () => {
  const { result } = await quoted(999);
  const quote = asPaymentQuote(result, 999);
  const snapshot = serverCheckoutSnapshotForOrder(quote, {
    paymentMethod: "Full Online",
    amountOnline: quote.totalAmount,
    amountCod: 0,
  });
  assert.equal(snapshot.shippingSnapshot.provider, "delhivery");
  assert.equal(snapshot.shippingSnapshot.mode, "surface");
  assert.equal(snapshot.shippingSnapshot.originPin, "122011");
  assert.equal(snapshot.shippingSnapshot.destinationPin, "476001");
  assert.equal(snapshot.shippingSnapshot.packagingId, "BOX-S");
  assert.equal(snapshot.shippingSnapshot.measurementVersion, 2);
  assert.equal(snapshot.shippingSnapshot.chargeComponents.gst, "6.52");
  assert.equal(snapshot.shippingSnapshot.reconciliation.productTax, 0);
  assert.equal(snapshot.shippingSnapshot.booksShipment, false);
  assert.throws(
    () => serverCheckoutSnapshotForOrder(quote, { shippingSnapshot: { forged: true } }),
    { code: "CLIENT_SNAPSHOT_REJECTED" }
  );

  const cod = resolveCodPinEligibility({
    pin: "476001",
    eligiblePins: ["122011"],
    providerServiceability: { prepaid: true, cod: true },
  });
  assert.equal(cod.verifiedForCod, false);
  assert.equal(cod.providerServiceabilityAccepted, false);
  const local = resolveCodPinEligibility({ pin: "122011", eligiblePins: ["122011"] });
  assert.equal(local.verifiedForCod, true);

  const initiated = assertRazorpayInitiation(quote, {
    paymentMethod: "Full Online",
    amountOnline: quote.totalAmount,
    nowMs: NOW,
  }, ENV);
  // ₹999 merchandise + full verified shipping charge ₹42.74
  assert.equal(initiated.amountPaise, 104174);
  assert.equal(initiated.amountPaise, razorpayAmountPaise(1041.74));
  assert.equal(
    assertCheckoutPaymentReconciliation(quote, { paymentMethod: "Full Online", amountOnline: quote.totalAmount, nowMs: NOW }, ENV).ok,
    true
  );

  const paid = { payment_status: "Paid", payment_method: "Full Online", total_amount: 1041.74, razorpay_order_id: "order_test", razorpay_payment_id: "pay_test", order_status: "Processing" };
  const plan = planCapturedPayment({
    order: paid,
    providerOrderId: "order_test",
    providerPaymentId: "pay_test",
    amount: 1,
    payload: { id: "pay_test", order_id: "order_test", status: "captured", currency: "INR" },
  });
  assert.equal(plan.action, "already_paid");
  assert.equal(plan.amount, null);
  assert.equal(paid.total_amount, 1041.74);
});

test("bundles, mixed packaging, stale packaging, and booking paths fail closed", async () => {
  const bundle = extractCartPackagingScopes([{ itemType: "bundle", productId: 11, quantity: 1 }]);
  assert.equal(bundle.ok, false);
  assert.equal(bundle.reason, "bundle_packaging_unassigned");

  const repository = {
    async listAllPackaging() {
      return [
        {
          id: "BOX-S",
          status: "active",
          measurementStatus: "verified",
          measurementVersion: 2,
          innerLength: 18,
          innerWidth: 12,
          innerHeight: 8,
          outerLength: 20,
          outerWidth: 15,
          outerHeight: 10,
          emptyWeight: 20,
          dimensionUnit: "cm",
          weightUnit: "g",
        },
      ];
    },
  };
  const mixed = await revalidateServerPackagingAssignment({
    items: [
      { itemType: "product", productId: 11, variantId: null, quantity: 1, weight: 100, weightUnit: "g", dimensions: { length: 8, width: 6, height: 4, unit: "cm" } },
      { itemType: "product", productId: 12, variantId: null, quantity: 1, weight: 80, weightUnit: "g", dimensions: { length: 10, width: 8, height: 5, unit: "cm" } },
    ],
    repository,
  });
  assert.equal(mixed.ok, true);
  assert.equal(mixed.packagingId, "BOX-S");

  const single = {
    async listAllPackaging() {
      return [
        {
          id: "BOX-S",
          status: "active",
          measurementStatus: "verified",
          measurementVersion: 3,
          innerLength: 18,
          innerWidth: 12,
          innerHeight: 8,
          outerLength: 20,
          outerWidth: 15,
          outerHeight: 10,
          emptyWeight: 20,
          dimensionUnit: "cm",
          weightUnit: "g",
        },
      ];
    },
  };
  const stale = await revalidateServerPackagingAssignment({
    items: [{ itemType: "product", productId: 11, variantId: null, quantity: 1, weight: 100, weightUnit: "g", dimensions: { length: 8, width: 6, height: 4, unit: "cm" } }],
    repository: single,
    expectedPackagingId: "BOX-S",
    expectedMeasurementVersion: 2,
  });
  assert.equal(stale.reason, "packaging_version_stale");

  assert.throws(
    () => assertCheckoutQuoteRequestAllowed("https://track.delhivery.com/api/cmu/create.json"),
    { code: "CHECKOUT_TRANSPORT_FORBIDDEN" }
  );
  const calls = [];
  const pins = createGuardedPinServiceabilityProvider({
    env: ENV,
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).includes("/api/cmu/create.json")) throw new Error("booking");
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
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
        }),
      };
    },
  });
  const checked = await pins.provider({ originPin: "122011", destinationPin: "476001", nowMs: NOW });
  assert.equal(checked.ok, true);
  assert.equal(checked.evidence.source, "delhivery-pin");
  assert.equal(calls.some((url) => url.includes("/c/api/pin-codes/")), true);
  assert.equal(calls.some((url) => url.includes("/api/cmu/create.json")), false);
  assert.equal(calls.some((url) => url.includes("/waybill/")), false);
});

test("this file does not import the production controller or database", () => {
  const source = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const imports = source.split("\n").filter((line) => line.startsWith("import "));
  assert.equal(imports.some((line) => line.includes("checkout.controller")), false);
  assert.equal(imports.some((line) => line.includes("commerce.service")), false);
  assert.equal(imports.some((line) => line.includes("config/db")), false);
  const controller = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../controllers/checkout.controller.js"), "utf8");
  assert.equal(controller.includes('createHmac("sha256"'), true);
});
