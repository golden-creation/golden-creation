import test from "node:test";
import assert from "node:assert/strict";
import { auditCatalogMeasurement, auditCatalogMeasurements } from "../services/catalog-measurement-audit.js";
import {
  MEASUREMENT_AUDIT_HEADERS,
  buildMeasurementAuditWorkbookRows,
  previewMeasurementWorkbookImport,
} from "../services/packaging-measurement-workbook.js";
import { buildCheckoutParcelFromCatalog, resolveLineCatalogMeasurement } from "../services/checkout-parcel.js";
import { normalizePackagingDefinition } from "../services/packaging-master.js";

test("missing, zero and invalid weights are identified without treating every light weight as incorrect", () => {
  const missing = auditCatalogMeasurement({ productId: 1, sku: "A", weight: null, dimensions: { length: 2, width: 2, height: 2, unit: "cm" } });
  const zero = auditCatalogMeasurement({ productId: 2, sku: "B", weight: 0, weightUnit: "g", dimensions: { length: 2, width: 2, height: 2, unit: "cm" } });
  const invalid = auditCatalogMeasurement({ productId: 3, sku: "C", weight: "abc", weightUnit: "g", dimensions: { length: 2, width: 2, height: 2, unit: "cm" } });
  const lightOk = auditCatalogMeasurement({
    productId: 4,
    sku: "D",
    name: "Binder clip",
    weight: 5,
    weightUnit: "g",
    dimensions: { length: 3, width: 1, height: 1, unit: "cm" },
  });
  assert.equal(missing.weightStatus, "missing");
  assert.equal(zero.weightStatus, "zero");
  assert.equal(invalid.weightStatus, "invalid");
  assert.equal(lightOk.weightStatus, "present");
  assert.equal(lightOk.lightWeightReview, true);
  assert.equal(lightOk.assumedIncorrect, false);
  assert.equal(lightOk.checkoutReady, true);
  assert.ok(lightOk.issues.includes("light_unit_weight_review_not_assumed_incorrect"));
});

test("product 4815 / SKU 21143 is high priority and blocked without catalog writes", () => {
  const audited = auditCatalogMeasurement({
    productId: 4815,
    sku: "21143",
    name: "Paper One A3 100 GSM Copier Paper – 500 Sheets",
    weight: 10,
    weightUnit: "g",
    dimensions: null,
  });
  assert.equal(audited.priority, "high");
  assert.equal(audited.checkoutReady, false);
  assert.equal(audited.catalogUnchanged, true);
  assert.ok(audited.issues.includes("high_priority_product_4815_or_sku_21143"));
  assert.ok(audited.issues.includes("suspicious_paper_ream_weight"));
  const summary = auditCatalogMeasurements([audited]);
  assert.equal(summary.catalogUnchanged, true);
  assert.equal(summary.highPriority, 1);
});

test("audit workbook keeps staff correction cells blank and reuses import preview", () => {
  const rows = buildMeasurementAuditWorkbookRows({
    products: [{ id: 4815, sku: "21143", name: "Paper One A3 100 GSM Copier Paper – 500 Sheets", weight: 10, weight_unit: "g", dimensions: null }],
    variants: [],
  });
  assert.equal(MEASUREMENT_AUDIT_HEADERS.includes("Staff Weight"), true);
  assert.equal(rows[0]["Staff Weight"], "");
  assert.equal(rows[0].Priority, "high");
  const preview = previewMeasurementWorkbookImport(rows, {
    products: [{ id: 4815, weight: 10, weight_unit: "g", dimensions: null }],
    variants: [],
  });
  assert.equal(preview.preview[0].skipped, true);
  assert.equal(preview.writesCatalog, false);
});

test("measurement import preview rejects duplicate staff-measured product rows", () => {
  const preview = previewMeasurementWorkbookImport([
    {
      "Product ID": 11,
      SKU: "PEN-1",
      "Staff Weight": "250",
      "Staff Weight Unit": "g",
      "Staff Length": "12",
      "Staff Breadth": "8",
      "Staff Height": "4",
      "Staff Dimension Unit": "cm",
    },
    {
      "Product ID": 11,
      SKU: "PEN-1",
      "Staff Weight": "260",
      "Staff Weight Unit": "g",
      "Staff Length": "12",
      "Staff Breadth": "8",
      "Staff Height": "4",
      "Staff Dimension Unit": "cm",
    },
  ], {
    products: [{ id: 11, weight: null, weight_unit: null, dimensions: null }],
    variants: [],
  });
  assert.equal(preview.ok, false);
  assert.equal(preview.problems[0].reason, "duplicate_product_or_variant");
  assert.equal(preview.writesCatalog, false);
  const duplicateSku = previewMeasurementWorkbookImport([
    {
      "Product ID": 11,
      SKU: "PEN-1",
      "Staff Weight": "250",
      "Staff Weight Unit": "g",
      "Staff Length": "12",
      "Staff Breadth": "8",
      "Staff Height": "4",
      "Staff Dimension Unit": "cm",
    },
    {
      "Product ID": 12,
      SKU: "PEN-1",
      "Staff Weight": "260",
      "Staff Weight Unit": "g",
      "Staff Length": "12",
      "Staff Breadth": "8",
      "Staff Height": "4",
      "Staff Dimension Unit": "cm",
    },
  ], {
    products: [{ id: 11, weight: null, weight_unit: null, dimensions: null }, { id: 12, weight: null, weight_unit: null, dimensions: null }],
    variants: [],
  });
  assert.equal(duplicateSku.ok, false);
  assert.equal(duplicateSku.problems[0].reason, "duplicate_sku");
  assert.equal(duplicateSku.writesCatalog, false);
});

test("variant fallback, multi-quantity packing and volumetric weight stay verified", () => {
  const inherited = resolveLineCatalogMeasurement({
    productId: 99,
    variantId: 501,
    quantity: 2,
    weight: 5,
    weightUnit: "g",
    dimensions: { length: 3.3, breadth: 1, height: 1, unit: "cm" },
    variantDimensions: null,
  });
  assert.equal(inherited.ok, true);
  assert.equal(inherited.weightItem.catalogDimensions.widthCm, 1);

  const parcel = buildCheckoutParcelFromCatalog({
    items: [{ productId: 1, quantity: 2, weight: 100, weightUnit: "g", dimensions: { length: 5, width: 5, height: 5, unit: "cm" } }],
    packagingId: "BOX-S",
    packagingCatalog: [normalizePackagingDefinition({
      id: "BOX-S",
      name: "Small box",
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
    }).packaging],
    mode: "surface",
    env: {
      DELHIVERY_ENV: "production",
      DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
    },
  });
  assert.equal(parcel.ok, true);
  assert.equal(parcel.actualWeightGrams, 220);
  assert.equal(parcel.volumetricWeightGrams, 600);
  assert.equal(parcel.chargeableWeightGrams, 600);
});
