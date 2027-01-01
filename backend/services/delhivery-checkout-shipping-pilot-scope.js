/**
 * Server-authorized scope for the first live checkout shipping pilot.
 * Live commercial quotes may run only for product 5173 / SKU 30203.
 * Client payloads cannot widen this scope. Source checkout gates stay OFF
 * until a separate owner approval.
 */

export const DELHIVERY_CHECKOUT_SHIPPING_PILOT_RESTRICTION_ENABLED = true;
export const DELHIVERY_CHECKOUT_SHIPPING_PILOT_PRODUCT_ID = 5173;
export const DELHIVERY_CHECKOUT_SHIPPING_PILOT_SKU = "30203";

const clean = (value) => String(value ?? "").trim();

function lineProductId(item = {}) {
  return Number(item.productId || item.product_id || item.id) || 0;
}

function lineSku(item = {}) {
  return clean(item.sku || item.productSku || item.product_sku || item.variantSku || item.variant_sku);
}

function isBundleLine(item = {}) {
  return Boolean(item.isBundle)
    || clean(item.itemType || item.item_type).toLowerCase() === "bundle"
    || (Array.isArray(item.bundleItems) && item.bundleItems.length > 0);
}

export function describeCheckoutShippingPilotScope() {
  return {
    restrictionEnabled: DELHIVERY_CHECKOUT_SHIPPING_PILOT_RESTRICTION_ENABLED === true,
    productId: DELHIVERY_CHECKOUT_SHIPPING_PILOT_PRODUCT_ID,
    sku: DELHIVERY_CHECKOUT_SHIPPING_PILOT_SKU,
    mixedCartAllowed: false,
    bundleAllowed: false,
  };
}

export function evaluateCheckoutShippingPilotScope(items = []) {
  if (DELHIVERY_CHECKOUT_SHIPPING_PILOT_RESTRICTION_ENABLED !== true) {
    return { ok: true, restricted: false, ...describeCheckoutShippingPilotScope() };
  }
  if (!Array.isArray(items) || items.length === 0) {
    return {
      ok: false,
      restricted: true,
      code: "CHECKOUT_SHIPPING_PILOT_SCOPE_REQUIRED",
      reason: "empty_cart",
      ...describeCheckoutShippingPilotScope(),
    };
  }
  for (const item of items) {
    if (isBundleLine(item)) {
      return {
        ok: false,
        restricted: true,
        code: "CHECKOUT_SHIPPING_PILOT_PRODUCT_NOT_AUTHORIZED",
        reason: "bundle_not_authorized",
        ...describeCheckoutShippingPilotScope(),
      };
    }
    if (lineProductId(item) !== DELHIVERY_CHECKOUT_SHIPPING_PILOT_PRODUCT_ID) {
      return {
        ok: false,
        restricted: true,
        code: "CHECKOUT_SHIPPING_PILOT_PRODUCT_NOT_AUTHORIZED",
        reason: "product_not_authorized",
        ...describeCheckoutShippingPilotScope(),
      };
    }
    const sku = lineSku(item);
    if (sku && sku !== DELHIVERY_CHECKOUT_SHIPPING_PILOT_SKU) {
      return {
        ok: false,
        restricted: true,
        code: "CHECKOUT_SHIPPING_PILOT_PRODUCT_NOT_AUTHORIZED",
        reason: "sku_not_authorized",
        ...describeCheckoutShippingPilotScope(),
      };
    }
  }
  return { ok: true, restricted: true, ...describeCheckoutShippingPilotScope() };
}

/**
 * Live commercial checkout shipping for a cart.
 * Focused tests may still opt in with checkoutShippingLive while source gates stay OFF.
 * Once source gates are ON, only the authorized product cart may use live quotes.
 */
export function checkoutShippingLiveForCart({
  env = process.env,
  items = [],
  checkoutShippingLive = false,
  integrationEnabled = false,
} = {}) {
  const liveRequested = checkoutShippingLive === true || integrationEnabled === true;
  if (!liveRequested) return false;
  if (checkoutShippingLive === true && integrationEnabled !== true) return true;
  return evaluateCheckoutShippingPilotScope(items).ok === true;
}
