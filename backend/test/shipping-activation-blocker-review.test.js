import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import db from "../config/db.js";
import { buildCheckoutQuote } from "../services/commerce.service.js";
import {
  assertCheckoutPaymentReconciliation,
  createMockCheckoutQuoteProvider,
} from "../services/delhivery-checkout-quote.js";
import { assessServiceabilityEvidence } from "../services/delhivery-surface-checkout-provider.js";
import {
  pinIsCodEligible,
  pinIsEligible,
  pinIsUnserviceableForCod,
} from "../services/ncr-pins.js";
import {
  assertCapturedQuote,
  buildPaymentPlan,
  resolveCodPinEligibility,
} from "../services/payment-policy.js";
import { evaluateCheckoutDeliveryPolicy } from "../services/checkout-pin-serviceability.js";
import {
  buildCheckoutParcelFromCatalog,
  CATALOG_MEASUREMENT_UNRELIABLE,
  estimatePackedDimensionsFromCatalog,
} from "../services/checkout-parcel.js";
import {
  assessChargeableWeightLimit,
  assertCheckoutWeightLimit,
  CHECKOUT_WEIGHT_LIMIT_EXCEEDED,
  evaluateCheckoutCartWeight,
} from "../services/checkout-weight-limit.js";
import {
  assertCheckoutShippingPaymentAllowed,
  checkoutShippingIntegrationEnabled,
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED_ENV,
  describeCheckoutShippingClosure,
  isCheckoutShippingGateClosed,
} from "../services/delhivery-shipping-policy.js";

const ENV = {
  DELHIVERY_ENV: "production",
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
};

const PIN_SETTINGS = {
  full_online_enabled: 1,
  full_cod_enabled: 1,
  partial_cod_enabled: 1,
  porter_enabled: 1,
  eligibility_mode: "pin",
  eligible_pins: "122001\n201103\n201301",
};

test("PIN 201103 stays on the NCR list and is excluded from COD", () => {
  assert.equal(pinIsEligible("201103", new Set(["122001", "201103"])), true);
  assert.equal(pinIsUnserviceableForCod("201103"), true);
  assert.equal(pinIsCodEligible("201103", new Set(["122001", "201103"])), false);
  assert.equal(pinIsCodEligible("122001", new Set(["122001", "201103"])), true);

  const blocked = buildPaymentPlan({
    lines: [{ productId: 1813, name: "Item", quantity: 1, lineTotal: 1500 }],
    settings: PIN_SETTINGS,
    pin: "201103",
    razorpayConfigured: true,
  });
  assert.equal(blocked.fullCod.enabled, false);
  assert.equal(blocked.partialCod.enabled, false);
  assert.equal(blocked.fullOnline.enabled, true);
  assert.equal(blocked.porter.available, true);
  assert.match(blocked.fullCod.reason, /does not currently service/);

  const allowed = buildPaymentPlan({
    lines: [{ productId: 1813, name: "Item", quantity: 1, lineTotal: 1500 }],
    settings: PIN_SETTINGS,
    pin: "122001",
    razorpayConfigured: true,
  });
  assert.equal(allowed.fullCod.enabled, true);

  const partialBlocked = buildPaymentPlan({
    lines: [{ productId: 3750, name: "Item", quantity: 1, lineTotal: 3499 }],
    settings: PIN_SETTINGS,
    pin: "201103",
    razorpayConfigured: true,
  });
  assert.equal(partialBlocked.partialCod.enabled, false);
  assert.equal(partialBlocked.fullOnline.enabled, true);

  const eligibility = resolveCodPinEligibility({
    pin: "201103",
    eligiblePins: PIN_SETTINGS.eligible_pins,
  });
  assert.equal(eligibility.verifiedForCod, false);

  const livePolicy = evaluateCheckoutDeliveryPolicy({
    pin: "201103",
    eligiblePins: PIN_SETTINGS.eligible_pins,
    evidence: { found: false, prepaid: false, cod: false },
    shippingQuoteAvailable: false,
  });
  assert.equal(livePolicy.fullCodAllowed, false);
  assert.equal(livePolicy.partialCodAllowed, false);
});

