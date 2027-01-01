/**
 * Strict checkout shipping weight limit.
 * Chargeable weight is the greater of actual and volumetric weight.
 * Missing measurements are never treated as zero.
 * Parcel splitting cannot bypass the cart-level limit.
 * Incomplete measurements do not block closed-gate / legacy checkout.
 */

import {
  buildCheckoutParcelFromCatalog,
  PENDING_MEASUREMENT,
  resolveLineCatalogMeasurement,
} from "./checkout-parcel.js";
import { resolveServerPackagingAssignment } from "./packaging-eligibility.js";
import { weightToGrams } from "./shipping-weight.js";

export const MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS = 20000;
export const CHECKOUT_WEIGHT_LIMIT_EXCEEDED = "checkout_weight_limit_exceeded";
export const CHECKOUT_WEIGHT_MEASUREMENT_INCOMPLETE = "checkout_weight_measurement_incomplete";
export const CHECKOUT_WEIGHT_LIMIT_MESSAGE =
  "This cart exceeds the 20 kg checkout shipping limit. Please reduce product quantities.";
export const CHECKOUT_WEIGHT_MEASUREMENT_MESSAGE =
  "Checkout shipping weight cannot be confirmed because product or packaging measurements are incomplete. Missing measurements are not treated as zero.";

function clean(value) {
  return String(value ?? "").trim();
}

function isBundleLine(item = {}) {
  return Boolean(item.isBundle) || clean(item.itemType || item.item_type).toLowerCase() === "bundle";
}

function lineCatalogWeightGrams(line = {}) {
  const measured = resolveLineCatalogMeasurement(line);
  if (!measured.weightOk) return null;
  const quantity = measured.weightItem.quantity;
  const unitGrams = weightToGrams(
    measured.weightItem.variantWeight ?? measured.weightItem.weight,
    measured.weightItem.variantWeightUnit ?? measured.weightItem.weightUnit
  );
  if (!unitGrams || !Number.isSafeInteger(quantity) || quantity < 1) return null;
  return unitGrams * quantity;
}

/**
 * Sum only known catalog weights. Missing weights stay missing and are never added as zero.
 */
export function sumKnownCatalogWeightGrams(items = []) {
  let knownGrams = 0;
  let knownCount = 0;
  let missingCount = 0;
  for (const line of Array.isArray(items) ? items : []) {
    const grams = lineCatalogWeightGrams(line);
    if (grams == null) {
      missingCount += 1;
      continue;
    }
    knownGrams += grams;
    knownCount += 1;
  }
  return {
    knownGrams: knownCount ? knownGrams : null,
    knownCount,
    missingCount,
    complete: missingCount === 0 && knownCount > 0,
  };
}

function knownCatalogOverLimit(known) {
  return Number.isFinite(known?.knownGrams) && known.knownGrams > MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS;
}

/**
 * Expand bundles into product lines so every quantity is included.
 * One cart is always weighed as a single shipment. Client parcel splits are ignored.
 */
export function flattenCheckoutWeightItems(items = []) {
  const lines = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (isBundleLine(item)) {
      const bundleQuantity = Number(item.quantity);
      const components = Array.isArray(item.bundleItems) ? item.bundleItems : [];
      if (!Number.isSafeInteger(bundleQuantity) || bundleQuantity < 1 || !components.length) {
        return { ok: false, reason: CHECKOUT_WEIGHT_MEASUREMENT_INCOMPLETE, items: [] };
      }
      for (const component of components) {
        const unitQuantity = Number(component.quantity);
        if (!Number.isSafeInteger(unitQuantity) || unitQuantity < 1) {
          return { ok: false, reason: CHECKOUT_WEIGHT_MEASUREMENT_INCOMPLETE, items: [] };
        }
        lines.push({
          productId: component.productId || component.product_id,
          variantId: component.variantId || component.variant_id || null,
          quantity: unitQuantity * bundleQuantity,
          itemType: "Product",
          weight: component.weight ?? component.productWeight ?? component.product_weight,
          weightUnit: component.weightUnit || component.weight_unit || component.productWeightUnit,
          dimensions: component.dimensions ?? component.productDimensions ?? component.product_dimensions,
          variantWeight: component.variantWeight ?? component.variant_weight,
          variantWeightUnit: component.variantWeightUnit || component.variant_weight_unit,
          variantDimensions: component.variantDimensions ?? component.variant_dimensions,
        });
      }
      continue;
    }
    lines.push(item);
  }
  if (!lines.length) {
    return { ok: false, reason: "cart_empty", items: [] };
  }
  return { ok: true, reason: "", items: lines };
}

function overweightResult(chargeableWeightGrams, extras = {}) {
  return {
    allowed: false,
    ok: false,
    maxChargeableWeightGrams: MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS,
    chargeableWeightGrams,
    actualWeightGrams: extras.actualWeightGrams ?? chargeableWeightGrams,
    volumetricWeightGrams: extras.volumetricWeightGrams ?? null,
    packagingId: extras.packagingId ?? null,
    measurementVersion: extras.measurementVersion ?? null,
    parcelCount: 1,
    splitBypassAllowed: false,
    reason: CHECKOUT_WEIGHT_LIMIT_EXCEEDED,
    message: CHECKOUT_WEIGHT_LIMIT_MESSAGE,
    status: CHECKOUT_WEIGHT_LIMIT_EXCEEDED,
  };
}

