import assert from "node:assert/strict";
import test from "node:test";
import db from "../config/db.js";
import { buildCheckoutQuote } from "../services/commerce.service.js";
import {
  createMockCheckoutQuoteProvider,
} from "../services/delhivery-checkout-quote.js";
import { SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE } from "../services/delhivery-production-quote.js";
import { assessServiceabilityEvidence } from "../services/delhivery-surface-checkout-provider.js";
import { describeCheckoutShippingReadiness } from "../services/delhivery-shipping-policy.js";

const CLOSED_ENV = {
  DELHIVERY_ENV: "production",
  DELHIVERY_CHECKOUT_ENABLED: "false",
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
};

const LIVE_ENV = {
  ...CLOSED_ENV,
  DELHIVERY_CHECKOUT_ENABLED: "1",
  DELHIVERY_CHECKOUT_SHIPPING_VERIFICATION_TEST: "1",
  DELHIVERY_ORIGIN_PIN: "122011",
};

const LIVE_CUSTOMER = {
  state: "Haryana",
  city: "Gurugram",
  zipCode: "122001",
  phoneNumber: "9811111111",
};

const IN_STOCK = {
  id: 11,
  sku: "AOR-IN",
  name: "AOR In Stock",
  price: 199,
  stock_quantity: 5,
  gst_inclusive: 1,
  category_id: null,
  status: "Active",
  deleted_at: null,
  available_on_request: 0,
  product_weight: 100,
  product_weight_unit: "g",
  product_dimensions: JSON.stringify({ length: 16, breadth: 2, height: 2, unit: "cm" }),
};

const ZERO_REQUEST = {
  ...IN_STOCK,
  id: 12,
  sku: "AOR-ZERO-ON",
  name: "AOR Zero On",
  stock_quantity: 0,
  available_on_request: 1,
};

function mockDiscounts(t) {
  t.mock.method(db, "query", (sql, values, callback) => {
    if (typeof values === "function") callback = values;
    if (/^\s*SELECT\b/i.test(sql) && /\bdiscounts\b/i.test(sql)) return callback(null, []);
    callback(new Error("Unexpected discount query: " + sql));
  });
}

function connectionFor(product) {
  return {
    query(sql, values, callback) {
      if (typeof values === "function") callback = values;
      if (/FROM products p\b/i.test(sql)) return callback(null, [product]);
      if (/FROM collection_products\b/i.test(sql)) return callback(null, []);
      if (/FROM payment_settings\b/i.test(sql)) {
        return callback(null, [{
          id: 1,
          full_online_enabled: 1,
          full_cod_enabled: 1,
          partial_cod_enabled: 1,
          porter_enabled: 1,
          eligible_pins: "122001",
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
      callback(new Error("Unexpected query: " + sql));
    },
  };
}

function withRazorpayEnv(run) {
  const previous = {
    RAZORPAY_KEY_ID: process.env.RAZORPAY_KEY_ID,
    RAZORPAY_KEY_SECRET: process.env.RAZORPAY_KEY_SECRET,
    RAZORPAY_WEBHOOK_SECRET: process.env.RAZORPAY_WEBHOOK_SECRET,
  };
  process.env.RAZORPAY_KEY_ID = "test-key-id";
  process.env.RAZORPAY_KEY_SECRET = "test-key-secret";
  process.env.RAZORPAY_WEBHOOK_SECRET = "test-webhook-secret";
  return Promise.resolve()
    .then(run)
    .finally(() => {
      for (const [key, value] of Object.entries(previous)) {
        if (value == null) delete process.env[key];
        else process.env[key] = value;
      }
    });
}

function liveProvider() {
  return createMockCheckoutQuoteProvider({
    surface: {
      prepaidServiceable: true,
      chargeRecord: { ...SANITIZED_MORENA_SURFACE_PREPAID_FIXTURE.chargeRecord },
    },
  });
}

function liveEvidence() {
  const nowMs = 1_700_000_000_000;
  return assessServiceabilityEvidence({
    source: "injected-evidence",
    checkedAt: new Date(nowMs).toISOString(),
    originPin: "122011",
    destinationPin: "122001",
    paymentMode: "prepaid",
    expiresAt: new Date(nowMs + 15 * 60 * 1000).toISOString(),
    prepaid: true,
    embargo: false,
    temporaryRestriction: false,
  }, {
    originPin: "122011",
    destinationPin: "122001",
    nowMs,
  }).evidence;
}

test("live shipping policy readiness is quote-only and does not book a shipment", () => {
  const readiness = describeCheckoutShippingReadiness(LIVE_ENV);
  assert.equal(readiness.checkoutShippingLiveEnabled, true);
  assert.equal(readiness.policy.closedGateStandardBelowThousand, "99.00");
});

test("closed-gate checkout still quotes Standard ₹99 for an in-stock fixture", async (t) => {
  mockDiscounts(t);
  await withRazorpayEnv(async () => {
    const quote = await buildCheckoutQuote({
      items: [{ productId: IN_STOCK.id, quantity: 1 }],
      customer: LIVE_CUSTOMER,
      deliveryMethod: "Standard",
      paymentMethod: "Full Online",
    }, connectionFor(IN_STOCK), { env: CLOSED_ENV });
    assert.equal(quote.shippingStatus, "legacy_flat");
    assert.equal(Number(quote.shippingFee), 99);
    assert.equal(quote.booksShipment, false);
    assert.equal(quote.paymentOptions.fullOnline.enabled, true);
  });
});

test("live shipping policy quotes an in-stock fixture without a provider transaction", async (t) => {
  mockDiscounts(t);
  await withRazorpayEnv(async () => {
    const quote = await buildCheckoutQuote({
      items: [{ productId: IN_STOCK.id, quantity: 1 }],
      customer: LIVE_CUSTOMER,
      deliveryMethod: "Standard",
      paymentMethod: "Full Online",
    }, connectionFor(IN_STOCK), {
      env: LIVE_ENV,
      checkoutShippingLive: true,
      packagingRepository: { async listAllPackaging() { return []; } },
      quoteProvider: liveProvider(),
      now: () => 1_700_000_000_000,
      serviceabilityEvidence: liveEvidence(),
    });
    assert.equal(quote.subtotal, 199);
    assert.equal(quote.booksShipment, false);
    assert.equal(quote.liveCheckoutShipping, true);
    assert.equal(quote.shippingStatus, "verified");
    assert.equal(quote.shippingQuoteRequired, false);
    assert.equal(quote.paymentOptions.fullOnline.enabled, true);
  });
});

test("live shipping policy still rejects a zero-stock request product", async (t) => {
  mockDiscounts(t);
  await assert.rejects(
    () => buildCheckoutQuote({
      items: [{ productId: ZERO_REQUEST.id, quantity: 1 }],
      customer: LIVE_CUSTOMER,
      deliveryMethod: "Standard",
      paymentMethod: "Full Online",
    }, connectionFor(ZERO_REQUEST), {
      env: LIVE_ENV,
      checkoutShippingLive: true,
      packagingRepository: { async listAllPackaging() { return []; } },
      quoteProvider: liveProvider(),
      now: () => 1_700_000_000_000,
      serviceabilityEvidence: liveEvidence(),
    }),
    /only 0 unit/
  );
});
