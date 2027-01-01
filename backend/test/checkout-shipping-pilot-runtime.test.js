import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import db from "../config/db.js";
import { buildCheckoutQuote } from "../services/commerce.service.js";
import { assertConfirmedCheckoutPayable, razorpayAmountPaise } from "../services/checkout-totals.js";
import { expectedCapturedAmount } from "../services/payment-finalizer.js";
import {
  assertCheckoutPaymentReconciliation,
  createMockCheckoutQuoteProvider,
  verifyCheckoutShippingQuote,
} from "../services/delhivery-checkout-quote.js";
import { createCheckoutDelhiveryFetch } from "../services/checkout-delhivery-fetch.js";
import {
  assessServiceabilityEvidence,
  createSurfaceCheckoutQuoteProvider,
  getSurfaceCheckoutRegistration,
  resetSurfaceCheckoutRegistration,
} from "../services/delhivery-surface-checkout-provider.js";
import {
  assessRestrictedPilotCheckoutConfig,
  prepareRestrictedPilotCheckoutStartup,
} from "../services/delhivery-checkout-shipping-pilot-runtime.js";
import {
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_RUNTIME_ENV,
  checkoutShippingIntegrationEnabled,
  checkoutShippingLiveQuotesEnabled,
  checkoutShippingPilotRuntimeEnabled,
  describeCheckoutShippingClosure,
  describeCheckoutShippingVerification,
  assertCheckoutShippingPaymentAllowed,
  SHIPPING_CALCULATION_ERROR,
} from "../services/delhivery-shipping-policy.js";
import { presentCheckoutAmounts } from "../../frontend/src/lib/checkoutTotals.js";
import { checkoutShippingLiveForCart } from "../services/delhivery-checkout-shipping-pilot-scope.js";

const NOW = 1_700_000_000_000;
const APPROVED_CUSTOMER_ID = 161;
const CUSTOMER = {
  state: "Haryana",
  city: "Gurugram",
  zipCode: "122001",
  phoneNumber: "9811111111",
};
const ENV = {
  DELHIVERY_ENABLED: "true",
  DELHIVERY_CHECKOUT_ENABLED: "false",
  DELHIVERY_ENV: "production",
  DELHIVERY_PRODUCTION_API_TOKEN: "fixture-token",
  DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
  DELHIVERY_ORIGIN_PIN: "122011",
  DELHIVERY_PICKUP_LOCATION: "G-38, BAANI THE ADDRESS SHOPING ARCADE,",
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID: "161",
  NODE_ENV: "production",
};
const RUNTIME_ON = {
  ...ENV,
  [DELHIVERY_CHECKOUT_SHIPPING_PILOT_RUNTIME_ENV]: "true",
};
const PACKAGING = {
  id: "PEN-BOX-001",
  name: "Small Pen Courier Box",
  innerLength: 14,
  innerWidth: 1.5,
  innerHeight: 1.5,
  outerLength: 20,
  outerWidth: 6,
  outerHeight: 4,
  emptyWeight: 50,
  dimensionUnit: "cm",
  weightUnit: "g",
  status: "active",
  measurementStatus: "unverified",
  measurementVersion: 4,
};

const serverSource = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../server.js"), "utf8");

function productRow() {
  return {
    id: 4260,
    sku: "17804",
    name: "Flair Ezee Click Ball Pen 0.7 mm",
    price: 7,
    stock_quantity: 186,
    gst_inclusive: 1,
    category_id: null,
    status: "Active",
    deleted_at: null,
    product_weight: 20,
    product_weight_unit: "g",
    product_dimensions: JSON.stringify({ length: 14, breadth: 1, height: 1, unit: "cm" }),
  };
}

function connectionFor() {
  return {
    query(sql, values, callback) {
      if (typeof values === "function") callback = values;
      if (/FROM products p\b/i.test(sql)) return callback(null, [productRow()]);
      if (/FROM collection_products\b/i.test(sql)) return callback(null, []);
      if (/FROM payment_settings\b/i.test(sql)) {
        return callback(null, [{
          id: 1,
          porter_enabled: 0,
          shipping_contribution_enabled: 1,
          shipping_contribution_minimum: "1000.00",
          shipping_contribution_maximum: "99.00",
          shipping_surface_enabled: 1,
          shipping_express_enabled: 1,
        }]);
      }
      if (/FROM shipping_rules\b/i.test(sql)) {
        return callback(null, [{ id: 1, name: "Standard", charge: 99, status: "Active" }]);
      }
      if (/FROM (shipping_rule_targets|shipping_rule_locations|discounts)\b/i.test(sql)) {
        return callback(null, []);
      }
      if (/FROM packaging_master\b/i.test(sql)) {
        return callback(null, [{
          id: "PEN-BOX-001",
          name: "Small Pen Courier Box",
          inner_length: 14,
          inner_width: 1.5,
          inner_height: 1.5,
          outer_length: 20,
          outer_width: 6,
          outer_height: 4,
          empty_weight: 50,
          dimension_unit: "cm",
          weight_unit: "g",
          status: "active",
          measurement_status: "unverified",
          measurement_version: 4,
          row_version: 1,
        }]);
      }
      callback(new Error("Unexpected query: " + sql));
    },
  };
}

