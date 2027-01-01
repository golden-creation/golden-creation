import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_PRODUCTION_PILOT_ENABLED,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
} from "../services/delhivery-live-booking-adapter.js";
import {
  DELHIVERY_CANCELLATION_EXECUTION_ENABLED,
  DELHIVERY_LABEL_EXECUTION_ENABLED,
  DELHIVERY_TRACKING_EXECUTION_ENABLED,
} from "../services/delhivery-shipment-lifecycle.js";
import {
  ORDER_SHIPPING_COLUMNS,
  assessOrderShippingColumns,
  describeOrderShippingMetadata,
} from "../services/order-shipping-columns.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const migration = fs.readFileSync(path.join(root, "backend/scripts/order-shipping-snapshot-migration.sql"), "utf8");
const rollback = fs.readFileSync(path.join(root, "backend/scripts/order-shipping-snapshot-rollback.sql"), "utf8");
const controller = fs.readFileSync(path.join(root, "backend/controllers/admin-modules.controller.js"), "utf8");
const deploy = fs.readFileSync(path.join(root, "deploy/deploy.sh"), "utf8");
const bash = process.platform === "win32" ? "C:\\Program Files\\Git\\bin\\bash.exe" : "bash";

function sqlStatements(source) {
  return source
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
}

test("legacy order detail keeps missing shipping metadata empty", () => {
  const legacy = {
    id: 106,
    order_number: "GC-106",
    shipping_fee: "99.00",
    amount_paid: "500.00",
    cod_due: "0.00",
    total_amount: "599.00",
    order_status: "Processing",
    shipping_mode: null,
    estimated_courier_charge: null,
    shipping_contribution: null,
    shipping_coupon_discount: null,
    shipping_threshold: null,
    shipping_cap: null,
  };
  const described = describeOrderShippingMetadata(legacy);
  assert.equal(described.shippingRecorded, false);
  assert.equal(described.authorizesBooking, false);
  assert.equal(described.routeVerified, false);
  assert.equal(described.authorizesShipment, false);
  assert.equal(described.fabricatedCharge, false);
  for (const column of ORDER_SHIPPING_COLUMNS) {
    assert.equal(described.fields[column.name], null);
  }
  assert.equal(legacy.shipping_fee, "99.00");
  assert.equal(legacy.amount_paid, "500.00");
  assert.equal(legacy.total_amount, "599.00");
  assert.equal(legacy.order_status, "Processing");
});

test("NULL shipping columns can be filled from the stored quote snapshot without rewriting history", () => {
  const described = describeOrderShippingMetadata({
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
  });
  assert.equal(described.shippingRecorded, true);
  assert.equal(described.snapshotUsed, true);
  assert.equal(described.rewritesHistoricalOrder, false);
  assert.equal(described.fields.shipping_mode, "surface");
  assert.equal(described.fields.estimated_courier_charge, "42.01");
  assert.equal(described.fields.shipping_contribution, "0.00");
  assert.equal(described.authorizesBooking, false);
});

test("recorded shipping metadata stays exact and still does not authorize booking", () => {
  const recorded = describeOrderShippingMetadata({
    shipping_mode: "express",
    estimated_courier_charge: "150.50",
    shipping_contribution: "99.00",
    shipping_coupon_discount: "10.00",
    shipping_threshold: "1000.00",
    shipping_cap: "99.00",
    shipping_fee: "41.50",
    amount_paid: "1200.00",
    cod_due: "0.00",
    total_amount: "1241.50",
  });
  assert.equal(recorded.shippingRecorded, true);
  assert.equal(recorded.fields.shipping_mode, "express");
  assert.equal(recorded.fields.estimated_courier_charge, "150.50");
  assert.equal(recorded.fields.shipping_contribution, "99.00");
  assert.equal(recorded.fields.shipping_coupon_discount, "10.00");
  assert.equal(recorded.fields.shipping_threshold, "1000.00");
  assert.equal(recorded.fields.shipping_cap, "99.00");
  assert.equal(recorded.authorizesBooking, false);
  assert.equal(recorded.routeVerified, false);
  assert.equal(recorded.authorizesShipment, false);
  assert.equal(recorded.fields.shipping_fee, undefined);
  assert.equal(recorded.fields.amount_paid, undefined);
});

