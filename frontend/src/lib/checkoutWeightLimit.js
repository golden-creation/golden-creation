export const MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS = 20000;
export const CHECKOUT_WEIGHT_LIMIT_MESSAGE =
  "This cart exceeds the 20 kg checkout shipping limit. Please reduce product quantities.";
export const CHECKOUT_WEIGHT_MEASUREMENT_MESSAGE =
  "Checkout shipping weight cannot be confirmed because product or packaging measurements are incomplete. Missing measurements are not treated as zero.";

export function checkoutWeightLimitExceeded(weightLimit) {
  if (!weightLimit) return false;
  if (weightLimit.reason === "checkout_weight_limit_exceeded") return true;
  const grams = Number(weightLimit.chargeableWeightGrams);
  if (Number.isFinite(grams) && grams > MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS) return true;
  const actual = Number(weightLimit.actualWeightGrams);
  return !Number.isFinite(grams) && Number.isFinite(actual) && actual > MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS;
}

export function checkoutWeightBlocked(weightLimit) {
  if (!weightLimit) return true;
  if (checkoutWeightLimitExceeded(weightLimit)) return true;
  const grams = Number(weightLimit.chargeableWeightGrams);
  // A stored chargeable weight of 0 is invalid. Missing weight stays null and is not treated as zero.
  if (weightLimit.chargeableWeightGrams != null && (!Number.isFinite(grams) || grams <= 0)) return true;
  return false;
}

export function checkoutWeightMessage(weightLimit, fallback = "") {
  if (!checkoutWeightBlocked(weightLimit)) return "";
  if (weightLimit?.message && checkoutWeightLimitExceeded(weightLimit)) return weightLimit.message;
  if (weightLimit?.reason === "checkout_weight_limit_exceeded") return CHECKOUT_WEIGHT_LIMIT_MESSAGE;
  return fallback || CHECKOUT_WEIGHT_LIMIT_MESSAGE;
}

export function formatCheckoutChargeableWeight(weightLimit) {
  const grams = Number(weightLimit?.chargeableWeightGrams);
  if (!Number.isFinite(grams) || grams <= 0) return "";
  const kilograms = grams / 1000;
  const text = Number.isInteger(kilograms) ? String(kilograms) : kilograms.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
  return `${text} kg`;
}