function packagingRepository() {
  return { async listAllPackaging() { return [PACKAGING]; } };
}

function mockDiscounts(t) {
  t.mock.method(db, "query", (sql, values, callback) => {
    if (typeof values === "function") callback = values;
    if (/\bdiscounts\b/i.test(sql)) return callback(null, []);
    callback(new Error("Unexpected discount query: " + sql));
  });
}

function serviceabilityEvidence(pin = CUSTOMER.zipCode) {
  return assessServiceabilityEvidence({
    source: "injected-evidence",
    checkedAt: new Date(NOW).toISOString(),
    originPin: "122011",
    destinationPin: pin,
    paymentMode: "prepaid",
    expiresAt: new Date(NOW + 15 * 60 * 1000).toISOString(),
    prepaid: true,
    embargo: false,
    temporaryRestriction: false,
  }, { originPin: "122011", destinationPin: pin, nowMs: NOW }).evidence;
}

function liveQuoteProvider(calls = { count: 0 }) {
  const inner = createMockCheckoutQuoteProvider({
    surface: {
      prepaidServiceable: true,
      chargeRecord: {
        charge_DL: 35.60,
        gross_amount: 35.60,
        total_amount: 42.01,
        tax_data: { IGST: 6.41 },
        zone: "C",
        charged_weight: 96,
      },
    },
  });
  return async (request) => {
    calls.count += 1;
    const quoted = await inner(request);
    return {
      ...quoted,
      quotedAt: new Date(NOW).toISOString(),
      preserveQuotedAt: true,
      surfaceCheckoutProvider: true,
      serviceabilityEvidence: serviceabilityEvidence(request.destinationPin),
    };
  };
}

function quoteOptions(overrides = {}) {
  return {
    env: RUNTIME_ON,
    customerId: APPROVED_CUSTOMER_ID,
    approvedCustomerId: APPROVED_CUSTOMER_ID,
    quoteProvider: liveQuoteProvider(),
    packagingRepository: packagingRepository(),
    now: () => NOW,
    serviceabilityEvidence: serviceabilityEvidence(),
    ...overrides,
  };
}

test("restricted live checkout runtime stays OFF by default and keeps global shipping closed", () => {
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  assert.equal(checkoutShippingPilotRuntimeEnabled(ENV), false);
  assert.equal(checkoutShippingIntegrationEnabled(ENV), false);
  assert.equal(checkoutShippingLiveQuotesEnabled(ENV), false);
  assert.equal(checkoutShippingPilotRuntimeEnabled(RUNTIME_ON), true);
  assert.equal(checkoutShippingIntegrationEnabled(RUNTIME_ON), false);
  assert.equal(checkoutShippingLiveQuotesEnabled(RUNTIME_ON), true);
  assert.equal(checkoutShippingPilotRuntimeEnabled({
    ...RUNTIME_ON,
    DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED: "true",
  }), false);
  assert.equal(checkoutShippingPilotRuntimeEnabled({
    ...RUNTIME_ON,
    DELHIVERY_CHECKOUT_ENABLED: "true",
  }), false);
  assert.match(describeCheckoutShippingClosure(RUNTIME_ON).immediate, /DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED/);
  assert.match(describeCheckoutShippingClosure(RUNTIME_ON).immediate, /DELHIVERY_CHECKOUT_SHIPPING_PILOT_RUNTIME_ENABLED/);
  assert.equal(serverSource.includes("prepareRestrictedPilotCheckoutStartup"), true);
  assert.equal(serverSource.includes("activate: true"), false);
});

