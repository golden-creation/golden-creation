/**
 * Checkout shipment-update permission. Existing customers are never assumed to have consented.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  ordersHaveShipmentUpdatePermissionColumns,
  readCheckoutShipmentUpdatePermission,
} from "../services/shipment-update-permission.js";
import { hydrateNotificationDispatchRow } from "../services/delhivery-notification-recipient.js";
import { checkoutPayloadHash } from "../services/checkout-attempt.js";
import { applyMeasurementWorkbookImport } from "../services/packaging-measurement-workbook.js";
import { insertQuotedOrder } from "../services/commerce.service.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migration = fs.readFileSync(path.join(root, "scripts/shipment-update-permission-migration.sql"), "utf8");

test("missing checkout permission is not treated as granted", () => {
  const missing = readCheckoutShipmentUpdatePermission({ email: "asha@example.com" });
  assert.equal(missing.asked, false);
  assert.equal(missing.shipmentEmailUpdates, false);
  assert.equal(missing.shipmentSmsUpdates, false);
  assert.equal(missing.assumedExistingCustomerConsent, false);
  assert.equal(missing.marketingConsentUsed, false);

  const asked = readCheckoutShipmentUpdatePermission({
    shipmentUpdatesAsked: true,
    shipmentEmailUpdates: true,
    shipmentSmsUpdates: false,
    marketingConsent: true,
  });
  assert.equal(asked.asked, true);
  assert.equal(asked.shipmentEmailUpdates, true);
  assert.equal(asked.shipmentSmsUpdates, false);
});

test("permission migration is additive, default-off, and does not rewrite existing orders", () => {
  assert.match(migration, /ADD COLUMN shipment_email_updates TINYINT\(1\) NOT NULL DEFAULT 0/);
  assert.match(migration, /ADD COLUMN shipment_sms_updates TINYINT\(1\) NOT NULL DEFAULT 0/);
  assert.match(migration, /ADD COLUMN shipment_updates_captured_at TIMESTAMP NULL DEFAULT NULL/);
  assert.match(migration, /information_schema\.COLUMNS/);
  assert.doesNotMatch(migration, /DROP TABLE/i);
  assert.doesNotMatch(migration, /DROP COLUMN/i);
  assert.doesNotMatch(migration, /UPDATE\s+orders\s+SET/i);
  assert.doesNotMatch(migration, /ADD COLUMN .*marketing/i);
  assert.match(migration, /Do NOT execute against production/);
});

test("column detection fails closed when the schema query is not a row list", async () => {
  assert.equal(await ordersHaveShipmentUpdatePermissionColumns(async () => ({ affectedRows: 1 })), false);
  assert.equal(await ordersHaveShipmentUpdatePermissionColumns(async () => ([
    { columnName: "shipment_email_updates" },
    { columnName: "shipment_sms_updates" },
    { columnName: "shipment_updates_captured_at" },
  ])), true);
  assert.equal(await ordersHaveShipmentUpdatePermissionColumns(async () => ([
    { columnName: "shipment_email_updates" },
  ])), false);
});

test("checkout quote source exposes permission capture only when columns exist", () => {
  const checkout = fs.readFileSync(path.join(root, "controllers/checkout.controller.js"), "utf8");
  assert.match(checkout, /ordersHaveShipmentUpdatePermissionColumns\(dbQuery\)/);
  assert.match(checkout, /shipmentUpdatePermissionAvailable: quote\.shipmentUpdatePermissionAvailable === true/);
});

test("hydration uses stored order shipment permission and ignores marketing flags", async () => {
  const query = async (sql) => {
    if (/information_schema.COLUMNS/i.test(sql)) {
      return [
        { tableName: "orders", columnName: "shipment_email_updates" },
        { tableName: "orders", columnName: "shipment_sms_updates" },
      ];
    }
    if (/FROM orders/i.test(sql)) {
      return [{
        id: 121,
        order_number: "121",
        customer_name: "Asha",
        customer_email: "asha@example.com",
        customer_phone: "9876543210",
        user_id: 9,
        shipment_email_updates: 1,
        shipment_sms_updates: 0,
        marketing_consent: 1,
      }];
    }
    if (/FROM delhivery_shipments/i.test(sql)) {
      return [{ id: 10, order_id: 121, order_number: "121", awb_number: "48351010003220", cod_amount: 0 }];
    }
    return [];
  };
  const hydrated = await hydrateNotificationDispatchRow({
    order_id: 121,
    shipment_id: 10,
    channel: "email",
  }, { query });
  assert.equal(hydrated.emailConsent, true);
  assert.equal(hydrated.smsConsent, false);
  assert.equal(hydrated.inventedConsent, false);
});

test("checkout payload hash changes when shipment permission changes", () => {
  const base = {
    userId: 4,
    paymentMode: "Full COD",
    items: [{ productId: 9, quantity: 1 }],
    customer: { phoneNumber: "9999999999", zipCode: "122001" },
  };
  const granted = checkoutPayloadHash({
    ...base,
    customer: { ...base.customer, shipmentEmailUpdates: true },
  });
  assert.notEqual(granted, checkoutPayloadHash(base));
});

test("quoted order persistence stores only explicit checkout shipment permission", async () => {
  const calls = [];
  const connection = {
    query(sql, values, callback) {
      calls.push({ sql, values });
      if (/information_schema\.COLUMNS/i.test(sql)) {
        callback(null, [
          { columnName: "shipment_email_updates" },
          { columnName: "shipment_sms_updates" },
          { columnName: "shipment_updates_captured_at" },
        ]);
        return;
      }
      if (sql.includes("SELECT") && sql.includes("next_value")) {
        callback(null, [{ next_value: 90 }]);
        return;
      }
      if (sql.includes("floor_value")) {
        callback(null, [{ floor_value: 42 }]);
        return;
      }
      if (sql.includes("SELECT id")) {
        callback(null, []);
        return;
      }
      callback(null, sql.includes("INSERT INTO orders") ? { insertId: 42 } : { affectedRows: 1 });
    },
  };

  await insertQuotedOrder(connection, {
    payload: {
      customer: {
        name: "Test",
        phoneNumber: "9811111111",
        zipCode: "122011",
        shipmentUpdatesAsked: true,
        shipmentEmailUpdates: true,
        shipmentSmsUpdates: false,
        marketingConsent: true,
      },
    },
    quote: {
      items: [{
        productId: 10,
        variantId: null,
        variantSku: "",
        variantTitle: "",
        variantOptions: [],
        itemType: "Product",
        productName: "Fountain Pen",
        quantity: 1,
        price: 800,
        lineTotal: 800,
        gstInclusive: true,
        gstRate: 0,
        gstAmount: 0,
      }],
      subtotal: 800,
      shippingFee: 40,
      taxAmount: 0,
      discountId: null,
      discountCode: null,
      discountAmount: 0,
      totalAmount: 840,
      weightLimit: { allowed: true, chargeableWeightGrams: 600 },
      paymentOptions: {
        lines: [{ lineTotal: 800, amountOnline: 800, amountCod: 0 }],
        fullOnline: { enabled: true, amountOnline: 840, amountCod: 0 },
        fullCod: { enabled: false, amountCod: 0 },
        partialCod: { enabled: false, amountOnline: 840, amountCod: 0 },
      },
    },
    paymentMethod: "Full Online",
    paymentStatus: "Pending",
    orderStatus: "Processing",
    amountPaid: 0,
    codDue: 0,
  });

  const permissionWrite = calls.find((call) => /UPDATE orders/i.test(call.sql) && /shipment_email_updates/i.test(call.sql));
  assert.ok(permissionWrite);
  assert.deepEqual(permissionWrite.values, [1, 0, 1, 42]);
});

test("confirmed measurement import writes only staff measurements", async () => {
  const writes = [];
  const query = async (sql, params = []) => {
    if (/FROM products/i.test(sql) && /SELECT/i.test(sql)) {
      return [{ id: 11, weight: null, weight_unit: null, dimensions: null }];
    }
    if (/FROM product_variants/i.test(sql) && /SELECT/i.test(sql)) {
      return [];
    }
    writes.push({ sql, params });
    return { affectedRows: 1 };
  };

  const preview = await applyMeasurementWorkbookImport({
    confirm: false,
    query,
    rows: [{
      "Product ID": 11,
      "Staff Weight": "250",
      "Staff Weight Unit": "g",
      "Staff Length": "12",
      "Staff Breadth": "8",
      "Staff Height": "4",
      "Staff Dimension Unit": "cm",
    }],
  });
  assert.equal(preview.confirmed, false);
  assert.equal(preview.updated, 0);
  assert.equal(writes.length, 0);

  const invalid = await applyMeasurementWorkbookImport({
    confirm: true,
    query,
    rows: [{ "Product ID": 11, "Staff Weight": "0", "Staff Weight Unit": "g" }],
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.updated, 0);

  const confirmed = await applyMeasurementWorkbookImport({
    confirm: true,
    query,
    rows: [{
      "Product ID": 11,
      "Staff Weight": "250",
      "Staff Weight Unit": "g",
      "Staff Length": "12",
      "Staff Breadth": "8",
      "Staff Height": "4",
      "Staff Dimension Unit": "cm",
    }],
  });
  assert.equal(confirmed.confirmed, true);
  assert.equal(confirmed.updated, 1);
  assert.equal(writes.length, 1);
  assert.match(writes[0].sql, /UPDATE products/);
  assert.match(writes[0].sql, /weight = IF/);
  assert.match(writes[0].sql, /dimensions = IF/);
  assert.doesNotMatch(writes[0].sql, /stock/i);
});
