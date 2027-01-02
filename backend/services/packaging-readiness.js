/**
 * Packaging readiness reporting and physical fit helpers.
 * Uses only stored product/variant measurements and complete active packaging.
 * Never invents weights, dimensions, or default assignments.
 */

import { catalogDimensionsAreAbsent, parseCatalogDimensions } from "./checkout-parcel.js";
import { packagingAllowsCheckoutQuote } from "./packaging-master.js";
import { dimensionToCentimetres, weightToGrams } from "./shipping-weight.js";

function clean(value) {
  return String(value ?? "").trim();
}

function positive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function innerBoxCm(packaging = {}) {
  const unit = clean(packaging.dimensionUnit || packaging.dimension_unit || "cm") || "cm";
  const lengthCm = dimensionToCentimetres(packaging.innerLength ?? packaging.inner_length, unit);
  const widthCm = dimensionToCentimetres(packaging.innerWidth ?? packaging.inner_width, unit);
  const heightCm = dimensionToCentimetres(packaging.innerHeight ?? packaging.inner_height, unit);
  if (!lengthCm || !widthCm || !heightCm) return null;
  return { lengthCm, widthCm, heightCm };
}

function permutations(values) {
  const [a, b, c] = values;
  return [
    [a, b, c],
    [a, c, b],
    [b, a, c],
    [b, c, a],
    [c, a, b],
    [c, b, a],
  ];
}

function requestedQuantity(value) {
  if (value == null || value === "") return { ok: true, quantity: null };
  const quantity = Number(value);
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    return { ok: false, quantity: null, reason: "quantity_invalid" };
  }
  return { ok: true, quantity };
}

export function quantityLimitForVerifiedPackaging(itemDimensions, packaging) {
  const gate = packagingAllowsCheckoutQuote(packaging);
  if (!gate.ok) {
    return {
      ok: false,
      fits: false,
      maxQuantity: 0,
      reason: gate.reason || "packaging_unverified",
    };
  }
  const inner = innerBoxCm(packaging);
  if (!inner) {
    return { ok: false, fits: false, maxQuantity: 0, reason: "packaging_incomplete" };
  }
  const parsed = itemDimensions?.ok ? itemDimensions : parseCatalogDimensions(itemDimensions);
  if (!parsed.ok) {
    return {
      ok: false,
      fits: false,
      maxQuantity: 0,
      reason: parsed.reason || "dimensions_missing",
    };
  }

  let maxQuantity = 0;
  for (const [lengthCm, widthCm, heightCm] of permutations([
    parsed.dimensions.lengthCm,
    parsed.dimensions.widthCm,
    parsed.dimensions.heightCm,
  ])) {
    if (lengthCm > inner.lengthCm || widthCm > inner.widthCm || heightCm > inner.heightCm) continue;
    const count =
      Math.floor(inner.lengthCm / lengthCm) *
      Math.floor(inner.widthCm / widthCm) *
      Math.floor(inner.heightCm / heightCm);
    if (count > maxQuantity) maxQuantity = count;
  }

  return {
    ok: maxQuantity >= 1,
    fits: maxQuantity >= 1,
    maxQuantity,
    reason: maxQuantity >= 1 ? "" : "physical_fit_failed",
  };
}

function unitVolumeCm3(dimensions) {
  return Number(dimensions.lengthCm) * Number(dimensions.widthCm) * Number(dimensions.heightCm);
}

function innerVolumeCm3(packaging) {
  const inner = innerBoxCm(packaging);
  if (!inner) return null;
  return inner.lengthCm * inner.widthCm * inner.heightCm;
}

/**
 * Conservative cart fit: each stored item must fit, requested quantity must fit,
 * and mixed-item volume cannot exceed the inner box. Never invents measurements.
 */