function incompleteResult(reason, extras = {}) {
  const known = extras.knownCatalogWeight;
  if (knownCatalogOverLimit(known)) {
    return overweightResult(Math.ceil(known.knownGrams), {
      actualWeightGrams: known.knownGrams,
      packagingId: extras.packagingId,
      measurementVersion: extras.measurementVersion,
    });
  }
  return {
    allowed: true,
    ok: false,
    maxChargeableWeightGrams: MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS,
    chargeableWeightGrams: null,
    actualWeightGrams: known?.complete ? known.knownGrams : extras.actualWeightGrams ?? null,
    volumetricWeightGrams: extras.volumetricWeightGrams ?? null,
    packagingId: extras.packagingId ?? null,
    measurementVersion: extras.measurementVersion ?? null,
    parcelCount: 1,
    splitBypassAllowed: false,
    reason: reason || CHECKOUT_WEIGHT_MEASUREMENT_INCOMPLETE,
    message: CHECKOUT_WEIGHT_MEASUREMENT_MESSAGE,
    status: PENDING_MEASUREMENT,
  };
}

export function assessChargeableWeightLimit(chargeableWeightGrams) {
  if (chargeableWeightGrams == null || chargeableWeightGrams === "") {
    return incompleteResult(CHECKOUT_WEIGHT_MEASUREMENT_INCOMPLETE);
  }
  const grams = Number(chargeableWeightGrams);
  if (!Number.isFinite(grams) || grams <= 0) {
    return incompleteResult(CHECKOUT_WEIGHT_MEASUREMENT_INCOMPLETE);
  }
  if (grams > MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS) {
    return overweightResult(grams);
  }
  return {
    allowed: true,
    ok: true,
    maxChargeableWeightGrams: MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS,
    chargeableWeightGrams: grams,
    reason: "",
    message: "",
    status: "ready",
  };
}

export async function evaluateCheckoutCartWeight({
  items = [],
  repository,
  env = process.env,
  divisor,
  packagingTrustMode,
  trustedPackaging = null,
  packagingAllowance,
} = {}) {
  void packagingTrustMode;
  void trustedPackaging;
  const flattened = flattenCheckoutWeightItems(items);
  if (!flattened.ok) {
    return incompleteResult(flattened.reason);
  }

  const knownCatalogWeight = sumKnownCatalogWeightGrams(flattened.items);
  if (knownCatalogOverLimit(knownCatalogWeight)) {
    return overweightResult(Math.ceil(knownCatalogWeight.knownGrams), {
      actualWeightGrams: knownCatalogWeight.knownGrams,
    });
  }

  const assignment = await resolveServerPackagingAssignment({
    items: flattened.items,
    repository,
  });
  if (!assignment.ok) {
    return incompleteResult(assignment.reason || CHECKOUT_WEIGHT_MEASUREMENT_INCOMPLETE, {
      packagingId: assignment.packagingId,
      measurementVersion: assignment.measurementVersion,
      knownCatalogWeight,
    });
  }

  const parcel = buildCheckoutParcelFromCatalog({
    items: flattened.items,
    packagingId: assignment.packagingId,
    packagingCatalog: assignment.packaging ? [assignment.packaging] : [],
    env,
    divisor,
    mode: "surface",
    packagingAllowance,
  });
  if (!parcel.ok || parcel.chargeableWeightGrams == null) {
    return incompleteResult(parcel.reason || CHECKOUT_WEIGHT_MEASUREMENT_INCOMPLETE, {
      packagingId: assignment.packagingId,
      measurementVersion: assignment.measurementVersion,
      knownCatalogWeight,
    });
  }

  const assessed = assessChargeableWeightLimit(parcel.chargeableWeightGrams);
  return {
    ...assessed,
    actualWeightGrams: parcel.actualWeightGrams,
    volumetricWeightGrams: parcel.volumetricWeightGrams,
    packagingId: parcel.packagingId,
    measurementVersion: parcel.measurementVersion,
    parcelCount: 1,
    splitBypassAllowed: false,
  };
}

export function checkoutWeightLimitExceeded(weightLimit) {
  if (!weightLimit) return false;
  if (weightLimit.reason === CHECKOUT_WEIGHT_LIMIT_EXCEEDED) return true;
  const chargeable = Number(weightLimit.chargeableWeightGrams);
  if (Number.isFinite(chargeable) && chargeable > MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS) return true;
  const actual = Number(weightLimit.actualWeightGrams);
  return !Number.isFinite(chargeable) && Number.isFinite(actual) && actual > MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS;
}

export function assertCheckoutWeightLimit(weightLimit) {
  if (checkoutWeightLimitExceeded(weightLimit)) {
    const error = new Error(weightLimit?.message || CHECKOUT_WEIGHT_LIMIT_MESSAGE);
    error.statusCode = 422;
    error.code = CHECKOUT_WEIGHT_LIMIT_EXCEEDED;
    error.weightLimit = weightLimit || overweightResult(MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS + 1);
    throw error;
  }
  if (!weightLimit) {
    const error = new Error(CHECKOUT_WEIGHT_MEASUREMENT_MESSAGE);
    error.statusCode = 422;
    error.code = CHECKOUT_WEIGHT_MEASUREMENT_INCOMPLETE;
    error.weightLimit = incompleteResult(CHECKOUT_WEIGHT_MEASUREMENT_INCOMPLETE);
    throw error;
  }
  return weightLimit;
}

export function checkoutWeightLimitPublic(weightLimit) {
  if (!weightLimit) return null;
  return {
    allowed: weightLimit.allowed === true && !checkoutWeightLimitExceeded(weightLimit),
    maxChargeableWeightGrams: MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS,
    chargeableWeightGrams: weightLimit.chargeableWeightGrams ?? null,
    actualWeightGrams: weightLimit.actualWeightGrams ?? null,
    volumetricWeightGrams: weightLimit.volumetricWeightGrams ?? null,
    reason: weightLimit.reason || "",
    message: weightLimit.message || "",
    parcelCount: 1,
  };
}
