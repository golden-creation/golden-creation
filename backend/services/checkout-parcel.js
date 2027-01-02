/**
 * Build checkout parcels from stored product/variant catalog measurements.
 * Customer quotes estimate packed dimensions from those measurements and use
 * the packaging allowance. Explicit packaging is used only when requested.
 * Never invents missing weights or dimensions. Fail-closed → pending_measurement.
 */

import {
  calculateParcelWeight,
  dimensionToCentimetres,
  readVolumetricDivisor,
  weightToGrams,
} from "./shipping-weight.js";
import { revalidateCheckoutPackaging, selectPackagingForCheckout } from "./packaging-master.js";
import {
  compareCheckoutPackagingEstimate,
  resolveCheckoutPackagingWeight,
} from "./checkout-packaging-allowance.js";

export const PENDING_MEASUREMENT = "pending_measurement";
export const PACKAGING_TRUST_CUSTOMER = "customer";
export const PACKAGING_TRUST_STAFF = "staff";
export const CATALOG_MEASUREMENT_UNRELIABLE = "catalog_measurement_unreliable";

/**
 * Packed-sample review on 2 January 2027 found these stored catalog values
 * unreliable. Checkout stays fail-closed while any identified incorrect field
 * remains. Staff corrections lift the block. Catalog rows are not rewritten.
 */
const KNOWN_INCORRECT_CATALOG_MEASUREMENTS = Object.freeze([
  {
    productId: 5920,
    sku: "40457",
    remainingIncorrect(grams, dims) {
      return grams == null || dims == null;
    },
  },
  {
    productId: 425,
    sku: "30004",
    remainingIncorrect(grams, dims) {
      return grams === 131 || dimensionsMatch(dims, 16, 2, 2);
    },
  },
  {
    productId: 3137,
    sku: "8646",
    remainingIncorrect(_grams, dims) {
      return dimensionsMatch(dims, 10, 10, 10);
    },
  },
  {
    productId: 3165,
    sku: "8568",
    remainingIncorrect(grams, dims) {
      return grams === 451 || dimensionsMatch(dims, 18, 13, 9);
    },
  },
  {
    productId: 4815,
    sku: "21143",
    remainingIncorrect(grams, dims) {
      return grams === 10 || dims == null;
    },
  },
]);

function orientedSides(dims) {
  if (!dims) return null;
  const sides = [Number(dims.lengthCm), Number(dims.widthCm), Number(dims.heightCm)];
  if (sides.some((value) => !Number.isFinite(value) || value <= 0)) return null;
  return sides.sort((left, right) => right - left);
}

function dimensionsMatch(dims, lengthCm, widthCm, heightCm) {
  const actual = orientedSides(dims);
  const expected = orientedSides({ lengthCm, widthCm, heightCm });
  return Boolean(actual && expected && actual.every((value, index) => value === expected[index]));
}

function knownIncorrectRecord(line = {}) {
  const productId = Number(line.productId || line.product_id) || 0;
  const sku = clean(line.sku || line.variantSku || line.variant_sku);
  return KNOWN_INCORRECT_CATALOG_MEASUREMENTS.find((record) =>
    record.productId === productId || (sku && record.sku === sku)
  ) || null;
}

export function catalogMeasurementIsKnownIncorrect(line = {}, measured = null) {
  const record = knownIncorrectRecord(line);
  if (!record) return false;
  const resolved = measured || resolveLineCatalogMeasurement(line);
  const grams = resolved.weightOk
    ? weightToGrams(
      resolved.weightItem.variantWeight ?? resolved.weightItem.weight,
      resolved.weightItem.variantWeightUnit ?? resolved.weightItem.weightUnit
    )
    : null;
  const dims = resolved.dimensionsOk ? resolved.weightItem.catalogDimensions : null;
  return record.remainingIncorrect(grams, dims) === true;
}

function clean(value) {
  return String(value ?? "").trim();
}

