import test from "node:test";
import assert from "node:assert/strict";
import { acceptQuote, customerShippingOffer, quoteFingerprint, stateExpenseReport } from "../services/delhivery-shipping-policy.js";
import { standardDeliveryCharge } from "../services/payment-policy.js";

const on = { DELHIVERY_CHECKOUT_ENABLED: "true" };

test("surface stays at the existing charge and express is not automatic", () => {
  assert.equal(standardDeliveryCharge(999.99), 99);
  assert.equal(standardDeliveryCharge(1000), 0);
  assert.equal(standardDeliveryCharge(1000.01), 0);
  const offer = customerShippingOffer({ subtotal: "800.00" }, {});
  assert.equal(offer.selectedMode, "surface");
  assert.equal(offer.customerCharge, null);
  assert.equal(offer.expressAvailable, false);
  assert.equal(offer.changesCheckout, false);
});

test("express surcharge uses the approved examples and cannot be negative", () => {
  const low = customerShippingOffer({ subtotal: "800.00", mode: "express", surfaceCost: "59.14", expressCost: "78.64", codHandlingSeparated: true, paymentMode: "prepaid", serviceable: true }, on);
  assert.equal(low.expressSurcharge, "19.50");
  assert.equal(low.customerCharge, "78.64");
  const free = customerShippingOffer({ subtotal: "1500.00", mode: "express", surfaceCost: "59.14", expressCost: "78.64", codHandlingSeparated: true, paymentMode: "prepaid", serviceable: true }, on);
  assert.equal(free.customerCharge, "0.00");
  assert.equal(free.gcContribution, "78.64");
  const cheaper = customerShippingOffer({ subtotal: "1500.00", mode: "express", surfaceCost: "80.00", expressCost: "70.00", codHandlingSeparated: true, paymentMode: "prepaid", serviceable: true }, on);
  assert.equal(cheaper.expressSurcharge, "0.00");
  assert.equal(cheaper.customerCharge, "0.00");
});

test("missing quotes, embargo and unseparated COD charges keep express unavailable", () => {
  assert.match(customerShippingOffer({ subtotal: "800.00", mode: "express", serviceable: true, surfaceNonCommercial: true, expressNonCommercial: true, surfaceCost: "129.00", expressCost: "129.00" }, on).message, /verified/);
  assert.match(customerShippingOffer({ subtotal: "800.00", mode: "express", serviceable: true }, on).message, /missing/);
  assert.match(customerShippingOffer({ subtotal: "800.00", mode: "express", embargo: true, surfaceCost: "59.14", expressCost: "78.64" }, on).message, /PIN/);
  const cod = customerShippingOffer({ subtotal: "1500.00", mode: "express", surfaceCost: "59.14", expressCost: "78.64", paymentMode: "cod", codHandlingSeparated: false, serviceable: true }, on);
  assert.equal(cod.expressAvailable, false);
});

test("a coupon removes the standard charge and a changed cart rejects the quote", () => {
  const blocked = customerShippingOffer({ subtotal: "800.00", couponFreeShipping: true }, on);
  assert.equal(blocked.customerCharge, null);
  const offer = customerShippingOffer({ subtotal: "800.00", courierCharge: "40.00", couponFreeShipping: true }, on);
  assert.equal(offer.customerCharge, "40.00");
  const current = { cart: "A", pin: "110001", customerCharge: "99.00" };
  assert.equal(acceptQuote(quoteFingerprint(current), current).accepted, true);
  assert.equal(acceptQuote(quoteFingerprint(current), { ...current, cart: "B" }).accepted, false);
});

test("state expenses do not repeat GST or included forward RTO charges", () => {
  const [row] = stateExpenseReport([{ state: "Delhi", pin: "110001", zone: "A", mode: "surface", paymentMode: "cod", estimated: "59.14", actual: "59.14", codHandling: "10.00", customerShipping: "0.00", rto: "40.00", rtoIncludesForward: true, gst: "9.00", gstIncluded: true }]);
  assert.equal(row.rto, "0.00");
  assert.equal(row.gst, "0.00");
  assert.equal(row.netBorne, "69.14");
});

test("inclusive courier totals do not add COD handling or GST a second time", () => {
  const [row] = stateExpenseReport([{
    state: "Haryana",
    pin: "122001",
    zone: "C",
    mode: "surface",
    paymentMode: "cod",
    estimated: "89.21",
    actual: "89.21",
    codHandling: "40.00",
    codHandlingIncluded: true,
    customerShipping: "0.00",
    gst: "13.61",
    gstIncluded: true,
  }]);
  assert.equal(row.codHandling, "40.00");
  assert.equal(row.gst, "0.00");
  assert.equal(row.netBorne, "89.21");
});
