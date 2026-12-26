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
            name: "Test Pen",
            price: scenario.subtotal,
            stock_quantity: 100,
            gst_inclusive: 1,
            category_id: null,
            status: "Active",
            deleted_at: null,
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
    }, connection);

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
  });
}
