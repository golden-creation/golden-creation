/**
 * Staff measurement workbook helpers.
 * Uses stored catalog values only. Never invents weights, dimensions, or consent.
 */

import { auditCatalogMeasurement } from "./catalog-measurement-audit.js";
import { planShippingUpdate } from "./product-import.js";
import { loadPackagingReadinessReport } from "./packaging-readiness.js";

export const MEASUREMENT_WORKBOOK_HEADERS = Object.freeze([
  "Scope",
  "Product ID",
  "Variant ID",
  "SKU",
  "Product Name",
  "Missing",
  "Current Weight",
  "Current Weight Unit",
  "Current Length",
  "Current Breadth",
  "Current Height",
  "Current Dimension Unit",
  "Staff Weight",
  "Staff Weight Unit",
  "Staff Length",
  "Staff Breadth",
  "Staff Height",
  "Staff Dimension Unit",
]);

export const MEASUREMENT_AUDIT_HEADERS = Object.freeze([
  "Priority",
  "Scope",
  "Product ID",
  "Variant ID",
  "SKU",
  "Product Name",
  "Current Weight",
  "Current Weight Unit",
  "Weight Status",
  "Current Length",
  "Current Breadth",
  "Current Height",
  "Current Dimension Unit",
  "Missing Fields",
  "Issue",
  "Checkout Ready",
  "Light Weight Review",
  "Assumed Incorrect",
  "Staff Weight",
  "Staff Weight Unit",
  "Staff Length",
  "Staff Breadth",
  "Staff Height",
  "Staff Dimension Unit",
  "Staff Notes",
]);

function clean(value) {
  return String(value ?? "").trim();
}

