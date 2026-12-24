/**
 * Local Packaging Master for Delhivery checkout quotations.
 * Manual staff selection only — no automatic box-fit selection.
 * Unverified/incomplete/inactive definitions cannot authorize checkout quotes.
 */

import { dimensionToCentimetres, weightToGrams } from "./shipping-weight.js";

export const PACKAGING_STATUSES = Object.freeze(["active", "inactive"]);
export const MEASUREMENT_STATUSES = Object.freeze(["verified", "unverified", "incomplete"]);

function clean(value) {
  return String(value ?? "").trim();
}

function positiveNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function wholeVersion(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 1 ? number : null;
}

export function createEmptyPackagingDraft(overrides = {}) {
  return {
    id: "",
    name: "",
    innerLength: null,
    innerWidth: null,
    innerHeight: null,
    outerLength: null,
    outerWidth: null,
    outerHeight: null,
    emptyWeight: null,
    dimensionUnit: "cm",
    weightUnit: "g",
    status: "inactive",
    measurementStatus: "incomplete",
    measurementVersion: 1,
    notes: "",
    ...overrides,
  };
}

export function assessPackagingMeasurements(input = {}) {
  const dimensionUnit = clean(input.dimensionUnit || "cm") || "cm";
  const weightUnit = clean(input.weightUnit || "g") || "g";
  const errors = [];

  const outer = {
    length: positiveNumber(input.outerLength),
    width: positiveNumber(input.outerWidth),
    height: positiveNumber(input.outerHeight),
  };
  const inner = {
    length: positiveNumber(input.innerLength),
    width: positiveNumber(input.innerWidth),
    height: positiveNumber(input.innerHeight),
  };
  const emptyWeight = positiveNumber(input.emptyWeight);

  if (!outer.length || !dimensionToCentimetres(outer.length, dimensionUnit)) errors.push("outer_length_invalid");
  if (!outer.width || !dimensionToCentimetres(outer.width, dimensionUnit)) errors.push("outer_width_invalid");
  if (!outer.height || !dimensionToCentimetres(outer.height, dimensionUnit)) errors.push("outer_height_invalid");
  if (!emptyWeight || !weightToGrams(emptyWeight, weightUnit)) errors.push("empty_weight_invalid");

  // Inner dims are required for a complete master record (packing fit later) but checkout uses outer.
  if (!inner.length || !dimensionToCentimetres(inner.length, dimensionUnit)) errors.push("inner_length_invalid");
  if (!inner.width || !dimensionToCentimetres(inner.width, dimensionUnit)) errors.push("inner_width_invalid");
  if (!inner.height || !dimensionToCentimetres(inner.height, dimensionUnit)) errors.push("inner_height_invalid");

  if (!errors.length && inner.length && outer.length) {
    const innerCm = {
      length: dimensionToCentimetres(inner.length, dimensionUnit),
      width: dimensionToCentimetres(inner.width, dimensionUnit),
      height: dimensionToCentimetres(inner.height, dimensionUnit),
    };
    const outerCm = {
      length: dimensionToCentimetres(outer.length, dimensionUnit),
      width: dimensionToCentimetres(outer.width, dimensionUnit),
      height: dimensionToCentimetres(outer.height, dimensionUnit),
    };
    if (
      innerCm.length > outerCm.length ||
      innerCm.width > outerCm.width ||
      innerCm.height > outerCm.height
    ) {
      errors.push("inner_exceeds_outer");
    }
  }

  if (errors.length) {
    return { complete: false, measurementStatus: "incomplete", errors };
  }
  return { complete: true, measurementStatus: "unverified", errors: [] };
}

export function normalizePackagingDefinition(input = {}, { previous = null } = {}) {
  const id = clean(input.id || previous?.id).toUpperCase();
  const name = clean(input.name || previous?.name);
  const problems = [];
  if (!id || !/^[A-Z0-9][A-Z0-9_-]{1,40}$/.test(id)) problems.push("packaging_id_invalid");
  if (!name) problems.push("packaging_name_required");

  const status = clean(input.status || previous?.status || "inactive").toLowerCase();
  if (!PACKAGING_STATUSES.includes(status)) problems.push("status_invalid");

  const draft = {
    id,
    name,
    innerLength: input.innerLength ?? previous?.innerLength ?? null,
    innerWidth: input.innerWidth ?? previous?.innerWidth ?? null,
    innerHeight: input.innerHeight ?? previous?.innerHeight ?? null,
    outerLength: input.outerLength ?? previous?.outerLength ?? null,
    outerWidth: input.outerWidth ?? previous?.outerWidth ?? null,
    outerHeight: input.outerHeight ?? previous?.outerHeight ?? null,
    emptyWeight: input.emptyWeight ?? previous?.emptyWeight ?? null,
    dimensionUnit: clean(input.dimensionUnit || previous?.dimensionUnit || "cm") || "cm",
    weightUnit: clean(input.weightUnit || previous?.weightUnit || "g") || "g",
    status,
    notes: clean(input.notes ?? previous?.notes ?? ""),
  };

  const assessment = assessPackagingMeasurements(draft);
  let measurementStatus = clean(input.measurementStatus || "").toLowerCase();
  if (!MEASUREMENT_STATUSES.includes(measurementStatus)) {
    measurementStatus = assessment.measurementStatus;
  }
  if (!assessment.complete) measurementStatus = "incomplete";
  if (measurementStatus === "verified" && !assessment.complete) {
    problems.push("cannot_verify_incomplete");
  }

  const measurementsChanged =
    previous &&
    [
      "innerLength",
      "innerWidth",
      "innerHeight",
      "outerLength",
      "outerWidth",
      "outerHeight",
      "emptyWeight",
      "dimensionUnit",
      "weightUnit",
    ].some((key) => String(previous[key] ?? "") !== String(draft[key] ?? ""));

  let measurementVersion = wholeVersion(input.measurementVersion) || wholeVersion(previous?.measurementVersion) || 1;
  if (measurementsChanged) {
    measurementVersion += 1;
    if (measurementStatus === "verified") measurementStatus = "unverified";
  }

  if (problems.length) {
    return { ok: false, problems, packaging: null };
  }

  return {
    ok: true,
    problems: [],
    packaging: {
      ...draft,
      measurementStatus,
      measurementVersion,
      updatedAt: new Date().toISOString(),
    },
  };
}

