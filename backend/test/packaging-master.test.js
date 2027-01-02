import test from "node:test";
import assert from "node:assert/strict";
import {
  normalizePackagingDefinition,
  packagingAllowsCheckoutQuote,
  packagingToCheckoutInputs,
  selectPackagingForCheckout,
} from "../services/packaging-master.js";
import { createMemoryPackagingStore } from "../services/packaging-master-store.js";
import { buildCheckoutParcelFromCatalog, PENDING_MEASUREMENT } from "../services/checkout-parcel.js";
import {
  acceptQuote,
  assertCheckoutShippingPaymentAllowed,
  quoteFingerprint,
} from "../services/delhivery-shipping-policy.js";
import { buildCheckoutShippingFingerprintInput } from "../services/delhivery-checkout-quote.js";

const ENV = {
  DELHIVERY_ENV: "production",
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
};

const VERIFIED_BOX = {
  id: "BOX-S",
  name: "Small verified box",
  innerLength: 18,
  innerWidth: 12,
  innerHeight: 8,
  outerLength: 20,
  outerWidth: 15,
  outerHeight: 10,
  emptyWeight: 20,
  dimensionUnit: "cm",
  weightUnit: "g",
  status: "active",
  measurementStatus: "verified",
  measurementVersion: 1,
};

test("verified packaging authorizes checkout inputs from outer dims", () => {
  const normalized = normalizePackagingDefinition(VERIFIED_BOX);
  assert.equal(normalized.ok, true);
  assert.equal(packagingAllowsCheckoutQuote(normalized.packaging).ok, true);
  const inputs = packagingToCheckoutInputs(normalized.packaging);
  assert.equal(inputs.ok, true);
  assert.equal(inputs.packagingWeight, 20);
  assert.deepEqual(inputs.packedDimensions, { length: 20, width: 15, height: 10, unit: "cm" });
});

test("missing inactive and incomplete packaging are rejected", () => {
  assert.equal(selectPackagingForCheckout({ packagingId: "" }).ok, false);
  assert.equal(
    packagingAllowsCheckoutQuote({ ...VERIFIED_BOX, status: "inactive" }).ok,
    false
  );
  assert.equal(
    packagingAllowsCheckoutQuote({ ...VERIFIED_BOX, measurementStatus: "unverified" }).ok,
    true
  );
  assert.equal(
    packagingAllowsCheckoutQuote({ ...VERIFIED_BOX, outerLength: null, measurementStatus: "incomplete" }).ok,
    false
  );
});

test("measurement changes bump version and clear verified status", () => {
  const first = normalizePackagingDefinition(VERIFIED_BOX);
  const second = normalizePackagingDefinition(
    { ...VERIFIED_BOX, outerHeight: 12, measurementStatus: "verified" },
    { previous: first.packaging }
  );
  assert.equal(second.ok, true);
  assert.equal(second.packaging.measurementVersion, 2);
  assert.equal(second.packaging.measurementStatus, "unverified");
});

