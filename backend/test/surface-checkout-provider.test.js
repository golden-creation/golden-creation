import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE } from "../services/delhivery-production-quote.js";
import {
  assertCheckoutPaymentReconciliation,
  buildPersistedCheckoutSnapshot,
  readCheckoutQuoteTransport,
  resolveCheckoutCommercialShipping,
} from "../services/delhivery-checkout-quote.js";
import { checkoutShippingDecision } from "../services/payment-policy.js";
import { revalidateServerPackagingAssignment } from "../services/packaging-eligibility.js";
import {
  assertCheckoutQuoteRequestAllowed,
  createSurfaceCheckoutQuoteProvider,
  getSurfaceCheckoutRegistration,
  registerSurfaceCheckoutProvider,
  resetSurfaceCheckoutRegistration,
  resolveSurfaceQuotedAt,
} from "../services/delhivery-surface-checkout-provider.js";

const NOW = Date.parse("2026-12-11T08:00:00.000Z");
const CHARGE = SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE.chargeRecord;
const PROVIDER_ENV = {
  DELHIVERY_ENABLED: "true",
  DELHIVERY_CHECKOUT_ENABLED: "true",
  DELHIVERY_ENV: "production",
  DELHIVERY_PRODUCTION_API_TOKEN: "fixture-token",
  DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
  DELHIVERY_ORIGIN_PIN: "122011",
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
  NODE_ENV: "production",
};
const FLAG_OFF = { ...PROVIDER_ENV, DELHIVERY_ENABLED: "false", DELHIVERY_CHECKOUT_ENABLED: "false" };

function evidence(pin = "476001", overrides = {}) {
  return {
    source: "injected-evidence",
    checkedAt: new Date(NOW).toISOString(),
    originPin: "122011",
    destinationPin: pin,
    paymentMode: "prepaid",
    expiresAt: new Date(NOW + 15 * 60 * 1000).toISOString(),
    prepaid: true,
    embargo: false,
    temporaryRestriction: false,
    ...overrides,
  };
}

function mockFetch(record, quotedAt, calls, { omitQuotedAt = false } = {}) {
  return async (url) => {
    calls.push(String(url));
    const row = { ...record };
    if (!omitQuotedAt) row.quoted_at = quotedAt;
    return { ok: true, status: 200, text: async () => JSON.stringify([row]) };
  };
}

function providerFor(calls, { quotedAt = new Date(NOW).toISOString(), omitQuotedAt = false, record = CHARGE, serviceabilityEvidence = evidence(), env = PROVIDER_ENV, fetchImpl } = {}) {
  return createSurfaceCheckoutQuoteProvider({
    env,
    fetchImpl: fetchImpl === undefined ? mockFetch(record, quotedAt, calls, { omitQuotedAt }) : fetchImpl,
    now: () => NOW,
    serviceabilityEvidence,
  });
}

async function quoteWith(prepared, merchandise = 1500) {
  return resolveCheckoutCommercialShipping(
    {
      mode: "surface",
      destinationPin: "476001",
      merchandiseAfterDiscount: merchandise,
      discountAmount: 0,
      cartItems: [{ productId: 11, variantId: 0, quantity: 1, itemType: "product" }],
      parcel: { packagingId: "BOX-S", measurementVersion: 2, packagingWeight: 20, packedDimensions: { length: 20, width: 15, height: 10, unit: "cm" } },
      chargeableWeightGrams: 500,
      paymentMode: "Full Online",
      shippingFee: 1,
      courierCharge: 1,
    },
    { quoteProvider: prepared.quoteProvider, env: PROVIDER_ENV, now: () => NOW }
  );
}

test("startup registration stays empty unless explicitly activated", () => {
  resetSurfaceCheckoutRegistration();
  const server = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../server.js"), "utf8");
  assert.equal(server.includes("registerSurfaceCheckoutProvider"), false);
  assert.equal(getSurfaceCheckoutRegistration(), null);
  assert.equal(readCheckoutQuoteTransport().quoteProvider, null);
  const prepared = providerFor([]);
  const withheld = registerSurfaceCheckoutProvider({
    env: PROVIDER_ENV,
    fetchImpl: mockFetch(CHARGE, new Date(NOW).toISOString(), []),
    now: () => NOW,
    serviceabilityEvidence: evidence(),
    activate: false,
  });
  assert.equal(withheld.registered, false);
  assert.equal(withheld.reason, "activation_withheld");
  assert.equal(getSurfaceCheckoutRegistration(), null);
});