test("restricted runtime registers a quote provider only when the pilot runtime is on", () => {
  resetSurfaceCheckoutRegistration();
  const fetchImpl = createCheckoutDelhiveryFetch({
    networkImpl: async () => {
      throw new Error("startup must not call Delhivery");
    },
  });
  const off = prepareRestrictedPilotCheckoutStartup({ env: ENV, fetchImpl });
  assert.equal(off.registered, false);
  assert.equal(off.reason, "pilot_runtime_off");
  assert.equal(getSurfaceCheckoutRegistration(), null);

  const killed = prepareRestrictedPilotCheckoutStartup({
    env: { ...RUNTIME_ON, DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED: "true" },
    fetchImpl,
  });
  assert.equal(killed.registered, false);
  assert.equal(killed.reason, "checkout_shipping_gate_closed");

  assert.equal(assessRestrictedPilotCheckoutConfig(RUNTIME_ON).ok, true);
  const on = prepareRestrictedPilotCheckoutStartup({ env: RUNTIME_ON, fetchImpl });
  assert.equal(on.registered, true);
  assert.equal(on.restrictedPilot, true);
  assert.equal(on.booksShipment, false);
  assert.equal(typeof getSurfaceCheckoutRegistration()?.quoteProvider, "function");
  resetSurfaceCheckoutRegistration();
});

test("restricted live quotes stay limited to customer 161 and SKU 17804", () => {
  assert.equal(checkoutShippingLiveForCart({
    env: RUNTIME_ON,
    items: [{ productId: 4260, sku: "17804" }],
    integrationEnabled: checkoutShippingLiveQuotesEnabled(RUNTIME_ON),
    customerId: 161,
  }), true);
  assert.equal(checkoutShippingLiveForCart({
    env: RUNTIME_ON,
    items: [{ productId: 4260, sku: "17804" }],
    integrationEnabled: checkoutShippingLiveQuotesEnabled(RUNTIME_ON),
    customerId: 166,
  }), false);
  assert.equal(checkoutShippingLiveForCart({
    env: RUNTIME_ON,
    items: [{ productId: 3895, sku: "10001" }],
    integrationEnabled: checkoutShippingLiveQuotesEnabled(RUNTIME_ON),
    customerId: 161,
  }), false);
});

test("runtime off keeps customer 161 on legacy checkout", async (t) => {
  mockDiscounts(t);
  const quote = await buildCheckoutQuote({
    items: [{ productId: 4260, quantity: 1 }],
    customer: CUSTOMER,
    deliveryMethod: "Standard",
  }, connectionFor(), { env: ENV, customerId: 161, approvedCustomerId: 161 });
  assert.equal(quote.shippingFee, 99);
  assert.equal(quote.totalAmount, 106);
  assert.equal(quote.shippingStatus, "legacy_flat");
  assert.equal(quote.commercialShippingActive, false);
});

test("restricted live checkout uses the fresh Delhivery quote and exact Razorpay amount", async (t) => {
  mockDiscounts(t);
  const calls = { count: 0 };
  const quote = await buildCheckoutQuote({
    items: [{ productId: 4260, quantity: 1 }],
    customer: CUSTOMER,
    deliveryMethod: "Standard",
    paymentMethod: "Full Online",
    shippingFee: 1,
    totalAmount: 1,
  }, connectionFor(), quoteOptions({ quoteProvider: liveQuoteProvider(calls) }));

  assert.equal(calls.count, 1);
  assert.equal(quote.commercialShippingActive, true);
  assert.equal(quote.shippingStatus, "verified");
  assert.equal(Number(quote.courierCharge), 42.01);
  assert.equal(Number(quote.customerShipping), 42.01);
  assert.equal(Number(quote.shippingFee), 42.01);
  assert.equal(Number(quote.totalAmount), 49.01);
  assert.equal(Number(quote.paymentOptions.fullOnline.amountOnline), 49.01);
  assert.equal(razorpayAmountPaise(quote.paymentOptions.fullOnline.amountOnline), 4901);
  assert.equal(quote.deliveryEligible, true);

  const fresh = verifyCheckoutShippingQuote(quote, {
    cartItems: quote.items,
    merchandise: quote.discountedSubtotal,
    discountAmount: quote.discountAmount,
    destinationPin: CUSTOMER.zipCode,
    mode: quote.shippingMode,
    chargeableWeightGrams: quote.chargeableWeightGrams,
    providerTotal: quote.providerTotal,
    customerCharge: quote.customerShipping,
    paymentMode: "prepaid",
  }, RUNTIME_ON, NOW);
  assert.equal(fresh.ok, true, fresh.reason);
  assert.equal(
    assertCheckoutPaymentReconciliation(quote, {
      paymentMethod: "Full Online",
      amountOnline: 49.01,
      nowMs: NOW,
    }, RUNTIME_ON).ok,
    true
  );
  assert.throws(
    () => assertCheckoutPaymentReconciliation(quote, {
      paymentMethod: "Full Online",
      amountOnline: 106,
      nowMs: NOW,
    }, RUNTIME_ON),
    (error) => error.code === "PAYMENT_AMOUNT_MISMATCH"
  );
  const stale = verifyCheckoutShippingQuote(quote, {
    cartItems: quote.items,
    merchandise: quote.discountedSubtotal,
    destinationPin: CUSTOMER.zipCode,
    paymentMode: "prepaid",
  }, RUNTIME_ON, NOW + 16 * 60 * 1000);
  assert.equal(stale.ok, false);
});