function parseJson(value) {
  if (value == null || value === "") return {};
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

function currentDimensions(raw) {
  const parsed = parseJson(raw);
  return {
    length: parsed.length ?? parsed.l ?? "",
    breadth: parsed.breadth ?? parsed.width ?? parsed.w ?? "",
    height: parsed.height ?? parsed.h ?? "",
    unit: parsed.unit ?? parsed.dimensionUnit ?? "",
  };
}

export function measurementWorkbookRow({
  scope,
  productId,
  variantId = "",
  sku = "",
  productName = "",
  missing = [],
  weight = "",
  weightUnit = "",
  dimensions = {},
} = {}) {
  const dims = currentDimensions(dimensions);
  return {
    Scope: scope,
    "Product ID": productId,
    "Variant ID": variantId || "",
    SKU: sku,
    "Product Name": productName,
    Missing: Array.isArray(missing) ? missing.join(", ") : clean(missing),
    "Current Weight": weight ?? "",
    "Current Weight Unit": weightUnit ?? "",
    "Current Length": dims.length,
    "Current Breadth": dims.breadth,
    "Current Height": dims.height,
    "Current Dimension Unit": dims.unit,
    "Staff Weight": "",
    "Staff Weight Unit": "",
    "Staff Length": "",
    "Staff Breadth": "",
    "Staff Height": "",
    "Staff Dimension Unit": "",
  };
}

export async function buildMeasurementWorkbookRows(query) {
  const report = await loadPackagingReadinessReport(query);
  const products = await query(
    `SELECT id, name, sku, weight, weight_unit, dimensions
       FROM products`
  );
  const variants = await query(
    `SELECT id, product_id, sku, weight, weight_unit, dimensions
       FROM product_variants`
  );
  const productById = new Map((Array.isArray(products) ? products : []).map((row) => [Number(row.id), row]));
  const variantById = new Map((Array.isArray(variants) ? variants : []).map((row) => [Number(row.id), row]));

  return (report.missingMeasurements || []).map((row) => {
    const product = productById.get(Number(row.productId)) || {};
    const variant = row.variantId ? variantById.get(Number(row.variantId)) : null;
    const source = variant || product;
    return measurementWorkbookRow({
      scope: variant ? "variant" : "product",
      productId: row.productId,
      variantId: row.variantId || "",
      sku: row.sku || source.sku || product.sku || "",
      productName: row.productName || product.name || "",
      missing: row.missing || [],
      weight: source.weight ?? "",
      weightUnit: source.weight_unit ?? "",
      dimensions: source.dimensions,
    });
  });
}

function staffMeasurementRow(row = {}) {
  return {
    Weight: row["Staff Weight"] ?? row.staffWeight ?? row.Weight ?? "",
    "Weight Unit": row["Staff Weight Unit"] ?? row.staffWeightUnit ?? row["Weight Unit"] ?? "",
    Length: row["Staff Length"] ?? row.staffLength ?? row.Length ?? "",
    Breadth: row["Staff Breadth"] ?? row.staffBreadth ?? row.Breadth ?? "",
    Height: row["Staff Height"] ?? row.staffHeight ?? row.Height ?? "",
    "Dimension Unit": row["Staff Dimension Unit"] ?? row.staffDimensionUnit ?? row["Dimension Unit"] ?? "",
  };
}

export function previewMeasurementWorkbookImport(rows = [], catalog = {}) {
  const products = new Map((catalog.products || []).map((row) => [Number(row.id), row]));
  const variants = new Map((catalog.variants || []).map((row) => [Number(row.id), row]));
  const preview = [];
  const problems = [];
  const seenScopes = new Set();
  const seenSkus = new Set();

  for (const [index, row] of (Array.isArray(rows) ? rows : []).entries()) {
    const productId = Number(row["Product ID"] ?? row.productId);
    const variantRaw = row["Variant ID"] ?? row.variantId;
    const variantId = variantRaw === "" || variantRaw == null ? null : Number(variantRaw);
    const sku = clean(row.SKU ?? row.sku).toLowerCase();
    const staff = staffMeasurementRow(row);
    const hasStaffValue = Object.values(staff).some((value) => clean(value) !== "");
    if (!hasStaffValue) {
      preview.push({
        line: index + 2,
        productId,
        variantId,
        skipped: true,
        reason: "staff_measurements_blank",
        inventedMeasurements: false,
      });
      continue;
    }
    if (!Number.isInteger(productId) || productId <= 0 || !products.has(productId)) {
      problems.push({ line: index + 2, reason: "product_not_found" });
      continue;
    }
    if (variantId != null && (!Number.isInteger(variantId) || !variants.has(variantId))) {
      problems.push({ line: index + 2, reason: "variant_not_found" });
      continue;
    }
    const existing = variantId != null ? variants.get(variantId) : products.get(productId);
    if (variantId != null && Number(existing.product_id) !== productId) {
      problems.push({ line: index + 2, reason: "variant_product_mismatch" });
      continue;
    }
    const scopeKey = `${productId}:${variantId == null ? 0 : variantId}`;
    if (seenScopes.has(scopeKey)) {
      problems.push({ line: index + 2, reason: "duplicate_product_or_variant" });
      continue;
    }
    seenScopes.add(scopeKey);
    if (sku) {
      if (seenSkus.has(sku)) {
        problems.push({ line: index + 2, reason: "duplicate_sku" });
        continue;
      }
      seenSkus.add(sku);
    }
    const plan = planShippingUpdate(staff, existing || {});
    if (plan.problems.length) {
      problems.push({ line: index + 2, reason: plan.problems.join("; ") });
      continue;
    }
    if (!plan.hasWeight && !plan.hasUnit && !plan.hasDimensions) {
      preview.push({
        line: index + 2,
        productId,
        variantId,
        skipped: true,
        reason: "staff_measurements_blank",
        inventedMeasurements: false,
      });
      continue;
    }
    preview.push({
      line: index + 2,
      productId,
      variantId,
      skipped: false,
      plan,
      inventedMeasurements: false,
    });
  }

  return {
    ok: problems.length === 0,
    preview,
    problems,
    inventedMeasurements: false,
    writesCatalog: false,
  };
}

export async function applyMeasurementWorkbookImport({
  rows = [],
  confirm = false,
  query,
} = {}) {
  if (typeof query !== "function") {
    const error = new Error("Measurement import query is required");
    error.code = "PACKAGING_MYSQL_ADMIN_UNAVAILABLE";
    throw error;
  }
  const products = await query(`SELECT id, weight, weight_unit, dimensions FROM products`);
  const variants = await query(`SELECT id, product_id, weight, weight_unit, dimensions FROM product_variants`);
  const preview = previewMeasurementWorkbookImport(rows, {
    products: Array.isArray(products) ? products : [],
    variants: Array.isArray(variants) ? variants : [],
  });
  if (!confirm) {
    return { ...preview, confirmed: false, updated: 0 };
  }
  if (!preview.ok) {
    return { ...preview, confirmed: false, updated: 0 };
  }

  let updated = 0;
  for (const row of preview.preview) {
    if (row.skipped) continue;
    const plan = row.plan;
    if (row.variantId) {
      await query(
        `UPDATE product_variants
            SET weight = IF(? = 1, ?, weight),
                weight_unit = IF(? = 1, ?, weight_unit),
                dimensions = IF(? = 1, ?, dimensions)
          WHERE id = ? AND product_id = ?`,
        [
          plan.hasWeight ? 1 : 0, plan.weight,
          plan.hasUnit ? 1 : 0, plan.weightUnit,
          plan.hasDimensions ? 1 : 0, plan.hasDimensions ? JSON.stringify(plan.dimensions) : null,
          row.variantId, row.productId,
        ]
      );
    } else {
      await query(
        `UPDATE products
            SET weight = IF(? = 1, ?, weight),
                weight_unit = IF(? = 1, ?, weight_unit),
                dimensions = IF(? = 1, ?, dimensions)
          WHERE id = ?`,
        [
          plan.hasWeight ? 1 : 0, plan.weight,
          plan.hasUnit ? 1 : 0, plan.weightUnit,
          plan.hasDimensions ? 1 : 0, plan.hasDimensions ? JSON.stringify(plan.dimensions) : null,
          row.productId,
        ]
      );
    }
    updated += 1;
  }

  return {
    ...preview,
    confirmed: true,
    updated,
    writesCatalog: updated > 0,
    inventedMeasurements: false,
  };
}

export function measurementAuditWorkbookRow(row = {}) {
  const audited = auditCatalogMeasurement(row);
  const dims = currentDimensions(
    row.variantId || row.variant_id
      ? (row.variantDimensions ?? row.variant_dimensions ?? row.dimensions)
      : (row.dimensions ?? row.product_dimensions)
  );
  const missing = [];
  if (audited.weightStatus !== "present") missing.push(`weight_${audited.weightStatus}`);
  if (!audited.dimensionsOk) missing.push("dimensions");
  return {
    Priority: audited.priority,
    Scope: audited.variantId ? "variant" : "product",
    "Product ID": audited.productId || "",
    "Variant ID": audited.variantId || "",
    SKU: audited.sku || "",
    "Product Name": audited.name || "",
    "Current Weight": audited.currentWeight,
    "Current Weight Unit": audited.currentWeightUnit,
    "Weight Status": audited.weightStatus,
    "Current Length": dims.length,
    "Current Breadth": dims.breadth,
    "Current Height": dims.height,
    "Current Dimension Unit": dims.unit,
    "Missing Fields": missing.join(", "),
    Issue: audited.issues.join(", "),
    "Checkout Ready": audited.checkoutReady ? "yes" : "no",
    "Light Weight Review": audited.lightWeightReview ? "yes" : "no",
    "Assumed Incorrect": audited.assumedIncorrect ? "yes" : "no",
    "Staff Weight": "",
    "Staff Weight Unit": "",
    "Staff Length": "",
    "Staff Breadth": "",
    "Staff Height": "",
    "Staff Dimension Unit": "",
    "Staff Notes": "",
  };
}

export function buildMeasurementAuditWorkbookRows({ products = [], variants = [] } = {}) {
  const productRows = (Array.isArray(products) ? products : []).map((row) =>
    measurementAuditWorkbookRow({
      productId: row.id,
      sku: row.sku,
      name: row.name,
      weight: row.weight,
      weightUnit: row.weight_unit,
      dimensions: row.dimensions,
    })
  );
  const productById = new Map((Array.isArray(products) ? products : []).map((row) => [Number(row.id), row]));
  const variantRows = (Array.isArray(variants) ? variants : []).map((row) => {
    const product = productById.get(Number(row.product_id)) || {};
    return measurementAuditWorkbookRow({
      productId: row.product_id,
      variantId: row.id,
      sku: row.sku || product.sku,
      name: product.name,
      weight: product.weight,
      weightUnit: product.weight_unit,
      dimensions: product.dimensions,
      variantWeight: row.weight,
      variantWeightUnit: row.weight_unit,
      variantDimensions: row.dimensions,
    });
  });
  return [...productRows, ...variantRows];
}