test("order shipping migration matches the column contract and does not rewrite history", () => {
  const executable = sqlStatements(migration);
  assert.equal(ORDER_SHIPPING_COLUMNS.length, 6);
  for (const column of ORDER_SHIPPING_COLUMNS) {
    const sqlDefinition = column.definition.replaceAll("'", "''").replace(/[()]/g, "\\$&");
    const columnType = column.columnType.replaceAll("'", "''").replace(/[()]/g, "\\$&");
    assert.match(executable, new RegExp(`ADD COLUMN ${column.name} ${sqlDefinition}`));
    assert.match(executable, new RegExp(`COLUMN_NAME = '${column.name}'`));
    assert.match(executable, new RegExp(`COLUMN_TYPE = '${columnType}'`));
  }
  assert.equal(/\bUPDATE\s+orders\b/i.test(executable), false);
  assert.equal(/\bDELETE\s+FROM\b/i.test(executable), false);
  assert.equal(/\bDROP\s+COLUMN\b/i.test(executable), false);
  assert.match(executable, /COLUMN_DEFAULT IS NULL OR COLUMN_DEFAULT = 'NULL'/);
  assert.match(sqlStatements(rollback), /stop_rollback_orders_shipping_snapshot_has_values/);
  assert.match(sqlStatements(rollback), /SET @shipping_snapshot_populated/);
  const rollbackGuard = sqlStatements(rollback).indexOf("stop_rollback_orders_shipping_snapshot_has_values");
  const rollbackDrop = sqlStatements(rollback).indexOf("DROP COLUMN");
  assert.equal(rollbackGuard > 0 && rollbackDrop > rollbackGuard, true);
  assert.match(controller, /describeOrderShippingMetadata\(order\)/);
  assert.match(controller, /authorizesBooking: false/);
  assert.equal(controller.includes("COALESCE(shipping_mode"), false);
});

test("missing and incompatible order shipping columns are reported together", () => {
  const rows = [
    { name: "shipping_mode", present: false },
    { name: "estimated_courier_charge", present: true, columnType: "decimal(10,2)", nullable: "NO", defaultValue: "0.00" },
    { name: "shipping_contribution", present: true, columnType: "decimal(12,2)", nullable: "YES", defaultValue: "NULL" },
    { name: "shipping_coupon_discount", present: true, columnType: "decimal(12,2)", nullable: "YES", defaultValue: null },
    { name: "shipping_threshold", present: true, columnType: "decimal(12,2)", nullable: "YES", defaultValue: null },
    { name: "shipping_cap", present: true, columnType: "decimal(12,2)", nullable: "YES", defaultValue: "99.00" },
  ];
  const assessed = assessOrderShippingColumns(rows);
  assert.equal(assessed.ok, false);
  assert.deepEqual(assessed.issues.map((issue) => `${issue.issue} ${issue.name}`), [
    "missing shipping_mode",
    "incompatible estimated_courier_charge",
    "incompatible shipping_cap",
  ]);
  const begin = deploy.indexOf("# order-shipping-column-check:begin");
  const end = deploy.indexOf("# order-shipping-column-check:end");
  const checker = deploy.slice(begin, end);
  const result = spawnSync(bash, ["-s"], {
    input: `${checker}\norder_shipping_issue_for shipping_mode "enum('surface','express')" 0 "" "" NULL\norder_shipping_issue_for estimated_courier_charge "decimal(12,2)" 1 "decimal(10,2)" NO 0.00\norder_shipping_issue_for shipping_contribution "decimal(12,2)" 1 "decimal(12,2)" YES NULL\n`,
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /missing orders\.shipping_mode/);
  assert.match(result.stdout, /incompatible orders\.estimated_courier_charge/);
  assert.equal(result.stdout.includes("shipping_contribution"), false);
  assert.match(deploy, /preflight_order_shipping_columns=ok/);
  assert.match(deploy, /STOP: order shipping columns are missing or incompatible/);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, "108");
  assert.equal(DELHIVERY_LABEL_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);
});
