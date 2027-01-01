import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCheckoutParcelFromCatalog,
  estimatePackedDimensionsFromCatalog,
  parseCatalogDimensions,
  PACKAGING_TRUST_STAFF,
  PENDING_MEASUREMENT,
  resolveCheckoutPackaging,
  resolveLineCatalogMeasurement,
  roundChargeableWeightGrams,
} from "../services/checkout-parcel.js";
import { normalizePackagingDefinition } from "../services/packaging-master.js";
import {
  acceptQuote,
  assertCheckoutShippingPaymentAllowed,
  quoteFingerprint,
  SHIPPING_VERIFICATION_MESSAGE,
} from "../services/delhivery-shipping-policy.js";
import { buildCheckoutShippingFingerprintInput } from "../services/delhivery-checkout-quote.js";

const ENV = {
  DELHIVERY_ENV: "production",
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
};

const VERIFIED_BOX = normalizePackagingDefinition({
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
}).packaging;

const CATALOG = [VERIFIED_BOX];

test("catalog dimensions parse mixed unit shapes", () => {
  const cm = parseCatalogDimensions({ length: 20, width: 10, height: 5, unit: "cm" });
  assert.equal(cm.ok, true);
  assert.equal(cm.dimensions.lengthCm, 20);
  const mm = parseCatalogDimensions({ l: 200, w: 100, h: 50, unit: "mm" });
  assert.equal(mm.ok, true);
  assert.equal(mm.dimensions.lengthCm, 20);
  assert.equal(parseCatalogDimensions(null).ok, false);
  assert.equal(parseCatalogDimensions({ length: 0, width: 10, height: 10, unit: "cm" }).ok, false);
});

test("catalog breadth is a width alias and conflicts are rejected", () => {
  const production = [
    { length: 21, breadth: 10, height: 4, unit: "cm", widthCm: 10, lengthCm: 21 },
    { length: 3.3, breadth: 1, height: 1, unit: "cm", widthCm: 1, lengthCm: 3.3 },
    { length: 7.5, breadth: 0.7, height: 0.7, unit: "cm", widthCm: 0.7, lengthCm: 7.5 },
  ];
  for (const sample of production) {
    const parsed = parseCatalogDimensions(sample);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.dimensions.width, sample.breadth);
    assert.equal(parsed.dimensions.widthCm, sample.widthCm);
    assert.equal(parsed.dimensions.lengthCm, sample.lengthCm);
    const asJson = parseCatalogDimensions(JSON.stringify(sample));
    assert.equal(asJson.ok, true);
    assert.equal(asJson.dimensions.widthCm, sample.widthCm);
  }

  const breadthOnly = parseCatalogDimensions({ length: 12, Breadth: 8, height: 4, unit: "mm" });
  assert.equal(breadthOnly.ok, true);
  assert.equal(breadthOnly.dimensions.widthCm, 0.8);

  const matching = parseCatalogDimensions({ length: 12, width: "8.0", breadth: 8, height: 4, unit: "cm" });
  assert.equal(matching.ok, true);
  assert.equal(matching.dimensions.width, 8);

  const conflict = parseCatalogDimensions({ length: 12, width: 8, breadth: 9, height: 4, unit: "cm" });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, "dimensions_conflict");

  const invalidWidth = parseCatalogDimensions({ length: 12, width: 0, breadth: 9, height: 4, unit: "cm" });
  assert.equal(invalidWidth.ok, false);
  assert.equal(invalidWidth.reason, "dimensions_conflict");

  assert.equal(parseCatalogDimensions({ length: 12, width: -1, height: 4, unit: "cm" }).reason, "dimensions_invalid");
  assert.equal(parseCatalogDimensions({ length: 12, breadth: -1, height: 4, unit: "cm" }).reason, "dimensions_invalid");
  assert.equal(parseCatalogDimensions({ length: 12, height: 4, unit: "cm" }).reason, "dimensions_invalid");
  assert.equal(parseCatalogDimensions("{").reason, "dimensions_missing");
  assert.equal(parseCatalogDimensions({ length: 12, breadth: 8, height: 4, unit: "inch" }).reason, "dimensions_invalid");
  for (const unit of ["cm", "mm", "m", "in"]) {
    assert.equal(parseCatalogDimensions({ length: 1, breadth: 1, height: 1, unit }).ok, true);
  }
});

