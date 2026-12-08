const WEIGHT_TO_GRAMS = {
  g: 1,
  gram: 1,
  grams: 1,
  kg: 1000,
  kilogram: 1000,
  kilograms: 1000,
  lb: 453.59237,
  lbs: 453.59237,
  pound: 453.59237,
  pounds: 453.59237,
  oz: 28.349523125,
  ounce: 28.349523125,
  ounces: 28.349523125,
};

const DIMENSION_TO_CENTIMETRES = {
  cm: 1,
  mm: 0.1,
  m: 100,
  in: 2.54,
};

function clean(value) {
  return String(value ?? "").trim().toLowerCase();
}

function failure(errors) {
  return {
    ok: false,
    errors,
    actualWeightGrams: null,
    volumetricWeightGrams: null,
    chargeableWeightGrams: null,
    authorizesShipment: false,
  };
}

export function weightToGrams(value, unit) {
  const amount = Number(value);
  const factor = WEIGHT_TO_GRAMS[clean(unit)];
  if (!Number.isFinite(amount) || amount <= 0 || !factor) return null;
  return Math.round(amount * factor * 1000) / 1000;
}

export function dimensionToCentimetres(value, unit) {
  const amount = Number(value);
  const factor = DIMENSION_TO_CENTIMETRES[clean(unit)];
  if (!Number.isFinite(amount) || amount <= 0 || !factor) return null;
  return Math.round(amount * factor * 1000) / 1000;
}

const DIVISOR_KEYS = {
  staging: { surface: "DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR", express: "DELHIVERY_STAGING_EXPRESS_VOLUMETRIC_DIVISOR" },
  production: { surface: "DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR", express: "DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR" },
};

export function readVolumetricDivisor(env = process.env, mode = "") {
  const environment = clean(env.DELHIVERY_ENV);
  const selected = clean(mode);
  if (environment !== "staging" && environment !== "production") {
    return { ok: false, code: "DELHIVERY_ENV_INVALID", divisor: null, environment, mode: selected || null };
  }
  if (selected !== "surface" && selected !== "express") {
    return { ok: false, code: "VOLUMETRIC_MODE_INVALID", divisor: null, environment, mode: selected || null };
  }
  const key = DIVISOR_KEYS[environment][selected];
  const raw = env[key];
  const divisor = Number(raw);
  if (!clean(raw) || !Number.isFinite(divisor) || divisor <= 0) {
    return { ok: false, code: "VOLUMETRIC_DIVISOR_INVALID", divisor: null, environment, mode: selected, key };
  }
  return { ok: true, code: "", environment, mode: selected, key, divisor };
}

function wholeQuantity(value) {
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text)) return null;
  const quantity = Number(text);
  if (!Number.isSafeInteger(quantity) || quantity < 1) return null;
  return quantity;
}

function explicitVariant(item) {
  if (!item || !Object.prototype.hasOwnProperty.call(item, "variantWeight")) return null;
  if (item.variantWeight === null || item.variantWeight === undefined || item.variantWeight === "") return null;
  return { weight: item.variantWeight, unit: item.variantWeightUnit };
}

export function calculateParcelWeight({
  items = [],
  packagingWeight,
  packagingWeightUnit = "g",
  packedDimensions,
  divisor,
} = {}) {
  const errors = [];
  if (!Array.isArray(items) || items.length < 1) errors.push("At least one item is required.");
  let actual = 0;
  for (const item of Array.isArray(items) ? items : []) {
    const quantity = wholeQuantity(item?.quantity);
    if (!quantity) {
      errors.push("Quantity must be a whole number of at least 1.");
      continue;
    }
    const variant = explicitVariant(item);
    const source = variant || { weight: item?.weight, unit: item?.weightUnit };
    const grams = weightToGrams(source.weight, source.unit || "g");
    if (!grams) {
      errors.push(variant ? "Variant weight is invalid." : "Product weight is missing or invalid.");
      continue;
    }
    actual += grams * quantity;
  }
  const packaging = weightToGrams(packagingWeight, packagingWeightUnit);
  if (packagingWeight === undefined || packagingWeight === null || packagingWeight === "") {
    errors.push("Packaging weight is incomplete.");
  } else if (!packaging) {
    errors.push("Packaging weight is invalid.");
  } else {
    actual += packaging;
  }

  const unit = packedDimensions?.unit;
  const length = dimensionToCentimetres(packedDimensions?.length, unit);
  const width = dimensionToCentimetres(packedDimensions?.width, unit);
  const height = dimensionToCentimetres(packedDimensions?.height, unit);
  if (!packedDimensions) errors.push("Packed dimensions are incomplete.");
  else if (!length || !width || !height) errors.push("Packed dimensions are invalid.");

  const divisorValue = Number(divisor);
  if (divisor === undefined || divisor === null || divisor === "") errors.push("Volumetric divisor is missing.");
  else if (!Number.isFinite(divisorValue) || divisorValue <= 0) errors.push("Volumetric divisor is invalid.");

  if (errors.length) return failure([...new Set(errors)]);
  const volumetric = Math.round(((length * width * height) / divisorValue) * 1000 * 1000) / 1000;
  const actualWeightGrams = Math.round(actual * 1000) / 1000;
  return {
    ok: true,
    errors: [],
    actualWeightGrams,
    volumetricWeightGrams: volumetric,
    chargeableWeightGrams: Math.max(actualWeightGrams, volumetric),
    authorizesShipment: false,
  };
}

export function calculateParcels(parcels, options = {}) {
  const results = (Array.isArray(parcels) ? parcels : []).map((parcel) => calculateParcelWeight({ ...parcel, divisor: parcel.divisor ?? options.divisor }));
  return {
    ok: results.length > 0 && results.every((result) => result.ok),
    parcels: results,
    combinedChargeableWeightGrams: null,
    authorizesShipment: false,
  };
}