test("named SKU discrepancies follow stored catalog measurements", () => {
  const stacked = estimatePackedDimensionsFromCatalog([{
    quantity: 20,
    catalogDimensions: { lengthCm: 10, widthCm: 10, heightCm: 10 },
  }]);
  assert.equal(stacked.packedDimensions.heightCm, 200);

  const blockedKnownIncorrect = [
    {
      productId: 3137,
      sku: "8646",
      quantity: 20,
      weight: 10,
      weightUnit: "g",
      dimensions: { length: 10, breadth: 10, height: 10, unit: "cm" },
    },
    {
      productId: 3165,
      sku: "8568",
      quantity: 1,
      weight: 451,
      weightUnit: "g",
      dimensions: { length: 18, breadth: 13, height: 9, unit: "cm" },
    },
    {
      productId: 425,
      sku: "30004",
      quantity: 1,
      weight: 131,
      weightUnit: "g",
      dimensions: { length: 16, breadth: 2, height: 2, unit: "cm" },
    },
  ];
  for (const item of blockedKnownIncorrect) {
    const parcel = buildCheckoutParcelFromCatalog({ items: [item], env: ENV });
    assert.equal(parcel.ok, false);
    assert.equal(parcel.reason, CATALOG_MEASUREMENT_UNRELIABLE);
    assert.equal(parcel.chargeableWeightGrams, null);
  }

  const missing40457 = buildCheckoutParcelFromCatalog({
    items: [{ productId: 5920, sku: "40457", quantity: 1, weight: null, dimensions: null }],
    env: ENV,
  });
  assert.equal(missing40457.ok, false);
  assert.equal(missing40457.reason, "catalog_weight_incomplete");

  const paper21143 = buildCheckoutParcelFromCatalog({
    items: [{ productId: 4815, sku: "21143", quantity: 4, weight: 10, weightUnit: "g", dimensions: null }],
    env: ENV,
  });
  assert.equal(paper21143.ok, false);
  assert.equal(paper21143.reason, "dimensions_missing");

  const paperStillLight = buildCheckoutParcelFromCatalog({
    items: [{
      productId: 4815,
      sku: "21143",
      quantity: 4,
      weight: 10,
      weightUnit: "g",
      dimensions: { length: 30, breadth: 42, height: 24, unit: "cm" },
    }],
    env: ENV,
  });
  assert.equal(paperStillLight.ok, false);
  assert.equal(paperStillLight.reason, CATALOG_MEASUREMENT_UNRELIABLE);

  const corrected30004 = buildCheckoutParcelFromCatalog({
    items: [{
      productId: 425,
      sku: "30004",
      quantity: 1,
      weight: 80,
      weightUnit: "g",
      dimensions: { length: 17, breadth: 12, height: 2, unit: "cm" },
    }],
    env: ENV,
  });
  assert.equal(corrected30004.ok, true);

  const reliable = buildCheckoutParcelFromCatalog({
    items: [{
      productId: 4260,
      sku: "17804",
      quantity: 1,
      weight: 20,
      weightUnit: "g",
      dimensions: { length: 14, breadth: 1, height: 1, unit: "cm" },
    }],
    env: ENV,
  });
  assert.equal(reliable.ok, true);
  assert.equal(reliable.chargeableWeightGrams, 70);
});

