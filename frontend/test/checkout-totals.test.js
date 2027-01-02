import test from "node:test";
import assert from "node:assert/strict";
import {
  acceptLatestQuote,
  presentCheckoutAmounts,
  shippingVerificationPending,
  SHIPPING_CALCULATION_ERROR,
  SHIPPING_VERIFICATION_MESSAGE,
} from "../src/lib/checkoutTotals.js";

test("missing or failed quotes never display zero shipping", () => {
  const waiting = presentCheckoutAmounts(null, { loading: true });
  assert.equal(waiting.shippingAmount, null);
  assert.equal(waiting.shippingLabel, "Calculating...");
  const failed = presentCheckoutAmounts(null, { error: "Unable to calculate delivery" });
  assert.equal(failed.ready, false);
  assert.equal(failed.shippingAmount, null);
  assert.equal(failed.totalAmount, null);
  assert.equal(failed.unavailable, true);
});

test("a confirmed quote can show zero shipping and a stale response is ignored", () => {
  const ready = presentCheckoutAmounts({ subtotal: 800, discountAmount: 80, shippingFee: 0, taxAmount: 144, totalAmount: 864 });
  assert.equal(ready.shippingConfirmed, true);
  assert.equal(ready.shippingAmount, 0);
  assert.equal(ready.freeStandardShipping, true);
  assert.equal(ready.courierCharge, undefined);
  assert.equal(ready.gcContribution, undefined);
  assert.equal(ready.taxAmount, 144);
  assert.equal(ready.totalAmount, 864);
  assert.equal(acceptLatestQuote(1, 2, { totalAmount: 1 }), null);
  assert.equal(acceptLatestQuote(2, 2, { totalAmount: 864 }).totalAmount, 864);
});

test("unverified Delhivery shipping shows verification message instead of ₹0", () => {
  const pending = presentCheckoutAmounts({
    subtotal: 500,
    discountAmount: 0,
    shippingFee: 0,
    taxAmount: 0,
    totalAmount: 500,
    shippingQuoteRequired: true,
    shippingVerified: false,
    shippingStatus: "pending_verification",
    shippingVerificationMessage: SHIPPING_VERIFICATION_MESSAGE,
  });
  assert.equal(shippingVerificationPending({
    shippingQuoteRequired: true,
    shippingVerified: false,
  }), true);
  assert.equal(pending.ready, false);
  assert.equal(pending.shippingConfirmed, false);
  assert.equal(pending.shippingAmount, null);
  assert.equal(pending.totalAmount, null);
  assert.equal(pending.shippingVerificationMessage, SHIPPING_VERIFICATION_MESSAGE);
  assert.equal(pending.shippingLabel, SHIPPING_VERIFICATION_MESSAGE);
});

test("restricted live quote failure shows the shipping calculation error instead of ₹0", () => {
  const pending = presentCheckoutAmounts({
    subtotal: 7,
    discountAmount: 0,
    shippingFee: 0,
    taxAmount: 0,
    totalAmount: 7,
    shippingQuoteRequired: true,
    shippingVerified: false,
    shippingStatus: "pending_verification",
    commercialShippingRequired: true,
    shippingVerificationMessage: SHIPPING_CALCULATION_ERROR,
  });
  assert.equal(pending.ready, false);
  assert.equal(pending.shippingAmount, null);
  assert.equal(pending.totalAmount, null);
  assert.equal(pending.shippingVerificationMessage, SHIPPING_CALCULATION_ERROR);
  assert.equal(pending.shippingLabel, "Unable to calculate shipping charges. Please try again.");
});
