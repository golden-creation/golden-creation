import test from "node:test";
import assert from "node:assert/strict";
import {
  SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE,
  SANITIZED_MORENA_EXPRESS_PREPAID_FIXTURE,
} from "../services/delhivery-production-quote.js";
import {
  CHECKOUT_ORIGIN_PIN,
  createMockCheckoutQuoteProvider,
  resolveCheckoutCommercialShipping,
  verifyCheckoutShippingQuote,
  buildCheckoutShippingFingerprintInput,
} from "../services/delhivery-checkout-quote.js";
import {
  applyShippingContribution,
  assertCheckoutShippingPaymentAllowed,
  checkoutEnabled,
  quoteFingerprint,
} from "../services/delhivery-shipping-policy.js";
import { checkoutShippingDecision } from "../services/payment-policy.js";

const FLAG_ON = {
  DELHIVERY_CHECKOUT_ENABLED: "1",
  DELHIVERY_CHECKOUT_SHIPPING_VERIFICATION_TEST: "1",
  DELHIVERY_ENABLED: "0",
  DELHIVERY_ENV: "production",
  DELHIVERY_ORIGIN_PIN: CHECKOUT_ORIGIN_PIN,
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
};
const FLAG_OFF = { ...FLAG_ON, DELHIVERY_CHECKOUT_ENABLED: "0" };

const PARCEL = {
  packagingWeight: 20,
  packagingWeightUnit: "g",
  packedDimensions: { length: 10, width: 10, height: 10, unit: "cm" },
  items: [{ quantity: 1, weight: 480, weightUnit: "g" }],
};

const CART = [{ productId: 1, variantId: 0, quantity: 1, itemType: "product" }];

function surfaceProvider(overrides = {}) {
  return createMockCheckoutQuoteProvider({
    surface: {
      prepaidServiceable: true,
      chargeRecord: { ...SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE.chargeRecord, ...overrides },
    },
    express: {
      prepaidServiceable: true,
      chargeRecord: { ...SANITIZED_MORENA_EXPRESS_PREPAID_FIXTURE.chargeRecord },
    },
  });
}

test("flag OFF keeps legacy flat shipping and never requires a commercial quote", () => {
  assert.equal(checkoutEnabled(FLAG_OFF), false);
  const below = checkoutShippingDecision({
    deliveryMethod: "Standard",
    subtotal: 999,
    merchandiseAfterDiscount: 999,
    delhiveryCheckoutEnabled: false,
  });
  assert.equal(below.fee, 99);
  assert.equal(below.shippingQuoteRequired, false);
});

test("Surface and Express use provider total_amount including charge_DPH", async () => {
  const surface = await resolveCheckoutCommercialShipping(
    {
      mode: "surface",
      destinationPin: "476001",
      merchandiseAfterDiscount: 1500,
      discountAmount: 0,
      cartItems: CART,
      items: CART,
      weightItems: PARCEL.items,
      parcel: PARCEL,
      paymentMode: "Full Online",
    },
    { quoteProvider: surfaceProvider(), env: FLAG_ON, now: () => 1_700_000_000_000 }
  );
  assert.equal(surface.ok, true);
  assert.equal(surface.providerTotal, "42.74");
  assert.equal(surface.courierCharge, "42.74");
  assert.equal(surface.gcContribution, "42.74");
  assert.equal(surface.customerShipping, "0.00");
  assert.equal(surface.mode, "surface");
  assert.equal(surface.originPin, CHECKOUT_ORIGIN_PIN);

  const expressBlocked = await resolveCheckoutCommercialShipping(
    {
      mode: "express",
      destinationPin: "476001",
      merchandiseAfterDiscount: 1500,
      cartItems: CART,
      weightItems: PARCEL.items,
      parcel: PARCEL,
    },
    { quoteProvider: surfaceProvider(), env: FLAG_ON, now: () => 1_700_000_000_000 }
  );
  assert.equal(expressBlocked.ok, false);
  assert.equal(expressBlocked.reason, "express_requires_verified_surface_quote");

  const express = await resolveCheckoutCommercialShipping(
    {
      mode: "express",
      destinationPin: "476001",
      merchandiseAfterDiscount: 1500,
      surfaceCost: "42.74",
      cartItems: CART,
      weightItems: PARCEL.items,
      parcel: PARCEL,
    },
    { quoteProvider: surfaceProvider(), env: FLAG_ON, now: () => 1_700_000_000_000 }
  );
  assert.equal(express.ok, true);
  assert.equal(express.providerTotal, "45.10");
  assert.equal(express.mode, "express");
  // Merchandise ₹1500: GC contribution min(99, 45.10) = 45.10, customer shipping 0.00
  assert.equal(express.customerShipping, "0.00");
  assert.equal(express.gcContribution, "45.10");
});