function parseJson(value, fallback = null) {
  if (value == null || value === "") return fallback;
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

const WIDTH_KEYS = ["width", "w", "Width", "W"];
const BREADTH_KEYS = ["breadth", "Breadth"];

function ownedAlias(source, keys) {
  let present = false;
  let value;
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(source, key)) continue;
    present = true;
    if (value == null) value = source[key];
  }
  return { present, value };
}

function finiteMeasurement(value) {
  if (value == null || String(value).trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/**
 * Accept catalog dimension shapes: {length,width,height,unit}, {l,w,h},
 * stored {length,breadth,height,unit}, or nested size.
 * Breadth is the width alias used by the product importer.
 * An explicit width is never replaced by a different breadth.
 */
export function parseCatalogDimensions(raw) {
  const parsed = parseJson(raw, raw);
  if (!parsed || typeof parsed !== "object") {
    return { ok: false, reason: "dimensions_missing", dimensions: null };
  }
  const source = parsed.size && typeof parsed.size === "object" ? parsed.size : parsed;
  const length = source.length ?? source.l ?? source.Length ?? source.L;
  const widthAlias = ownedAlias(source, WIDTH_KEYS);
  const breadthAlias = ownedAlias(source, BREADTH_KEYS);
  if (widthAlias.present && breadthAlias.present) {
    const widthNumber = finiteMeasurement(widthAlias.value);
    const breadthNumber = finiteMeasurement(breadthAlias.value);
    if (widthNumber == null || breadthNumber == null || widthNumber !== breadthNumber) {
      return { ok: false, reason: "dimensions_conflict", dimensions: null };
    }
  }
  const width = widthAlias.present ? widthAlias.value : breadthAlias.value;
  const height = source.height ?? source.h ?? source.Height ?? source.H;
  const unit = clean(source.unit || source.dimensionUnit || source.u || "cm") || "cm";
  const lengthCm = dimensionToCentimetres(length, unit);
  const widthCm = dimensionToCentimetres(width, unit);
  const heightCm = dimensionToCentimetres(height, unit);
  if (!lengthCm || !widthCm || !heightCm) {
    return { ok: false, reason: "dimensions_invalid", dimensions: null };
  }
  return {
    ok: true,
    reason: "",
    dimensions: {
      length: Number(length),
      width: Number(width),
      height: Number(height),
      unit,
      lengthCm,
      widthCm,
      heightCm,
    },
  };
}

/** Null, blank, and JSON null are absent. A stored object or malformed value is present. */
export function catalogDimensionsAreAbsent(raw) {
  if (raw == null || raw === "") return true;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.toLowerCase() === "null") return true;
    try {
      return JSON.parse(trimmed) == null;
    } catch {
      return false;
    }
  }
  return false;
}