test("checkout accepts stored breadth measurements and complete unverified packaging", () => {
  const parcel = buildCheckoutParcelFromCatalog({
    items: [{
      productId: 98,
      quantity: 1,
      weight: 70,
      weightUnit: "g",
      dimensions: { length: 21, breadth: 10, height: 4, unit: "cm" },
    }],
    packagingId: "BOX-S",
    packagingCatalog: CATALOG,
    mode: "surface",
    env: ENV,
  });
  assert.equal(parcel.ok, true);
  assert.equal(parcel.lineMeasurements[0].dimensionsOk, true);
  assert.equal(parcel.lineMeasurements[0].weightItem.catalogDimensions.widthCm, 10);

  const unverified = buildCheckoutParcelFromCatalog({
    items: [{
      productId: 99,
      quantity: 1,
      weight: 5,
      weightUnit: "g",
      dimensions: { length: 3.3, breadth: 1, height: 1, unit: "cm" },
    }],
    packagingId: "BOX-S",
    packagingCatalog: [{ ...VERIFIED_BOX, measurementStatus: "unverified" }],
    mode: "surface",
    env: ENV,
  });
  assert.equal(unverified.ok, true);
  assert.equal(unverified.packagingWeightSource, "allowance");
  assert.equal(unverified.actualWeightGrams, 55);
  assert.equal(unverified.volumetricWeightGrams, 600);
  assert.equal(unverified.chargeableWeightGrams, 600);

  const incomplete = buildCheckoutParcelFromCatalog({
    items: [{
      productId: 99,
      quantity: 1,
      weight: 5,
      weightUnit: "g",
      dimensions: { length: 3.3, breadth: 1, height: 1, unit: "cm" },
    }],
    packagingId: "BOX-S",
    packagingCatalog: [{ ...VERIFIED_BOX, outerLength: null, measurementStatus: "incomplete" }],
    mode: "surface",
    env: ENV,
  });
  assert.equal(incomplete.ok, false);
  assert.equal(incomplete.status, PENDING_MEASUREMENT);
  assert.equal(incomplete.chargeableWeightGrams, null);
});

