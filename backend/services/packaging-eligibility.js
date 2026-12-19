/**
 * Server-owned Packaging Master eligibility resolver (Step 350A).
 * Customers never choose packaging IDs. Multi-item/bundle without a single
 * approved assignment → pending_measurement (no auto box-fit).
 */

import { packagingAllowsCheckoutQuote } from "./packaging-master.js";
import { PENDING_MEASUREMENT } from "./checkout-parcel.js";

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

/**
 * Resolve a single staff-approved packaging assignment for the whole cart.
 * Ignores any customer packagingId / dims / verification flags.
 */
export async function resolveServerPackagingAssignment({
  items = [],
  repository,
  // Intentionally unused — customers cannot force a packaging id.
  customerPackagingId = null,
} = {}) {
  void customerPackagingId;

  if (!repository || typeof repository.getDefaultEligibility !== "function") {
    return {
      ok: false,
      status: PENDING_MEASUREMENT,
      reason: "packaging_repository_unavailable",
      errors: ["packaging_repository_unavailable"],
      packagingId: null,
      measurementVersion: null,
      packaging: null,
    };
  }

  const extracted = extractCartPackagingScopes(items);
  if (!extracted.ok) {
    return {
      ok: false,
      status: PENDING_MEASUREMENT,
      reason: extracted.reason || PENDING_MEASUREMENT,
      errors: extracted.errors,
      packagingId: null,
      measurementVersion: null,
      packaging: null,
    };
  }

  const scopes = uniqueScopes(extracted.scopes);
  const packagingIds = [];

  try {
    for (const scope of scopes) {
      const eligibility = await repository.getDefaultEligibility(scope.productId, scope.variantId);
      if (!eligibility || eligibility.status !== "active" || !eligibility.isDefault) {
        return {
          ok: false,
          status: PENDING_MEASUREMENT,
          reason: "packaging_eligibility_missing",
          errors: ["packaging_eligibility_missing"],
          packagingId: null,
          measurementVersion: null,
          packaging: null,
          scope,
        };
      }
      packagingIds.push(cleanId(eligibility.packagingId));
    }

    const distinct = [...new Set(packagingIds.filter(Boolean))];
    if (distinct.length !== 1) {
      return {
        ok: false,
        status: PENDING_MEASUREMENT,
        reason: "packaging_multi_assignment",
        errors: ["packaging_multi_assignment"],
        packagingId: null,
        measurementVersion: null,
        packaging: null,
        packagingIds: distinct,
      };
    }

    const packagingId = distinct[0];
    const packaging = await repository.getPackagingById(packagingId);
    if (!packaging) {
      return {
        ok: false,
        status: PENDING_MEASUREMENT,
        reason: "packaging_not_found",
        errors: ["packaging_not_found"],
        packagingId,
        measurementVersion: null,
        packaging: null,
      };
    }

    const gate = packagingAllowsCheckoutQuote(packaging);
    if (!gate.ok) {
      return {
        ok: false,
        status: PENDING_MEASUREMENT,
        reason: gate.reason || "packaging_unverified",
        errors: gate.errors || ["packaging_unverified"],
        packagingId,
        measurementVersion: packaging.measurementVersion,
        packaging,
      };
    }

    return {
      ok: true,
      status: "ready",
      reason: "",
      errors: [],
      packagingId,
      measurementVersion: packaging.measurementVersion,
      packaging,
      scopes,
    };
  } catch (error) {
    return {
      ok: false,
      status: PENDING_MEASUREMENT,
      reason:
        error?.code === "PACKAGING_REPOSITORY_UNAVAILABLE"
          ? "packaging_repository_unavailable"
          : "packaging_repository_error",
      errors: [
        error?.code === "PACKAGING_REPOSITORY_UNAVAILABLE"
          ? "packaging_repository_unavailable"
          : "packaging_repository_error",
      ],
      packagingId: null,
      measurementVersion: null,
      packaging: null,
    };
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