export function cartFitsCompletePackaging(items = [], packaging) {
  const gate = packagingAllowsCheckoutQuote(packaging);
  if (!gate.ok) {
    return { ok: false, fits: false, reason: gate.reason || "packaging_incomplete" };
  }
  const innerVolume = innerVolumeCm3(packaging);
  if (!innerVolume) {
    return { ok: false, fits: false, reason: "packaging_incomplete" };
  }

  const lines = Array.isArray(items) ? items : [];
  if (!lines.length) {
    return { ok: false, fits: false, reason: "cart_empty" };
  }

  let usedVolume = 0;
  const quantityByScope = new Map();
  const dimensionsByScope = new Map();
  for (const line of lines) {
    const quantity = Number(line.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1) {
      return { ok: false, fits: false, reason: "quantity_invalid" };
    }
    const measured = line.catalogDimensions
      ? { ok: true, dimensions: line.catalogDimensions }
      : parseCatalogDimensions(
          line.variantDimensions && !catalogDimensionsAreAbsent(line.variantDimensions)
            ? line.variantDimensions
            : line.dimensions ?? line.productDimensions ?? line.product_dimensions
        );
    if (!measured.ok) {
      return { ok: false, fits: false, reason: measured.reason || "dimensions_missing" };
    }
    const limit = quantityLimitForVerifiedPackaging(measured.dimensions, packaging);
    if (!limit.fits) {
      return { ok: false, fits: false, reason: limit.reason || "physical_fit_failed" };
    }
    const scope = `${line.productId || line.product_id || 0}:${line.variantId || line.variant_id || 0}`;
    quantityByScope.set(scope, (quantityByScope.get(scope) || 0) + quantity);
    dimensionsByScope.set(scope, measured.dimensions);
    usedVolume += unitVolumeCm3(measured.dimensions) * quantity;
  }

  for (const [scope, quantity] of quantityByScope) {
    const limit = quantityLimitForVerifiedPackaging(dimensionsByScope.get(scope), packaging);
    if (quantity > limit.maxQuantity) {
      return { ok: false, fits: false, reason: "quantity_exceeds_packaging" };
    }
  }

  if (usedVolume > innerVolume) {
    return { ok: false, fits: false, reason: "physical_fit_failed" };
  }
  return { ok: true, fits: true, reason: "" };
}

export function packagingInnerVolumeCm3(packaging) {
  return innerVolumeCm3(packaging);
}

export function itemFitsVerifiedPackaging(itemDimensions, packaging) {
  const limit = quantityLimitForVerifiedPackaging(itemDimensions, packaging);
  return {
    ok: limit.ok,
    fits: limit.fits,
    maxQuantity: limit.maxQuantity,
    reason: limit.reason,
  };
}

export function resolveStoredScopeMeasurement(product = {}, variant = null) {
  const variantWeight = variant ? positive(variant.weight) : null;
  const productWeight = positive(product.weight);
  const weight = variantWeight ?? productWeight;
  const weightUnit = variantWeight
    ? clean(variant.weight_unit || variant.weightUnit || "g") || "g"
    : clean(product.weight_unit || product.weightUnit || "g") || "g";
  const grams = weight ? weightToGrams(weight, weightUnit) : null;

  const productDimensions = parseCatalogDimensions(product.dimensions);
  const variantPresent = Boolean(variant) && !catalogDimensionsAreAbsent(variant.dimensions);
  const variantDimensions = variantPresent ? parseCatalogDimensions(variant.dimensions) : null;
  // Absent variant measurements inherit the product. A stored conflict or invalid value does not.
  const dimensions = variantPresent ? variantDimensions : productDimensions;
  const dimensionSource = variantPresent
    ? (variantDimensions.ok ? "variant" : null)
    : (productDimensions.ok ? "product" : null);
  const weightSource = variantWeight ? "variant" : productWeight ? "product" : null;

  const missing = [];
  if (!grams) missing.push("weight_missing_or_invalid");
  if (!dimensions.ok) missing.push(dimensions.reason || "dimensions_missing");

  return {
    ok: missing.length === 0,
    missing,
    weightGrams: grams,
    weightSource,
    dimensions: dimensions.ok ? dimensions.dimensions : null,
    dimensionSource,
  };
}