export function resolveLineCatalogMeasurement(line = {}) {
  const errors = [];
  const quantity = Number(line.quantity);
  if (!Number.isSafeInteger(quantity) || quantity < 1) {
    errors.push("quantity_invalid");
  }

  const hasVariantWeight =
    line.variantWeight != null && line.variantWeight !== ""
      ? true
      : Object.prototype.hasOwnProperty.call(line, "variant_weight") &&
        line.variant_weight != null &&
        line.variant_weight !== "";

  const weight = hasVariantWeight
    ? line.variantWeight ?? line.variant_weight
    : line.weight ?? line.productWeight ?? line.product_weight;
  const weightUnit = hasVariantWeight
    ? line.variantWeightUnit || line.variant_weight_unit || line.weightUnit || "g"
    : line.weightUnit || line.weight_unit || line.productWeightUnit || "g";

  const grams = weightToGrams(weight, weightUnit);
  if (!grams) errors.push("weight_missing_or_invalid");

  const hasVariantScope = Boolean(hasVariantWeight || line.variantId || line.variant_id);
  const variantRaw = Object.prototype.hasOwnProperty.call(line, "variantDimensions")
    ? line.variantDimensions
    : line.variant_dimensions;
  const variantPresent = hasVariantScope && !catalogDimensionsAreAbsent(variantRaw);
  const productRaw = line.dimensions ?? line.productDimensions ?? line.product_dimensions;
  const dimSource = variantPresent ? variantRaw : productRaw;
  const dims = parseCatalogDimensions(dimSource);
  // Present variant conflicts and invalid measurements must not inherit product dimensions.
  // Absent variant measurements may inherit. Missing or invalid dimensions fail closed.
  if (!dims.ok) errors.push(dims.reason || "dimensions_missing");
  const dimensionBlock = !dims.ok
    ? (dims.reason || "dimensions_missing")
    : null;

  return {
    ok: Boolean(grams) && quantity >= 1 && dims.ok === true,
    weightOk: Boolean(grams) && quantity >= 1,
    dimensionsOk: dims.ok,
    dimensionBlock,
    errors,
    weightItem: {
      productId: Number(line.productId || line.product_id) || 0,
      variantId: Number(line.variantId || line.variant_id) || 0,
      quantity: quantity >= 1 ? quantity : 0,
      weight: hasVariantWeight ? undefined : weight,
      weightUnit: hasVariantWeight ? undefined : weightUnit,
      variantWeight: hasVariantWeight ? weight : undefined,
      variantWeightUnit: hasVariantWeight ? weightUnit : undefined,
      catalogDimensions: dims.ok ? dims.dimensions : null,
    },
  };
}

/**
 * Customer checkout: packagingId hint only; resolve against trusted Packaging Master catalog.
 * Never trusts client packaging objects, packedDimensions, packagingWeight, status, or measurementVersion.
 * Staff-only: options.trustMode=staff may inject a server-loaded trustedPackaging after authorization.
 */
export function resolveCheckoutPackaging({
  packagingId,
  packagingCatalog = [],
  trustMode = PACKAGING_TRUST_CUSTOMER,
  trustedPackaging = null,
} = {}) {
  const staffTrust =
    trustMode === PACKAGING_TRUST_STAFF && trustedPackaging && typeof trustedPackaging === "object";

  const masterSelected = selectPackagingForCheckout({
    packagingId: clean(packagingId),
    catalog: packagingCatalog,
    trustedPackaging: staffTrust ? trustedPackaging : null,
    allowTrustedPackagingObject: staffTrust,
  });

  if (!masterSelected.ok) {
    return {
      ok: false,
      status: PENDING_MEASUREMENT,
      errors: masterSelected.errors || ["packaging_missing"],
      reason: masterSelected.reason || "packaging_missing",
      packagingId: masterSelected.packagingId,
      measurementVersion: masterSelected.measurementVersion,
      packagingWeight: null,
      packagingWeightUnit: "g",
      packedDimensions: null,
    };
  }

  return {
    ok: true,
    status: "ready",
    errors: [],
    reason: "",
    packagingId: masterSelected.packagingId,
    measurementVersion: masterSelected.measurementVersion,
    measurementStatus: masterSelected.measurementStatus,
    packagingWeight: masterSelected.packagingWeight,
    packagingWeightUnit: masterSelected.packagingWeightUnit,
    packedDimensions: masterSelected.packedDimensions,
    innerDimensions: masterSelected.innerDimensions,
  };
}

export function assertTrustedPackagingForPayment({
  packagingId,
  expectedMeasurementVersion,
  packagingCatalog = [],
  trustMode = PACKAGING_TRUST_CUSTOMER,
  trustedPackaging = null,
} = {}) {
  const staffTrust =
    trustMode === PACKAGING_TRUST_STAFF && trustedPackaging && typeof trustedPackaging === "object";
  return revalidateCheckoutPackaging({
    packagingId,
    expectedMeasurementVersion,
    catalog: packagingCatalog,
    trustedPackaging: staffTrust ? trustedPackaging : null,
    allowTrustedPackagingObject: staffTrust,
  });
}

/**
 * Provider quote APIs expect integer grams. Ceil so we never under-declare chargeable weight.
 * Slab rounding remains provider-side on the charge response (not invented here).
 */