test("unrelated customers stay on legacy checkout after restricted runtime opens", async (t) => {
  mockDiscounts(t);
  const calls = { count: 0 };
  const quote = await buildCheckoutQuote({
    items: [{ productId: 4260, quantity: 1 }],
    customer: CUSTOMER,
    deliveryMethod: "Standard",
  }, connectionFor(), quoteOptions({
    customerId: 166,
    quoteProvider: liveQuoteProvider(calls),
  }));
  assert.equal(calls.count, 0);
  assert.equal(quote.shippingFee, 99);
  assert.equal(quote.totalAmount, 106);
  assert.equal(quote.shippingStatus, "legacy_flat");
  assert.equal(quote.courierCharge, null);
});

test("kill switch returns the restricted pilot cart to legacy checkout", async (t) => {
  mockDiscounts(t);
  const calls = { count: 0 };
  const quote = await buildCheckoutQuote({
    items: [{ productId: 4260, quantity: 1 }],
    customer: CUSTOMER,
    deliveryMethod: "Standard",
  }, connectionFor(), quoteOptions({
    env: { ...RUNTIME_ON, DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED: "true" },
    quoteProvider: liveQuoteProvider(calls),
  }));
  assert.equal(calls.count, 0);
  assert.equal(quote.shippingFee, 99);
  assert.equal(quote.totalAmount, 106);
  assert.equal(quote.shippingStatus, "legacy_flat");
});

test("kill switch cannot silently change an in-progress payable amount", async (t) => {
  mockDiscounts(t);
  const liveQuote = await buildCheckoutQuote({
    items: [{ productId: 4260, quantity: 1 }],
    customer: CUSTOMER,
    deliveryMethod: "Standard",
    paymentMethod: "Full Online",
  }, connectionFor(), quoteOptions());
  assert.equal(Number(liveQuote.totalAmount), 49.01);
  assert.equal(razorpayAmountPaise(liveQuote.paymentOptions.fullOnline.amountOnline), 4901);

  const closedQuote = await buildCheckoutQuote({
    items: [{ productId: 4260, quantity: 1 }],
    customer: CUSTOMER,
    deliveryMethod: "Standard",
    paymentMethod: "Full Online",
  }, connectionFor(), quoteOptions({
    env: { ...RUNTIME_ON, DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED: "true" },
  }));
  assert.equal(Number(closedQuote.totalAmount), 106);
  assert.throws(
    () => assertConfirmedCheckoutPayable({
      confirmedTotalAmount: liveQuote.totalAmount,
      confirmedAmountOnline: liveQuote.paymentOptions.fullOnline.amountOnline,
    }, closedQuote, "Full Online"),
    (error) => error.statusCode === 409 && error.code === "CHECKOUT_PAYABLE_CHANGED"
  );
  assert.equal(
    assertConfirmedCheckoutPayable({
      confirmedTotalAmount: closedQuote.totalAmount,
      confirmedAmountOnline: closedQuote.paymentOptions.fullOnline.amountOnline,
    }, closedQuote, "Full Online").ok,
    true
  );
  assert.equal(expectedCapturedAmount({
    payment_method: "Full Online",
    total_amount: 49.01,
    cod_due: 0,
  }), 49.01);
});

