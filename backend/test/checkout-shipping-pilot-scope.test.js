import assert from "node:assert/strict";
import test from "node:test";
import {
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_PRODUCT_ID,
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_RESTRICTION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_SKU,
  checkoutShippingLiveForCart,
  evaluateCheckoutShippingPilotScope,
} from "../services/delhivery-checkout-shipping-pilot-scope.js";
import {
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  checkoutShippingIntegrationEnabled,
} from "../services/delhivery-shipping-policy.js";

test("checkout shipping pilot stays restricted to product 5173 / SKU 30203 while gates stay OFF", () => {
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_PILOT_RESTRICTION_ENABLED, true);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_PILOT_PRODUCT_ID, 5173);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_PILOT_SKU, "30203");
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  assert.equal(checkoutShippingIntegrationEnabled({ DELHIVERY_CHECKOUT_ENABLED: "true" }), false);
  assert.equal(checkoutShippingLiveForCart({
    items: [{ productId: 5173, sku: "30203" }],
    integrationEnabled: false,
  }), false);
});

test("pilot scope accepts only product 5173 and refuses mixed carts, other products and bundles", () => {
  assert.equal(evaluateCheckoutShippingPilotScope([{ productId: 5173, sku: "30203", quantity: 1 }]).ok, true);
  assert.equal(evaluateCheckoutShippingPilotScope([{ productId: 5173, quantity: 2 }]).ok, true);
  assert.equal(evaluateCheckoutShippingPilotScope([{ productId: 4815, sku: "21143" }]).ok, false);
  assert.equal(evaluateCheckoutShippingPilotScope([
    { productId: 5173, sku: "30203" },
    { productId: 4815, sku: "21143" },
  ]).reason, "product_not_authorized");
  assert.equal(evaluateCheckoutShippingPilotScope([{ productId: 5173, sku: "21143" }]).reason, "sku_not_authorized");
  assert.equal(evaluateCheckoutShippingPilotScope([{ productId: 5173, itemType: "bundle", bundleItems: [{}] }]).reason, "bundle_not_authorized");
  assert.equal(evaluateCheckoutShippingPilotScope([]).reason, "empty_cart");
});

test("forged client pilot fields cannot widen live scope after source gates open", () => {
  assert.equal(checkoutShippingLiveForCart({
    items: [{ productId: 4815, sku: "21143", pilotProductId: 5173 }],
    integrationEnabled: true,
  }), false);
  assert.equal(checkoutShippingLiveForCart({
    items: [{ productId: 5173, sku: "30203" }],
    integrationEnabled: true,
  }), true);
  assert.equal(checkoutShippingLiveForCart({
    items: [{ productId: 5173, sku: "30203" }],
    checkoutShippingLive: true,
    integrationEnabled: false,
  }), true);
});
