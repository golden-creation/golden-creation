import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import db from "../config/db.js";
import { checkoutShippingPilotQuoteRateLimit } from "../middleware/rate-limit.js";
import { buildCheckoutQuote } from "../services/commerce.service.js";
import {
  assertCheckoutPaymentReconciliation,
  createMockCheckoutQuoteProvider,
  verifyCheckoutShippingQuote,
} from "../services/delhivery-checkout-quote.js";
import { assessServiceabilityEvidence } from "../services/delhivery-surface-checkout-provider.js";
import {
  previewCheckoutShippingPilotPayment,
  previewCheckoutShippingPilotQuote,
} from "../services/delhivery-checkout-shipping-pilot-preview.js";
import {
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
} from "../services/delhivery-shipping-policy.js";

const ENV = {
  DELHIVERY_CHECKOUT_ENABLED: "false",
  DELHIVERY_ENV: "production",
  DELHIVERY_ORIGIN_PIN: "122011",
  DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID: "41",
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
  emptyWeight: 2150,
  dimensionUnit: "cm",
  weightUnit: "g",
  status: "active",
  measurementStatus: "unverified",
  measurementVersion: 3,
};

const CUSTOMER = {
  state: "West Bengal",
  city: "Bally",
  zipCode: "711106",
  phoneNumber: "9811111111",
};

const APPROVED_CUSTOMER_ID = 41;
const checkoutRoutesSource = fs.readFileSync(fileURLToPath(new URL("../routes/checkout.routes.js", import.meta.url)), "utf8");
const customerRoutesSource = fs.readFileSync(fileURLToPath(new URL("../routes/customer.routes.js", import.meta.url)), "utf8");
const checkoutControllerSource = fs.readFileSync(fileURLToPath(new URL("../controllers/checkout.controller.js", import.meta.url)), "utf8");

function productRow(overrides = {}) {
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
    ...overrides,
  };
}

function connectionFor(products) {
  return {
    query(sql, values, callback) {
      if (typeof values === "function") callback = values;
      if (/FROM products p\b/i.test(sql)) {
        const productId = Number(Array.isArray(values) ? values[1] : 0);
        const row = products.find((item) => Number(item.id) === productId) || products[0];
        return callback(null, row ? [row] : []);
      }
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
          empty_weight: 2150,
          dimension_unit: "cm",
          weight_unit: "g",
          status: "active",
          measurement_status: "unverified",
          measurement_version: 3,
          row_version: 1,
        }]);
      }
      callback(new Error("Unexpected query: " + sql));
    },
  };
}

function packagingRepository(rows = [PACKAGING]) {
  return {
    async listAllPackaging() {
      return rows;
    },
  };
}

function quoteProvider(calls) {
  const inner = createMockCheckoutQuoteProvider({
    surface: {
      prepaidServiceable: true,
      chargeRecord: {
        charge_DL: 193.45,
        gross_amount: 193.45,
        total_amount: 228.27,
        tax_data: { IGST: 34.82 },
        zone: "C2",
        charged_weight: 2170,
      },
    },
    express: {
      prepaidServiceable: true,
      chargeRecord: {
        charge_DL: 302.24,
        gross_amount: 302.24,
        total_amount: 356.64,
        tax_data: { IGST: 54.4 },
        zone: "C",
        charged_weight: 2170,
      },
    },
  });
  return async (request) => {
    calls.count += 1;
    return inner(request);
  };
}

function mockDiscounts(t) {
  t.mock.method(db, "query", (sql, values, callback) => {
    if (typeof values === "function") callback = values;
    if (/\bdiscounts\b/i.test(sql)) return callback(null, []);
    callback(new Error("Unexpected discount query: " + sql));
  });
}

function serviceabilityEvidence(pin = CUSTOMER.zipCode, overrides = {}) {
  const nowMs = 1_700_000_000_000;
  return {
    source: "injected-evidence",
    checkedAt: new Date(nowMs).toISOString(),
    originPin: "122011",
    destinationPin: pin,
    paymentMode: "prepaid",
    expiresAt: new Date(nowMs + 15 * 60 * 1000).toISOString(),
    prepaid: true,
    embargo: false,
    temporaryRestriction: false,
    ...overrides,
  };
}