test("checkout parcel uses verified packaging master and blocks without it", () => {
  const catalog = [normalizePackagingDefinition(VERIFIED_BOX).packaging];
  const items = [{ productId: 1, quantity: 2, weight: 100, weightUnit: "g", dimensions: { length: 8, width: 6, height: 4, unit: "cm" } }];
  const ok = buildCheckoutParcelFromCatalog({
    items,
    packagingId: "BOX-S",
    packagingCatalog: catalog,
    mode: "surface",
    env: ENV,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.packagingId, "BOX-S");
  assert.equal(ok.measurementVersion, 1);
  assert.equal(ok.actualWeightGrams, 220);
  assert.equal(ok.volumetricWeightGrams, 600);
  assert.equal(ok.chargeableWeightGrams, 600);

  const missing = buildCheckoutParcelFromCatalog({
    items,
    packagingCatalog: catalog,
    mode: "surface",
    env: ENV,
  });
  assert.equal(missing.ok, true);
  assert.equal(missing.packagingId, null);
  assert.equal(missing.packagingWeightSource, "allowance");

  const inactive = buildCheckoutParcelFromCatalog({
    items,
    packagingId: "BOX-S",
    packagingCatalog: [{ ...catalog[0], status: "inactive" }],
    mode: "surface",
    env: ENV,
  });
  assert.equal(inactive.ok, false);
  assert.equal(inactive.reason, "packaging_inactive");
});

test("changed packaging dims or weight invalidate quote fingerprint", () => {
  const base = buildCheckoutShippingFingerprintInput({
    items: [{ productId: 1, quantity: 1 }],
    merchandise: 999,
    discountAmount: 0,
    destinationPin: "476001",
    mode: "surface",
    chargeableWeightGrams: 600,
    actualWeightGrams: 220,
    volumetricWeightGrams: 600,
    packagingWeight: 20,
    packedDimensions: { length: 20, width: 15, height: 10, unit: "cm" },
    divisor: 5000,
    packagingId: "BOX-S",
    measurementVersion: 1,
    providerTotal: "42.74",
    customerCharge: "42.74",
    paymentMode: "prepaid",
    expiresAt: "2030-01-01T00:00:00.000Z",
  });
  const stored = quoteFingerprint(base);
  assert.equal(acceptQuote(stored, base).accepted, true);

  const dimChange = buildCheckoutShippingFingerprintInput({
    ...base,
    items: [{ productId: 1, quantity: 1 }],
    merchandise: 999,
    discountAmount: 0,
    destinationPin: "476001",
    mode: "surface",
    chargeableWeightGrams: 720,
    actualWeightGrams: 220,
    volumetricWeightGrams: 720,
    packagingWeight: 20,
    packedDimensions: { length: 20, width: 15, height: 12, unit: "cm" },
    divisor: 5000,
    packagingId: "BOX-S",
    measurementVersion: 2,
    providerTotal: "42.74",
    customerCharge: "42.74",
    paymentMode: "prepaid",
    expiresAt: "2030-01-01T00:00:00.000Z",
  });
  assert.equal(acceptQuote(stored, dimChange).accepted, false);

  const weightChange = buildCheckoutShippingFingerprintInput({
    ...base,
    items: [{ productId: 1, quantity: 1 }],
    merchandise: 999,
    discountAmount: 0,
    destinationPin: "476001",
    mode: "surface",
    chargeableWeightGrams: 600,
    actualWeightGrams: 230,
    volumetricWeightGrams: 600,
    packagingWeight: 30,
    packedDimensions: { length: 20, width: 15, height: 10, unit: "cm" },
    divisor: 5000,
    packagingId: "BOX-S",
    measurementVersion: 2,
    providerTotal: "42.74",
    customerCharge: "42.74",
    paymentMode: "prepaid",
    expiresAt: "2030-01-01T00:00:00.000Z",
  });
  assert.equal(acceptQuote(stored, weightChange).accepted, false);
});

test("multiple products with verified packaging and no invented measurements", () => {
  const catalog = [normalizePackagingDefinition(VERIFIED_BOX).packaging];
  const parcel = buildCheckoutParcelFromCatalog({
    items: [
      { productId: 1, quantity: 1, weight: 0.1, weightUnit: "kg", dimensions: { length: 8, width: 6, height: 4, unit: "cm" } },
      { productId: 2, variantId: 3, quantity: 2, variantWeight: 50, variantWeightUnit: "g", dimensions: { length: 5, width: 4, height: 2, unit: "cm" } },
    ],
    packagingId: "BOX-S",
    packagingCatalog: catalog,
    env: ENV,
  });
  assert.equal(parcel.ok, true);
  assert.equal(parcel.actualWeightGrams, 220);
  assert.notEqual(parcel.chargeableWeightGrams, 500);

  assert.throws(() =>
    assertCheckoutShippingPaymentAllowed(
      {
        deliveryMethod: "Standard",
        shippingQuoteRequired: true,
        shippingVerified: false,
        shippingStatus: PENDING_MEASUREMENT,
      },
      { DELHIVERY_CHECKOUT_ENABLED: "1", DELHIVERY_CHECKOUT_SHIPPING_VERIFICATION_TEST: "1" }
    )
  );
});

test("memory store saves and lists packaging without MySQL", async () => {
  const store = createMemoryPackagingStore([]);
  const saved = await store.save(VERIFIED_BOX);
  assert.equal(saved.ok, true);
  const listed = await store.list();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].id, "BOX-S");
});
