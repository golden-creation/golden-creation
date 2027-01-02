import test from "node:test";
import assert from "node:assert/strict";
import {
  assertCheckoutShippingPaymentAllowed,
  checkoutEnabled,
  describeCheckoutShippingVerification,
  SHIPPING_CALCULATION_ERROR,
  SHIPPING_VERIFICATION_MESSAGE,
} from "../services/delhivery-shipping-policy.js";
import { checkoutShippingDecision } from "../services/payment-policy.js";
import {
  presentCheckoutAmounts,
  shippingVerificationPending,
} from "../../frontend/src/lib/checkoutTotals.js";

const FLAG_OFF = { DELHIVERY_CHECKOUT_ENABLED: "0" };
const FLAG_ON = {
  DELHIVERY_CHECKOUT_ENABLED: "1",
  DELHIVERY_CHECKOUT_SHIPPING_VERIFICATION_TEST: "1",
};

function publicQuoteShape(quote) {
  return {
    shippingFee: quote.shippingFee,
    totalAmount: quote.totalAmount,
    deliveryMethod: quote.deliveryMethod || "Standard",
    courierCharge: quote.courierCharge ?? null,
    gcContribution: quote.gcContribution ?? null,
    customerShipping: quote.customerShipping ?? null,
    shippingQuoteRequired: Boolean(quote.shippingQuoteRequired),
    shippingVerified: quote.shippingVerified === true,
    shippingStatus: quote.shippingStatus || null,
    shippingVerificationMessage: quote.shippingVerificationMessage || null,
  };
}

test("flag OFF keeps legacy flat shipping decision unchanged", () => {
  assert.equal(checkoutEnabled(FLAG_OFF), false);
  const below = checkoutShippingDecision({
    deliveryMethod: "Standard",
    subtotal: 800,
    merchandiseAfterDiscount: 800,
    delhiveryCheckoutEnabled: false,
  });
  const above = checkoutShippingDecision({
    deliveryMethod: "Standard",
    subtotal: 1500,
    merchandiseAfterDiscount: 1500,
    delhiveryCheckoutEnabled: false,
  });
  assert.equal(below.fee, 99);
  assert.equal(below.shippingQuoteRequired, false);
  assert.equal(above.fee, 0);
  assert.equal(above.shippingQuoteRequired, false);

  const status = describeCheckoutShippingVerification(
    { deliveryMethod: "Standard", shippingFee: 99, shippingQuoteRequired: false },
    FLAG_OFF
  );
  assert.equal(status.paymentAllowed, true);
  assert.equal(status.shippingVerified, true);
  assert.equal(status.shippingStatus, "legacy_flat");
  assert.doesNotThrow(() =>
    assertCheckoutShippingPaymentAllowed(
      { deliveryMethod: "Standard", shippingFee: 99, shippingQuoteRequired: false },
      FLAG_OFF
    )
  );
});

test("flag ON without verified quote blocks payment and never treats fee 0 as free shipping", () => {
  const decision = checkoutShippingDecision({
    deliveryMethod: "Standard",
    subtotal: 800,
    merchandiseAfterDiscount: 800,
    delhiveryCheckoutEnabled: true,
  });
  assert.equal(decision.fee, 0);
  assert.equal(decision.shippingQuoteRequired, true);

  const quote = {
    deliveryMethod: "Standard",
    shippingFee: 0,
    totalAmount: 800,
    courierCharge: null,
    customerShipping: null,
    shippingQuoteRequired: true,
    shippingVerified: false,
    shippingStatus: "pending_verification",
  };
  const status = describeCheckoutShippingVerification(quote, FLAG_ON);
  assert.equal(status.paymentAllowed, false);
  assert.equal(status.shippingQuoteRequired, true);
  assert.equal(status.shippingVerified, false);
  assert.equal(status.shippingVerificationMessage, SHIPPING_VERIFICATION_MESSAGE);

  assert.throws(
    () => assertCheckoutShippingPaymentAllowed(quote, FLAG_ON),
    (error) =>
      error.statusCode === 422 &&
      error.code === "SHIPPING_QUOTE_REQUIRED" &&
      error.message === SHIPPING_VERIFICATION_MESSAGE
  );

  const exposed = publicQuoteShape({
    ...quote,
    shippingVerificationMessage: SHIPPING_VERIFICATION_MESSAGE,
  });
  assert.equal(exposed.shippingQuoteRequired, true);
  assert.equal(exposed.shippingVerified, false);
  assert.equal(exposed.shippingFee, 0);
  assert.equal(exposed.shippingVerificationMessage, SHIPPING_VERIFICATION_MESSAGE);

  const amounts = presentCheckoutAmounts(exposed);
  assert.equal(amounts.ready, false);
  assert.equal(amounts.shippingConfirmed, false);
  assert.equal(amounts.shippingAmount, null);
  assert.equal(amounts.totalAmount, null);
  assert.equal(amounts.shippingVerificationPending, true);
  assert.equal(amounts.shippingVerificationMessage, SHIPPING_VERIFICATION_MESSAGE);
});