test("conflicting variant dimensions do not inherit product measurements for checkout", () => {
  const blocked = buildCheckoutParcelFromCatalog({
    items: [{
      productId: 99,
      variantId: 503,
      quantity: 1,
      weight: 5,
      weightUnit: "g",
      dimensions: { length: 3.3, breadth: 1, height: 1, unit: "cm" },
      variantDimensions: { length: 3.3, width: 2, breadth: 9, height: 1, unit: "cm" },
    }],
    packagingId: "BOX-S",
    packagingCatalog: CATALOG,
    mode: "surface",
    env: ENV,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.status, PENDING_MEASUREMENT);
  assert.equal(blocked.reason, "dimensions_conflict");
  assert.equal(blocked.chargeableWeightGrams, null);
  assert.equal(blocked.lineMeasurements[0].dimensionsOk, false);
  assert.equal(blocked.lineMeasurements[0].weightItem.catalogDimensions, null);

  const invalidVariant = buildCheckoutParcelFromCatalog({
    items: [{
      productId: 99,
      variantId: 504,
      quantity: 1,
      variantWeight: 5,
      variantWeightUnit: "g",
      dimensions: { length: 3.3, breadth: 1, height: 1, unit: "cm" },
      variantDimensions: { length: 3.3, width: 0, height: 1, unit: "cm" },
    }],
    packagingId: "BOX-S",
    packagingCatalog: CATALOG,
    mode: "surface",
    env: ENV,
  });
  assert.equal(invalidVariant.ok, false);
  assert.equal(invalidVariant.reason, "dimensions_invalid");
  assert.equal(invalidVariant.chargeableWeightGrams, null);

  const inherited = buildCheckoutParcelFromCatalog({
    items: [{
      productId: 99,
      variantId: 501,
      quantity: 1,
      weight: 5,
      weightUnit: "g",
      dimensions: { length: 3.3, breadth: 1, height: 1, unit: "cm" },
      variantDimensions: null,
    }],
    packagingId: "BOX-S",
    packagingCatalog: CATALOG,
    mode: "surface",
    env: ENV,
  });
  assert.equal(inherited.ok, true);
  assert.equal(inherited.lineMeasurements[0].dimensionsOk, true);
  assert.equal(inherited.lineMeasurements[0].weightItem.catalogDimensions.widthCm, 1);
});

test("single product aggregates quantity and packaging into chargeable weight", () => {
  const parcel = buildCheckoutParcelFromCatalog({
    items: [{ productId: 1, quantity: 2, weight: 100, weightUnit: "g", dimensions: { length: 5, width: 5, height: 5, unit: "cm" } }],
    packagingId: "BOX-S",
    packagingCatalog: CATALOG,
    mode: "surface",
    env: ENV,
  });
  assert.equal(parcel.ok, true);
  // actual = 100*2 + 20 = 220; volumetric = (20*15*10)/5000*1000 = 600; chargeable = 600
  assert.equal(parcel.actualWeightGrams, 220);
  assert.equal(parcel.volumetricWeightGrams, 600);
  assert.equal(parcel.chargeableWeightGrams, 600);
});

test("multiple products and variant quantities with mixed units", () => {
  const large = normalizePackagingDefinition({
    ...VERIFIED_BOX,
    id: "BOX-L",
    outerLength: 300,
    outerWidth: 200,
    outerHeight: 100,
    emptyWeight: 0.05,
    dimensionUnit: "mm",
    weightUnit: "kg",
    measurementStatus: "verified",
  }).packaging;
  const parcel = buildCheckoutParcelFromCatalog({
    items: [
      { productId: 1, quantity: 1, weight: 0.2, weightUnit: "kg", dimensions: { length: 8, width: 6, height: 4, unit: "cm" } },
      {
        productId: 2,
        variantId: 9,
        quantity: 3,
        variantWeight: 50,
        variantWeightUnit: "g",
        variantDimensions: { length: 100, width: 50, height: 20, unit: "mm" },
      },
    ],
    packagingId: "BOX-L",
    packagingCatalog: [large],
    mode: "surface",
    env: ENV,
  });
  assert.equal(parcel.ok, true);
  // actual = 200 + 150 + 50 = 400g; volumetric = (30*20*10)/5000*1000 = 1200; chargeable 1200
  assert.equal(parcel.actualWeightGrams, 400);
  assert.equal(parcel.volumetricWeightGrams, 1200);
  assert.equal(parcel.chargeableWeightGrams, 1200);
  assert.equal(parcel.weightItems[1].variantWeight, 50);
});

test("volumetric weight greater than actual is selected", () => {
  const bulky = normalizePackagingDefinition({
    ...VERIFIED_BOX,
    id: "BOX-BULK",
    outerLength: 40,
    outerWidth: 30,
    outerHeight: 20,
    emptyWeight: 10,
    measurementStatus: "verified",
  }).packaging;
  const parcel = buildCheckoutParcelFromCatalog({
    items: [{ productId: 1, quantity: 1, weight: 100, weightUnit: "g", dimensions: { length: 8, width: 6, height: 4, unit: "cm" } }],
    packagingId: "BOX-BULK",
    packagingCatalog: [bulky],
    mode: "surface",
    env: ENV,
  });
  assert.equal(parcel.actualWeightGrams, 110);
  assert.equal(parcel.volumetricWeightGrams, 4800);
  assert.equal(parcel.chargeableWeightGrams, 4800);
});

test("missing or zero measurements fail closed as pending_measurement", () => {
  const missingWeight = buildCheckoutParcelFromCatalog({
    items: [{ productId: 1, quantity: 1 }],
    packagingId: "BOX-S",
    packagingCatalog: CATALOG,
    env: ENV,
  });
  assert.equal(missingWeight.ok, false);
  assert.equal(missingWeight.status, PENDING_MEASUREMENT);

  const zeroPack = resolveCheckoutPackaging({
    packagingId: "BOX-S",
    packagingCatalog: [
      {
        ...VERIFIED_BOX,
        emptyWeight: 0,
        measurementStatus: "incomplete",
      },
    ],
  });
  assert.equal(zeroPack.ok, false);

  const noPack = buildCheckoutParcelFromCatalog({
    items: [{ productId: 1, quantity: 1, weight: 100, weightUnit: "g", dimensions: { length: 8, width: 6, height: 4, unit: "cm" } }],
    packagingCatalog: CATALOG,
    env: ENV,
  });
  assert.equal(noPack.ok, true);
  assert.equal(noPack.packagingId, null);
  assert.equal(noPack.packagingWeightSource, "allowance");
  assert.equal(noPack.actualWeightGrams, 150);
  assert.equal(noPack.parcel.packedDimensions.length, 8);
  assert.equal(noPack.parcel.packedDimensions.width, 6);
  assert.equal(noPack.parcel.packedDimensions.height, 4);
  assert.equal(noPack.chargeableWeightGrams, 150);
});

test("checkout estimates parcel dimensions from stored product measurements without a box", () => {
  const stacked = estimatePackedDimensionsFromCatalog([
    { quantity: 2, catalogDimensions: { lengthCm: 8, widthCm: 6, heightCm: 4 } },
    { quantity: 1, catalogDimensions: { lengthCm: 10, widthCm: 3, heightCm: 2 } },
  ]);
  assert.equal(stacked.ok, true);
  assert.equal(stacked.packedDimensions.length, 10);
  assert.equal(stacked.packedDimensions.width, 6);
  assert.equal(stacked.packedDimensions.height, 10);

  const parcel = buildCheckoutParcelFromCatalog({
    items: [
      { productId: 1, quantity: 2, weight: 100, weightUnit: "g", dimensions: { length: 8, width: 6, height: 4, unit: "cm" } },
    ],
    env: ENV,
  });
  assert.equal(parcel.ok, true);
  assert.equal(parcel.productWeightGrams, 200);
  assert.equal(parcel.packagingWeightSource, "allowance");
  assert.equal(parcel.actualWeightGrams, 250);
  assert.equal(parcel.parcel.packedDimensions.height, 8);
  assert.equal(parcel.volumetricWeightGrams, 76.8);
  assert.equal(parcel.chargeableWeightGrams, 250);

  const missing = buildCheckoutParcelFromCatalog({
    items: [{ productId: 1, quantity: 1, weight: 100, weightUnit: "g", dimensions: null }],
    env: ENV,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.status, PENDING_MEASUREMENT);
  assert.equal(missing.chargeableWeightGrams, null);
});

test("single, quantity and mixed carts keep conservative stored-dimension estimates", () => {
  const single = buildCheckoutParcelFromCatalog({
    items: [{ productId: 1, quantity: 1, weight: 100, weightUnit: "g", dimensions: { length: 4, width: 8, height: 6, unit: "cm" } }],
    env: ENV,
  });
  assert.equal(single.ok, true);
  assert.equal(single.parcel.packedDimensions.length, 8);
  assert.equal(single.parcel.packedDimensions.width, 6);
  assert.equal(single.parcel.packedDimensions.height, 4);
  assert.equal(single.actualWeightGrams, 150);
  assert.equal(single.volumetricWeightGrams, 38.4);
  assert.equal(single.chargeableWeightGrams, 150);
  assert.equal(single.chargeableWeightGrams, Math.ceil(Math.max(single.actualWeightGrams, single.volumetricWeightGrams)));

  const quantity = buildCheckoutParcelFromCatalog({
    items: [{ productId: 1, quantity: 3, weight: 40, weightUnit: "g", dimensions: { length: 10, width: 4, height: 2, unit: "cm" } }],
    env: ENV,
  });
  assert.equal(quantity.ok, true);
  assert.equal(quantity.productWeightGrams, 120);
  assert.equal(quantity.actualWeightGrams, 170);
  assert.equal(quantity.parcel.packedDimensions.length, 10);
  assert.equal(quantity.parcel.packedDimensions.width, 4);
  assert.equal(quantity.parcel.packedDimensions.height, 6);
  const quantityVolume = 10 * 4 * 6;
  assert.ok(quantityVolume >= 10 * 4 * 2 * 3);
  assert.equal(quantity.volumetricWeightGrams, 48);
  assert.equal(quantity.chargeableWeightGrams, 170);

  const mixed = buildCheckoutParcelFromCatalog({
    items: [
      { productId: 1, quantity: 2, weight: 100, weightUnit: "g", dimensions: { length: 8, width: 6, height: 4, unit: "cm" } },
      { productId: 2, quantity: 1, weight: 50, weightUnit: "g", dimensions: { length: 10, width: 3, height: 2, unit: "cm" } },
    ],
    env: ENV,
  });
  assert.equal(mixed.ok, true);
  assert.equal(mixed.productWeightGrams, 250);
  assert.equal(mixed.actualWeightGrams, 300);
  assert.equal(mixed.parcel.packedDimensions.length, 10);
  assert.equal(mixed.parcel.packedDimensions.width, 6);
  assert.equal(mixed.parcel.packedDimensions.height, 10);
  const mixedVolume = 10 * 6 * 10;
  assert.ok(mixedVolume >= (8 * 6 * 4 * 2) + (10 * 3 * 2));
  assert.equal(mixed.volumetricWeightGrams, 120);
  assert.equal(mixed.chargeableWeightGrams, 300);

  const bulky = buildCheckoutParcelFromCatalog({
    items: [{ productId: 3, quantity: 1, weight: 80, weightUnit: "g", dimensions: { length: 30, width: 20, height: 20, unit: "cm" } }],
    env: ENV,
  });
  assert.equal(bulky.actualWeightGrams, 130);
  assert.equal(bulky.volumetricWeightGrams, 2400);
  assert.equal(bulky.chargeableWeightGrams, 2400);

  const mixedMissing = buildCheckoutParcelFromCatalog({
    items: [
      { productId: 1, quantity: 1, weight: 100, weightUnit: "g", dimensions: { length: 8, width: 6, height: 4, unit: "cm" } },
      { productId: 2, quantity: 1, weight: 50, weightUnit: "g", dimensions: null },
    ],
    env: ENV,
  });
  assert.equal(mixedMissing.ok, false);
  assert.equal(mixedMissing.status, PENDING_MEASUREMENT);
  assert.equal(mixedMissing.chargeableWeightGrams, null);
});

test("packaging weight is required and never assumed", () => {
  const line = resolveLineCatalogMeasurement({ quantity: 1, weight: 100, weightUnit: "g" });
  assert.equal(line.weightOk, true);
  assert.equal(line.ok, false);
  assert.equal(line.dimensionsOk, false);
  const pack = resolveCheckoutPackaging({});
  assert.equal(pack.ok, false);
  assert.ok(pack.errors.includes("packaging_missing"));
});

test("staff trust mode still accepts server-loaded packaging object", () => {
  const parcel = buildCheckoutParcelFromCatalog({
    items: [{ productId: 1, quantity: 2, weight: 100, weightUnit: "g", dimensions: { length: 5, width: 5, height: 5, unit: "cm" } }],
    trustMode: PACKAGING_TRUST_STAFF,
    trustedPackaging: VERIFIED_BOX,
    mode: "surface",
    env: ENV,
  });
  assert.equal(parcel.ok, true);
  assert.equal(parcel.chargeableWeightGrams, 600);
});

test("quote fingerprint invalidates when parcel measurement changes", () => {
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
    providerTotal: "42.74",
    customerCharge: "42.74",
    paymentMode: "prepaid",
    expiresAt: "2030-01-01T00:00:00.000Z",
  });
  const stored = quoteFingerprint(base);
  assert.equal(acceptQuote(stored, base).accepted, true);
  const changedInput = buildCheckoutShippingFingerprintInput({
    items: [{ productId: 1, quantity: 1 }],
    merchandise: 999,
    discountAmount: 0,
    destinationPin: "476001",
    mode: "surface",
    chargeableWeightGrams: 700,
    actualWeightGrams: 220,
    volumetricWeightGrams: 700,
    packagingWeight: 20,
    packedDimensions: { length: 20, width: 15, height: 10, unit: "cm" },
    divisor: 5000,
    providerTotal: "42.74",
    customerCharge: "42.74",
    paymentMode: "prepaid",
    expiresAt: "2030-01-01T00:00:00.000Z",
  });
  assert.equal(acceptQuote(stored, changedInput).accepted, false);
});

