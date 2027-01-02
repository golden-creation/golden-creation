import test from "node:test";
import assert from "node:assert/strict";
import {
  applyShippingContribution,
  calculateApprovedCustomerShipping,
  checkoutShippingIntegrationEnabled,
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  executeGuardedCheckoutShippingCalculation,
  ISOLATED_FAKE_CHECKOUT,
} from "../services/delhivery-shipping-policy.js";
import { buildPaymentPlan } from "../services/payment-policy.js";
import { composeCheckoutTotal, razorpayAmountPaise } from "../services/checkout-totals.js";
import { auditCatalogMeasurement } from "../services/catalog-measurement-audit.js";
import { buildCheckoutParcelFromCatalog, PENDING_MEASUREMENT } from "../services/checkout-parcel.js";

const FAKE = { isolatedFakeCheckout: ISOLATED_FAKE_CHECKOUT };
const SETTINGS = {
  full_cod_enabled: 1,
  partial_cod_enabled: 1,
  porter_enabled: 1,
  eligible_pins: "122011",
};

test("confirmed gates stay closed and missing quotes fail closed", () => {
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, true);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, true);
  assert.equal(checkoutShippingIntegrationEnabled({ DELHIVERY_CHECKOUT_ENABLED: "false" }), false);
  assert.equal(checkoutShippingIntegrationEnabled({
    DELHIVERY_CHECKOUT_ENABLED: "false",
    DELHIVERY_CHECKOUT_ACTIVATE: "false",
    DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED: "true",
  }), false);
  const missing = executeGuardedCheckoutShippingCalculation({ merchandise: "1500.00" }, FAKE);
  assert.equal(missing.code, "SHIPPING_QUOTE_REQUIRED");
  assert.equal(missing.paymentAllowed, false);
  const unreliable = executeGuardedCheckoutShippingCalculation({
    merchandise: "1500.00",
    courierCharge: "1076.71",
    unreliableQuote: true,
  }, FAKE);
  assert.equal(unreliable.paymentAllowed, false);
  assert.equal(unreliable.customerShipping, null);
});

test("threshold boundaries 999.99 / 1000 / 1000.01", () => {
  const below = applyShippingContribution({ merchandise: "999.99", courierCharge: "1076.71" });
  const at = applyShippingContribution({ merchandise: "1000.00", courierCharge: "1076.71" });
  const above = applyShippingContribution({ merchandise: "1000.01", courierCharge: "1076.71" });
  assert.equal(below.customerShipping, "1076.71");
  assert.equal(below.gcContribution, "0.00");
  assert.equal(at.customerShipping, "1076.71");
  assert.equal(at.gcContribution, "0.00");
  assert.equal(above.customerShipping, "977.71");
  assert.equal(above.gcContribution, "99.00");
});

test("Porter remains buyer-paid and a shipping coupon cannot bypass the cap", () => {
  const porter = calculateApprovedCustomerShipping({ deliveryMethod: "Porter", courierCharge: "200.00" });
  assert.equal(porter.customerShipping, "0.00");
  const coupon = applyShippingContribution({
    merchandise: "1500.00",
    courierCharge: "200.00",
    couponShippingOff: true,
  });
  assert.equal(coupon.customerShipping, "101.00");
  assert.equal(coupon.gcContribution, "99.00");
});

test("Full Online, Full COD, Partial COD and Razorpay include confirmed customer shipping", () => {
  const shipping = Number(applyShippingContribution({
    merchandise: "1500.00",
    courierCharge: "1076.71",
  }).customerShipping);
  const priced = composeCheckoutTotal({
    subtotal: 1500,
    productDiscountAmount: 100,
    shippingFee: shipping,
    taxAmount: 0,
  });
  assert.equal(shipping, 977.71);
  assert.equal(priced.discountedSubtotal, 1400);
  assert.equal(priced.shippingFee, 977.71);
  assert.equal(priced.totalAmount, 2377.71);

  const online = buildPaymentPlan({
    lines: [{ productId: 1, name: "Item", quantity: 1, lineTotal: 1500 }],
    shippingFee: shipping,
    taxAmount: 0,
    settings: SETTINGS,
    pin: "122011",
    razorpayConfigured: true,
  });
  assert.equal(online.fullOnline.amountOnline, 2477.71);
  assert.equal(razorpayAmountPaise(online.fullOnline.amountOnline), 247771);

  const cod = buildPaymentPlan({
    lines: [{ productId: 1, name: "Item", quantity: 1, lineTotal: 1500 }],
    shippingFee: shipping,
    taxAmount: 0,
    settings: SETTINGS,
    pin: "122011",
    razorpayConfigured: true,
  });
  assert.equal(cod.fullCod.enabled, true);
  assert.equal(cod.fullCod.amountCod, 2477.71);
  assert.equal(cod.fullCod.amountOnline, 0);

  const partial = buildPaymentPlan({
    lines: [{ productId: 1, name: "Item", quantity: 1, lineTotal: 3500 }],
    shippingFee: 977.71,
    taxAmount: 0,
    settings: SETTINGS,
    pin: "122011",
    razorpayConfigured: true,
  });
  assert.equal(partial.partialCod.enabled, true);
  assert.equal(partial.partialCod.amountOnline, 1677.71);
  assert.equal(partial.partialCod.amountCod, 2800);
  assert.equal(
    Number((partial.partialCod.amountOnline + partial.partialCod.amountCod).toFixed(2)),
    4477.71
  );
});

test("product 4815-style measurements are audited and blocked without catalog writes", () => {
  const audited = auditCatalogMeasurement({
    productId: 4815,
    sku: "21143",
    weight: 10,
    weightUnit: "g",
    dimensions: null,
  });
  assert.equal(audited.checkoutReady, false);
  assert.equal(audited.catalogUnchanged, true);
  assert.ok(audited.issues.includes("dimensions_missing"));
  assert.ok(audited.issues.includes("light_unit_weight_review_not_assumed_incorrect") || audited.issues.includes("suspicious_light_weight_without_dimensions"));
  assert.equal(audited.priority, "high");

  const parcel = buildCheckoutParcelFromCatalog({
    items: [{ productId: 4815, quantity: 4, weight: 10, weightUnit: "g", dimensions: null }],
    packagingId: "BOX-S",
    packagingCatalog: [],
    env: {
      DELHIVERY_ENV: "production",
      DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
    },
  });
  assert.equal(parcel.ok, false);
  assert.equal(parcel.status, PENDING_MEASUREMENT);
});
