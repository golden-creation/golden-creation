import test from "node:test";
import assert from "node:assert/strict";
import {
  createMockCheckoutQuoteProvider,
  providerCheckoutPaymentMode,
  resolveCheckoutCommercialShipping,
} from "../services/delhivery-checkout-quote.js";
import { evaluateCheckoutDeliveryPolicy } from "../services/checkout-pin-serviceability.js";
import { splitConfirmedShippingContribution } from "../services/delhivery-shipping-policy.js";
import { presentOrderShipping } from "../services/order-shipping-snapshot.js";
import { createSurfaceCheckoutQuoteProvider } from "../services/delhivery-surface-checkout-provider.js";

const NOW = Date.parse("2027-01-01T12:00:00.000Z");
const FLAG_ON = {
  DELHIVERY_CHECKOUT_ENABLED: "1",
  DELHIVERY_ENABLED: "1",
  DELHIVERY_ENV: "production",
  DELHIVERY_ORIGIN_PIN: "122011",
  DELHIVERY_PRODUCTION_API_TOKEN: "fixture-token",
  DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
  NODE_ENV: "production",
};
const CART = [{ productId: 11, variantId: 0, quantity: 1, itemType: "product" }];
const PARCEL = {
  packagingId: "BOX-S",
  measurementVersion: 2,
  packagingWeight: 20,
  packagingWeightUnit: "g",
  packedDimensions: { length: 20, width: 15, height: 10, unit: "cm" },
  items: [{ quantity: 1, weight: 50, weightUnit: "g" }],
};
const PREPAID = {
  charge_DL: 35.6,
  charge_COD: 0,
  gross_amount: 35.6,
  total_amount: 42.01,
  tax_data: { IGST: 6.41 },
  zone: "C",
  charged_weight: 70,
};
const COD = {
  charge_DL: 35.6,
  charge_COD: 40,
  gross_amount: 75.6,
  total_amount: 89.21,
  tax_data: { IGST: 13.61 },
  zone: "C",
  charged_weight: 70,
};
const HEAVY_COD = {
  charge_DL: 163.37,
  charge_COD: 40,
  gross_amount: 203.37,
  total_amount: 239.98,
  tax_data: { IGST: 36.61 },
  zone: "C",
  charged_weight: 4000,
};

function quoteInput(merchandise, paymentMode) {
  return {
    mode: "surface",
    destinationPin: "122001",
    merchandiseAfterDiscount: merchandise,
    discountAmount: 0,
    cartItems: CART,
    items: CART,
    weightItems: PARCEL.items,
    parcel: PARCEL,
    chargeableWeightGrams: 70,
    paymentMode,
  };
}

test("applicable charge uses the confirmed ₹99 total cap including COD handling and GST", () => {
  assert.deepEqual(
    splitConfirmedShippingContribution({ merchandise: "1000.00", shippingCharge: "89.21" }),
    {
      shippingCharge: "89.21",
      customerShipping: "89.21",
      gcContribution: "0.00",
      contributionApplied: false,
      merchandiseAtOrBelowThreshold: true,
    }
  );
  assert.deepEqual(
    splitConfirmedShippingContribution({ merchandise: "1500.00", shippingCharge: "89.21" }),
    {
      shippingCharge: "89.21",
      customerShipping: "0.00",
      gcContribution: "89.21",
      contributionApplied: true,
      merchandiseAtOrBelowThreshold: false,
    }
  );
  const heavy = splitConfirmedShippingContribution({ merchandise: "1500.00", shippingCharge: "239.98" });
  assert.equal(heavy.gcContribution, "99.00");
  assert.equal(heavy.customerShipping, "140.98");
  assert.equal(Number(heavy.customerShipping) + Number(heavy.gcContribution), 239.98);
});