test("₹999 and ₹1000 approved customer shipping thresholds", async () => {
  const below = applyShippingContribution({ merchandise: "999.00", courierCharge: "42.74" });
  assert.equal(below.customerShipping, "42.74");
  assert.equal(below.gcContribution, "0.00");

  const at = applyShippingContribution({ merchandise: "1000.00", courierCharge: "42.74" });
  assert.equal(at.gcContribution, "0.00");
  assert.equal(at.customerShipping, "42.74");

  const highCourier = applyShippingContribution({ merchandise: "1000.00", courierCharge: "150.00" });
  assert.equal(highCourier.gcContribution, "0.00");
  assert.equal(highCourier.customerShipping, "150.00");

  const quotedBelow = await resolveCheckoutCommercialShipping(
    {
      mode: "surface",
      destinationPin: "476001",
      merchandiseAfterDiscount: 999,
      cartItems: CART,
      weightItems: PARCEL.items,
      parcel: PARCEL,
    },
    { quoteProvider: surfaceProvider(), env: FLAG_ON, now: () => 1_700_000_000_000 }
  );
  assert.equal(quotedBelow.customerShipping, "42.74");
  assert.equal(quotedBelow.shippingFee, 42.74);
});

test("failed or unserviceable PIN blocks verification", async () => {
  const provider = createMockCheckoutQuoteProvider({
    surface: { prepaidServiceable: false, reason: "pin_blocked" },
  });
  const result = await resolveCheckoutCommercialShipping(
    {
      mode: "surface",
      destinationPin: "476001",
      merchandiseAfterDiscount: 1500,
      cartItems: CART,
      weightItems: PARCEL.items,
      parcel: PARCEL,
    },
    { quoteProvider: provider, env: FLAG_ON }
  );
  assert.equal(result.ok, false);
  assert.equal(result.shippingStatus, "unserviceable");
  assert.equal(result.shippingVerified, false);
  assert.throws(() =>
    assertCheckoutShippingPaymentAllowed(
      {
        deliveryMethod: "Standard",
        shippingVerified: false,
        shippingQuoteRequired: true,
        shippingServiceable: false,
        shippingStatus: "unserviceable",
      },
      FLAG_ON
    )
  );
});

test("missing dimensions or weight fail closed without assuming 500g", async () => {
  const missing = await resolveCheckoutCommercialShipping(
    {
      mode: "surface",
      destinationPin: "476001",
      merchandiseAfterDiscount: 1500,
      cartItems: CART,
      weightItems: [{ quantity: 1 }],
      parcel: { packagingWeight: 20, packedDimensions: { length: 10, width: 10, height: 10, unit: "cm" } },
    },
    { quoteProvider: surfaceProvider(), env: FLAG_ON }
  );
  assert.equal(missing.ok, false);
  assert.equal(missing.shippingStatus, "pending_measurement");
  assert.equal(missing.reason, "packaging_or_weight_incomplete");
  assert.equal(missing.courierCharge, null);

  const noParcel = await resolveCheckoutCommercialShipping(
    {
      mode: "surface",
      destinationPin: "476001",
      merchandiseAfterDiscount: 1500,
      cartItems: CART,
      weightItems: [{ quantity: 1, weight: 500, weightUnit: "g" }],
      parcel: {},
    },
    { quoteProvider: surfaceProvider(), env: FLAG_ON }
  );
  assert.equal(noParcel.ok, false);
});

