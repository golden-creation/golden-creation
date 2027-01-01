/**
 * Read-only catalog measurement audit for checkout shipping.
 * Reports missing, zero, invalid and suspicious measurements.
 * A unit weight of 10 g or less is not treated as incorrect by itself.
 * Never writes catalog rows.
 */

import { parseCatalogDimensions, resolveLineCatalogMeasurement } from "./checkout-parcel.js";
import { weightToGrams } from "./shipping-weight.js";

export const HIGH_PRIORITY_PRODUCT_IDS = Object.freeze([4815]);
export const HIGH_PRIORITY_SKUS = Object.freeze(["21143"]);

function clean(value) {
  return String(value ?? "").trim();
}

function rawWeight(row = {}) {
  if (row.variantWeight != null && row.variantWeight !== "") return row.variantWeight;
  if (row.variant_weight != null && row.variant_weight !== "") return row.variant_weight;
  return row.weight ?? row.product_weight ?? row.productWeight;
}

function rawWeightUnit(row = {}) {
  return row.variantWeightUnit || row.variant_weight_unit || row.weightUnit || row.weight_unit || "g";
}

export function classifyCatalogWeight(weight, unit = "g") {
  if (weight == null || clean(weight) === "") {
    return { status: "missing", grams: null, incorrect: true };
  }
  const amount = Number(weight);
  if (!Number.isFinite(amount)) {
    return { status: "invalid", grams: null, incorrect: true };
  }
  if (amount === 0) {
    return { status: "zero", grams: 0, incorrect: true };
  }
  if (amount < 0) {
    return { status: "invalid", grams: null, incorrect: true };
  }
  const grams = weightToGrams(weight, unit || "g");
  if (grams == null) {
    return { status: "invalid", grams: null, incorrect: true };
  }
  return { status: "present", grams, incorrect: false };
}

function paperReamName(name) {
  const text = clean(name).toLowerCase();
  return /\b(500\s*sheets?|ream|copier paper|a3|a4)\b/.test(text) && /\bpaper\b/.test(text);
}

export function auditCatalogMeasurement(row = {}) {
  const productId = Number(row.productId || row.product_id || row.id) || null;
  const variantId = Number(row.variantId || row.variant_id) || null;
  const sku = clean(row.sku || row.variant_sku) || null;
  const name = clean(row.name || row.product_name) || null;
  const measured = resolveLineCatalogMeasurement({
    productId,
    variantId,
    quantity: 1,
    weight: row.weight ?? row.product_weight,
    weightUnit: row.weightUnit || row.weight_unit || "g",
    variantWeight: row.variantWeight ?? row.variant_weight,
    variantWeightUnit: row.variantWeightUnit || row.variant_weight_unit,
    dimensions: row.dimensions ?? row.product_dimensions,
    variantDimensions: row.variantDimensions ?? row.variant_dimensions,
  });
  const classified = classifyCatalogWeight(rawWeight(row), rawWeightUnit(row));
  const grams = classified.grams;
  const issues = [...measured.errors];
  if (classified.status === "missing") issues.push("weight_missing");
  if (classified.status === "zero") issues.push("weight_zero");
  if (classified.status === "invalid") issues.push("weight_invalid");

  const lightWeightReview = grams != null && grams > 0 && grams <= 10;
  const highPriority =
    HIGH_PRIORITY_PRODUCT_IDS.includes(productId) ||
    HIGH_PRIORITY_SKUS.includes(sku);

  if (lightWeightReview && !measured.dimensionsOk) {
    issues.push("suspicious_light_weight_without_dimensions");
  } else if (lightWeightReview) {
    issues.push("light_unit_weight_review_not_assumed_incorrect");
  }
  if (paperReamName(name) && grams != null && grams > 0 && grams <= 50) {
    issues.push("suspicious_paper_ream_weight");
  }
  if (grams != null && grams > 30000) {
    issues.push("suspicious_unusually_heavy_unit_weight");
  }
  if (highPriority) {
    issues.push("high_priority_product_4815_or_sku_21143");
  }

  const uniqueIssues = [...new Set(issues)];
  const blocking = uniqueIssues.filter((issue) =>
    ![
      "light_unit_weight_review_not_assumed_incorrect",
      "high_priority_product_4815_or_sku_21143",
    ].includes(issue)
  );
  const suspicious = uniqueIssues.some((issue) => issue.startsWith("suspicious_") || issue.startsWith("high_priority_"));

  return {
    productId,
    variantId,
    sku,
    name,
    currentWeight: rawWeight(row) ?? "",
    currentWeightUnit: rawWeightUnit(row) || "",
    weightGrams: grams,
    weightStatus: classified.status,
    dimensionsOk: measured.dimensionsOk,
    weightOk: measured.weightOk,
    checkoutReady: measured.ok === true && classified.incorrect !== true,
    lightWeightReview,
    assumedIncorrect: classified.incorrect === true || measured.ok !== true,
    suspicious,
    priority: highPriority ? "high" : (blocking.length || suspicious ? "review" : (lightWeightReview ? "review" : "ok")),
    issues: uniqueIssues,
    catalogUnchanged: true,
  };
}

export function auditCatalogMeasurements(rows = []) {
  const audited = (Array.isArray(rows) ? rows : []).map((row) => auditCatalogMeasurement(row));
  return {
    total: audited.length,
    checkoutReady: audited.filter((row) => row.checkoutReady).length,
    blocked: audited.filter((row) => !row.checkoutReady).length,
    missingWeight: audited.filter((row) => row.weightStatus === "missing").length,
    zeroWeight: audited.filter((row) => row.weightStatus === "zero").length,
    invalidWeight: audited.filter((row) => row.weightStatus === "invalid").length,
    suspicious: audited.filter((row) => row.suspicious).length,
    lightWeightReview: audited.filter((row) => row.lightWeightReview).length,
    lightWeightAssumedIncorrect: 0,
    highPriority: audited.filter((row) => row.priority === "high").length,
    rows: audited,
    catalogUnchanged: true,
  };
}

export function parseDimensionsForAudit(raw) {
  return parseCatalogDimensions(raw);
}