test("prepared live path blocks overweight and unmeasured carts", async () => {
  const overweight = await evaluateCheckoutCartWeight({
    items: [{
      productId: 343,
      quantity: 1,
      weight: 200,
      weightUnit: "g",
      dimensions: { length: 270, breadth: 89, height: 31, unit: "cm" },
    }],
    env: ENV,
  });
  assert.equal(overweight.allowed, false);
  assert.equal(overweight.reason, CHECKOUT_WEIGHT_LIMIT_EXCEEDED);
  assert.throws(() => assertCheckoutWeightLimit(overweight), /20 kg/);

  const unmeasured = await evaluateCheckoutCartWeight({
    items: [{ productId: 5920, quantity: 1, weight: null, dimensions: null }],
    env: ENV,
  });
  assert.equal(unmeasured.chargeableWeightGrams, null);
  assert.notEqual(unmeasured.chargeableWeightGrams, 0);

  const invalid = await evaluateCheckoutCartWeight({
    items: [{
      productId: 4523,
      quantity: 1,
      weight: 20,
      weightUnit: "g",
      dimensions: { length: 0, breadth: 2, height: 2, unit: "cm" },
    }],
    env: ENV,
  });
  assert.equal(invalid.chargeableWeightGrams, null);
  const invalidParcel = buildCheckoutParcelFromCatalog({
    items: [{
      productId: 4523,
      quantity: 1,
      weight: 20,
      weightUnit: "g",
      dimensions: { length: 0, breadth: 2, height: 2, unit: "cm" },
    }],
    env: ENV,
  });
  assert.equal(invalidParcel.ok, false);
  assert.equal(invalidParcel.reason, "dimensions_invalid");

  const liveUnmeasuredQuote = {
    deliveryMethod: "Standard",
    commercialShippingRequired: true,
    liveCheckoutShipping: true,
    shippingStatus: "pending_measurement",
    shippingVerified: false,
    shippingQuoteRequired: true,
    courierCharge: null,
    customerShipping: null,
  };
  assert.throws(
    () => assertCheckoutShippingPaymentAllowed(liveUnmeasuredQuote, ENV),
    /shipping/i
  );

  const liveOverweightQuote = {
    deliveryMethod: "Standard",
    commercialShippingRequired: true,
    liveCheckoutShipping: true,
    shippingStatus: "verified",
    shippingVerified: true,
    shippingQuoteRequired: false,
    courierCharge: 3539.59,
    customerShipping: 3539.59,
  };
  assert.throws(() => assertCheckoutWeightLimit(overweight), /reduce product quantities/);
  assert.equal(assessChargeableWeightLimit(20000).ok, true);
  assert.equal(assessChargeableWeightLimit(20001).ok, false);
  assert.equal(liveOverweightQuote.shippingStatus, "verified");

  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, true);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, true);
});

test("activation remains owner-gated and kill-switch rollback stays available", () => {
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, true);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, true);
  assert.equal(checkoutShippingIntegrationEnabled({
    DELHIVERY_CHECKOUT_ENABLED: "false",
    DELHIVERY_CHECKOUT_ACTIVATE: "false",
  }), false);
  assert.equal(isCheckoutShippingGateClosed({
    [DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED_ENV]: "true",
  }), true);
  assert.equal(checkoutShippingIntegrationEnabled({
    DELHIVERY_CHECKOUT_ENABLED: "false",
    DELHIVERY_CHECKOUT_ACTIVATE: "false",
    [DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED_ENV]: "true",
  }), false);
  assert.equal(checkoutShippingIntegrationEnabled({
    DELHIVERY_CHECKOUT_ENABLED: "true",
    [DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED_ENV]: "true",
  }), false);

  const closure = describeCheckoutShippingClosure({
    DELHIVERY_CHECKOUT_ENABLED: "false",
    DELHIVERY_CHECKOUT_ACTIVATE: "false",
  });
  assert.equal(closure.activationEnabled, true);
  assert.equal(closure.executionEnabled, true);
  assert.equal(closure.liveEnabled, false);
  assert.match(closure.immediate, /DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED=true/);
  assert.match(closure.immediate, /No code redeploy required/);
  assert.match(closure.durable, /ACTIVATION_ENABLED and DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED to false/);
});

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
          eligible_pins: PIN_SETTINGS.eligible_pins,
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