test("expired or stale fingerprint refuses payment without stock mutations", async () => {
  const quoted = await resolveCheckoutCommercialShipping(
    {
      mode: "surface",
      destinationPin: "476001",
      merchandiseAfterDiscount: 1500,
      discountAmount: 0,
      cartItems: CART,
      weightItems: PARCEL.items,
      parcel: PARCEL,
      paymentMode: "Full Online",
    },
    { quoteProvider: surfaceProvider(), env: FLAG_ON, now: () => 1_700_000_000_000, ttlMs: 1000 }
  );
  assert.equal(quoted.ok, true);

  const paymentQuote = {
    deliveryMethod: "Standard",
    ...quoted,
    items: CART,
    discountedSubtotal: 1500,
    discountAmount: 0,
  };

  assert.doesNotThrow(() =>
    assertCheckoutShippingPaymentAllowed(paymentQuote, FLAG_ON, 1_700_000_000_500)
  );
  assert.equal(
    verifyCheckoutShippingQuote(paymentQuote, {
      cartItems: CART,
      merchandise: 1500,
      discountAmount: 0,
      destinationPin: "476001",
      mode: "surface",
      chargeableWeightGrams: quoted.chargeableWeightGrams,
      packagingWeight: PARCEL.packagingWeight,
      packedDimensions: PARCEL.packedDimensions,
      providerTotal: quoted.providerTotal,
      customerCharge: quoted.customerShipping,
      paymentMode: "Full Online",
    }, FLAG_ON, 1_700_000_000_500).ok,
    true
  );

  const expired = verifyCheckoutShippingQuote(
    paymentQuote,
    {
      cartItems: CART,
      merchandise: 1500,
      destinationPin: "476001",
      mode: "surface",
      chargeableWeightGrams: quoted.chargeableWeightGrams,
      packagingWeight: PARCEL.packagingWeight,
      packedDimensions: PARCEL.packedDimensions,
      providerTotal: quoted.providerTotal,
      customerCharge: quoted.customerShipping,
      paymentMode: "Full Online",
    },
    FLAG_ON,
    1_700_000_002_000
  );
  assert.equal(expired.ok, false);
  assert.equal(expired.reason, "expired_quote");

  let mutations = 0;
  const refuse = () => {
    const check = verifyCheckoutShippingQuote(
      { ...paymentQuote, shippingFingerprintAccepted: false },
      {
        cartItems: [{ productId: 1, quantity: 2 }],
        merchandise: 1500,
        destinationPin: "476001",
        mode: "surface",
        chargeableWeightGrams: quoted.chargeableWeightGrams,
        providerTotal: quoted.providerTotal,
        customerCharge: quoted.customerShipping,
        paymentMode: "Full Online",
      },
      FLAG_ON,
      1_700_000_000_500
    );
    if (!check.ok) throw Object.assign(new Error("blocked"), { code: "SHIPPING_QUOTE_REQUIRED" });
    mutations += 1;
  };
  assert.throws(() => refuse());
  assert.equal(mutations, 0);

  for (const label of ["razorpay", "cod"]) {
    assert.throws(
      () => assertCheckoutShippingPaymentAllowed({ deliveryMethod: "Standard", shippingFee: 0, shippingQuoteRequired: true }, FLAG_ON),
      (error) => error.code === "SHIPPING_QUOTE_REQUIRED",
      `${label} blocked`
    );
  }
});

test("payment amount stays consistent with customer shipping after contribution", async () => {
  const quoted = await resolveCheckoutCommercialShipping(
    {
      mode: "surface",
      destinationPin: "476001",
      merchandiseAfterDiscount: 999,
      cartItems: CART,
      weightItems: PARCEL.items,
      parcel: PARCEL,
    },
    { quoteProvider: surfaceProvider(), env: FLAG_ON, now: () => 1_700_000_000_000 }
  );
  const merchandise = 999;
  const tax = 0;
  const total = Number((merchandise + Number(quoted.customerShipping) + tax).toFixed(2));
  assert.equal(quoted.customerShipping, "42.74");
  assert.equal(total, 1041.74);
  assert.equal(Number(quoted.courierCharge) - Number(quoted.gcContribution), Number(quoted.customerShipping));
});

test("without injectable provider checkout never calls live Delhivery and stays pending", async () => {
  const result = await resolveCheckoutCommercialShipping(
    {
      mode: "surface",
      destinationPin: "476001",
      merchandiseAfterDiscount: 1500,
      cartItems: CART,
      weightItems: PARCEL.items,
      parcel: PARCEL,
    },
    { env: FLAG_ON }
  );
  assert.equal(result.ok, false);
  assert.equal(result.reason, "quote_provider_required");
  assert.equal(result.shippingQuoteRequired, true);
});

test("fingerprint binds cart merchandise pin mode weight provider total and expiry", () => {
  const input = buildCheckoutShippingFingerprintInput({
    items: CART,
    merchandise: 1500,
    discountAmount: 0,
    destinationPin: "476001",
    mode: "surface",
    chargeableWeightGrams: 500,
    packagingWeight: 20,
    packedDimensions: PARCEL.packedDimensions,
    providerTotal: "42.74",
    customerCharge: "0.00",
    paymentMode: "Full Online",
    expiresAt: "2030-01-01T00:00:00.000Z",
  });
  const fp = quoteFingerprint(input);
  assert.match(fp, /476001/);
  assert.match(fp, /42\.74/);
  assert.match(fp, /1500\.00/);
  assert.match(fp, /surface/);
  assert.match(fp, /2030-01-01/);
  assert.equal(input.paymentMode, "prepaid");
});
