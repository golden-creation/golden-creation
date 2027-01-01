import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import db from "../config/db.js";
import { deductQuoteStock } from "../services/commerce.service.js";
import { checkoutShippingLiveForCart } from "../services/delhivery-checkout-shipping-pilot-scope.js";
import {
  APPROVED_MAX_CONTRIBUTION_RUPEES,
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  checkoutShippingIntegrationEnabled,
  splitConfirmedShippingContribution,
} from "../services/delhivery-shipping-policy.js";
import { describeOrderShippingMetadata } from "../services/order-shipping-columns.js";
import {
  presentOrderShipping,
  presentStoredOrderShipping,
  summarizeStoredOrderShipping,
} from "../services/order-shipping-snapshot.js";
import { formatSequentialOrderNo } from "../services/sequential-order.service.js";
import { buildPaymentPlan } from "../services/payment-policy.js";
import { MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS } from "../services/checkout-weight-limit.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const checkoutSource = fs.readFileSync(path.join(root, "backend/controllers/checkout.controller.js"), "utf8");
const adminSource = fs.readFileSync(path.join(root, "backend/controllers/admin-modules.controller.js"), "utf8");
const commerceAdminSource = fs.readFileSync(path.join(root, "backend/controllers/commerce-admin.controller.js"), "utf8");
const commerceSource = fs.readFileSync(path.join(root, "backend/services/commerce.service.js"), "utf8");

const PILOT_ORDER = {
  id: 138,
  order_number: "138",
  sequential_order_no: 35,
  shipping_fee: "42.01",
  shipping_mode: null,
  estimated_courier_charge: null,
  shipping_contribution: null,
  shipping_coupon_discount: null,
  shipping_threshold: null,
  shipping_cap: null,
  quote_snapshot: JSON.stringify({
    shippingSnapshot: {
      mode: "surface",
      courierTotal: "42.01",
      gcContribution: "0.00",
      customerShipping: "42.01",
    },
  }),
};

test("Razorpay verify and COD confirmation both return the stored sequential order number", () => {
  assert.equal(formatSequentialOrderNo(35), "35");
  assert.match(checkoutSource, /sequentialOrderNo: formatSequentialOrderNo\(order\.sequential_order_no\)/);
  assert.match(checkoutSource, /function codOrderResponse/);
  assert.equal((checkoutSource.match(/sequentialOrderNo: formatSequentialOrderNo\(order\.sequential_order_no\)/g) || []).length >= 2, true);
});

test("NULL shipping columns fall back to the stored quote snapshot without rewriting the order", () => {
  const described = describeOrderShippingMetadata(PILOT_ORDER);
  assert.equal(described.fields.shipping_mode, "surface");
  assert.equal(described.fields.estimated_courier_charge, "42.01");
  assert.equal(described.fields.shipping_contribution, "0.00");
  assert.equal(described.customerShipping, "42.01");
  assert.equal(described.snapshotUsed, true);
  assert.equal(described.rewritesHistoricalOrder, false);
  assert.equal(PILOT_ORDER.shipping_mode, null);
  assert.equal(PILOT_ORDER.estimated_courier_charge, null);
  assert.match(adminSource, /quote_snapshot/);
  assert.equal(adminSource.includes("COALESCE(shipping_mode"), false);
  assert.match(commerceAdminSource, /quote_snapshot/);
});

test("admin and finance readers use customer shipping once and keep courier charges separate", () => {
  const presented = presentOrderShipping(PILOT_ORDER, []);
  assert.equal(presented.estimatedCourierCharge, 42.01);
  assert.equal(presented.gcContribution, 0);
  assert.equal(presented.customerShippingCollected, 42.01);
  assert.equal(presented.customerShipping, 42.01);
  assert.equal(presented.doubleCountedShipping, false);
  assert.equal(presented.unavailable, false);
  const publicOrder = presentStoredOrderShipping(PILOT_ORDER);
  assert.equal(publicOrder.estimated_courier_charge, "42.01");
  assert.equal(publicOrder.quote_snapshot, undefined);
  const summary = summarizeStoredOrderShipping([PILOT_ORDER, {
    shipping_fee: "99.00",
    shipping_mode: null,
    estimated_courier_charge: null,
    shipping_contribution: null,
    quote_snapshot: null,
  }]);
  assert.equal(summary.customerShippingCollected, 141.01);
  assert.equal(summary.estimatedCourierCharge, 42.01);
  assert.equal(summary.gcContribution, 0);
  assert.equal(summary.recordedOrders, 1);
  assert.equal(summary.unavailableOrders, 1);
  assert.equal(summary.doubleCountedShipping, false);
  assert.equal(summary.rewritesHistoricalOrder, false);
});