test("missing provider quoted_at still quotes customer 161 with a fresh server receipt timestamp", async (t) => {
  mockDiscounts(t);
  const prepared = createSurfaceCheckoutQuoteProvider({
    env: RUNTIME_ON,
    restrictedPilot: true,
    now: () => NOW,
    serviceabilityEvidence: {
      source: "injected-evidence",
      checkedAt: new Date(NOW).toISOString(),
      originPin: "122011",
      destinationPin: CUSTOMER.zipCode,
      paymentMode: "prepaid",
      expiresAt: new Date(NOW + 15 * 60 * 1000).toISOString(),
      prepaid: true,
      embargo: false,
      temporaryRestriction: false,
    },
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify([{
        charge_DL: 35.60,
        gross_amount: 35.60,
        total_amount: 42.01,
        tax_data: { IGST: 6.41 },
        zone: "C",
        charged_weight: 96,
      }]),
    }),
  });
  assert.equal(prepared.ok, true);
  const quote = await buildCheckoutQuote({
    items: [{ productId: 4260, quantity: 1 }],
    customer: CUSTOMER,
    deliveryMethod: "Standard",
    paymentMethod: "Full Online",
  }, connectionFor(), quoteOptions({ quoteProvider: prepared.quoteProvider }));
  assert.equal(quote.commercialShippingActive, true);
  assert.equal(quote.shippingStatus, "verified");
  assert.equal(Number(quote.subtotal), 7);
  assert.equal(Number(quote.customerShipping), 42.01);
  assert.equal(Number(quote.totalAmount), 49.01);
  assert.equal(razorpayAmountPaise(quote.paymentOptions.fullOnline.amountOnline), 4901);
  assert.equal(quote.providerQuotedAt, new Date(NOW).toISOString());
  const fresh = verifyCheckoutShippingQuote(quote, {
    cartItems: quote.items,
    merchandise: quote.discountedSubtotal,
    destinationPin: CUSTOMER.zipCode,
    paymentMode: "prepaid",
    providerTotal: quote.providerTotal,
    customerCharge: quote.customerShipping,
  }, RUNTIME_ON, NOW);
  assert.equal(fresh.ok, true, fresh.reason);
  const expired = verifyCheckoutShippingQuote(quote, {
    cartItems: quote.items,
    merchandise: quote.discountedSubtotal,
    destinationPin: CUSTOMER.zipCode,
    paymentMode: "prepaid",
  }, RUNTIME_ON, NOW + 16 * 60 * 1000);
  assert.equal(expired.ok, false);
});

test("restricted live quote failure blocks checkout payment and never falls back to ₹0 shipping", async (t) => {
  mockDiscounts(t);
  const quote = await buildCheckoutQuote({
    items: [{ productId: 4260, quantity: 1 }],
    customer: CUSTOMER,
    deliveryMethod: "Standard",
    paymentMethod: "Full Online",
  }, connectionFor(), quoteOptions({
    quoteProvider: async () => ({
      ok: false,
      prepaidServiceable: false,
      commercialRateReceived: false,
      reason: "provider_quote_failed",
      surfaceCheckoutProvider: true,
    }),
  }));
  assert.equal(quote.commercialShippingRequired, true);
  assert.equal(quote.commercialShippingActive, false);
  assert.equal(quote.deliveryEligible, false);
  assert.notEqual(quote.shippingStatus, "legacy_flat");
  assert.equal(quote.shippingVerificationMessage, SHIPPING_CALCULATION_ERROR);
  assert.equal(quote.paymentOptions.fullOnline.enabled, false);
  const verification = describeCheckoutShippingVerification(quote, RUNTIME_ON, NOW);
  assert.equal(verification.paymentAllowed, false);
  assert.equal(verification.shippingVerificationMessage, SHIPPING_CALCULATION_ERROR);
  assert.throws(
    () => assertCheckoutShippingPaymentAllowed(quote, RUNTIME_ON, NOW),
    (error) => error.statusCode === 422 && error.message === SHIPPING_CALCULATION_ERROR
  );
  assert.equal(
    verifyCheckoutShippingQuote(quote, {
      cartItems: quote.items,
      destinationPin: CUSTOMER.zipCode,
      paymentMode: "prepaid",
    }, RUNTIME_ON, NOW).ok,
    false
  );
  const amounts = presentCheckoutAmounts(quote);
  assert.equal(amounts.ready, false);
  assert.equal(amounts.shippingAmount, null);
  assert.equal(amounts.totalAmount, null);
  assert.equal(amounts.shippingVerificationMessage, SHIPPING_CALCULATION_ERROR);
  assert.throws(
    () => assertCheckoutPaymentReconciliation(quote, {
      paymentMethod: "Full Online",
      amountOnline: 7,
      nowMs: NOW,
    }, RUNTIME_ON),
    (error) => error.code === "QUOTE_INCOMPLETE" || error.code === "SERVICEABILITY_MISSING"
  );
});