function previewOptions(overrides = {}) {
  const calls = overrides.calls || { count: 0 };
  return {
    authenticatedCustomer: true,
    customerId: APPROVED_CUSTOMER_ID,
    approvedCustomerId: APPROVED_CUSTOMER_ID,
    quoteProvider: quoteProvider(calls),
    packagingRepository: packagingRepository(),
    env: ENV,
    now: () => 1_700_000_000_000,
    serviceabilityEvidence: assessServiceabilityEvidence(serviceabilityEvidence(), {
      originPin: "122011",
      destinationPin: CUSTOMER.zipCode,
      nowMs: 1_700_000_000_000,
    }).evidence,
    calls,
    ...overrides,
    quoteProvider: overrides.quoteProvider || quoteProvider(calls),
  };
}

test("private pilot quote routes require customer auth and dedicated rate limiting", () => {
  assert.match(checkoutRoutesSource, /router\.post\(\s*"\/pilot-quote"/);
  assert.match(checkoutRoutesSource, /requireCustomer/);
  assert.match(checkoutRoutesSource, /pilotQuoteRateLimit/);
  assert.match(customerRoutesSource, /router\.use\(requireCustomer\)/);
  assert.match(customerRoutesSource, /\/checkout\/pilot-quote", pilotQuoteRateLimit/);
  assert.match(checkoutRoutesSource, /pilot-payment-preview/);
  assert.match(customerRoutesSource, /\/checkout\/pilot-payment-preview", pilotQuoteRateLimit/);
  assert.match(checkoutControllerSource, /customerId: Number\(req\.customer\?\.id\) \|\| 0/);
  assert.match(checkoutControllerSource, /readPrivatePilotQuoteTransport/);
  assert.match(checkoutControllerSource, /serviceabilityProvider: transport\.serviceabilityProvider/);
  assert.match(checkoutControllerSource, /paymentAmount: quote\.totalAmount/);
  assert.match(checkoutControllerSource, /assertConfirmedCheckoutPayable/);
  assert.match(checkoutControllerSource, /beginCheckoutAttempt/);
  assert.match(checkoutControllerSource, /createHmac\("sha256"/);
  assert.match(checkoutControllerSource, /applyCapturedPayment/);
  assert.equal(checkoutControllerSource.includes("approvedCustomerId: req.body"), false);
  assert.match(checkoutRoutesSource, /router\.post\("\/quote", \.\.\.customerCheckout\(createCheckoutQuote\)\)/);
  assert.match(checkoutRoutesSource, /router\.post\("\/payments\/razorpay\/order", \.\.\.customerCheckout\(createRazorpayOrder\)\)/);
  assert.match(checkoutRoutesSource, /router\.post\("\/payments\/razorpay\/verify", requireCustomer, verifyRazorpayPayment\)/);
});

test("unauthorized customers cannot access the pilot or trigger live provider quotes", async () => {
  const unauthenticated = { count: 0 };
  await assert.rejects(
    () => previewCheckoutShippingPilotQuote({
      items: [{ productId: 4260, quantity: 1 }],
      customer: CUSTOMER,
    }, connectionFor([productRow()]), previewOptions({
      authenticatedCustomer: false,
      calls: unauthenticated,
    })),
    (error) => error.statusCode === 401
  );
  assert.equal(unauthenticated.count, 0);

  const otherCustomer = { count: 0 };
  await assert.rejects(
    () => previewCheckoutShippingPilotQuote({
      items: [{ productId: 4260, quantity: 1 }],
      customer: CUSTOMER,
      customerId: APPROVED_CUSTOMER_ID,
      userId: APPROVED_CUSTOMER_ID,
    }, connectionFor([productRow()]), previewOptions({
      customerId: 99,
      calls: otherCustomer,
    })),
    (error) => error.statusCode === 403 && error.reason === "customer_not_authorized"
  );
  assert.equal(otherCustomer.count, 0);

  const unconfigured = { count: 0 };
  await assert.rejects(
    () => previewCheckoutShippingPilotQuote({
      items: [{ productId: 4260, quantity: 1 }],
      customer: CUSTOMER,
    }, connectionFor([productRow()]), previewOptions({
      approvedCustomerId: 0,
      env: { ...ENV, DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID: "" },
      calls: unconfigured,
    })),
    (error) => error.statusCode === 403 && error.reason === "approved_customer_unconfigured"
  );
  assert.equal(unconfigured.count, 0);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
});

test("private pilot quote rate limit blocks excess requests", () => {
  const limit = checkoutShippingPilotQuoteRateLimit({ windowMs: 1000, max: 1 });
  const req = { customer: { id: 41 }, ip: "127.0.0.1", baseUrl: "/api/checkout", path: "/pilot-quote" };
  let status = 0;
  const res = {
    set() {},
    status(code) { status = code; return this; },
    json() { return this; },
  };
  let passed = 0;
  limit(req, res, () => { passed += 1; });
  limit(req, res, () => { passed += 1; });
  assert.equal(passed, 1);
  assert.equal(status, 429);
});

test("approved test customer receives actual cart quotes separate from simulated merchandise", async (t) => {
  mockDiscounts(t);
  const calls = { count: 0 };
  const preview = await previewCheckoutShippingPilotQuote({
    items: [{ productId: 4260, quantity: 1 }],
    customer: CUSTOMER,
    shippingFee: 1,
    courierCharge: 1,
    packagingId: "TEST-BOX-001",
    chargeableWeightGrams: 1,
    merchandise: 2000,
    subtotal: 2000,
  }, connectionFor([productRow()]), previewOptions({ calls }));

  assert.equal(preview.privatePilotQuote, true);
  assert.equal(preview.approvedTestCustomer, true);
  assert.equal(preview.booksShipment, false);
  assert.equal(preview.orderCreationAllowed, false);
  assert.equal(preview.paymentInitiationAllowed, false);
  assert.equal(preview.checkoutBillingChanged, false);
  assert.equal(preview.liveCheckoutShippingEnabled, false);
  assert.equal(preview.scope.productId, 4260);
  assert.equal(preview.scope.sku, "17804");
  assert.equal(preview.packaging.id, null);
  assert.equal(preview.packaging.source, "catalog_estimate");
  assert.equal(preview.packaging.storedMeasurementsUsed, true);
  assert.equal(preview.packaging.packedDimensions.length, 14);
  assert.equal(preview.packaging.packedDimensions.width, 1);
  assert.equal(preview.packaging.packedDimensions.height, 1);
  assert.equal(preview.packagingWeightSource, "allowance");
  assert.equal(preview.actualWeightGrams, 70);
  assert.equal(preview.volumetricWeightGrams, 2.8);
  assert.equal(preview.chargeableWeightGrams, 70);
  assert.equal(preview.packagingWeightEstimate.underestimated, false);
  assert.equal(preview.packagingWeightEstimate.estimatedPackedWeightGrams, 70);
  assert.equal(calls.count, 2);

  assert.equal(preview.actualCart.source, "server_catalog");
  assert.equal(preview.actualCart.subtotal, "7.00");
  assert.equal(preview.actualCart.merchandise, "7.00");
  assert.equal(preview.actualCart.closedGateShippingFee, "99.00");
  assert.equal(preview.actualCart.surface.courierCharge, "228.27");
  assert.equal(preview.actualCart.surface.customerShipping, "228.27");
  assert.equal(preview.actualCart.surface.gcContribution, "0.00");
  assert.equal(preview.actualCart.express.courierCharge, "356.64");
  assert.equal(preview.actualCart.express.customerShipping, "356.64");
  assert.equal(preview.actualCart.express.gcContribution, "0.00");

  assert.equal(preview.simulatedMerchandise.source, "policy_examples");
  assert.deepEqual(preview.simulatedMerchandise.values, ["999.00", "1000.00", "1001.00", "2000.00"]);
  assert.equal(preview.simulatedMerchandise.surface.every((row) => row.simulated === true), true);
  assert.equal(preview.simulatedMerchandise.surface.some((row) => row.merchandise === "7.00"), false);

  const surfaceByMerchandise = Object.fromEntries(
    preview.simulatedMerchandise.surface.map((row) => [row.merchandise, row])
  );
  assert.equal(surfaceByMerchandise["999.00"].customerShipping, "228.27");
  assert.equal(surfaceByMerchandise["1000.00"].gcContribution, "0.00");
  assert.equal(surfaceByMerchandise["1001.00"].customerShipping, "129.27");
  assert.equal(surfaceByMerchandise["2000.00"].gcContribution, "99.00");

  const expressByMerchandise = Object.fromEntries(
    preview.simulatedMerchandise.express.map((row) => [row.merchandise, row])
  );
  assert.equal(expressByMerchandise["999.00"].customerShipping, "356.64");
  assert.equal(expressByMerchandise["1001.00"].customerShipping, "257.64");
  assert.equal(expressByMerchandise["2000.00"].gcContribution, "99.00");
});

test("private pilot quote refuses out-of-stock SKU 30203, mixed carts and incomplete measurements", async (t) => {
  mockDiscounts(t);
  const refused = { count: 0 };
  await assert.rejects(
    () => previewCheckoutShippingPilotQuote({
      items: [{ productId: 5173, quantity: 1 }],
      customer: CUSTOMER,
    }, connectionFor([productRow({
      id: 5173,
      sku: "30203",
      price: 2000,
      stock_quantity: 4,
      product_weight: 215,
      product_dimensions: JSON.stringify({ length: 14, breadth: 1.5, height: 1.5, unit: "cm" }),
    })]), previewOptions({ calls: refused })),
    (error) => error.statusCode === 403 && error.reason === "product_not_authorized"
  );
  assert.equal(refused.count, 0);

  await assert.rejects(
    () => previewCheckoutShippingPilotQuote({
      items: [
        { productId: 4260, quantity: 1 },
        { productId: 5173, quantity: 1 },
      ],
      customer: CUSTOMER,
    }, connectionFor([
      productRow(),
      productRow({
        id: 5173,
        sku: "30203",
        price: 2000,
        stock_quantity: 4,
        product_weight: 215,
        product_dimensions: JSON.stringify({ length: 14, breadth: 1.5, height: 1.5, unit: "cm" }),
      }),
    ]), previewOptions()),
    (error) => error.statusCode === 403
  );

  await assert.rejects(
    () => previewCheckoutShippingPilotQuote({
      items: [{ productId: 4260, quantity: 1 }],
      customer: CUSTOMER,
    }, connectionFor([productRow({ product_weight: null, product_dimensions: null })]), previewOptions()),
    (error) => error.statusCode === 422
  );
});

test("unrelated closed-gate checkout for SKU 17804 still bills legacy shipping while gates stay OFF", async (t) => {
  t.mock.method(db, "query", (sql, values, callback) => {
    if (typeof values === "function") callback = values;
    if (/^\s*SELECT\b/i.test(sql) && /\bdiscounts\b/i.test(sql)) return callback(null, []);
    callback(new Error("Unexpected discount query: " + sql));
  });

  const quote = await buildCheckoutQuote({
    items: [{ productId: 4260, quantity: 1 }],
    customer: CUSTOMER,
    deliveryMethod: "Standard",
  }, connectionFor([productRow()]), { env: ENV });

  assert.equal(quote.shippingFee, 99);
  assert.equal(quote.totalAmount, 106);
  assert.equal(quote.shippingStatus, "legacy_flat");
  assert.equal(quote.courierCharge, null);
  assert.equal(quote.booksShipment, false);
});

test("private payment preview matches server totals and Razorpay paise without creating an order", async (t) => {
  mockDiscounts(t);
  const calls = { count: 0 };
  const preview = await previewCheckoutShippingPilotPayment({
    items: [{ productId: 4260, quantity: 1 }],
    customer: CUSTOMER,
    paymentMethod: "Full Online",
  }, connectionFor([productRow()]), previewOptions({ calls }));

  assert.equal(preview.privatePilotPaymentPreview, true);
  assert.equal(preview.orderCreationAllowed, false);
  assert.equal(preview.paymentInitiationAllowed, false);
  assert.equal(preview.liveCheckoutShippingEnabled, false);
  assert.equal(preview.quoteFresh, true);
  assert.equal(preview.destinationServiceable, true);
  assert.equal(preview.customerShipping, "228.27");
  assert.equal(preview.totalAmount, "235.27");
  assert.equal(preview.razorpay.amountOnline, "235.27");
  assert.equal(preview.razorpay.amountPaise, 23527);
  assert.equal(preview.closedGateCheckout.shippingStatus, "legacy_flat");
  assert.equal(preview.closedGateCheckout.totalAmount, "106.00");
  assert.equal(preview.closedGateCheckout.amountPaise, 10600);
  assert.ok(calls.count >= 2);
});

test("private payment preview requires destination serviceability and a fresh quote", async (t) => {
  mockDiscounts(t);
  await assert.rejects(
    () => previewCheckoutShippingPilotPayment({
      items: [{ productId: 4260, quantity: 1 }],
      customer: CUSTOMER,
    }, connectionFor([productRow()]), previewOptions({
      serviceabilityEvidence: null,
      serviceabilityProvider: async () => null,
    })),
    (error) => error.statusCode === 422 && error.code === "SERVICEABILITY_UNRESOLVED"
  );

  await assert.rejects(
    () => previewCheckoutShippingPilotPayment({
      items: [{ productId: 4260, quantity: 1 }],
      customer: CUSTOMER,
    }, connectionFor([productRow()]), previewOptions({
      serviceabilityEvidence: serviceabilityEvidence(CUSTOMER.zipCode, {
        checkedAt: new Date(1_700_000_000_000 - 16 * 60 * 1000).toISOString(),
        expiresAt: new Date(1_700_000_000_000 - 60 * 1000).toISOString(),
      }),
    })),
    (error) => error.statusCode === 422 && error.code === "SERVICEABILITY_STALE"
  );

  await assert.rejects(
    () => previewCheckoutShippingPilotPayment({
      items: [{ productId: 4260, quantity: 1 }],
      customer: CUSTOMER,
    }, connectionFor([productRow()]), previewOptions({
      quoteTtlMs: -1,
    })),
    (error) => error.statusCode === 422 && error.code === "SHIPPING_QUOTE_STALE"
  );
});

test("live checkout payment path requires destination serviceability and rejects stale quotes", async (t) => {
  mockDiscounts(t);
  const liveQuoteProvider = async (request) => {
    const inner = quoteProvider({ count: 0 });
    const quoted = await inner(request);
    return {
      ...quoted,
      quotedAt: new Date(1_700_000_000_000).toISOString(),
      preserveQuotedAt: true,
      surfaceCheckoutProvider: true,
      serviceabilityEvidence: assessServiceabilityEvidence(serviceabilityEvidence(request.destinationPin), {
        originPin: "122011",
        destinationPin: request.destinationPin,
        nowMs: 1_700_000_000_000,
      }).evidence,
    };
  };

  await assert.rejects(
    () => buildCheckoutQuote({
      items: [{ productId: 4260, quantity: 1 }],
      customer: CUSTOMER,
      deliveryMethod: "Standard",
      paymentMethod: "Full Online",
    }, connectionFor([productRow()]), {
      env: ENV,
      checkoutShippingLive: true,
      customerId: APPROVED_CUSTOMER_ID,
      approvedCustomerId: APPROVED_CUSTOMER_ID,
      quoteProvider: quoteProvider({ count: 0 }),
      packagingRepository: packagingRepository(),
      now: () => 1_700_000_000_000,
    }),
    (error) => error.statusCode === 422 && error.code === "SERVICEABILITY_UNRESOLVED"
  );

  const liveQuote = await buildCheckoutQuote({
    items: [{ productId: 4260, quantity: 1 }],
    customer: CUSTOMER,
    deliveryMethod: "Standard",
    paymentMethod: "Full Online",
    shippingFee: 1,
    totalAmount: 1,
  }, connectionFor([productRow()]), {
    env: ENV,
    checkoutShippingLive: true,
    customerId: APPROVED_CUSTOMER_ID,
    approvedCustomerId: APPROVED_CUSTOMER_ID,
    quoteProvider: liveQuoteProvider,
    packagingRepository: packagingRepository(),
    now: () => 1_700_000_000_000,
    serviceabilityEvidence: assessServiceabilityEvidence(serviceabilityEvidence(), {
      originPin: "122011",
      destinationPin: CUSTOMER.zipCode,
      nowMs: 1_700_000_000_000,
    }).evidence,
  });

  assert.equal(liveQuote.commercialShippingActive, true);
  assert.equal(Number(liveQuote.courierCharge), 228.27);
  assert.equal(Number(liveQuote.customerShipping), 228.27);
  assert.equal(Number(liveQuote.shippingFee), 228.27);
  assert.equal(Number(liveQuote.totalAmount), 235.27);
  assert.equal(Number(liveQuote.paymentOptions.fullOnline.amountOnline), 235.27);
  assert.equal(liveQuote.deliveryEligible, true);
  assert.equal(liveQuote.serviceabilityEvidence.destinationPin, CUSTOMER.zipCode);
  assert.notEqual(Number(liveQuote.shippingFee), 99);
  const freshQuoteCheck = verifyCheckoutShippingQuote(liveQuote, {
    cartItems: liveQuote.items,
    merchandise: liveQuote.discountedSubtotal,
    discountAmount: liveQuote.discountAmount,
    destinationPin: CUSTOMER.zipCode,
    mode: liveQuote.shippingMode,
    chargeableWeightGrams: liveQuote.chargeableWeightGrams,
    providerTotal: liveQuote.providerTotal,
    customerCharge: liveQuote.customerShipping,
    paymentMode: "prepaid",
  }, { ...ENV, DELHIVERY_CHECKOUT_ENABLED: "true" }, 1_700_000_000_000);
  assert.equal(freshQuoteCheck.ok, true, freshQuoteCheck.reason);
  const restrictedFreshQuoteCheck = verifyCheckoutShippingQuote(liveQuote, {
    cartItems: liveQuote.items,
    merchandise: liveQuote.discountedSubtotal,
    discountAmount: liveQuote.discountAmount,
    destinationPin: CUSTOMER.zipCode,
    mode: liveQuote.shippingMode,
    chargeableWeightGrams: liveQuote.chargeableWeightGrams,
    providerTotal: liveQuote.providerTotal,
    customerCharge: liveQuote.customerShipping,
    paymentMode: "prepaid",
  }, ENV, 1_700_000_000_000);
  assert.equal(restrictedFreshQuoteCheck.ok, true, restrictedFreshQuoteCheck.reason);
  assert.equal(String(liveQuote.volumetricDivisor), "5000");
  const staleQuoteCheck = verifyCheckoutShippingQuote(liveQuote, {
    cartItems: liveQuote.items,
    merchandise: liveQuote.discountedSubtotal,
    discountAmount: liveQuote.discountAmount,
    destinationPin: CUSTOMER.zipCode,
    paymentMode: "prepaid",
  }, { ...ENV, DELHIVERY_CHECKOUT_ENABLED: "true" }, 1_700_000_000_000 + 16 * 60 * 1000);
  assert.equal(staleQuoteCheck.ok, false);
  assert.equal(
    ["expired_quote", "serviceability_expired"].includes(staleQuoteCheck.reason),
    true,
    staleQuoteCheck.reason
  );
  assert.equal(
    assertCheckoutPaymentReconciliation(liveQuote, {
      paymentMethod: "Full Online",
      amountOnline: 235.27,
      nowMs: 1_700_000_000_000,
    }, { ...ENV, DELHIVERY_CHECKOUT_ENABLED: "true" }).ok,
    true
  );
  assert.throws(
    () => assertCheckoutPaymentReconciliation(liveQuote, {
      paymentMethod: "Full Online",
      amountOnline: 106,
      nowMs: 1_700_000_000_000,
    }, { ...ENV, DELHIVERY_CHECKOUT_ENABLED: "true" }),
    (error) => error.code === "PAYMENT_AMOUNT_MISMATCH"
  );
});

test("unauthorized customers cannot request the private payment preview", async () => {
  const otherCustomer = { count: 0 };
  await assert.rejects(
    () => previewCheckoutShippingPilotPayment({
      items: [{ productId: 4260, quantity: 1 }],
      customer: CUSTOMER,
    }, connectionFor([productRow()]), previewOptions({
      customerId: 99,
      calls: otherCustomer,
    })),
    (error) => error.statusCode === 403 && error.reason === "customer_not_authorized"
  );
  assert.equal(otherCustomer.count, 0);
});