function scopeKey(productId, variantId) {
  return `${productId}:${variantId == null ? 0 : variantId}`;
}

export function buildPackagingReadinessReport({
  products = [],
  variants = [],
  packaging = [],
  assignments = [],
} = {}) {
  const activeProducts = (Array.isArray(products) ? products : []).filter((row) => {
    if (row?.deleted_at || row?.deletedAt) return false;
    const status = clean(row?.status).toLowerCase();
    return !status || status === "active";
  });
  const variantsByProduct = new Map();
  for (const variant of Array.isArray(variants) ? variants : []) {
    const productId = Number(variant.product_id ?? variant.productId);
    if (!Number.isSafeInteger(productId) || productId < 1) continue;
    const status = clean(variant.status).toLowerCase();
    if (status && status !== "active") continue;
    if (!variantsByProduct.has(productId)) variantsByProduct.set(productId, []);
    variantsByProduct.get(productId).push(variant);
  }

  const assigned = new Set(
    (Array.isArray(assignments) ? assignments : [])
      .filter((row) => row && (row.status == null || clean(row.status).toLowerCase() === "active") && (row.isDefault === true || row.is_default === 1 || row.is_default === true))
      .map((row) => scopeKey(Number(row.productId ?? row.product_id), row.variantId ?? row.variant_id ?? null))
  );

  const verifiedPackaging = (Array.isArray(packaging) ? packaging : []).filter((row) => packagingAllowsCheckoutQuote(row).ok);
  const missingMeasurements = [];
  const missingAssignments = [];
  const bulkEligible = [];

  for (const product of activeProducts) {
    const productId = Number(product.id);
    const productVariants = variantsByProduct.get(productId) || [];
    const scopes = productVariants.length
      ? productVariants.map((variant) => ({ product, variant, variantId: Number(variant.id) }))
      : [{ product, variant: null, variantId: null }];

    for (const scope of scopes) {
      const measurement = resolveStoredScopeMeasurement(scope.product, scope.variant);
      const key = scopeKey(productId, scope.variantId);
      const row = {
        productId,
        variantId: scope.variantId,
        productName: clean(product.name),
        sku: clean(scope.variant?.sku || product.sku),
        weightGrams: measurement.weightGrams,
        weightSource: measurement.weightSource,
        dimensionSource: measurement.dimensionSource,
        missing: measurement.missing,
      };
      if (!measurement.ok) {
        missingMeasurements.push(row);
        continue;
      }
      if (!assigned.has(key)) missingAssignments.push(row);

      for (const box of verifiedPackaging) {
        const fit = quantityLimitForVerifiedPackaging(measurement.dimensions, box);
        if (!fit.fits || fit.maxQuantity < 1) continue;
        if (assigned.has(key)) continue;
        bulkEligible.push({
          ...row,
          packagingId: box.id,
          packagingName: box.name,
          fits: true,
          maxQuantity: fit.maxQuantity,
        });
      }
    }
  }

  return {
    missingMeasurements,
    missingAssignments,
    bulkEligible,
    verifiedPackagingCount: verifiedPackaging.length,
    inventedMeasurements: false,
    inventedAssignments: false,
  };
}

