/**
 * STEP 29-F81-A — Approved customer shipping pricing alignment.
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

test("F81-A gates remain closed", () => {
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  assert.equal(checkoutShippingIntegrationEnabled({ DELHIVERY_CHECKOUT_ENABLED: "true" }), false);
});

test("F81-A approved Standard cases vs courier amounts", () => {
  const cases = [
    { merch: "800.00", courier: "150.00", customer: "99.00" },
    { merch: "800.00", courier: "60.00", customer: "99.00" },
    { merch: "1000.00", courier: "150.00", customer: "0.00" },
    { merch: "1500.00", courier: "200.00", customer: "0.00" },
  ];
  for (const row of cases) {
    const priced = applyShippingContribution({ merchandise: row.merch, courierCharge: row.courier });
    assert.equal(priced.customerShipping, row.customer, `${row.merch}/${row.courier}`);
    assert.equal(
      Number(priced.customerShipping) + Number(priced.gcContribution),
      Number(priced.courierCharge)
    );
    const legacy = standardDeliveryCharge(Number(row.merch));
    assert.equal(Number(priced.customerShipping), legacy);
  }
});

test("F81-A Express = standard + positive difference; never negative", () => {
  const eight = calculateApprovedCustomerShipping({
    merchandise: "800.00",
    mode: "express",
    surfaceCost: "150.00",
    expressCost: "220.00",
    serviceable: true,
    paymentMode: "prepaid",
    codHandlingSeparated: true,
  });
  assert.equal(eight.customerShipping, "169.00");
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
  assert.equal(fifteen.customerShipping, "70.00");
  assert.equal(fifteen.expressSurcharge, "70.00");

  const cheaper = calculateApprovedCustomerShipping({
    merchandise: "1500.00",
    mode: "express",
    surfaceCost: "150.00",
    expressCost: "120.00",
    serviceable: true,
    paymentMode: "prepaid",
    codHandlingSeparated: true,
  });
  assert.equal(cheaper.expressSurcharge, "0.00");
  assert.equal(cheaper.customerShipping, "0.00");
});

test("F81-A Porter ₹0 and COD handling not charged to customer", () => {
  const porter = calculateApprovedCustomerShipping({ deliveryMethod: "Porter" });
  assert.equal(porter.customerShipping, "0.00");
  assert.equal(porter.codHandlingBorneByGoldenCreation, true);

  const offer = customerShippingOffer({
    subtotal: "1500.00",
    courierCharge: "200.00",
    paymentMode: "cod",
  }, ON);
  assert.equal(offer.customerCharge, "0.00");
  assert.equal(offer.codHandlingBorneByGoldenCreation, true);
  assert.equal(offer.courierCharge, "200.00");
});

test("F81-A stale quote and cart change rejection; Razorpay paise consistency", () => {
  const current = {
    cart: "A|1",
    merchandise: "800.00",
    discount: "0.00",
    pin: "122011",
    parcels: "500",
    paymentMode: "prepaid",
    mode: "surface",
    customerCharge: "99.00",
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
  assert.equal(shipping, 99);
  assert.equal(razorpayAmountPaise(total), 89900);
  assert.equal(razorpayAmountPaise(shipping), 9900);
});

test("F81-A legacy and commercial customer charge parity via guarded calc", () => {
  for (const merch of ["800.00", "1000.00", "1500.00"]) {
    const legacy = standardDeliveryCharge(Number(merch));
    const withoutCourier = executeGuardedCheckoutShippingCalculation({ merchandise: merch }, FAKE);
    const withCourier = executeGuardedCheckoutShippingCalculation({
      merchandise: merch,
      courierCharge: "175.00",
    }, FAKE);
    assert.equal(Number(withoutCourier.customerShipping), legacy);
    assert.equal(Number(withCourier.customerShipping), legacy);
  }
});
