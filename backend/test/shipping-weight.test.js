import assert from "node:assert/strict";
import test from "node:test";
import { calculateParcelWeight, calculateParcels, dimensionToCentimetres, readVolumetricDivisor, weightToGrams } from "../services/shipping-weight.js";

const packed = { length: 10, width: 10, height: 10, unit: "cm" };

function parcel(overrides = {}) {
  return calculateParcelWeight({
    items: [{ weight: 100, weightUnit: "g", quantity: 1 }],
    packagingWeight: 20,
    packagingWeightUnit: "g",
    packedDimensions: packed,
    divisor: 5000,
    ...overrides,
  });
}

test("grams and kilograms convert, and unknown units are rejected", () => {
  assert.equal(weightToGrams(1500, "g"), 1500);
  assert.equal(weightToGrams(1.5, "kg"), 1500);
  assert.equal(weightToGrams(1, "lb"), 453.592);
  assert.equal(weightToGrams(1, "oz"), 28.35);
  assert.equal(dimensionToCentimetres(100, "mm"), 10);
  assert.equal(dimensionToCentimetres(1, "m"), 100);
  assert.equal(dimensionToCentimetres(1, "ft"), null);
});

test("variant weight takes priority and quantity multiplies the selected weight", () => {
  const product = parcel();
  assert.equal(product.actualWeightGrams, 120);
  const variant = parcel({ items: [{ weight: 100, weightUnit: "g", variantWeight: 250, variantWeightUnit: "g", quantity: 2 }] });
  assert.equal(variant.actualWeightGrams, 520);
  const invalidVariant = parcel({ items: [{ weight: 100, weightUnit: "g", variantWeight: 0, variantWeightUnit: "g", quantity: 1 }] });
  assert.equal(invalidVariant.ok, false);
});

test("volumetric weight uses the supplied divisor and chargeable weight is the greater value", () => {
  const fiveThousand = parcel();
  assert.equal(fiveThousand.volumetricWeightGrams, 200);
  assert.equal(fiveThousand.chargeableWeightGrams, 200);
  const fourThousand = parcel({ divisor: 4000 });
  assert.equal(fourThousand.volumetricWeightGrams, 250);
  const heavier = parcel({ items: [{ weight: 1, weightUnit: "kg", quantity: 1 }] });
  assert.equal(heavier.actualWeightGrams, 1020);
  assert.equal(heavier.chargeableWeightGrams, 1020);
  const lighter = parcel({ items: [{ weight: 50, weightUnit: "g", quantity: 1 }], divisor: 4000 });
  assert.equal(lighter.chargeableWeightGrams, 250);
});

test("missing or invalid weight, dimensions, and divisor fail without a substitute", () => {
  assert.equal(parcel({ items: [{ weight: null, weightUnit: "g", quantity: 1 }] }).ok, false);
  assert.equal(parcel({ packedDimensions: null }).errors.includes("Packed dimensions are incomplete."), true);
  assert.equal(parcel({ divisor: "" }).errors.includes("Volumetric divisor is missing."), true);
  assert.equal(parcel({ divisor: 0 }).errors.includes("Volumetric divisor is invalid."), true);
  assert.equal(parcel({ divisor: -5000 }).ok, false);
  assert.equal(parcel({ items: [{ weight: -1, weightUnit: "g", quantity: 1 }] }).ok, false);
  assert.equal(parcel({ packagingWeight: 0 }).ok, false);
  const fractional = parcel({ items: [{ weight: 100, weightUnit: "g", quantity: 1.5 }] });
  assert.equal(fractional.ok, false);
  assert.equal(fractional.chargeableWeightGrams, null);
});

test("parcels stay independent and divisors stay environment specific", () => {
  const result = calculateParcels([
    { items: [{ weight: 100, weightUnit: "g", quantity: 1 }], packagingWeight: 10, packedDimensions: packed },
    { items: [{ weight: 200, weightUnit: "g", quantity: 1 }], packagingWeight: 10, packedDimensions: packed },
  ], { divisor: 5000 });
  assert.equal(result.ok, true);
  assert.equal(result.parcels[0].chargeableWeightGrams, 200);
  assert.equal(result.parcels[1].chargeableWeightGrams, 210);
  assert.equal(result.combinedChargeableWeightGrams, null);
  const staging = { DELHIVERY_ENV: "staging", DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR: "4000", DELHIVERY_STAGING_EXPRESS_VOLUMETRIC_DIVISOR: "5000" };
  assert.equal(readVolumetricDivisor(staging, "surface").divisor, 4000);
  assert.equal(readVolumetricDivisor(staging, "express").divisor, 5000);
  assert.equal(readVolumetricDivisor({ DELHIVERY_ENV: "production", DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "4500", DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "6000" }, "express").divisor, 6000);
  assert.equal(readVolumetricDivisor({ DELHIVERY_ENV: "staging", DELHIVERY_STAGING_VOLUMETRIC_DIVISOR: "4000" }, "surface").ok, false);
  assert.equal(readVolumetricDivisor({ DELHIVERY_ENV: "production", DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "0" }, "surface").ok, false);
  assert.equal(readVolumetricDivisor(staging).ok, false);
});

test("surface and express chargeable weights stay independent", () => {
  const input = { items: [{ weight: 499, weightUnit: "g", quantity: 1 }], packagingWeight: 1, packagingWeightUnit: "g", packedDimensions: { length: 30, width: 20, height: 10, unit: "cm" } };
  const surface = calculateParcelWeight({ ...input, divisor: 4000 });
  const express = calculateParcelWeight({ ...input, divisor: 5000 });
  assert.equal(surface.volumetricWeightGrams, 1500);
  assert.equal(surface.chargeableWeightGrams, 1500);
  assert.equal(express.volumetricWeightGrams, 1200);
  assert.equal(express.chargeableWeightGrams, 1200);
  const actualWins = calculateParcelWeight({ ...input, items: [{ weight: 1999, weightUnit: "g", quantity: 1 }], divisor: 5000 });
  assert.equal(actualWins.chargeableWeightGrams, 2000);
  const equal = calculateParcelWeight({ ...input, items: [{ weight: 1499, weightUnit: "g", quantity: 1 }], divisor: 4000 });
  assert.equal(equal.chargeableWeightGrams, 1500);
});

test("dashboard parcel uses 5000 and chargeable weight is the greater gram value", () => {
  assert.equal(weightToGrams(0.5, "kg"), 500);
  const result = calculateParcelWeight({
    items: [{ weight: 0.5, weightUnit: "kg", quantity: 1 }],
    packagingWeight: 0,
    packagingWeightUnit: "g",
    packedDimensions: { length: 40, width: 30, height: 20, unit: "cm" },
    divisor: 5000,
  });
  assert.equal(result.ok, false);
  const packed = calculateParcelWeight({
    items: [{ weight: 480, weightUnit: "g", quantity: 1 }],
    packagingWeight: 20,
    packedDimensions: { length: 40, width: 30, height: 20, unit: "cm" },
    divisor: 5000,
  });
  assert.equal(packed.actualWeightGrams, 500);
  assert.equal(packed.volumetricWeightGrams, 4800);
  assert.equal(packed.chargeableWeightGrams, 4800);
  const production = { DELHIVERY_ENV: "production", DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000", DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000" };
  assert.equal(readVolumetricDivisor(production, "surface").divisor, 5000);
  assert.equal(readVolumetricDivisor(production, "express").divisor, 5000);
});