test("payment is blocked when parcel measurement fails", () => {
  assert.throws(
    () =>
      assertCheckoutShippingPaymentAllowed(
        {
          deliveryMethod: "Standard",
          shippingQuoteRequired: true,
          shippingVerified: false,
          shippingStatus: PENDING_MEASUREMENT,
          shippingVerificationMessage: SHIPPING_VERIFICATION_MESSAGE,
          courierCharge: null,
          customerShipping: null,
        },
        { DELHIVERY_CHECKOUT_ENABLED: "1", DELHIVERY_CHECKOUT_SHIPPING_VERIFICATION_TEST: "1" }
      ),
    (error) => error.code === "SHIPPING_QUOTE_REQUIRED"
  );
});

test("chargeable grams ceil and never invent 500g", () => {
  assert.equal(roundChargeableWeightGrams(100.1), 101);
  assert.equal(roundChargeableWeightGrams(500), 500);
  assert.equal(roundChargeableWeightGrams(0), null);
  const empty = buildCheckoutParcelFromCatalog({
    items: [],
    packagingId: "BOX-S",
    packagingCatalog: CATALOG,
    env: ENV,
  });
  assert.notEqual(empty.chargeableWeightGrams, 500);
  assert.equal(empty.chargeableWeightGrams, null);
});