test("checkout quotes the actual prepaid or COD commercial total for the selected payment mode", async () => {
  assert.equal(providerCheckoutPaymentMode("Full Online"), "prepaid");
  assert.equal(providerCheckoutPaymentMode("Full COD"), "cod");
  assert.equal(providerCheckoutPaymentMode("Partial COD"), "cod");

  const modes = [];
  const quoteProvider = createMockCheckoutQuoteProvider({
    surface: { prepaidServiceable: true, chargeRecord: PREPAID },
  });
  const wrapped = async (request) => {
    modes.push(request.paymentMode);
    if (request.paymentMode === "cod") {
      return { ok: true, prepaidServiceable: true, record: COD, quotedAt: new Date(NOW).toISOString() };
    }
    return quoteProvider(request);
  };

  const prepaid = await resolveCheckoutCommercialShipping(
    quoteInput(900, "Full Online"),
    { quoteProvider: wrapped, env: FLAG_ON, now: () => NOW }
  );
  const fullCod = await resolveCheckoutCommercialShipping(
    quoteInput(900, "Full COD"),
    { quoteProvider: wrapped, env: FLAG_ON, now: () => NOW }
  );
  const partialCod = await resolveCheckoutCommercialShipping(
    quoteInput(3500, "Partial COD"),
    { quoteProvider: wrapped, env: FLAG_ON, now: () => NOW }
  );
  const aboveCod = await resolveCheckoutCommercialShipping(
    { ...quoteInput(1500, "Full COD"), chargeableWeightGrams: 4000 },
    {
      quoteProvider: async (request) => {
        modes.push(request.paymentMode);
        return { ok: true, prepaidServiceable: true, record: HEAVY_COD, quotedAt: new Date(NOW).toISOString() };
      },
      env: FLAG_ON,
      now: () => NOW,
    }
  );

  assert.deepEqual(modes.slice(0, 3), ["prepaid", "cod", "cod"]);
  assert.equal(prepaid.ok, true);
  assert.equal(prepaid.courierCharge, "42.01");
  assert.equal(prepaid.customerShipping, "42.01");
  assert.equal(prepaid.gcContribution, "0.00");
  assert.equal(fullCod.ok, true);
  assert.equal(fullCod.courierCharge, "89.21");
  assert.equal(fullCod.customerShipping, "89.21");
  assert.equal(fullCod.gcContribution, "0.00");
  assert.equal(fullCod.chargeComponents.codFee, "40.00");
  assert.equal(fullCod.chargeComponents.gst, "13.61");
  assert.equal(fullCod.codHandlingIncludedInCourierTotal, true);
  assert.equal(partialCod.ok, true);
  assert.equal(partialCod.courierCharge, "89.21");
  assert.equal(partialCod.gcContribution, "89.21");
  assert.equal(partialCod.customerShipping, "0.00");
  assert.equal(aboveCod.ok, true);
  assert.equal(aboveCod.courierCharge, "239.98");
  assert.equal(aboveCod.gcContribution, "99.00");
  assert.equal(aboveCod.customerShipping, "140.98");
});

test("Surface provider requests the Delhivery COD commercial rate for Full COD", async () => {
  const calls = [];
  const prepared = createSurfaceCheckoutQuoteProvider({
    env: FLAG_ON,
    now: () => NOW,
    serviceabilityEvidence: {
      source: "injected-evidence",
      checkedAt: new Date(NOW).toISOString(),
      originPin: "122011",
      destinationPin: "122001",
      paymentMode: "cod",
      expiresAt: new Date(NOW + 15 * 60 * 1000).toISOString(),
      prepaid: true,
      cod: true,
      embargo: false,
      temporaryRestriction: false,
    },
    fetchImpl: async (url) => {
      calls.push(String(url));
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify([{ ...COD, quoted_at: new Date(NOW).toISOString() }]),
      };
    },
  });
  const quoted = await resolveCheckoutCommercialShipping(
    quoteInput(1500, "Full COD"),
    { quoteProvider: prepared.quoteProvider, env: FLAG_ON, now: () => NOW }
  );
  assert.equal(quoted.ok, true);
  assert.equal(quoted.courierCharge, "89.21");
  assert.equal(quoted.gcContribution, "89.21");
  assert.equal(quoted.customerShipping, "0.00");
  assert.equal(calls.some((url) => url.includes("pt=COD")), true);
  assert.equal(calls.some((url) => url.includes("pt=Pre-paid")), false);
});

test("Full COD requires NCR eligibility and verified provider COD serviceability", () => {
  const allowed = evaluateCheckoutDeliveryPolicy({
    pin: "122001",
    eligiblePins: "122001",
    evidence: { found: true, prepaid: true, cod: true, documentedPinDecision: "serviceable", routeVerified: true },
    shippingQuoteAvailable: true,
  });
  const missingCod = evaluateCheckoutDeliveryPolicy({
    pin: "122001",
    eligiblePins: "122001",
    evidence: { found: true, prepaid: true, cod: false, documentedPinDecision: "serviceable", routeVerified: true },
    shippingQuoteAvailable: true,
  });
  const outside = evaluateCheckoutDeliveryPolicy({
    pin: "400001",
    eligiblePins: "122001",
    evidence: { found: true, prepaid: true, cod: true, documentedPinDecision: "serviceable", routeVerified: true },
    shippingQuoteAvailable: true,
  });
  assert.equal(allowed.fullCodAllowed, true);
  assert.equal(allowed.partialCodAllowed, true);
  assert.equal(missingCod.prepaidAllowed, true);
  assert.equal(missingCod.fullCodAllowed, false);
  assert.equal(outside.prepaidAllowed, true);
  assert.equal(outside.fullCodAllowed, false);
});

test("historical order shipping presentation stays on the stored snapshot", () => {
  const result = presentOrderShipping({
    order_number: "138",
    state: "Haryana",
    zip_code: "122001",
    shipping_fee: 42.01,
    shipping_mode: null,
    estimated_courier_charge: null,
    shipping_contribution: null,
    quote_snapshot: {
      shippingSnapshot: {
        mode: "surface",
        courierTotal: "42.01",
        gcContribution: "0.00",
        customerShipping: "42.01",
      },
    },
  }, []);
  assert.equal(result.estimatedCourierCharge, 42.01);
  assert.equal(result.customerShippingCollected, 42.01);
  assert.equal(result.gcContribution, 0);
  assert.equal(result.unavailable, false);
});