test("flags off and a missing fetch do not create a provider", () => {
  const calls = [];
  const off = createSurfaceCheckoutQuoteProvider({
    env: FLAG_OFF,
    fetchImpl: mockFetch(CHARGE, new Date(NOW).toISOString(), calls),
    now: () => NOW,
  });
  assert.equal(off.ok, false);
  assert.equal(off.reason, "flags_required");
  assert.equal(off.quoteProvider, null);
  assert.equal(calls.length, 0);
  const noFetch = createSurfaceCheckoutQuoteProvider({ env: PROVIDER_ENV, now: () => NOW });
  assert.equal(noFetch.reason, "fetch_required");
  const legacy = checkoutShippingDecision({
    deliveryMethod: "Standard",
    subtotal: 999,
    merchandiseAfterDiscount: 999,
    delhiveryCheckoutEnabled: false,
  });
  assert.equal(legacy.fee, 99);
  assert.equal(legacy.shippingQuoteRequired, false);
});

test("valid Surface quote keeps the provider timestamp and separate serviceability evidence", async () => {
  const calls = [];
  const quotedAt = new Date(NOW - 60 * 1000).toISOString();
  const prepared = providerFor(calls, { quotedAt });
  const quoted = await quoteWith(prepared, 1500);
  assert.equal(quoted.ok, true);
  assert.equal(quoted.mode, "surface");
  assert.equal(quoted.originPin, "122011");
  assert.equal(quoted.destinationPin, "476001");
  assert.equal(quoted.providerQuotedAt, quotedAt);
  assert.notEqual(quoted.providerQuotedAt, quoted.shippingQuoteExpiresAt);
  assert.equal(quoted.customerShipping, "0.00");
  assert.equal(quoted.gcContribution, "42.74");
  assert.equal(Number(quoted.chargeComponents.gst), 6.52);
  assert.equal(quoted.serviceabilityEvidence.prepaid, true);
  assert.equal(quoted.serviceabilityEvidence.embargoChecked, true);
  assert.equal(quoted.serviceabilityEvidence.source, "injected-evidence");
  assert.equal(calls.some((url) => url.includes("/api/kinko/")), true);
  assert.equal(calls.some((url) => url.includes("/api/cmu/create.json")), false);
});

test("missing provider timestamps use the trusted server receipt time of a fresh successful response", async () => {
  const missing = await quoteWith(providerFor([], { omitQuotedAt: true }));
  assert.equal(missing.ok, true);
  assert.equal(missing.providerQuotedAt, new Date(NOW).toISOString());
  assert.equal(missing.customerShipping, "0.00");
  assert.equal(missing.gcContribution, "42.74");

  const later = resolveSurfaceQuotedAt({
    providerQuotedAt: null,
    receivedAt: new Date(NOW).toISOString(),
    successfulResponse: true,
  }, NOW + 16 * 60 * 1000);
  assert.equal(later.ok, false);
  assert.equal(later.reason, "provider_quoted_at_stale");
  assert.equal(later.quotedAt, new Date(NOW).toISOString());
  assert.equal(later.source, "server_receipt");
});

test("cached quotes keep the original timestamp and are never refreshed", async () => {
  const originalAt = new Date(NOW - 16 * 60 * 1000).toISOString();
  const cachedStale = await quoteWith(providerFor([], {
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      fromCache: true,
      text: async () => JSON.stringify([{ ...CHARGE, quoted_at: originalAt, receivedAt: originalAt }]),
    }),
  }));
  assert.equal(cachedStale.ok, false);
  assert.equal(cachedStale.reason, "provider_quoted_at_stale");
  assert.equal(cachedStale.providerQuotedAt, originalAt);

  const cachedMissing = resolveSurfaceQuotedAt({
    providerQuotedAt: null,
    receivedAt: null,
    fromCache: true,
    successfulResponse: true,
  }, NOW);
  assert.equal(cachedMissing.ok, false);
  assert.equal(cachedMissing.reason, "provider_quoted_at_missing");
  assert.equal(cachedMissing.quotedAt, null);

  const cachedOriginal = resolveSurfaceQuotedAt({
    providerQuotedAt: null,
    receivedAt: originalAt,
    fromCache: true,
    successfulResponse: true,
  }, NOW);
  assert.equal(cachedOriginal.ok, false);
  assert.equal(cachedOriginal.reason, "provider_quoted_at_stale");
  assert.equal(cachedOriginal.quotedAt, originalAt);
  assert.notEqual(cachedOriginal.quotedAt, new Date(NOW).toISOString());
});

