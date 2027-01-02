/**
 * STEP 29-F81 — Checkout shipping integration release-candidate focused tests.
 * Isolated fake / policy-only. No live Delhivery, Razorpay, or DB writes.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  applyShippingContribution,
  acceptQuote,
  checkoutEnabled,
  checkoutShippingIntegrationEnabled,
  customerShippingOffer,
  describeCheckoutShippingClosure,
  describeCheckoutShippingReadiness,
  describeCheckoutShippingVerification,
  executeGuardedCheckoutShippingCalculation,
  isCheckoutShippingGateClosed,
  quoteFingerprint,
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED_ENV,
  ISOLATED_FAKE_CHECKOUT,
} from "../services/delhivery-shipping-policy.js";
import {
  cartPaymentBand,
  checkoutShippingDecision,
  describeCartPayment,
  paymentBand,
  resolveCodPinEligibility,
  rupeesToPaise,
  standardDeliveryCharge,
} from "../services/payment-policy.js";
import {
  discardClientShippingClaims,
  resolveCheckoutCommercialShipping,
  serverCheckoutSurfaceMode,
} from "../services/delhivery-checkout-quote.js";
import { razorpayAmountPaise } from "../services/checkout-totals.js";
import { DELHIVERY_PICKUP_EXECUTION_ENABLED } from "../services/delhivery-pickup.js";
import { DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED } from "../services/delhivery-pickup-reconciliation.js";
import { DELHIVERY_CANCELLATION_EXECUTION_ENABLED } from "../services/delhivery-shipment-lifecycle.js";
import {
  DELHIVERY_NDR_EXECUTION_ENABLED,
  DELHIVERY_REVERSE_EXECUTION_ENABLED,
  isReverseExecutionEnabled,
  DELHIVERY_RETURNS_FINANCIAL_WRITES_ENABLED,
  DELHIVERY_RETURNS_INVENTORY_WRITES_ENABLED,
} from "../services/delhivery-returns-operations-f80.js";
import {
  DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED,
  DELHIVERY_NOTIFICATION_WORKER_ENABLED,
} from "../services/delhivery-notification-integration.js";
import { DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED } from "../services/delhivery-finance-guards.js";
import {
  DELHIVERY_ACCOUNTS_POSTING_ENABLED,
  DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED,
} from "../services/delhivery-accounts.js";
import { DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED as RC_ACTIVATION } from "../services/delhivery-release-candidate.js";
import { prepareProductionCheckoutStartup } from "../services/checkout-production-startup.js";

const FAKE = { isolatedFakeCheckout: ISOLATED_FAKE_CHECKOUT };

test("F81 source gates stay closed and kill-switch closes live integration", () => {
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, true);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, true);
  assert.equal(RC_ACTIVATION, true);
  assert.equal(checkoutEnabled({}), false);
  assert.equal(checkoutShippingIntegrationEnabled({ DELHIVERY_CHECKOUT_ENABLED: "false" }), false);
  assert.equal(isCheckoutShippingGateClosed({ [DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED_ENV]: "true" }), true);
  assert.equal(
    checkoutShippingIntegrationEnabled({
      DELHIVERY_CHECKOUT_ENABLED: "true",
      [DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED_ENV]: "true",
    }),
    false
  );
  const closure = describeCheckoutShippingClosure({});
  assert.match(closure.immediate, /DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED/);
  assert.equal(closure.liveEnabled, false);

  const disabled = executeGuardedCheckoutShippingCalculation({ merchandise: "500.00" });
  assert.equal(disabled.code, "CHECKOUT_SHIPPING_DISABLED");
  assert.equal(disabled.providerRequest, false);
  assert.equal(disabled.executed, false);

  const startup = prepareProductionCheckoutStartup({
    env: {
      DELHIVERY_ENABLED: "true",
      DELHIVERY_CHECKOUT_ENABLED: "true",
      DELHIVERY_ENV: "production",
      DELHIVERY_ORIGIN_PIN: "122011",
      DELHIVERY_PRODUCTION_API_TOKEN: "fake",
      DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
      DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
      DELHIVERY_PICKUP_LOCATION: "G-38, BAANI THE ADDRESS SHOPING ARCADE,",
    },
    activate: true,
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => "[]" }),
  });
  assert.equal(startup.registered, false);
  assert.equal(startup.reason, "fetch_untrusted");
});

test("F81 preserves other Delhivery safety gates", () => {
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED, false);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_NDR_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_REVERSE_EXECUTION_ENABLED, true);
  assert.equal(isReverseExecutionEnabled({}), false);
  assert.equal(DELHIVERY_RETURNS_FINANCIAL_WRITES_ENABLED, false);
  assert.equal(DELHIVERY_RETURNS_INVENTORY_WRITES_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_WORKER_ENABLED, false);
  assert.equal(DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED, false);
  assert.equal(DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
});

test("F81 shipping boundaries ₹999 / ₹1000 / ₹1001", () => {
  assert.equal(standardDeliveryCharge(999), 99);
  assert.equal(standardDeliveryCharge(999.99), 99);
  assert.equal(standardDeliveryCharge(1000), 0);
  assert.equal(standardDeliveryCharge(1001), 0);

  const legacyOff = checkoutShippingDecision({
    deliveryMethod: "Standard",
    subtotal: 999,
    merchandiseAfterDiscount: 999,
    delhiveryCheckoutEnabled: false,
  });
  assert.equal(legacyOff.fee, 99);
  assert.equal(legacyOff.shippingQuoteRequired, false);

  const atThreshold = checkoutShippingDecision({
    deliveryMethod: "Standard",
    subtotal: 1000,
    merchandiseAfterDiscount: 1000,
    delhiveryCheckoutEnabled: false,
  });
  assert.equal(atThreshold.fee, 0);

  const below = executeGuardedCheckoutShippingCalculation({ merchandise: "999.00", courierCharge: "120.00" }, FAKE);
  assert.equal(below.customerShipping, "120.00");
  const at = executeGuardedCheckoutShippingCalculation({ merchandise: "1000.00", courierCharge: "120.00" }, FAKE);
  assert.equal(at.customerShipping, "120.00");
  const above = executeGuardedCheckoutShippingCalculation({ merchandise: "1001.00", courierCharge: "120.00" }, FAKE);
  assert.equal(above.customerShipping, "21.00");
  assert.equal(above.gcContribution, "99.00");

  const contribBelow = applyShippingContribution({ merchandise: "999.00", courierCharge: "120.00" });
  assert.equal(contribBelow.customerShipping, "120.00");
  assert.equal(contribBelow.gcContribution, "0.00");
  const contribAt = applyShippingContribution({ merchandise: "1000.00", courierCharge: "120.00" });
  assert.equal(contribAt.customerShipping, "120.00");
  assert.equal(contribAt.gcContribution, "0.00");
});

test("F81 payment boundaries ₹3000 / ₹3001 and NCR COD", () => {
  assert.equal(paymentBand(999.99), "online-only");
  assert.equal(paymentBand(1000), "full-cod");
  assert.equal(paymentBand(3000), "full-cod");
  assert.equal(paymentBand(3001), "partial-cod");
  assert.equal(cartPaymentBand(rupeesToPaise(3000)), "full-cod");
  assert.equal(cartPaymentBand(rupeesToPaise(3001)), "partial-cod");

  assert.equal(describeCartPayment(999).cod, false);
  assert.equal(describeCartPayment(1000).cod, true);
  assert.equal(describeCartPayment(3000).cod, true);
  assert.equal(describeCartPayment(3001).advancePercent, 20);

  const ncr = resolveCodPinEligibility({ pin: "122011", eligiblePins: "122011" });
  assert.equal(ncr.pinEligible, true);
  assert.equal(ncr.verifiedForCod, true);
  const outside = resolveCodPinEligibility({ pin: "560001", eligiblePins: "122011" });
  assert.equal(outside.pinEligible, false);
  assert.equal(outside.providerServiceabilityAccepted, false);
});

test("F81 coupon, Porter, Express difference, and missing measurements", () => {
  const coupon = applyShippingContribution({
    merchandise: "800.00",
    courierCharge: "99.00",
    couponShippingOff: true,
  });
  assert.equal(coupon.customerShipping, "99.00");
  assert.equal(coupon.gcContribution, "0.00");

  const porter = executeGuardedCheckoutShippingCalculation({ deliveryMethod: "Porter" }, FAKE);
  assert.equal(porter.customerShipping, "0.00");
  assert.equal(porter.paymentAllowed, true);

  const express = customerShippingOffer({
    subtotal: "800.00",
    mode: "express",
    surfaceCost: "100.00",
    expressCost: "150.00",
    codHandlingSeparated: true,
    paymentMode: "prepaid",
    serviceable: true,
  }, { DELHIVERY_CHECKOUT_ENABLED: "true" });
  assert.equal(express.expressAvailable, true);
  assert.equal(express.expressSurcharge, "50.00");

  const cheaperExpress = customerShippingOffer({
    subtotal: "1500.00",
    mode: "express",
    surfaceCost: "80.00",
    expressCost: "70.00",
    codHandlingSeparated: true,
    paymentMode: "prepaid",
    serviceable: true,
  }, { DELHIVERY_CHECKOUT_ENABLED: "true" });
  assert.equal(cheaperExpress.expressSurcharge, "0.00");

  const missing = executeGuardedCheckoutShippingCalculation({ measurementMissing: true }, FAKE);
  assert.equal(missing.code, "PACKAGING_MEASUREMENT_REQUIRED");
  assert.equal(missing.paymentAllowed, false);
});

test("F81 quote integrity: stale fingerprint, client tampering, Razorpay paise", () => {
  const current = {
    cart: "A|1",
    merchandise: "999.00",
    discount: "0.00",
    pin: "122011",
    parcels: "500",
    paymentMode: "prepaid",
    mode: "surface",
    customerCharge: "99.00",
    providerTotal: "120.00",
    expiresAt: "2099-01-01T00:00:00.000Z",
  };
  const stored = quoteFingerprint(current);
  assert.equal(acceptQuote(stored, current).accepted, true);
  assert.equal(acceptQuote(stored, { ...current, cart: "B|1" }).accepted, false);
  assert.equal(acceptQuote(stored, { ...current, customerCharge: "0.00" }).accepted, false);
  assert.equal(acceptQuote(stored, { ...current, pin: "560001" }).accepted, false);

  const scrubbed = discardClientShippingClaims({
    shippingFee: 0,
    courierCharge: 1,
    customerShipping: 0,
    items: [{ productId: 1, quantity: 1 }],
    customer: { zipCode: "122011", shippingFee: 0 },
  });
  assert.equal(scrubbed.shippingFee, undefined);
  assert.equal(scrubbed.courierCharge, undefined);
  assert.equal(scrubbed.customer?.shippingFee, undefined);
  assert.equal(serverCheckoutSurfaceMode(), "surface");

  assert.equal(razorpayAmountPaise(99), 9900);
  assert.equal(razorpayAmountPaise(0), 0);
  assert.equal(razorpayAmountPaise(1000.5), 100050);
});

test("F81 disabled gates preserve legacy checkout verification; provider timeout fails closed", async () => {
  const legacy = describeCheckoutShippingVerification(
    { deliveryMethod: "Standard", shippingFee: 99 },
    { DELHIVERY_CHECKOUT_ENABLED: "false", DELHIVERY_CHECKOUT_ACTIVATE: "false" }
  );
  assert.equal(legacy.shippingStatus, "legacy_flat");
  assert.equal(legacy.paymentAllowed, true);

  const readiness = describeCheckoutShippingReadiness({
    DELHIVERY_CHECKOUT_ENABLED: "false",
    DELHIVERY_CHECKOUT_ACTIVATE: "false",
  });
  assert.equal(readiness.checkoutShippingLiveEnabled, false);
  assert.equal(readiness.activationWithheld, true);
  assert.equal(readiness.booksShipment, false);
  assert.equal(readiness.automaticBooking, false);

  const timedOut = await resolveCheckoutCommercialShipping(
    {
      mode: "surface",
      destinationPin: "122011",
      merchandiseAfterDiscount: 999,
      chargeableWeightGrams: 500,
      cartItems: [{ productId: 1, quantity: 1 }],
    },
    {
      env: { DELHIVERY_CHECKOUT_ENABLED: "1", DELHIVERY_CHECKOUT_SHIPPING_VERIFICATION_TEST: "1" },
      quoteProvider: async () => ({
        ok: false,
        reason: "provider_timeout",
        prepaidServiceable: undefined,
      }),
    }
  );
  assert.equal(timedOut.ok, false);
  assert.notEqual(timedOut.shippingStatus, "verified");
  assert.equal(timedOut.shippingVerified, false);
  assert.equal(timedOut.customerShipping, null);
  // Provider failure must never become confirmed serviceability.
  assert.notEqual(timedOut.shippingServiceable, true);
});