export async function loadPackagingReadinessReport(query) {
  if (typeof query !== "function") {
    const error = new Error("Packaging readiness query is required");
    error.code = "PACKAGING_MYSQL_ADMIN_UNAVAILABLE";
    throw error;
  }
  const products = await query(
    `SELECT id, name, status, deleted_at, weight, weight_unit, dimensions
       FROM products`
  );
  const variants = await query(
    `SELECT id, product_id, sku, status, weight, weight_unit, dimensions
       FROM product_variants`
  );
  const packagingRows = await query(
    `SELECT id, name, inner_length, inner_width, inner_height,
            outer_length, outer_width, outer_height, empty_weight,
            dimension_unit, weight_unit, status, measurement_status,
            measurement_version, row_version
       FROM packaging_master`
  );
  const assignments = await query(
    `SELECT product_id, variant_id, packaging_id, is_default, status
       FROM packaging_sku_eligibility`
  );
  const packaging = (Array.isArray(packagingRows) ? packagingRows : []).map((row) => ({
    id: clean(row.id).toUpperCase(),
    name: clean(row.name),
    innerLength: row.inner_length,
    innerWidth: row.inner_width,
    innerHeight: row.inner_height,
    outerLength: row.outer_length,
    outerWidth: row.outer_width,
    outerHeight: row.outer_height,
    emptyWeight: row.empty_weight,
    dimensionUnit: row.dimension_unit,
    weightUnit: row.weight_unit,
    status: row.status,
    measurementStatus: row.measurement_status,
    measurementVersion: row.measurement_version,
    rowVersion: row.row_version,
  }));
  return buildPackagingReadinessReport({
    products: Array.isArray(products) ? products : [],
    variants: Array.isArray(variants) ? variants : [],
    packaging,
    assignments: Array.isArray(assignments) ? assignments : [],
  });
}

export async function applyFitGatedBulkAssignment({
  packagingId,
  scopes = null,
  confirm = false,
  actor,
  query,
  upsertEligibility,
} = {}) {
  const report = await loadPackagingReadinessReport(query);
  const wantedPackagingId = clean(packagingId).toUpperCase();
  if (!wantedPackagingId) {
    const error = new Error("packagingId is required");
    error.code = "PACKAGING_ID_INVALID";
    throw error;
  }

  const requested = new Map();
  if (Array.isArray(scopes) && scopes.length) {
    for (const scope of scopes) {
      const key = scopeKey(
        Number(scope.productId),
        scope.variantId == null || scope.variantId === "" ? null : Number(scope.variantId)
      );
      const quantity = requestedQuantity(scope.quantity);
      if (!quantity.ok) {
        const error = new Error("Bulk assignment quantity is invalid");
        error.code = "PACKAGING_QUANTITY_INVALID";
        throw error;
      }
      requested.set(key, quantity.quantity);
    }
  }

  const skippedQuantity = [];
  const eligible = report.bulkEligible.filter((row) => {
    if (row.packagingId !== wantedPackagingId) return false;
    if (!(row.maxQuantity >= 1)) return false;
    const key = scopeKey(row.productId, row.variantId);
    if (requested.size && !requested.has(key)) return false;
    const quantity = requested.size ? requested.get(key) : 1;
    if (quantity != null && quantity > row.maxQuantity) {
      skippedQuantity.push({
        productId: row.productId,
        variantId: row.variantId,
        packagingId: wantedPackagingId,
        quantity,
        maxQuantity: row.maxQuantity,
        reason: "quantity_limit_exceeded",
      });
      return false;
    }
    return true;
  });

  if (confirm !== true) {
    return {
      ok: true,
      applied: false,
      confirmRequired: true,
      packagingId: wantedPackagingId,
      eligible,
      skippedMissingMeasurements: report.missingMeasurements,
      skippedQuantity,
      inventedAssignments: false,
    };
  }

  if (typeof upsertEligibility !== "function") {
    const error = new Error("Packaging assignment writer is required");
    error.code = "PACKAGING_MYSQL_ADMIN_UNAVAILABLE";
    throw error;
  }

  const assigned = [];
  for (const row of eligible) {
    const result = await upsertEligibility({
      productId: row.productId,
      variantId: row.variantId,
      packagingId: wantedPackagingId,
      isDefault: true,
      status: "active",
      notes: "Fit-gated bulk assignment from stored verified measurements",
      actor,
    });
    assigned.push({
      productId: row.productId,
      variantId: row.variantId,
      packagingId: wantedPackagingId,
      eligibility: result?.eligibility || result || null,
    });
  }

  return {
    ok: true,
    applied: true,
    packagingId: wantedPackagingId,
    assigned,
    skippedMissingMeasurements: report.missingMeasurements,
    skippedQuantity,
    inventedAssignments: false,
  };
}
