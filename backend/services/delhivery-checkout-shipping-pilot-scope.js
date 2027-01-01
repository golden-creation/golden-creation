/**
 * Server-authorized scope for the first live checkout shipping pilot.
 * Live commercial quotes may run only for product 4260 / SKU 17804.
 * Client payloads cannot widen this scope. Source checkout gates stay OFF
 * until a separate owner approval.
 */

export const DELHIVERY_CHECKOUT_SHIPPING_PILOT_RESTRICTION_ENABLED = true;
export const DELHIVERY_CHECKOUT_SHIPPING_PILOT_PRODUCT_ID = 4260;
export const DELHIVERY_CHECKOUT_SHIPPING_PILOT_SKU = "17804";
export const DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_RESTRICTION_ENABLED = true;
export const DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID_ENV =
  "DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID";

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
    customerRestrictionEnabled: DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_RESTRICTION_ENABLED === true,
  };
}

export function readApprovedCheckoutShippingPilotCustomerId(env = process.env) {
  const raw = clean(env?.[DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID_ENV]);
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}

export function evaluateCheckoutShippingPilotCustomer({
  customerId = 0,
  env = process.env,
  approvedCustomerId,
} = {}) {
  if (DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_RESTRICTION_ENABLED !== true) {
    return {
      ok: false,
      restricted: true,
      code: "CHECKOUT_SHIPPING_PILOT_CUSTOMER_REQUIRED",
      reason: "customer_restriction_required",
    };
  }
  const approved = Number(approvedCustomerId) > 0
    ? Number(approvedCustomerId)
    : readApprovedCheckoutShippingPilotCustomerId(env);
  const actual = Number(customerId) || 0;
  if (!approved) {
    return {
      ok: false,
      restricted: true,
      code: "CHECKOUT_SHIPPING_PILOT_CUSTOMER_REQUIRED",
      reason: "approved_customer_unconfigured",
    };
  }
  if (actual !== approved) {
    return {
      ok: false,
      restricted: true,
      code: "CHECKOUT_SHIPPING_PILOT_CUSTOMER_NOT_AUTHORIZED",
      reason: "customer_not_authorized",
    };
  }
  return {
    ok: true,
    restricted: true,
    customerId: actual,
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
 * Restricted pilot runtime keeps the customer 161 / SKU 17804 scope.
 * The prepared global rollout path removes that single-customer/SKU restriction
 * only after source activation, execution, and DELHIVERY_CHECKOUT_ENABLED are on.
 */
export function checkoutShippingLiveForCart({
  env = process.env,
  items = [],
  checkoutShippingLive = false,
  integrationEnabled = false,
  restrictedPilotEnabled = false,
  customerId = 0,
  approvedCustomerId,
} = {}) {
  if (checkoutShippingLive === true && integrationEnabled !== true && restrictedPilotEnabled !== true) {
    return true;
  }
  if (integrationEnabled === true) {
    return Array.isArray(items) && items.length > 0;
  }
  if (restrictedPilotEnabled !== true) return false;
  if (evaluateCheckoutShippingPilotScope(items).ok !== true) return false;
  return evaluateCheckoutShippingPilotCustomer({
    customerId,
    env,
    approvedCustomerId,
  }).ok === true;
}