test("freshness uses current server time after a delayed provider response", async () => {
  let clock = NOW;
  const startedAt = new Date(NOW).toISOString();
  const prepared = createSurfaceCheckoutQuoteProvider({
    env: PROVIDER_ENV,
    now: () => clock,
    serviceabilityEvidence: evidence(),
    fetchImpl: async () => {
      clock += 16 * 60 * 1000;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{ ...CHARGE, quoted_at: startedAt }]),
      };
    },
  });
  const quoted = await quoteWith(prepared);
  assert.equal(quoted.ok, false);
  assert.equal(quoted.reason, "provider_quoted_at_stale");
  assert.equal(quoted.providerQuotedAt, startedAt);
});

test("missing quoted_at records the receipt time after a delayed successful response", async () => {
  let clock = NOW;
  const prepared = createSurfaceCheckoutQuoteProvider({
    env: PROVIDER_ENV,
    now: () => clock,
    serviceabilityEvidence: evidence(),
    fetchImpl: async () => {
      clock += 2 * 1000;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{ ...CHARGE }]),
      };
    },
  });
  const quoted = await quoteWith(prepared);
  assert.equal(quoted.ok, true);
  assert.equal(quoted.providerQuotedAt, new Date(NOW + 2 * 1000).toISOString());
});

test("serviceability evidence is assessed against current server time after the serviceability request", async () => {
  let clock = NOW;
  const prepared = createSurfaceCheckoutQuoteProvider({
    env: PROVIDER_ENV,
    now: () => clock,
    fetchImpl: mockFetch(CHARGE, new Date(NOW).toISOString(), []),
    serviceabilityProvider: async () => {
      clock += 16 * 60 * 1000;
      return evidence("476001", {
        checkedAt: new Date(NOW).toISOString(),
        expiresAt: new Date(NOW + 15 * 60 * 1000).toISOString(),
      });
    },
  });
  const quoted = await quoteWith(prepared);
  assert.equal(quoted.ok, false);
  assert.equal(quoted.reason, "serviceability_expired");
});

test("concurrent quotes keep request-local timestamps", async () => {
  const firstAt = new Date(NOW - 30 * 1000).toISOString();
  const secondAt = new Date(NOW - 90 * 1000).toISOString();
  let releaseFirst;
  let releaseSecond;
  const firstGate = new Promise((resolve) => {
    releaseFirst = resolve;
  });
  const secondGate = new Promise((resolve) => {
    releaseSecond = resolve;
  });
  const prepared = createSurfaceCheckoutQuoteProvider({
    env: PROVIDER_ENV,
    now: () => NOW,
    serviceabilityEvidence: evidence("476001"),
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.includes("d_pin=476001")) {
        await firstGate;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify([{ ...CHARGE, quoted_at: firstAt }]),
        };
      }
      await secondGate;
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{ ...CHARGE, quoted_at: secondAt }]),
      };
    },
  });
  const first = prepared.quoteProvider({
    destinationPin: "476001",
    chargeableWeightGrams: 500,
  });
  const second = prepared.quoteProvider({
    destinationPin: "110001",
    chargeableWeightGrams: 500,
  });
  releaseSecond();
  releaseFirst();
  const [firstQuote, secondQuote] = await Promise.all([first, second]);
  assert.equal(firstQuote.quotedAt, firstAt);
  assert.equal(secondQuote.quotedAt, secondAt);
  assert.notEqual(firstQuote.quotedAt, secondQuote.quotedAt);
});

test("stale and future provider timestamps are rejected without being rewritten", async () => {
  const staleAt = new Date(NOW - 16 * 60 * 1000).toISOString();
  const stale = await quoteWith(providerFor([], { quotedAt: staleAt }));
  assert.equal(stale.ok, false);
  assert.equal(stale.reason, "provider_quoted_at_stale");
  assert.equal(stale.providerQuotedAt, staleAt);

  const futureAt = new Date(NOW + 5 * 60 * 1000).toISOString();
  const future = await quoteWith(providerFor([], { quotedAt: futureAt }));
  assert.equal(future.ok, false);
  assert.equal(future.reason, "provider_quoted_at_future");
  assert.equal(future.providerQuotedAt, futureAt);
});

test("serviceability is independent of a received rate", async () => {
  const missing = await quoteWith(providerFor([], { serviceabilityEvidence: null }));
  assert.equal(missing.ok, false);
  assert.equal(missing.commercialRateReceived, true);
  assert.equal(missing.reason, "serviceability_missing");

  const wrongPin = await quoteWith(providerFor([], { serviceabilityEvidence: evidence("110001") }));
  assert.equal(wrongPin.reason, "serviceability_pin_mismatch");

  const expired = await quoteWith(providerFor([], {
    serviceabilityEvidence: evidence("476001", { checkedAt: new Date(NOW - 16 * 60 * 1000).toISOString() }),
  }));
  assert.equal(expired.reason, "serviceability_expired");

  const unavailable = await quoteWith(providerFor([], { serviceabilityEvidence: evidence("476001", { prepaid: false }) }));
  assert.equal(unavailable.ok, false);
  assert.equal(unavailable.reason, "pin_unavailable");
  assert.equal(unavailable.commercialRateReceived, true);
});

