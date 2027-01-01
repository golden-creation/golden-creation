/**
 * Server-owned packaging resolver.
 * Customers never choose packaging IDs. Checkout automatically selects a
 * suitable active box from stored product dimensions, weight and quantity.
 * Missing measurements, missing packaging, or a failed physical fit fail closed.
 */

import { packagingAllowsCheckoutQuote } from "./packaging-master.js";
import { PENDING_MEASUREMENT, resolveLineCatalogMeasurement } from "./checkout-parcel.js";
import { cartFitsCompletePackaging, packagingInnerVolumeCm3 } from "./packaging-readiness.js";
import { weightToGrams } from "./shipping-weight.js";

function cleanId(value) {
  return String(value ?? "").trim().toUpperCase();
}

/**
 * Extract authoritative SKU scopes from normalized checkout cart lines.
 * Bundles and lines without productId fail closed.
 */
export function extractCartPackagingScopes(items = []) {
  const lines = Array.isArray(items) ? items : [];
  if (!lines.length) {
    return { ok: false, reason: "cart_empty", errors: ["cart_empty"], scopes: [] };
  }

  const scopes = [];
  const errors = [];

  for (const line of lines) {
    const itemType = String(line.itemType || line.item_type || "").trim().toLowerCase();
    if (itemType === "bundle" || line.isBundle) {
      return {
        ok: false,
        reason: "bundle_packaging_unassigned",
        errors: ["bundle_packaging_unassigned"],
        scopes: [],
      };
    }

    const productId = Number(line.productId || line.product_id);
    if (!Number.isSafeInteger(productId) || productId < 1) {
      errors.push("product_id_missing");
      continue;
    }
    const variantRaw = line.variantId ?? line.variant_id;
    const variantId =
      variantRaw == null || variantRaw === "" || Number(variantRaw) === 0
        ? null
        : Number(variantRaw);
    if (variantId != null && (!Number.isSafeInteger(variantId) || variantId < 1)) {
      errors.push("variant_id_invalid");
      continue;
    }
    scopes.push({ productId, variantId });
  }

  if (errors.length || !scopes.length) {
    return {
      ok: false,
      reason: "catalog_scope_incomplete",
      errors: errors.length ? [...new Set(errors)] : ["catalog_scope_incomplete"],
      scopes: [],
    };
  }

  return { ok: true, reason: "", errors: [], scopes };
}

function uniqueScopes(scopes) {
  const map = new Map();
  for (const scope of scopes) {
    const key = `${scope.productId}:${scope.variantId == null ? 0 : scope.variantId}`;
    map.set(key, scope);
  }
  return [...map.values()];
}

function packagingEmptyWeightGrams(packaging = {}) {
  return weightToGrams(packaging.emptyWeight ?? packaging.empty_weight, packaging.weightUnit || packaging.weight_unit || "g");
}

function compareSuitablePackaging(left, right) {
  const leftVolume = packagingInnerVolumeCm3(left) ?? Number.POSITIVE_INFINITY;
  const rightVolume = packagingInnerVolumeCm3(right) ?? Number.POSITIVE_INFINITY;
  if (leftVolume !== rightVolume) return leftVolume - rightVolume;
  const leftWeight = packagingEmptyWeightGrams(left) ?? Number.POSITIVE_INFINITY;
  const rightWeight = packagingEmptyWeightGrams(right) ?? Number.POSITIVE_INFINITY;
  if (leftWeight !== rightWeight) return leftWeight - rightWeight;
  return cleanId(left.id).localeCompare(cleanId(right.id));
}

function failAssignment(reason, extras = {}) {
  return {
    ok: false,
    status: PENDING_MEASUREMENT,
    reason,
    errors: extras.errors || [reason],
    packagingId: extras.packagingId ?? null,
    measurementVersion: extras.measurementVersion ?? null,
    packaging: extras.packaging ?? null,
    ...extras,
  };
}

/**
 * Automatically select the smallest suitable common packaging for the cart.
 * Ignores any customer packagingId. Existing per-product assignment rows are not required.
 */
