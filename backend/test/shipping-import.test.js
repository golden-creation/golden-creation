import assert from "node:assert/strict";
import test from "node:test";
import { planShippingUpdate } from "../services/product-import.js";
import { calculateParcelWeight } from "../services/shipping-weight.js";

const existing = { weight: 10, weight_unit: "g", dimensions: { length: 2, breadth: 3, height: 4, unit: "cm" } };

test("positive decimal shipping values are kept and blanks preserve the existing measurement", () => {
  const plan = planShippingUpdate({ Weight: "1.5", "Weight Unit": "kg", Length: "30.25" }, existing);
  assert.equal(plan.problems.length, 0);
  assert.equal(plan.weight, 1.5);
  assert.equal(plan.weightUnit, "kg");
  assert.equal(plan.dimensions.length, 30.25);
  assert.equal(plan.dimensions.breadth, 3);
  assert.equal(plan.dimensions.height, 4);
  assert.equal(plan.dimensions.unit, "cm");
  const blank = planShippingUpdate({ Weight: "", Length: "" }, existing);
  assert.equal(blank.hasWeight, false);
  assert.equal(blank.hasDimensions, false);
});

test("zero, negative, text, and unsupported units are rejected", () => {
  assert.match(planShippingUpdate({ Weight: "0" }, existing).problems[0], /greater than 0/);
  assert.match(planShippingUpdate({ Weight: "-1" }, existing).problems[0], /positive number/);
  assert.match(planShippingUpdate({ Length: "wide" }, existing).problems[0], /positive number/);
  assert.match(planShippingUpdate({ Breadth: "0" }, existing).problems[0], /greater than 0/);
  assert.match(planShippingUpdate({ "Weight Unit": "stone" }, existing).problems[0], /unsupported weight unit/);
  assert.match(planShippingUpdate({ Length: "10", "Dimension Unit": "ft" }, existing).problems[0], /unsupported dimension unit/);
});

test("a new dimension set requires a unit and can feed both volumetric modes", () => {
  const missingUnit = planShippingUpdate({ Length: "30", Breadth: "20", Height: "10" }, {});
  assert.match(missingUnit.problems[0], /dimension unit/);
  const plan = planShippingUpdate({ Weight: "500", "Weight Unit": "g", Length: "30", Breadth: "20", Height: "10", "Dimension Unit": "cm" }, {});
  const packed = { length: plan.dimensions.length, width: plan.dimensions.breadth, height: plan.dimensions.height, unit: plan.dimensions.unit };
  const surface = calculateParcelWeight({ items: [{ weight: plan.weight, weightUnit: "g", quantity: 1 }], packagingWeight: 1, packedDimensions: packed, divisor: 4000 });
  const express = calculateParcelWeight({ items: [{ weight: plan.weight, weightUnit: "g", quantity: 1 }], packagingWeight: 1, packedDimensions: packed, divisor: 5000 });
  assert.equal(surface.ok, true);
  assert.equal(express.ok, true);
  assert.equal(surface.chargeableWeightGrams, 1500);
  assert.equal(express.chargeableWeightGrams, 1200);
});

test("PRD-3391 style variant overrides stay on the variant that was measured", () => {
  const gold = planShippingUpdate({ "Variant SKU": "8940-GOLD", Weight: "40", "Weight Unit": "g" }, { dimensions: { unit: "cm" } });
  const silver = planShippingUpdate({ "Variant SKU": "8940-SILVER", Length: "14", Breadth: "1", Height: "1", "Dimension Unit": "cm" }, {});
  const retail = planShippingUpdate({
    "Product ID": "11",
    SKU: "GC-TEST",
    "Product Weight (g)": "180",
    "Product Length (cm)": "12.5",
    "Product Width (cm)": "4",
    "Product Height (cm)": "2",
    "Measurement Remarks": "retail pack only",
  }, { price: 800, stock_quantity: 3, dimensions: { length: 1, breadth: 1, height: 1, unit: "cm" } });
  assert.equal(retail.problems.length, 0);
  assert.equal(retail.weight, 180);
  assert.equal(retail.weightUnit, "g");
  assert.equal(retail.dimensions.length, 12.5);
  assert.equal(retail.dimensions.breadth, 4);
  assert.equal(retail.dimensions.height, 2);
  assert.equal(retail.dimensions.unit, "cm");
  assert.equal(retail.price, undefined);
  assert.match(planShippingUpdate({ "Product Weight (g)": "0" }, existing).problems[0], /greater than 0/);
  assert.match(planShippingUpdate({ "Product Length (cm)": "-2", "Product Width (cm)": "1", "Product Height (cm)": "1" }, existing).problems[0], /positive number/);
  assert.equal(gold.problems.length, 0);
  assert.equal(gold.weight, 40);
  assert.equal(gold.hasDimensions, false);
  assert.equal(silver.dimensions.length, 14);
  assert.equal(silver.weight, null);
});
