import test from "node:test";
import assert from "node:assert/strict";
import { presentCheckoutAmounts } from "../../frontend/src/lib/checkoutTotals.js";
import { calculateParcelWeight } from "../services/shipping-weight.js";
import { cartPaymentBand, checkoutShippingDecision } from "../services/payment-policy.js";
import { composeCheckoutTotal } from "../services/checkout-totals.js";

test("an unconfirmed courier charge is not free shipping", () => {
  const amounts = presentCheckoutAmounts({
    shippingQuoteRequired: true,
    shippingVerified: false,
    shippingFee: 0,
    taxAmount: 18,
    totalAmount: 118,
    subtotal: 100,
    shippingVerificationMessage: "Shipping charges are being verified. Please try again.",
  });
  assert.equal(amounts.shippingConfirmed, false);
  assert.equal(amounts.ready, false);
  assert.equal(amounts.shippingAmount, null);
  assert.equal(amounts.shippingVerificationPending, true);
  assert.match(amounts.shippingVerificationMessage, /Shipping charges are being verified/);
});

test("disabled Delhivery checkout keeps the legacy delivery charge", () => {
  const below = checkoutShippingDecision({ deliveryMethod: "Standard", subtotal: 800, merchandiseAfterDiscount: 800, delhiveryCheckoutEnabled: false });
  const above = checkoutShippingDecision({ deliveryMethod: "Standard", subtotal: 1500, merchandiseAfterDiscount: 1500, delhiveryCheckoutEnabled: false });
  const enabled = checkoutShippingDecision({ deliveryMethod: "Standard", subtotal: 800, merchandiseAfterDiscount: 800, delhiveryCheckoutEnabled: true });
  assert.equal(below.fee, 99);
  assert.equal(below.shippingQuoteRequired, false);
  assert.equal(above.fee, 0);
  assert.equal(enabled.shippingQuoteRequired, true);
  assert.equal(enabled.fee, 0);
});

test("GST stays on the merchandise total", () => {
  const priced = composeCheckoutTotal({ subtotal: 1000, productDiscountAmount: 0, shippingFee: 0, shippingDiscountAmount: 0, taxAmount: 180 });
  assert.equal(priced.totalAmount, 1180);
});

test("payment bands and parcel measurements stay explicit", () => {
  assert.equal(cartPaymentBand(50000), "online-only");
  assert.equal(cartPaymentBand(150000), "full-cod");
  assert.equal(cartPaymentBand(500000), "partial-cod");
  const weight = calculateParcelWeight({ items: [{ quantity: 2, weight: 100, weightUnit: "g", variantWeight: 80, variantWeightUnit: "g" }], packagingWeight: 20, packedDimensions: { length: 10, width: 10, height: 10, unit: "cm" }, divisor: 5000 });
  assert.equal(weight.actualWeightGrams, 180);
  assert.equal(weight.authorizesShipment, false);
  const missing = calculateParcelWeight({ items: [{ quantity: 1 }], packagingWeight: 0, packedDimensions: { length: 1, width: 1, height: 1, unit: "cm" }, divisor: 5000 });
  assert.equal(missing.ok, false);
});
