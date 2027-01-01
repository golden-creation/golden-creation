import assert from "node:assert/strict";
import test from "node:test";
import {
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_RESTRICTION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_PRODUCT_ID,
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_RESTRICTION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_SKU,
  checkoutShippingLiveForCart,
  evaluateCheckoutShippingPilotCustomer,
  evaluateCheckoutShippingPilotScope,
  readApprovedCheckoutShippingPilotCustomerId,
} from "../services/delhivery-checkout-shipping-pilot-scope.js";
import {
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  checkoutShippingIntegrationEnabled,
  checkoutShippingPilotRuntimeEnabled,
  describeCheckoutShippingReadiness,
} from "../services/delhivery-shipping-policy.js";

test("checkout shipping pilot stays restricted to product 4260 / SKU 17804 while gates stay OFF", () => {
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_PILOT_RESTRICTION_ENABLED, true);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_PILOT_PRODUCT_ID, 4260);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_PILOT_SKU, "17804");
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  assert.equal(checkoutShippingIntegrationEnabled({ DELHIVERY_CHECKOUT_ENABLED: "true" }), false);
  assert.equal(checkoutShippingLiveForCart({
    items: [{ productId: 4260, sku: "17804" }],
    integrationEnabled: false,
  }), false);
  const readiness = describeCheckoutShippingReadiness({ DELHIVERY_CHECKOUT_ENABLED: "false" });
  assert.equal(readiness.checkoutShippingPilotProductId, 4260);
  assert.equal(readiness.checkoutShippingPilotSku, "17804");
  assert.equal(readiness.checkoutShippingPilotCustomerRestrictionEnabled, true);
  assert.equal(readiness.checkoutShippingLiveEnabled, false);
  assert.equal(checkoutShippingPilotRuntimeEnabled({ DELHIVERY_CHECKOUT_ENABLED: "false" }), false);
  assert.equal(readiness.checkoutShippingPilotRuntimeEnabled, false);
});

test("pilot customer access stays server-side and fails closed without an approved test customer", () => {
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_RESTRICTION_ENABLED, true);
  assert.equal(readApprovedCheckoutShippingPilotCustomerId({}), 0);
  assert.equal(evaluateCheckoutShippingPilotCustomer({ customerId: 41, env: {} }).reason, "approved_customer_unconfigured");
  assert.equal(evaluateCheckoutShippingPilotCustomer({
    customerId: 99,
    env: { DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID: "41" },
  }).reason, "customer_not_authorized");
  assert.equal(evaluateCheckoutShippingPilotCustomer({
    customerId: 41,
    env: { DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID: "41" },
  }).ok, true);
});

test("pilot scope accepts only product 4260 and refuses mixed carts, other products and bundles", () => {
  assert.equal(evaluateCheckoutShippingPilotScope([{ productId: 4260, sku: "17804", quantity: 1 }]).ok, true);
  assert.equal(evaluateCheckoutShippingPilotScope([{ productId: 4260, quantity: 2 }]).ok, true);
  assert.equal(evaluateCheckoutShippingPilotScope([{ productId: 5173, sku: "30203" }]).ok, false);
  assert.equal(evaluateCheckoutShippingPilotScope([
    { productId: 4260, sku: "17804" },
    { productId: 5173, sku: "30203" },
  ]).reason, "product_not_authorized");
  assert.equal(evaluateCheckoutShippingPilotScope([{ productId: 4260, sku: "30203" }]).reason, "sku_not_authorized");
  assert.equal(evaluateCheckoutShippingPilotScope([{ productId: 4260, itemType: "bundle", bundleItems: [{}] }]).reason, "bundle_not_authorized");
  assert.equal(evaluateCheckoutShippingPilotScope([]).reason, "empty_cart");
});

test("prepared global rollout removes the single-customer and SKU restriction", () => {
  assert.equal(checkoutShippingLiveForCart({
    items: [{ productId: 5173, sku: "30203", pilotProductId: 4260 }],
    integrationEnabled: true,
  }), true);
  assert.equal(checkoutShippingLiveForCart({
    items: [{ productId: 4260, sku: "17804" }],
    integrationEnabled: true,
    customerId: 166,
    env: { DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID: "161" },
  }), true);
  assert.equal(checkoutShippingLiveForCart({
    items: [],
    integrationEnabled: true,
  }), false);
  assert.equal(checkoutShippingLiveForCart({
    items: [{ productId: 4260, sku: "17804" }],
    checkoutShippingLive: true,
    integrationEnabled: false,
  }), true);
});

test("restricted pilot runtime still refuses other customers and SKUs", () => {
  assert.equal(checkoutShippingLiveForCart({
    items: [{ productId: 5173, sku: "30203" }],
    restrictedPilotEnabled: true,
    customerId: 161,
    env: { DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID: "161" },
  }), false);
  assert.equal(checkoutShippingLiveForCart({
    items: [{ productId: 4260, sku: "17804" }],
    restrictedPilotEnabled: true,
    customerId: 166,
    env: { DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID: "161" },
  }), false);
});