const LIVE_ENV = {
  ...ENV,
  DELHIVERY_CHECKOUT_ENABLED: "1",
  DELHIVERY_CHECKOUT_SHIPPING_VERIFICATION_TEST: "1",
  DELHIVERY_ORIGIN_PIN: "122011",
};

const LIVE_CUSTOMER = {
  state: "Uttar Pradesh",
  city: "Ghaziabad",
  zipCode: "122001",
  phoneNumber: "9811111111",
};

const THRESHOLD_PRODUCT = {
  id: 1813,
  sku: "12767",
  name: "Threshold item",
  price: 1500,
  stock_quantity: 5,
  gst_inclusive: 1,
  category_id: null,
  status: "Active",
  deleted_at: null,
  product_weight: 100,
  product_weight_unit: "g",
  product_dimensions: JSON.stringify({ length: 16, breadth: 2, height: 2, unit: "cm" }),
};

function packagingRepository() {
  return {
    async listAllPackaging() {
      return [];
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

function mockDiscounts(t) {
  t.mock.method(db, "query", (sql, values, callback) => {
    if (typeof values === "function") callback = values;
    if (/^\s*SELECT\b/i.test(sql) && /\bdiscounts\b/i.test(sql)) return callback(null, []);
    callback(new Error("Unexpected discount query: " + sql));
  });
}

async function liveQuote(product, extras = {}) {
  return buildCheckoutQuote({
    items: [{ productId: product.id, quantity: extras.quantity || 1 }],
    customer: extras.customer || LIVE_CUSTOMER,
    deliveryMethod: "Standard",
    paymentMethod: extras.paymentMethod || "Full Online",
  }, connectionFor(product), {
    env: extras.env || LIVE_ENV,
    checkoutShippingLive: true,
    packagingRepository: packagingRepository(),
    quoteProvider: extras.quoteProvider,
    now: () => 1_700_000_000_000,
    serviceabilityEvidence: extras.serviceabilityEvidence,
  });
}

function liveEvidence(pin = "122001") {
  const nowMs = 1_700_000_000_000;
  return assessServiceabilityEvidence({
    source: "injected-evidence",
    checkedAt: new Date(nowMs).toISOString(),
    originPin: "122011",
    destinationPin: pin,
    paymentMode: "prepaid",
    expiresAt: new Date(nowMs + 15 * 60 * 1000).toISOString(),
    prepaid: true,
    embargo: false,
    temporaryRestriction: false,
  }, {
    originPin: "122011",
    destinationPin: pin,
    nowMs,
  }).evidence;
}

test("closed-gate checkout disables COD for PIN 201103 and keeps Full Online", async (t) => {
  mockDiscounts(t);
  await withRazorpayEnv(async () => {
    const blocked = await buildCheckoutQuote({
      items: [{ productId: 1813, quantity: 1 }],
      customer: { ...LIVE_CUSTOMER, zipCode: "201103" },
      deliveryMethod: "Standard",
      paymentMethod: "Full COD",
    }, connectionFor(THRESHOLD_PRODUCT), { env: ENV });
    assert.equal(blocked.shippingStatus, "legacy_flat");
    assert.equal(blocked.paymentOptions.fullCod.enabled, false);
    assert.equal(blocked.paymentOptions.partialCod.enabled, false);
    assert.equal(blocked.paymentOptions.fullOnline.enabled, true);
    assert.equal(blocked.paymentOptions.porter.available, true);

    const allowed = await buildCheckoutQuote({
      items: [{ productId: 1813, quantity: 1 }],
      customer: LIVE_CUSTOMER,
      deliveryMethod: "Standard",
      paymentMethod: "Full COD",
    }, connectionFor(THRESHOLD_PRODUCT), { env: ENV });
    assert.equal(allowed.shippingStatus, "legacy_flat");
    assert.equal(allowed.paymentOptions.fullCod.enabled, true);
    assert.equal(allowed.paymentOptions.fullOnline.enabled, true);

    const closedKnownIncorrect = await buildCheckoutQuote({
      items: [{ productId: 425, quantity: 1 }],
      customer: LIVE_CUSTOMER,
      deliveryMethod: "Standard",
      paymentMethod: "Full Online",
    }, connectionFor({
      ...THRESHOLD_PRODUCT,
      id: 425,
      sku: "30004",
      price: 25,
      product_weight: 131,
      product_dimensions: JSON.stringify({ length: 16, breadth: 2, height: 2, unit: "cm" }),
    }), { env: ENV });
    assert.equal(closedKnownIncorrect.shippingStatus, "legacy_flat");
    assert.equal(closedKnownIncorrect.paymentOptions.fullOnline.enabled, true);

    const runtimeOff = {
      ...ENV,
      DELHIVERY_CHECKOUT_ENABLED: "false",
      DELHIVERY_CHECKOUT_ACTIVATE: "false",
    };
    const closedRuntime = await buildCheckoutQuote({
      items: [{ productId: 1813, quantity: 1 }],
      customer: LIVE_CUSTOMER,
      deliveryMethod: "Standard",
      paymentMethod: "Full Online",
    }, connectionFor(THRESHOLD_PRODUCT), { env: runtimeOff });
    assert.equal(closedRuntime.shippingStatus, "legacy_flat");
    assert.equal(Number(closedRuntime.shippingFee), 0);
    assert.equal(closedRuntime.paymentOptions.fullOnline.enabled, true);
    assert.equal(closedRuntime.paymentOptions.fullCod.enabled, true);

    const rollbackQuote = await buildCheckoutQuote({
      items: [{ productId: 1813, quantity: 1 }],
      customer: LIVE_CUSTOMER,
      deliveryMethod: "Standard",
      paymentMethod: "Full Online",
    }, connectionFor(THRESHOLD_PRODUCT), {
      env: {
        ...runtimeOff,
        DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED: "true",
      },
    });
    assert.equal(rollbackQuote.shippingStatus, "legacy_flat");
    assert.equal(Number(rollbackQuote.shippingFee), 0);
    assert.equal(rollbackQuote.paymentOptions.fullOnline.enabled, true);
    assert.equal(rollbackQuote.paymentOptions.fullCod.enabled, true);
  });
});

test("unavailable live delivery quotes cannot create orders", async (t) => {
  mockDiscounts(t);
  await withRazorpayEnv(async () => {
    const unserviceableQuote = await liveQuote(THRESHOLD_PRODUCT, {
      customer: { ...LIVE_CUSTOMER, zipCode: "201103" },
      quoteProvider: createMockCheckoutQuoteProvider({
        surface: { prepaidServiceable: false, reason: "pin_blocked" },
      }),
    });
    assert.equal(unserviceableQuote.commercialShippingRequired, true);
    assert.equal(unserviceableQuote.commercialShippingActive, false);
    assert.equal(unserviceableQuote.shippingStatus, "unserviceable");
    assert.equal(unserviceableQuote.paymentOptions.fullOnline.enabled, false);
    assert.equal(unserviceableQuote.paymentOptions.fullCod.enabled, false);
    assert.equal(unserviceableQuote.paymentOptions.partialCod.enabled, false);
    assert.throws(() => assertCheckoutShippingPaymentAllowed(unserviceableQuote, LIVE_ENV), /shipping/i);
    assert.throws(
      () => assertCheckoutPaymentReconciliation(
        unserviceableQuote,
        { paymentMethod: "Full Online", amount: unserviceableQuote.totalAmount },
        LIVE_ENV
      ),
      (error) => error.statusCode === 422 && Boolean(error.code)
    );
    assert.throws(
      () => assertCapturedQuote({
        quote: unserviceableQuote,
        paymentMethod: "Full COD",
        codDue: unserviceableQuote.totalAmount,
        amountPaid: 0,
      }),
      /Cash on Delivery is currently unavailable/
    );

    const missingQuote = await liveQuote({
      ...THRESHOLD_PRODUCT,
      id: 5920,
      sku: "40457",
      product_weight: null,
      product_dimensions: null,
    });
    assert.equal(missingQuote.shippingStatus, "pending_measurement");
    assert.equal(missingQuote.chargeableWeightGrams, null);
    assert.equal(missingQuote.paymentOptions.fullOnline.enabled, false);
    assert.throws(() => assertCheckoutShippingPaymentAllowed(missingQuote, LIVE_ENV), /shipping/i);
    assert.throws(
      () => assertCheckoutPaymentReconciliation(
        missingQuote,
        { paymentMethod: "Full Online", amount: missingQuote.totalAmount },
        LIVE_ENV
      ),
      (error) => error.statusCode === 422 && Boolean(error.code)
    );

    const invalidQuote = await liveQuote({
      ...THRESHOLD_PRODUCT,
      id: 4523,
      sku: "30613",
      product_weight: 20,
      product_dimensions: JSON.stringify({ length: 0, breadth: 2, height: 2, unit: "cm" }),
    });
    assert.equal(invalidQuote.shippingStatus, "pending_measurement");
    assert.equal(invalidQuote.paymentOptions.fullOnline.enabled, false);
    assert.throws(() => assertCheckoutShippingPaymentAllowed(invalidQuote, LIVE_ENV), /shipping/i);

    const knownIncorrectQuote = await liveQuote({
      ...THRESHOLD_PRODUCT,
      id: 425,
      sku: "30004",
      product_weight: 131,
      product_dimensions: JSON.stringify({ length: 16, breadth: 2, height: 2, unit: "cm" }),
    });
    assert.equal(knownIncorrectQuote.shippingStatus, "pending_measurement");
    assert.equal(knownIncorrectQuote.chargeableWeightGrams, null);
    assert.equal(knownIncorrectQuote.paymentOptions.fullOnline.enabled, false);
    assert.throws(() => assertCheckoutShippingPaymentAllowed(knownIncorrectQuote, LIVE_ENV), /shipping/i);

    const overweightQuote = await liveQuote({
      id: 343,
      sku: "20515",
      name: "Book rack",
      price: 680,
      stock_quantity: 2,
      gst_inclusive: 1,
      category_id: null,
      status: "Active",
      deleted_at: null,
      product_weight: 200,
      product_weight_unit: "g",
      product_dimensions: JSON.stringify({ length: 270, breadth: 89, height: 31, unit: "cm" }),
    }, {
      quoteProvider: createMockCheckoutQuoteProvider({
        surface: {
          prepaidServiceable: true,
          chargeRecord: {
            charge_DL: 3000,
            gross_amount: 3000,
            total_amount: 3539.59,
            tax_data: { IGST: 539.59 },
            zone: "C",
            charged_weight: 148986,
          },
        },
      }),
      serviceabilityEvidence: liveEvidence("122001"),
    });
    assert.equal(overweightQuote.weightLimit.allowed, false);
    assert.throws(() => assertCheckoutWeightLimit(overweightQuote.weightLimit), /20 kg/);
  });

  const root = path.dirname(fileURLToPath(import.meta.url));
  const checkout = fs.readFileSync(path.join(root, "../controllers/checkout.controller.js"), "utf8");
  const commerce = fs.readFileSync(path.join(root, "../services/commerce.service.js"), "utf8");
  const orders = fs.readFileSync(path.join(root, "../controllers/order.controller.js"), "utf8");
  assert.match(checkout, /assertShippingReadyForPayment/);
  assert.match(checkout, /createCodOrder/);
  assert.match(checkout, /createRazorpayOrder/);
  assert.match(checkout, /if \(!quoted\.paymentOptions\.fullCod\.enabled\)/);
  assert.match(checkout, /if \(!option\.enabled\)/);
  assert.match(commerce, /assertCheckoutWeightLimit\(quote\?\.weightLimit\)/);
  assert.match(commerce, /assertCapturedQuote\(\{ quote, paymentMethod, codDue, amountPaid \}\)/);
  assert.match(orders, /pinIsCodEligible/);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, true);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, true);
});
