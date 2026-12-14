/**
 * Focused fake-only packaging readiness and fit-gated bulk assignment tests.
 * No database connection and no invented catalog measurements.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {
  applyFitGatedBulkAssignment,
  buildPackagingReadinessReport,
  itemFitsVerifiedPackaging,
  quantityLimitForVerifiedPackaging,
  resolveStoredScopeMeasurement,
} from "../services/packaging-readiness.js";

const VERIFIED_BOX = {
  id: "BOX-S",
  name: "Small verified box",
  innerLength: 20,
  innerWidth: 15,
  innerHeight: 10,
  outerLength: 22,
  outerWidth: 17,
  outerHeight: 12,
  emptyWeight: 80,
  dimensionUnit: "cm",
  weightUnit: "g",
  status: "active",
  measurementStatus: "verified",
  measurementVersion: 1,
};

const PRODUCT_COMPLETE = {
  id: 11,
  name: "Measured product",
  status: "Active",
  weight: 250,
  weight_unit: "g",
  dimensions: { length: 12, width: 8, height: 4, unit: "cm" },
};

test("stored measurements are required and are never invented", () => {
  const missing = resolveStoredScopeMeasurement({ id: 1, name: "No measures" }, null);
  assert.equal(missing.ok, false);
  assert.ok(missing.missing.includes("weight_missing_or_invalid"));
  assert.ok(missing.missing.includes("dimensions_missing"));
  assert.equal(missing.weightGrams, null);
  assert.equal(missing.dimensions, null);
});

test("physical fit and quantity limits use stored item dimensions and verified inner box only", () => {
  const fit = itemFitsVerifiedPackaging(PRODUCT_COMPLETE.dimensions, VERIFIED_BOX);
  assert.equal(fit.fits, true);
  const limit = quantityLimitForVerifiedPackaging(PRODUCT_COMPLETE.dimensions, VERIFIED_BOX);
  assert.equal(limit.fits, true);
  assert.ok(limit.maxQuantity >= 1);
  assert.equal(limit.maxQuantity, 5);
  const tooBig = itemFitsVerifiedPackaging({ length: 40, width: 8, height: 4, unit: "cm" }, VERIFIED_BOX);
  assert.equal(tooBig.fits, false);
  assert.equal(tooBig.maxQuantity, 0);
  assert.equal(tooBig.reason, "physical_fit_failed");
  const unverified = itemFitsVerifiedPackaging(PRODUCT_COMPLETE.dimensions, {
    ...VERIFIED_BOX,
    measurementStatus: "unverified",
  });
  assert.equal(unverified.fits, false);
  assert.equal(unverified.maxQuantity, 0);
});

test("readiness report lists missing measurements and assignments without inventing rows", () => {
  const report = buildPackagingReadinessReport({
    products: [
      PRODUCT_COMPLETE,
      { id: 12, name: "Incomplete", status: "Active", weight: null, dimensions: null },
    ],
    variants: [],
    packaging: [VERIFIED_BOX],
    assignments: [],
  });
  assert.equal(report.inventedMeasurements, false);
  assert.equal(report.inventedAssignments, false);
  assert.equal(report.missingMeasurements.length, 1);
  assert.equal(report.missingMeasurements[0].productId, 12);
  assert.equal(report.missingAssignments.length, 1);
  assert.equal(report.missingAssignments[0].productId, 11);
  assert.equal(report.bulkEligible.length, 1);
  assert.equal(report.bulkEligible[0].productId, 11);
  assert.equal(report.bulkEligible[0].packagingId, "BOX-S");
  assert.equal(report.bulkEligible[0].maxQuantity, 5);
});

test("bulk assignment preview does not write and confirm assigns only fit-gated scopes", async () => {
  const writes = [];
  const query = async (sql) => {
    if (/FROM products/i.test(sql)) {
      return [
        PRODUCT_COMPLETE,
        { id: 12, name: "Incomplete", status: "Active", weight: null, dimensions: null },
        { id: 13, name: "Too large", status: "Active", weight: 200, weight_unit: "g", dimensions: { length: 40, width: 10, height: 4, unit: "cm" } },
      ];
    }
    if (/FROM product_variants/i.test(sql)) return [];
    if (/FROM packaging_master/i.test(sql)) {
      return [{
        id: "BOX-S",
        name: "Small verified box",
        inner_length: 20,
        inner_width: 15,
        inner_height: 10,
        outer_length: 22,
        outer_width: 17,
        outer_height: 12,
        empty_weight: 80,
        dimension_unit: "cm",
        weight_unit: "g",
        status: "active",
        measurement_status: "verified",
        measurement_version: 1,
        row_version: 1,
      }];
    }
    if (/FROM packaging_sku_eligibility/i.test(sql)) return [];
    throw new Error(`unexpected sql ${sql}`);
  };

  const preview = await applyFitGatedBulkAssignment({
    packagingId: "BOX-S",
    confirm: false,
    query,
    upsertEligibility: async (payload) => {
      writes.push(payload);
      return payload;
    },
  });
  assert.equal(preview.applied, false);
  assert.equal(preview.eligible.length, 1);
  assert.equal(preview.eligible[0].productId, 11);
  assert.equal(preview.eligible[0].maxQuantity, 5);
  assert.equal(writes.length, 0);

  const overLimit = await applyFitGatedBulkAssignment({
    packagingId: "BOX-S",
    confirm: false,
    scopes: [{ productId: 11, quantity: 6 }],
    query,
    upsertEligibility: async (payload) => {
      writes.push(payload);
      return payload;
    },
  });
  assert.equal(overLimit.applied, false);
  assert.equal(overLimit.eligible.length, 0);
  assert.equal(overLimit.skippedQuantity[0].reason, "quantity_limit_exceeded");
  assert.equal(writes.length, 0);

  const applied = await applyFitGatedBulkAssignment({
    packagingId: "BOX-S",
    confirm: true,
    actor: { id: 7, role: "Staff", permissions: ["shipping"] },
    query,
    upsertEligibility: async (payload) => {
      writes.push(payload);
      return { eligibility: payload };
    },
  });
  assert.equal(applied.applied, true);
  assert.equal(applied.assigned.length, 1);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].productId, 11);
  assert.equal(writes[0].packagingId, "BOX-S");
});

test("stored breadth measurements classify as complete and keep variant fallback", () => {
  const products = [
    { id: 98, name: "Box 98", status: "Active", weight: 70, weight_unit: "g", dimensions: { length: 21, breadth: 10, height: 4, unit: "cm" } },
    { id: 99, name: "Box 99", status: "Active", weight: 5, weight_unit: "g", dimensions: { length: 3.3, breadth: 1, height: 1, unit: "cm" } },
    { id: 100, name: "Box 100", status: "Active", weight: 5, weight_unit: "g", dimensions: JSON.stringify({ length: 7.5, breadth: 0.7, height: 0.7, unit: "cm" }) },
  ];
  for (const product of products) {
    const measurement = resolveStoredScopeMeasurement(product, null);
    assert.equal(measurement.ok, true, `product ${product.id} should parse`);
    assert.equal(measurement.dimensionSource, "product");
  }

  const tooLong = itemFitsVerifiedPackaging(products[0].dimensions, VERIFIED_BOX);
  assert.equal(tooLong.fits, false);
  assert.equal(tooLong.reason, "physical_fit_failed");
  const small = itemFitsVerifiedPackaging(products[1].dimensions, VERIFIED_BOX);
  assert.equal(small.fits, true);
  assert.ok(small.maxQuantity >= 1);

  const inherited = resolveStoredScopeMeasurement(products[1], {
    id: 501,
    product_id: 99,
    status: "Active",
    weight: null,
    dimensions: null,
  });
  assert.equal(inherited.ok, true);
  assert.equal(inherited.dimensionSource, "product");
  assert.equal(inherited.weightSource, "product");

  const variantBreadth = resolveStoredScopeMeasurement(
    { id: 104, name: "No product dims", status: "Active", weight: 20, weight_unit: "g", dimensions: null },
    { id: 502, product_id: 104, status: "Active", weight: null, dimensions: { length: 4, breadth: 2, height: 1, unit: "cm" } }
  );
  assert.equal(variantBreadth.ok, true);
  assert.equal(variantBreadth.dimensionSource, "variant");
  assert.equal(variantBreadth.dimensions.widthCm, 2);

  const conflictFailsClosed = resolveStoredScopeMeasurement(products[1], {
    id: 503,
    product_id: 99,
    status: "Active",
    weight: 5,
    weight_unit: "g",
    dimensions: { length: 3.3, width: 2, breadth: 9, height: 1, unit: "cm" },
  });
  assert.equal(conflictFailsClosed.ok, false);
  assert.deepEqual(conflictFailsClosed.missing, ["dimensions_conflict"]);
  assert.equal(conflictFailsClosed.dimensions, null);
  assert.equal(conflictFailsClosed.dimensionSource, null);

  const invalidFailsClosed = resolveStoredScopeMeasurement(products[1], {
    id: 504,
    product_id: 99,
    status: "Active",
    weight: 5,
    weight_unit: "g",
    dimensions: { length: 3.3, width: 0, height: 1, unit: "cm" },
  });
  assert.equal(invalidFailsClosed.ok, false);
  assert.deepEqual(invalidFailsClosed.missing, ["dimensions_invalid"]);
  assert.equal(invalidFailsClosed.dimensionSource, null);

  const guarded = buildPackagingReadinessReport({
    products: [products[1]],
    variants: [{
      id: 503,
      product_id: 99,
      sku: "CONFLICT",
      status: "Active",
      weight: 5,
      weight_unit: "g",
      dimensions: { length: 3.3, width: 2, breadth: 9, height: 1, unit: "cm" },
    }],
    packaging: [VERIFIED_BOX],
    assignments: [],
  });
  assert.equal(guarded.missingMeasurements.length, 1);
  assert.equal(guarded.missingMeasurements[0].variantId, 503);
  assert.deepEqual(guarded.missingMeasurements[0].missing, ["dimensions_conflict"]);
  assert.equal(guarded.bulkEligible.length, 0);
  assert.equal(itemFitsVerifiedPackaging(conflictFailsClosed.dimensions, VERIFIED_BOX).fits, false);

  const report = buildPackagingReadinessReport({
    products,
    variants: [],
    packaging: [VERIFIED_BOX],
    assignments: [],
  });
  assert.deepEqual(report.missingMeasurements.map((row) => row.productId), []);
  assert.deepEqual(report.missingAssignments.map((row) => row.productId), [98, 99, 100]);
  assert.deepEqual(report.bulkEligible.map((row) => row.productId), [99, 100]);
});