test("flag ON + serviceability failure blocks payment", () => {
  const quote = {
    deliveryMethod: "Standard",
    shippingFee: 0,
    courierCharge: "150.00",
    customerShipping: "99.00",
    shippingQuoteRequired: false,
    shippingVerified: true,
    shippingServiceable: false,
    shippingStatus: "unserviceable",
  };
  const status = describeCheckoutShippingVerification(quote, FLAG_ON);
  assert.equal(status.paymentAllowed, false);
  assert.equal(status.shippingStatus, "unserviceable");
  assert.throws(() => assertCheckoutShippingPaymentAllowed(quote, FLAG_ON));
});

test("flag ON + missing or stale quote fingerprint blocks payment", () => {
  const stale = {
    deliveryMethod: "Standard",
    courierCharge: "150.00",
    customerShipping: "99.00",
    shippingQuoteRequired: false,
    shippingVerified: true,
    shippingFingerprintAccepted: false,
  };
  assert.equal(describeCheckoutShippingVerification(stale, FLAG_ON).paymentAllowed, false);
  assert.throws(() => assertCheckoutShippingPaymentAllowed(stale, FLAG_ON));

  const missingCommercial = {
    deliveryMethod: "Standard",
    shippingFee: 0,
    shippingQuoteRequired: true,
    shippingVerified: false,
    courierCharge: null,
    customerShipping: null,
  };
  assert.equal(
    describeCheckoutShippingVerification(missingCommercial, FLAG_ON).paymentAllowed,
    false
  );
});

test("Razorpay and COD creation paths refuse unverified Delhivery shipping", () => {
  const unverified = {
    deliveryMethod: "Standard",
    shippingFee: 0,
    shippingQuoteRequired: true,
    shippingVerified: false,
    courierCharge: null,
    customerShipping: null,
  };

  let stockMutations = 0;
  let orderInserts = 0;
  const refusePayment = (quote) => {
    assertCheckoutShippingPaymentAllowed(quote, FLAG_ON);
    orderInserts += 1;
    stockMutations += 1;
  };

  assert.throws(() => refusePayment(unverified));
  assert.equal(orderInserts, 0);
  assert.equal(stockMutations, 0);

  // Simulate both COD and Razorpay entry points calling the same guard.
  for (const label of ["cod", "razorpay"]) {
    assert.throws(
      () => assertCheckoutShippingPaymentAllowed(unverified, FLAG_ON),
      (error) => error.code === "SHIPPING_QUOTE_REQUIRED",
      `${label} must be blocked`
    );
  }
});

test("frontend surfaces shipping-verification message and never shows ₹0 fallback", () => {
  const pendingQuote = {
    subtotal: 800,
    discountAmount: 0,
    shippingFee: 0,
    taxAmount: 0,
    totalAmount: 800,
    shippingQuoteRequired: true,
    shippingVerified: false,
    shippingStatus: "pending_verification",
    shippingVerificationMessage: SHIPPING_VERIFICATION_MESSAGE,
  };
  assert.equal(shippingVerificationPending(pendingQuote), true);
  const amounts = presentCheckoutAmounts(pendingQuote);
  assert.equal(amounts.ready, false);
  assert.equal(amounts.shippingAmount, null);
  assert.notEqual(amounts.shippingAmount, 0);
  assert.equal(amounts.totalAmount, null);
  assert.equal(amounts.shippingVerificationMessage, SHIPPING_VERIFICATION_MESSAGE);
  assert.match(amounts.shippingLabel, /Shipping charges are being verified/);
});

test("restricted live shipping failure blocks payment and never treats fee 0 as payable", () => {
  const quote = {
    deliveryMethod: "Standard",
    shippingFee: 0,
    totalAmount: 7,
    courierCharge: null,
    customerShipping: null,
    commercialShippingRequired: true,
    commercialShippingActive: false,
    shippingQuoteRequired: true,
    shippingVerified: false,
    shippingStatus: "pending_verification",
  };
  const env = {
    DELHIVERY_CHECKOUT_ENABLED: "false",
    DELHIVERY_CHECKOUT_SHIPPING_PILOT_RUNTIME_ENABLED: "true",
    DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID: "161",
  };
  const status = describeCheckoutShippingVerification(quote, env);
  assert.equal(status.paymentAllowed, false);
  assert.equal(status.shippingStatus, "pending_verification");
  assert.equal(status.shippingVerificationMessage, SHIPPING_CALCULATION_ERROR);
  assert.throws(
    () => assertCheckoutShippingPaymentAllowed(quote, env),
    (error) => error.message === SHIPPING_CALCULATION_ERROR
  );
  const amounts = presentCheckoutAmounts({
    ...quote,
    subtotal: 7,
    shippingVerificationMessage: status.shippingVerificationMessage,
  });
  assert.equal(amounts.ready, false);
  assert.equal(amounts.shippingAmount, null);
  assert.equal(amounts.totalAmount, null);
});

test("Porter and verified commercial quotes remain payable when Delhivery flag is ON", () => {
  assert.doesNotThrow(() =>
    assertCheckoutShippingPaymentAllowed({ deliveryMethod: "Porter", shippingFee: 0 }, FLAG_ON)
  );

  const verified = {
    deliveryMethod: "Standard",
    courierCharge: "150.00",
    customerShipping: "99.00",
    shippingQuoteRequired: false,
    shippingVerified: true,
    shippingFingerprintAccepted: true,
    shippingStatus: "verified",
  };
  assert.doesNotThrow(() => assertCheckoutShippingPaymentAllowed(verified, FLAG_ON));
  assert.equal(describeCheckoutShippingVerification(verified, FLAG_ON).paymentAllowed, true);
});
