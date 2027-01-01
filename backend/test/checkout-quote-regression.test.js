import test from "node:test";
import assert from "node:assert/strict";
import db from "../config/db.js";
import { buildCheckoutQuote } from "../services/commerce.service.js";

for (const scenario of [
  { subtotal: 220, shipping: 99, total: 319 },
  { subtotal: 1000, shipping: 0, total: 1000 },
  { subtotal: 1320, shipping: 0, total: 1320 },
]) {
  test(`Legacy checkout subtotal ${scenario.subtotal}`, async (t) => {
    t.mock.method(db, "query", (sql, values, callback) => {
      if (typeof values === "function") callback = values;

      if (/^\s*SELECT\b/i.test(sql) && /\bdiscounts\b/i.test(sql)) {
        return callback(null, []);
      }

      callback(new Error("Unexpected discount query: " + sql));
    });

    const connection = {
      query(sql, values, callback) {
        let rows;

        if (/FROM products p\b/i.test(sql)) {
          rows = [{
            id: 1,
            sku: "TEST-PEN",
            name: "Test Pen",
            price: scenario.subtotal,
            stock_quantity: 100,
            gst_inclusive: 1,
            category_id: null,
            status: "Active",
            deleted_at: null,
            product_weight: 100,
            product_weight_unit: "g",
            product_dimensions: { length: 8, width: 6, height: 4, unit: "cm" },
          }];
        } else if (/FROM packaging_master\b/i.test(sql)) {
          rows = [{
            id: "BOX-S",
            name: "Small box",
            inner_length: 18,
            inner_width: 12,
            inner_height: 8,
            outer_length: 20,
            outer_width: 15,
            outer_height: 10,
            empty_weight: 20,
            dimension_unit: "cm",
            weight_unit: "g",
            status: "active",
            measurement_status: "unverified",
            measurement_version: 1,
            row_version: 1,
          }];
        } else if (/FROM shipping_rules\b/i.test(sql)) {
          rows = [{
            id: 1,
            name: "Standard",
            charge: 99,
            status: "Active",
          }];
        } else if (/FROM payment_settings\b/i.test(sql)) {
          rows = [{ id: 1, porter_enabled: 0 }];
        } else if (/FROM (collection_products|shipping_rule_targets|shipping_rule_locations|discounts)\b/i.test(sql)) {
          rows = [];
        } else {
          return callback(new Error("Unexpected query: " + sql));
        }

        callback(null, rows);
      },
    };

    const quote = await buildCheckoutQuote({
      items: [{ productId: 1, quantity: 1 }],
      customer: {
        state: "Haryana",
        city: "Gurugram",
        zipCode: "122011",
        phoneNumber: "9811111111",
      },
      deliveryMethod: "Standard",
    }, connection, {
      env: {
        DELHIVERY_ENV: "production",
        DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
        DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
      },
    });

    assert.equal(quote.subtotal, scenario.subtotal);
    assert.equal(quote.shippingFee, scenario.shipping);
    assert.equal(quote.totalAmount, scenario.total);
    assert.equal(quote.shippingQuoteRequired, false);
    assert.equal(quote.shippingVerified, true);
    assert.equal(quote.shippingStatus, "legacy_flat");
    assert.equal(quote.shippingVerificationMessage, null);
    assert.equal(quote.courierCharge, null);
    assert.equal(quote.gcContribution, null);
    assert.equal(quote.customerShipping, null);
    assert.equal(quote.booksShipment, false);
    assert.equal(quote.weightLimit?.allowed, true);
  });
}

test("Closed-gate checkout still quotes legacy shipping when measurements are incomplete", async (t) => {
  t.mock.method(db, "query", (sql, values, callback) => {
    if (typeof values === "function") callback = values;
    if (/^\s*SELECT\b/i.test(sql) && /\bdiscounts\b/i.test(sql)) {
      return callback(null, []);
    }
    callback(new Error("Unexpected discount query: " + sql));
  });

  const connection = {
    query(sql, values, callback) {
      let rows;
      if (/FROM products p\b/i.test(sql)) {
        rows = [{
          id: 1,
          sku: "LEGACY-NOTEBOOK",
          name: "Legacy Notebook",
          price: 220,
          stock_quantity: 100,
          gst_inclusive: 1,
          category_id: null,
          status: "Active",
          deleted_at: null,
          product_weight: 670,
          product_weight_unit: "g",
          product_dimensions: null,
        }];
      } else if (/FROM packaging_master\b/i.test(sql)) {
        rows = [{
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
        }];
      } else if (/FROM shipping_rules\b/i.test(sql)) {
        rows = [{ id: 1, name: "Standard", charge: 99, status: "Active" }];
      } else if (/FROM payment_settings\b/i.test(sql)) {
        rows = [{ id: 1, porter_enabled: 0 }];
      } else if (/FROM (collection_products|shipping_rule_targets|shipping_rule_locations|discounts)\b/i.test(sql)) {
        rows = [];
      } else {
        return callback(new Error("Unexpected query: " + sql));
      }
      callback(null, rows);
    },
  };

  const quote = await buildCheckoutQuote({
    items: [{ productId: 1, quantity: 1 }],
    customer: {
      state: "Haryana",
      city: "Gurugram",
      zipCode: "122011",
      phoneNumber: "9811111111",
    },
    deliveryMethod: "Standard",
  }, connection, {
    env: {
      DELHIVERY_ENV: "production",
      DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
      DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
    },
  });

  assert.equal(quote.shippingFee, 99);
  assert.equal(quote.totalAmount, 319);
  assert.equal(quote.shippingStatus, "legacy_flat");
  assert.equal(quote.weightLimit?.allowed, true);
  assert.equal(quote.weightLimit?.chargeableWeightGrams, null);
  assert.notEqual(quote.weightLimit?.chargeableWeightGrams, 0);
});