test("legacy orders without a shipping snapshot stay unavailable and are not rewritten", () => {
  const legacy = {
    shipping_fee: "99.00",
    shipping_mode: null,
    estimated_courier_charge: null,
    shipping_contribution: null,
    quote_snapshot: "{}",
  };
  const described = describeOrderShippingMetadata(legacy);
  assert.equal(described.shippingRecorded, false);
  assert.equal(presentOrderShipping(legacy, []).unavailable, true);
});

test("variant stock deduction does not also deduct parent product stock", async () => {
  const calls = [];
  const connection = {
    query(sql, values, callback) {
      calls.push({ sql, values });
      callback(null, { affectedRows: 1 });
    },
  };
  await deductQuoteStock(connection, [{
    productName: "Flair Ezee Click Ball Pen 0.7 mm",
    stockLines: [{ productId: 4260, variantId: 186, quantity: 1 }],
  }]);
  assert.equal(calls.length, 1);
  assert.match(calls[0].sql, /UPDATE product_variants SET stock=stock-\?/);
  assert.deepEqual(calls[0].values, [1, 186, 1]);
  assert.equal(calls.some((call) => /UPDATE products SET stock_quantity/.test(call.sql)), false);
  assert.match(commerceSource, /UPDATE product_variants SET stock=stock-\?/);
});

test("prepared global rollout lifts the SKU restriction while source gates stay off in production", () => {
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  assert.equal(checkoutShippingIntegrationEnabled({ DELHIVERY_CHECKOUT_ENABLED: "true" }), false);
  assert.equal(checkoutShippingLiveForCart({
    items: [{ productId: 5173, sku: "30203" }],
    integrationEnabled: true,
    customerId: 200,
  }), true);
  assert.equal(checkoutShippingLiveForCart({
    items: [{ productId: 5173, sku: "30203" }],
    restrictedPilotEnabled: true,
    customerId: 161,
    env: { DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID: "161" },
  }), false);
});

test("confirmed contribution, 20 kg limit and all payment modes stay in place", () => {
  assert.equal(APPROVED_MAX_CONTRIBUTION_RUPEES, "99.00");
  assert.equal(MAX_CHECKOUT_CHARGEABLE_WEIGHT_GRAMS, 20000);
  const below = splitConfirmedShippingContribution({ merchandise: "1000.00", shippingCharge: "42.01" });
  const above = splitConfirmedShippingContribution({ merchandise: "1000.01", shippingCharge: "150.00" });
  assert.equal(below.gcContribution, "0.00");
  assert.equal(below.customerShipping, "42.01");
  assert.equal(above.gcContribution, "99.00");
  assert.equal(above.customerShipping, "51.00");
  const settings = {
    full_cod_enabled: 1,
    partial_cod_enabled: 1,
    porter_enabled: 1,
    eligible_pins: "122001",
  };
  const items = [{ lineTotal: 1500, gstInclusive: true }];
  const online = buildPaymentPlan({
    lines: [{ productId: 1, name: "Item", quantity: 1, lineTotal: 1500 }],
    shippingFee: 51,
    taxAmount: 0,
    settings,
    pin: "122001",
    razorpayConfigured: true,
  });
  const cod = buildPaymentPlan({
    lines: [{ productId: 1, name: "Item", quantity: 1, lineTotal: 1500 }],
    shippingFee: 51,
    taxAmount: 0,
    settings,
    pin: "122001",
    razorpayConfigured: true,
  });
  const partial = buildPaymentPlan({
    lines: [{ productId: 1, name: "Item", quantity: 1, lineTotal: 3500 }],
    shippingFee: 51,
    taxAmount: 0,
    settings,
    pin: "122001",
    razorpayConfigured: true,
  });
  assert.equal(online.fullOnline.enabled, true);
  assert.equal(cod.fullCod.enabled, true);
  assert.equal(partial.partialCod.enabled, true);
});

test.after(() => {
  db.end(() => {});
});