export function roundChargeableWeightGrams(grams) {
  const value = Number(grams);
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.ceil(value);
}

/**
 * Estimate packed parcel dimensions from stored catalog measurements only.
 * Each unit is oriented length >= width >= height. Parcel length and width are
 * the largest unit faces; height stacks every unit. Missing measurements fail closed.
 */
export function estimatePackedDimensionsFromCatalog(weightItems = []) {
  let lengthCm = 0;
  let widthCm = 0;
  let heightCm = 0;
  for (const item of Array.isArray(weightItems) ? weightItems : []) {
    const dims = item?.catalogDimensions;
    const quantity = Number(item?.quantity);
    if (!dims || !Number.isSafeInteger(quantity) || quantity < 1) {
      return { ok: false, reason: "dimensions_missing", packedDimensions: null };
    }
    const sides = [Number(dims.lengthCm), Number(dims.widthCm), Number(dims.heightCm)]
      .filter((value) => Number.isFinite(value) && value > 0)
      .sort((left, right) => right - left);
    if (sides.length !== 3) {
      return { ok: false, reason: "dimensions_invalid", packedDimensions: null };
    }
    lengthCm = Math.max(lengthCm, sides[0]);
    widthCm = Math.max(widthCm, sides[1]);
    heightCm += sides[2] * quantity;
  }
  if (!lengthCm || !widthCm || !heightCm) {
    return { ok: false, reason: "dimensions_missing", packedDimensions: null };
  }
  const round = (value) => Math.round(value * 1000) / 1000;
  lengthCm = round(lengthCm);
  widthCm = round(widthCm);
  heightCm = round(heightCm);
  return {
    ok: true,
    reason: "",
    packedDimensions: {
      length: lengthCm,
      width: widthCm,
      height: heightCm,
      unit: "cm",
      lengthCm,
      widthCm,
      heightCm,
    },
  };
}

/**
 * Build order-level parcel from catalog cart lines.
 * Customer checkout estimates dimensions from stored product measurements.
 * Staff may still supply trusted packaging. Explicit packagingId keeps the
 * retained packaging-master path for existing records.
 */