export function packagingAllowsCheckoutQuote(packaging) {
  if (!packaging) {
    return { ok: false, reason: "packaging_missing", errors: ["packaging_missing"] };
  }
  if (clean(packaging.status).toLowerCase() !== "active") {
    return { ok: false, reason: "packaging_inactive", errors: ["packaging_inactive"] };
  }
  if (clean(packaging.measurementStatus).toLowerCase() !== "verified") {
    return {
      ok: false,
      reason: packaging.measurementStatus === "incomplete" ? "packaging_incomplete" : "packaging_unverified",
      errors: [packaging.measurementStatus === "incomplete" ? "packaging_incomplete" : "packaging_unverified"],
    };
  }
  const assessment = assessPackagingMeasurements(packaging);
  if (!assessment.complete) {
    return { ok: false, reason: "packaging_incomplete", errors: assessment.errors };
  }
  return { ok: true, reason: "", errors: [] };
}

/**
 * Convert a verified packaging master row into checkout parcel packaging inputs.
 * Uses OUTER dimensions and empty packaging weight only.
 */
export function packagingToCheckoutInputs(packaging) {
  const gate = packagingAllowsCheckoutQuote(packaging);
  if (!gate.ok) {
    return {
      ok: false,
      status: "pending_measurement",
      errors: gate.errors,
      reason: gate.reason,
      packagingId: packaging?.id || null,
      measurementVersion: packaging?.measurementVersion || null,
    };
  }

  return {
    ok: true,
    status: "ready",
    errors: [],
    reason: "",
    packagingId: packaging.id,
    measurementVersion: packaging.measurementVersion,
    packagingWeight: packaging.emptyWeight,
    packagingWeightUnit: packaging.weightUnit || "g",
    packedDimensions: {
      length: packaging.outerLength,
      width: packaging.outerWidth,
      height: packaging.outerHeight,
      unit: packaging.dimensionUnit || "cm",
    },
    innerDimensions: {
      length: packaging.innerLength,
      width: packaging.innerWidth,
      height: packaging.innerHeight,
      unit: packaging.dimensionUnit || "cm",
    },
  };
}

/**
 * Manual selection only. Never auto-picks by volume.
 * Customer path: lookup packagingId in trusted catalog only — never trust a client packaging object.
 * Staff path: may pass trustedPackaging already loaded server-side after authorization.
 */
export function selectPackagingForCheckout({
  packagingId,
  catalog = [],
  trustedPackaging = null,
  allowTrustedPackagingObject = false,
} = {}) {
  if (allowTrustedPackagingObject && trustedPackaging && typeof trustedPackaging === "object") {
    return packagingToCheckoutInputs(trustedPackaging);
  }
  const id = clean(packagingId).toUpperCase();
  if (!id) {
    return {
      ok: false,
      status: "pending_measurement",
      errors: ["packaging_missing"],
      reason: "packaging_missing",
      packagingId: null,
      measurementVersion: null,
    };
  }
  const found = (Array.isArray(catalog) ? catalog : []).find((row) => clean(row.id).toUpperCase() === id);
  if (!found) {
    return {
      ok: false,
      status: "pending_measurement",
      errors: ["packaging_not_found"],
      reason: "packaging_not_found",
      packagingId: id,
      measurementVersion: null,
    };
  }
  return packagingToCheckoutInputs(found);
}

/**
 * Re-resolve packaging at payment time. Client measurementVersion is a comparison target only.
 */
export function revalidateCheckoutPackaging({
  packagingId,
  expectedMeasurementVersion,
  catalog = [],
  trustedPackaging = null,
  allowTrustedPackagingObject = false,
} = {}) {
  const resolved = selectPackagingForCheckout({
    packagingId,
    catalog,
    trustedPackaging,
    allowTrustedPackagingObject,
  });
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
    packagingWeight: resolved.packagingWeight,
    packagingWeightUnit: resolved.packagingWeightUnit,
    packedDimensions: resolved.packedDimensions,
  };
}

export function listCheckoutEligiblePackaging(catalog = []) {
  return (Array.isArray(catalog) ? catalog : []).filter((row) => packagingAllowsCheckoutQuote(row).ok);
}
