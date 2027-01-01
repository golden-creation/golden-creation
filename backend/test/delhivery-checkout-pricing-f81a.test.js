/**
 * Confirmed customer shipping pricing alignment.
 * Isolated policy / fake-provider only. No live Delhivery or checkout activation.
 */

import test from "node:test";
import assert from "node:assert/strict";
import {
  applyShippingContribution,
  calculateApprovedCustomerShipping,
  checkoutShippingIntegrationEnabled,
  customerShippingOffer,
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  executeGuardedCheckoutShippingCalculation,
  ISOLATED_FAKE_CHECKOUT,
  acceptQuote,
  quoteFingerprint,
} from "../services/delhivery-shipping-policy.js";
import { standardDeliveryCharge } from "../services/payment-policy.js";
import { razorpayAmountPaise } from "../services/checkout-totals.js";

const FAKE = { isolatedFakeCheckout: ISOLATED_FAKE_CHECKOUT };
const ON = { DELHIVERY_CHECKOUT_ENABLED: "true" };

test("confirmed gates remain closed", () => {
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  assert.equal(checkoutShippingIntegrationEnabled({ DELHIVERY_CHECKOUT_ENABLED: "true" }), false);
});

test("confirmed Standard cases vs courier amounts", () => {
  const cases = [
    { merch: "800.00", courier: "150.00", customer: "150.00", contribution: "0.00" },
    { merch: "800.00", courier: "60.00", customer: "60.00", contribution: "0.00" },
    { merch: "1000.00", courier: "150.00", customer: "150.00", contribution: "0.00" },
    { merch: "1500.00", courier: "200.00", customer: "101.00", contribution: "99.00" },
  ];
  for (const row of cases) {
    const priced = applyShippingContribution({ merchandise: row.merch, courierCharge: row.courier });
    assert.equal(priced.customerShipping, row.customer, `${row.merch}/${row.courier}`);
    assert.equal(priced.gcContribution, row.contribution);
    assert.equal(
      Number(priced.customerShipping) + Number(priced.gcContribution),
      Number(priced.courierCharge)
    );
  }
  assert.equal(standardDeliveryCharge(800), 99);
  assert.equal(standardDeliveryCharge(1000), 0);
});

test("Express uses the verified express charge", () => {
  const eight = calculateApprovedCustomerShipping({
    merchandise: "800.00",
    mode: "express",
    surfaceCost: "150.00",
    expressCost: "220.00",
    serviceable: true,
    paymentMode: "prepaid",
    codHandlingSeparated: true,
  });
  assert.equal(eight.customerShipping, "220.00");
  assert.equal(eight.expressSurcharge, "70.00");

  const fifteen = calculateApprovedCustomerShipping({
    merchandise: "1500.00",
    mode: "express",
    surfaceCost: "150.00",
    expressCost: "220.00",
    serviceable: true,
    paymentMode: "prepaid",
    codHandlingSeparated: true,
  });
  assert.equal(fifteen.customerShipping, "121.00");
  assert.equal(fifteen.gcContribution, "99.00");

  const cheaper = calculateApprovedCustomerShipping({
    merchandise: "1500.00",
    mode: "express",
    surfaceCost: "150.00",
    expressCost: "120.00",
    serviceable: true,
    paymentMode: "prepaid",
    codHandlingSeparated: true,
  });
  assert.equal(cheaper.customerShipping, "21.00");
  assert.equal(cheaper.gcContribution, "99.00");
});

test("Porter ₹0 and COD handling stays inside the applicable courier charge", () => {
  const porter = calculateApprovedCustomerShipping({ deliveryMethod: "Porter" });
  assert.equal(porter.customerShipping, "0.00");
  assert.equal(porter.codHandlingBorneByGoldenCreation, false);
  assert.equal(porter.codHandlingIncludedInApplicableCharge, true);

  const offer = customerShippingOffer({
    subtotal: "1500.00",
    courierCharge: "200.00",
    paymentMode: "cod",
  }, ON);
  assert.equal(offer.customerCharge, "101.00");
  assert.equal(offer.gcContribution, "99.00");
  assert.equal(offer.codHandlingBorneByGoldenCreation, false);
  assert.equal(offer.codHandlingIncludedInApplicableCharge, true);
  assert.equal(offer.courierCharge, "200.00");
});

test("stale quote and cart change rejection; Razorpay paise consistency", () => {
  const current = {
    cart: "A|1",
    merchandise: "800.00",
    discount: "0.00",
    pin: "122011",
    parcels: "500",
    paymentMode: "prepaid",
    mode: "surface",
    customerCharge: "150.00",
    providerTotal: "150.00",
    expiresAt: "2099-01-01T00:00:00.000Z",
  };
  const stored = quoteFingerprint(current);
  assert.equal(acceptQuote(stored, current).accepted, true);
  assert.equal(acceptQuote(stored, { ...current, cart: "B|1" }).accepted, false);
  assert.equal(acceptQuote(stored, { ...current, customerCharge: "0.00" }).accepted, false);

  const shipping = Number(applyShippingContribution({
    merchandise: "800.00",
    courierCharge: "150.00",
  }).customerShipping);
  const merchandise = 800;
  const tax = 0;
  const total = merchandise + shipping + tax;
  assert.equal(shipping, 150);
  assert.equal(razorpayAmountPaise(total), 95000);
  assert.equal(razorpayAmountPaise(shipping), 15000);
});

test("guarded calc requires a verified courier charge", () => {
  for (const merch of ["800.00", "1000.00", "1500.00"]) {
    const withoutCourier = executeGuardedCheckoutShippingCalculation({ merchandise: merch }, FAKE);
    const withCourier = executeGuardedCheckoutShippingCalculation({
      merchandise: merch,
      courierCharge: "175.00",
    }, FAKE);
    assert.equal(withoutCourier.paymentAllowed, false);
    assert.equal(withoutCourier.code, "SHIPPING_QUOTE_REQUIRED");
    assert.equal(withCourier.customerShipping, merch === "1500.00" ? "76.00" : "175.00");
  }
});
