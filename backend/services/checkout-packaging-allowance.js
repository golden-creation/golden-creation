/**
 * Checkout packaging weight estimation.
 * Uses verified packaging empty weight when confirmed accurate.
 * Otherwise adds a configurable allowance on total product weight.
 * Never adds both the allowance and measured packaging weight.
 */

import { weightToGrams } from "./shipping-weight.js";

export const DEFAULT_PACKAGING_ALLOWANCE_PERCENT = 10;
export const DEFAULT_PACKAGING_ALLOWANCE_MINIMUM_GRAMS = 50;

function finiteNonNegative(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function readPackagingAllowanceSettings(row = {}) {
  const source = row && typeof row === "object" ? row : {};
  const percent = finiteNonNegative(
    source.percent ?? source.packagingAllowancePercent ?? source.packaging_allowance_percent ?? DEFAULT_PACKAGING_ALLOWANCE_PERCENT
  );
  const minimumGrams = finiteNonNegative(
    source.minimumGrams ?? source.packagingAllowanceMinimumGrams ?? source.packaging_allowance_minimum_grams ?? DEFAULT_PACKAGING_ALLOWANCE_MINIMUM_GRAMS
  );
  return {
    percent: percent == null ? DEFAULT_PACKAGING_ALLOWANCE_PERCENT : percent,
    minimumGrams: minimumGrams == null ? DEFAULT_PACKAGING_ALLOWANCE_MINIMUM_GRAMS : minimumGrams,
  };
}

export function computePackagingAllowanceGrams(productWeightGrams, settings = {}) {
  const product = Number(productWeightGrams);
  if (!Number.isFinite(product) || product <= 0) return null;
  const resolved = readPackagingAllowanceSettings(settings);
  const percentGrams = product * (resolved.percent / 100);
  return Math.max(percentGrams, resolved.minimumGrams);
}

export function packagingWeightConfirmedAccurate(packaging = {}) {
  const status = String(packaging.measurementStatus || packaging.measurement_status || "").trim().toLowerCase();
  const grams = weightToGrams(
    packaging.emptyWeight ?? packaging.empty_weight ?? packaging.packagingWeight,
    packaging.weightUnit || packaging.weight_unit || packaging.packagingWeightUnit || "g"
  );
  return status === "verified" && Boolean(grams);
}

export function resolveCheckoutPackagingWeight({
  productWeightGrams,
  packaging = {},
  settings = {},
} = {}) {
  const product = Number(productWeightGrams);
  if (!Number.isFinite(product) || product <= 0) {
    return {
      ok: false,
      source: null,
      packagingWeightGrams: null,
      allowanceGrams: null,
      measuredPackagingWeightGrams: null,
      doubleCounted: false,
    };
  }

  const measuredGrams = weightToGrams(
    packaging.emptyWeight ?? packaging.empty_weight ?? packaging.packagingWeight,
    packaging.weightUnit || packaging.weight_unit || packaging.packagingWeightUnit || "g"
  );
  const allowanceGrams = computePackagingAllowanceGrams(product, settings);
  if (packagingWeightConfirmedAccurate(packaging) && measuredGrams) {
    return {
      ok: true,
      source: "verified_measured",
      packagingWeightGrams: measuredGrams,
      allowanceGrams,
      measuredPackagingWeightGrams: measuredGrams,
      doubleCounted: false,
    };
  }
  if (!allowanceGrams) {
    return {
      ok: false,
      source: null,
      packagingWeightGrams: null,
      allowanceGrams: null,
      measuredPackagingWeightGrams: measuredGrams,
      doubleCounted: false,
    };
  }
  return {
    ok: true,
    source: "allowance",
    packagingWeightGrams: allowanceGrams,
    allowanceGrams,
    measuredPackagingWeightGrams: measuredGrams,
    doubleCounted: false,
  };
}

export function compareCheckoutPackagingEstimate({
  productWeightGrams,
  packaging = {},
  settings = {},
} = {}) {
  const resolved = resolveCheckoutPackagingWeight({ productWeightGrams, packaging, settings });
  const measuredPacked = resolved.measuredPackagingWeightGrams == null
    ? null
    : Number(productWeightGrams) + Number(resolved.measuredPackagingWeightGrams);
  const estimatedPacked = resolved.ok ? Number(productWeightGrams) + Number(resolved.packagingWeightGrams) : null;
  const underestimated = estimatedPacked != null && measuredPacked != null && estimatedPacked < measuredPacked;
  return {
    ...resolved,
    productWeightGrams: Number(productWeightGrams),
    estimatedPackedWeightGrams: estimatedPacked,
    measuredPackedWeightGrams: measuredPacked,
    underestimated,
    shortfallGrams: underestimated ? measuredPacked - estimatedPacked : 0,
  };
}

export async function loadPackagingAllowanceSettings(queryFn) {
  try {
    const rows = await queryFn("SELECT * FROM payment_settings WHERE id = 1");
    const row = Array.isArray(rows) ? rows[0] : rows;
    return readPackagingAllowanceSettings(row || {});
  } catch {
    return readPackagingAllowanceSettings({});
  }
}

export function validatePackagingAllowanceSettings(input = {}) {
  const percent = Number(input.percent ?? input.packagingAllowancePercent);
  const minimumGrams = Number(input.minimumGrams ?? input.packagingAllowanceMinimumGrams);
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) {
    return { ok: false, message: "Packaging allowance percent must be between 0 and 100." };
  }
  if (!Number.isFinite(minimumGrams) || minimumGrams < 1 || minimumGrams > 5000) {
    return { ok: false, message: "Minimum packaging allowance must be between 1 and 5000 grams." };
  }
  return {
    ok: true,
    percent: Number(percent.toFixed(2)),
    minimumGrams: Number(minimumGrams.toFixed(3)),
  };
}