export function buildCheckoutParcelFromCatalog({
  items = [],
  packagingId,
  packagingCatalog = [],
  trustMode = PACKAGING_TRUST_CUSTOMER,
  trustedPackaging = null,
  mode = "surface",
  env = process.env,
  divisor,
  packagingAllowance,
} = {}) {
  const lines = Array.isArray(items) ? items : [];
  if (!lines.length) {
    return {
      ok: false,
      status: PENDING_MEASUREMENT,
      reason: "cart_empty",
      errors: ["cart_empty"],
      shippingStatus: PENDING_MEASUREMENT,
      weightItems: [],
      parcel: null,
      chargeableWeightGrams: null,
      actualWeightGrams: null,
      volumetricWeightGrams: null,
    };
  }

  const measured = lines.map((line) => resolveLineCatalogMeasurement(line));
  const weightErrors = [];
  for (const row of measured) {
    if (!row.weightOk) weightErrors.push(...row.errors.filter((e) => e.includes("weight") || e === "quantity_invalid"));
  }
  if (weightErrors.length) {
    return {
      ok: false,
      status: PENDING_MEASUREMENT,
      reason: "catalog_weight_incomplete",
      errors: [...new Set(weightErrors)],
      shippingStatus: PENDING_MEASUREMENT,
      weightItems: measured.map((row) => row.weightItem),
      parcel: null,
      chargeableWeightGrams: null,
      actualWeightGrams: null,
      volumetricWeightGrams: null,
      lineMeasurements: measured,
    };
  }

  const dimensionErrors = [...new Set(measured.map((row) => row.dimensionBlock).filter(Boolean))];
  if (dimensionErrors.length) {
    return {
      ok: false,
      status: PENDING_MEASUREMENT,
      reason: dimensionErrors[0],
      errors: dimensionErrors,
      shippingStatus: PENDING_MEASUREMENT,
      weightItems: measured.map((row) => row.weightItem),
      parcel: null,
      chargeableWeightGrams: null,
      actualWeightGrams: null,
      volumetricWeightGrams: null,
      lineMeasurements: measured,
    };
  }

  const unreliable = lines.some((line, index) => catalogMeasurementIsKnownIncorrect(line, measured[index]));
  if (unreliable) {
    return {
      ok: false,
      status: PENDING_MEASUREMENT,
      reason: CATALOG_MEASUREMENT_UNRELIABLE,
      errors: [CATALOG_MEASUREMENT_UNRELIABLE],
      shippingStatus: PENDING_MEASUREMENT,
      weightItems: measured.map((row) => row.weightItem),
      parcel: null,
      chargeableWeightGrams: null,
      actualWeightGrams: null,
      volumetricWeightGrams: null,
      lineMeasurements: measured,
    };
  }

  const staffTrust =
    trustMode === PACKAGING_TRUST_STAFF && trustedPackaging && typeof trustedPackaging === "object";
  const explicitPackaging = staffTrust || Boolean(clean(packagingId));
  let pack;
  if (explicitPackaging) {
    pack = resolveCheckoutPackaging({
      packagingId,
      packagingCatalog,
      trustMode,
      trustedPackaging,
    });
    if (!pack.ok) {
      return {
        ok: false,
        status: PENDING_MEASUREMENT,
        reason: pack.reason || "packaging_incomplete",
        errors: pack.errors,
        shippingStatus: PENDING_MEASUREMENT,
        weightItems: measured.map((row) => row.weightItem),
        parcel: null,
        chargeableWeightGrams: null,
        actualWeightGrams: null,
        volumetricWeightGrams: null,
        lineMeasurements: measured,
        packaging: pack,
        packagingId: pack.packagingId,
        measurementVersion: pack.measurementVersion,
      };
    }
  } else {
    const estimated = estimatePackedDimensionsFromCatalog(measured.map((row) => row.weightItem));
    if (!estimated.ok) {
      return {
        ok: false,
        status: PENDING_MEASUREMENT,
        reason: estimated.reason || "dimensions_missing",
        errors: [estimated.reason || "dimensions_missing"],
        shippingStatus: PENDING_MEASUREMENT,
        weightItems: measured.map((row) => row.weightItem),
        parcel: null,
        chargeableWeightGrams: null,
        actualWeightGrams: null,
        volumetricWeightGrams: null,
        lineMeasurements: measured,
      };
    }
    pack = {
      ok: true,
      status: "ready",
      errors: [],
      reason: "",
      packagingId: null,
      measurementVersion: null,
      measurementStatus: "",
      packagingWeight: null,
      packagingWeightUnit: "g",
      packedDimensions: estimated.packedDimensions,
    };
  }

  let resolvedDivisor = divisor;
  if (resolvedDivisor == null || resolvedDivisor === "") {
    const fromEnv = readVolumetricDivisor(
      {
        DELHIVERY_ENV: env.DELHIVERY_ENV || "production",
        DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR:
          env.DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR || "",
        DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR:
          env.DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR || "",
        DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR: env.DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR || "",
        DELHIVERY_STAGING_EXPRESS_VOLUMETRIC_DIVISOR: env.DELHIVERY_STAGING_EXPRESS_VOLUMETRIC_DIVISOR || "",
      },
      mode === "express" ? "express" : "surface"
    );
    if (!fromEnv.ok) {
      return {
        ok: false,
        status: PENDING_MEASUREMENT,
        reason: "volumetric_divisor_invalid",
        errors: [fromEnv.code || "VOLUMETRIC_DIVISOR_INVALID"],
        shippingStatus: PENDING_MEASUREMENT,
        weightItems: measured.map((row) => row.weightItem),
        parcel: null,
        chargeableWeightGrams: null,
      };
    }
    resolvedDivisor = fromEnv.divisor;
  }

  const weightItems = measured.map((row) => row.weightItem);
  let productWeightGrams = 0;
  for (const item of weightItems) {
    const grams = weightToGrams(
      item.variantWeight ?? item.weight,
      item.variantWeightUnit ?? item.weightUnit ?? "g"
    );
    productWeightGrams += Number(grams) * Number(item.quantity);
  }
  const packagingWeightInput = {
    emptyWeight: pack.packagingWeight,
    weightUnit: pack.packagingWeightUnit,
    measurementStatus: pack.measurementStatus,
  };
  const resolvedPackaging = resolveCheckoutPackagingWeight({
    productWeightGrams,
    packaging: packagingWeightInput,
    settings: packagingAllowance,
  });
  const packagingWeightEstimate = compareCheckoutPackagingEstimate({
    productWeightGrams,
    packaging: packagingWeightInput,
    settings: packagingAllowance,
  });
  if (!resolvedPackaging.ok) {
    return {
      ok: false,
      status: PENDING_MEASUREMENT,
      reason: "packaging_weight_incomplete",
      errors: ["packaging_weight_incomplete"],
      shippingStatus: PENDING_MEASUREMENT,
      weightItems,
      parcel: null,
      chargeableWeightGrams: null,
      actualWeightGrams: null,
      volumetricWeightGrams: null,
      lineMeasurements: measured,
      packaging: pack,
    };
  }
  const calculated = calculateParcelWeight({
    items: weightItems,
    packagingWeight: resolvedPackaging.packagingWeightGrams,
    packagingWeightUnit: "g",
    packedDimensions: pack.packedDimensions,
    divisor: resolvedDivisor,
  });

  if (!calculated.ok) {
    return {
      ok: false,
      status: PENDING_MEASUREMENT,
      reason: "parcel_weight_incomplete",
      errors: calculated.errors || [],
      shippingStatus: PENDING_MEASUREMENT,
      weightItems,
      parcel: null,
      chargeableWeightGrams: null,
      actualWeightGrams: null,
      volumetricWeightGrams: null,
      lineMeasurements: measured,
      packaging: pack,
    };
  }

  const chargeableWeightGrams = roundChargeableWeightGrams(calculated.chargeableWeightGrams);
  if (!chargeableWeightGrams) {
    return {
      ok: false,
      status: PENDING_MEASUREMENT,
      reason: "chargeable_weight_invalid",
      errors: ["chargeable_weight_invalid"],
      shippingStatus: PENDING_MEASUREMENT,
      weightItems,
      parcel: null,
    };
  }

  const builtParcel = {
    packagingId: pack.packagingId,
    measurementVersion: pack.measurementVersion,
    measurementStatus: pack.measurementStatus,
    packagingWeight: resolvedPackaging.packagingWeightGrams,
    packagingWeightUnit: "g",
    packagingWeightSource: resolvedPackaging.source,
    packagingAllowanceGrams: resolvedPackaging.allowanceGrams,
    measuredPackagingWeightGrams: resolvedPackaging.measuredPackagingWeightGrams,
    packedDimensions: pack.packedDimensions,
    items: weightItems,
    divisor: resolvedDivisor,
  };

  return {
    ok: true,
    status: "measured",
    reason: "",
    errors: [],
    shippingStatus: "measured",
    weightItems,
    parcel: builtParcel,
    packaging: pack,
    packagingId: pack.packagingId,
    measurementVersion: pack.measurementVersion,
    packagingWeightSource: resolvedPackaging.source,
    packagingAllowanceGrams: resolvedPackaging.allowanceGrams,
    measuredPackagingWeightGrams: resolvedPackaging.measuredPackagingWeightGrams,
    productWeightGrams,
    packagingWeightEstimate,
    divisor: resolvedDivisor,
    actualWeightGrams: calculated.actualWeightGrams,
    volumetricWeightGrams: calculated.volumetricWeightGrams,
    chargeableWeightGrams,
    lineMeasurements: measured,
  };
}