export async function resolveServerPackagingAssignment({
  items = [],
  repository,
  // Intentionally unused — customers cannot force a packaging id.
  customerPackagingId = null,
} = {}) {
  void customerPackagingId;

  if (!repository || typeof repository.listAllPackaging !== "function") {
    return failAssignment("packaging_repository_unavailable");
  }

  const extracted = extractCartPackagingScopes(items);
  if (!extracted.ok) {
    return failAssignment(extracted.reason || PENDING_MEASUREMENT, { errors: extracted.errors });
  }

  const measured = (Array.isArray(items) ? items : []).map((line) => resolveLineCatalogMeasurement(line));
  const measurementErrors = [...new Set(measured.flatMap((row) => row.errors || []))];
  if (measured.some((row) => row.ok !== true)) {
    return failAssignment(measurementErrors[0] || "dimensions_missing", { errors: measurementErrors });
  }

  try {
    const catalog = await repository.listAllPackaging();
    const rows = Array.isArray(catalog) ? catalog : [];
    const usable = rows.filter((row) => packagingAllowsCheckoutQuote(row).ok);
    if (!usable.length) {
      if (rows.some((row) => String(row.status || "").toLowerCase() === "inactive")) {
        return failAssignment("packaging_inactive");
      }
      if (rows.length) return failAssignment("packaging_incomplete");
      return failAssignment("packaging_missing");
    }

    const measuredItems = (Array.isArray(items) ? items : []).map((line, index) => ({
      ...line,
      catalogDimensions: measured[index].weightItem.catalogDimensions,
    }));
    const suitable = usable
      .filter((row) => cartFitsCompletePackaging(measuredItems, row).fits)
      .sort(compareSuitablePackaging);
    if (!suitable.length) {
      return failAssignment("packaging_no_suitable_fit");
    }

    const packaging = suitable[0];
    return {
      ok: true,
      status: "ready",
      reason: "",
      errors: [],
      packagingId: cleanId(packaging.id),
      measurementVersion: packaging.measurementVersion,
      packaging,
      scopes: uniqueScopes(extracted.scopes),
    };
  } catch (error) {
    return failAssignment(
      error?.code === "PACKAGING_REPOSITORY_UNAVAILABLE"
        ? "packaging_repository_unavailable"
        : "packaging_repository_error"
    );
  }
}

/**
 * Payment-time revalidation: re-resolve server assignment and compare version.
 */
export async function revalidateServerPackagingAssignment({
  items = [],
  repository,
  expectedPackagingId = null,
  expectedMeasurementVersion = null,
} = {}) {
  const resolved = await resolveServerPackagingAssignment({ items, repository });
  if (!resolved.ok) {
    return {
      ok: false,
      reason: resolved.reason || "packaging_untrusted",
      errors: resolved.errors || [],
      packagingId: resolved.packagingId,
      measurementVersion: resolved.measurementVersion,
    };
  }

  if (
    expectedPackagingId != null &&
    cleanId(expectedPackagingId) &&
    cleanId(expectedPackagingId) !== cleanId(resolved.packagingId)
  ) {
    return {
      ok: false,
      reason: "packaging_assignment_mismatch",
      errors: ["packaging_assignment_mismatch"],
      packagingId: resolved.packagingId,
      measurementVersion: resolved.measurementVersion,
      expectedPackagingId: cleanId(expectedPackagingId),
    };
  }

  if (
    expectedMeasurementVersion != null &&
    String(expectedMeasurementVersion) !== String(resolved.measurementVersion)
  ) {
    return {
      ok: false,
      reason: "packaging_version_stale",
      errors: ["packaging_version_stale"],
      packagingId: resolved.packagingId,
      measurementVersion: resolved.measurementVersion,
      expectedMeasurementVersion,
    };
  }

  return {
    ok: true,
    reason: "",
    errors: [],
    packagingId: resolved.packagingId,
    measurementVersion: resolved.measurementVersion,
    packaging: resolved.packaging,
  };
}