test("GST mismatch, forged fee, contribution boundary, and booking paths", async () => {
  const mismatch = await quoteWith(providerFor([], { record: { ...CHARGE, total_amount: 10 } }));
  assert.equal(mismatch.ok, false);

  const below = await quoteWith(providerFor([]), 999);
  const above = await quoteWith(providerFor([]), 1000);
  assert.equal(below.customerShipping, "42.74");
  assert.equal(below.gcContribution, "0.00");
  assert.equal(above.customerShipping, "42.74");
  assert.equal(above.gcContribution, "0.00");

  assert.throws(() => assertCheckoutQuoteRequestAllowed("https://track.delhivery.com/api/cmu/create.json"), { code: "CHECKOUT_TRANSPORT_FORBIDDEN" });
  assert.throws(() => assertCheckoutQuoteRequestAllowed("https://track.delhivery.com/fm/request/new/"), { code: "CHECKOUT_TRANSPORT_FORBIDDEN" });
  assert.throws(() => assertCheckoutQuoteRequestAllowed("https://track.delhivery.com/api/p/update"), { code: "CHECKOUT_TRANSPORT_FORBIDDEN" });
});

test("payment and snapshot require fresh provider and serviceability evidence", async () => {
  const quoted = await quoteWith(providerFor([]), 1500);
  const payment = {
    ...quoted,
    commercialShippingActive: true,
    shippingChargeComponents: quoted.chargeComponents,
    discountedSubtotal: 1500,
    taxAmount: 0,
    shippingFee: Number(quoted.customerShipping),
    totalAmount: 1500,
    deliveryMethod: "Standard",
    paymentOptions: { fullCod: { enabled: false }, fullOnline: { amountOnline: 1500, amountCod: 0 } },
  };
  assert.equal(
    assertCheckoutPaymentReconciliation(payment, { paymentMethod: "Full Online", amountOnline: 1500, nowMs: NOW }, PROVIDER_ENV).ok,
    true
  );
  const snapshot = buildPersistedCheckoutSnapshot(payment, { paymentMethod: "Full Online", amountOnline: 1500, amountCod: 0 });
  assert.equal(snapshot.shippingSnapshot.provider, "delhivery");
  assert.equal(snapshot.shippingSnapshot.mode, "surface");
  assert.equal(snapshot.shippingSnapshot.providerQuotedAt, payment.providerQuotedAt);
  assert.equal(snapshot.shippingSnapshot.serviceability.destinationPin, "476001");
  assert.equal(snapshot.shippingSnapshot.serviceability.embargoChecked, true);
  assert.equal(snapshot.shippingSnapshot.packagingId, "BOX-S");
  assert.throws(
    () => assertCheckoutPaymentReconciliation(
      { ...payment, serviceabilityEvidence: null },
      { paymentMethod: "Full Online", amountOnline: 1500, nowMs: NOW },
      PROVIDER_ENV
    ),
    (error) => error.code === "SERVICEABILITY_MISSING"
  );
});

test("inactive packaging is rejected and flag-on checkout still fails closed without registration", async () => {
  const inactive = await revalidateServerPackagingAssignment({
    items: [{
      productId: 11,
      variantId: null,
      itemType: "product",
      quantity: 1,
      weight: 100,
      weightUnit: "g",
      dimensions: { length: 8, width: 6, height: 4, unit: "cm" },
    }],
    repository: {
      async listAllPackaging() {
        return [{
          id: "BOX-S",
          status: "inactive",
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
        }];
      },
    },
    expectedPackagingId: "BOX-S",
    expectedMeasurementVersion: 2,
  });
  assert.equal(inactive.ok, false);
  assert.equal(inactive.reason, "packaging_inactive");
  resetSurfaceCheckoutRegistration();
  const open = await resolveCheckoutCommercialShipping(
    { mode: "surface", destinationPin: "476001", merchandiseAfterDiscount: 1500, chargeableWeightGrams: 500 },
    { env: PROVIDER_ENV, now: () => NOW }
  );
  assert.equal(open.ok, false);
  assert.equal(open.reason, "quote_provider_required");
});
