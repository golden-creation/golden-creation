/**
 * STEP 20 — Fake-only schema compatibility and booking-safety checks.
 * No database connection or SQL execution.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import path from "node:path";
import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
  isProductionBookingOrderBlocked,
} from "../services/delhivery-live-booking-adapter.js";
import {
  DELHIVERY_CANCELLATION_EXECUTION_ENABLED,
  evaluateCancellationPrerequisites,
} from "../services/delhivery-shipment-lifecycle.js";
import {
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
} from "../services/delhivery-pickup.js";
import {
  DELHIVERY_NOTIFICATION_DISPATCH_ENABLED,
  DELHIVERY_ORDER_STATUS_SYNC_ENABLED,
  DELHIVERY_TRACKING_PERSIST_ENABLED,
  DELHIVERY_TRACKING_SCHEDULER_ENABLED,
} from "../services/delhivery-lifecycle.js";
import { DELHIVERY_ACCOUNTS_POSTING_ENABLED } from "../services/delhivery-accounts.js";
import { DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED } from "../services/delhivery-shipping-policy.js";
import { DELHIVERY_INVENTORY_ON_AWB_ENABLED } from "../services/delhivery-release-candidate.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relative) => fs.readFileSync(path.join(root, relative), "utf8");

test("STEP20 shipment_type migration is additive, idempotent, and does not blind-backfill", () => {
  const sql = read("scripts/delhivery-shipment-type-migration.sql");
  assert.match(sql, /information_schema\.COLUMNS/);
  assert.match(sql, /ALTER TABLE delhivery_shipments ADD COLUMN shipment_type/);
  assert.match(sql, /VARCHAR\(20\) NULL/);
  assert.match(sql, /chk_delhivery_shipment_type/);
  assert.match(sql, /Do NOT blindly backfill/i);
  assert.equal(/\bUPDATE\s+delhivery_shipments\s+SET\s+shipment_type\s*=\s*'forward'/i.test(sql), false);
  assert.match(sql, /MariaDB 10\.11/);
  const greenfield = read("scripts/delhivery-shipment-migration.sql");
  assert.match(greenfield, /shipment_type VARCHAR\(20\) NULL/);
});

test("STEP20 cancellation production candidate preserves unique active protection and isolated file", () => {
  const isolated = read("scripts/delhivery-cancellation-migration.sql");
  const candidate = read("scripts/delhivery-cancellation-migration-production-candidate.sql");
  assert.match(isolated, /must not be executed against production/i);
  assert.match(isolated, /delhivery-cancellation-migration-production-candidate\.sql/);
  assert.match(candidate, /PRODUCTION CANDIDATE/i);
  assert.match(candidate, /separately reviewable/i);
  assert.match(candidate, /UNIQUE KEY uq_delhivery_cancellation_active/);
  assert.match(candidate, /ON DELETE RESTRICT/);
  assert.match(candidate, /chk_delhivery_cancellation_status/);
  assert.match(candidate, /active_shipment_key/);
  assert.equal(candidate.includes("CREATE TABLE IF NOT EXISTS delhivery_cancellation_operations"), true);
  // DDL core markers match isolated source
  assert.equal(isolated.includes("uq_delhivery_cancellation_active"), true);
  assert.equal(isolated.includes("fk_delhivery_cancellation_shipment"), true);
});

test("STEP20 cancellation fails closed for unclassified shipment_type", () => {
  const base = {
    id: 9,
    orderId: 4,
    bookingStatus: "booked",
    awbNumber: "LIVEAWB1",
    rawStatus: "Manifested",
    providerStatus: "UD",
  };
  assert.equal(evaluateCancellationPrerequisites(base, { confirm: true }).code, "CANCELLATION_SHIPMENT_TYPE_UNRESOLVED");
  assert.equal(evaluateCancellationPrerequisites({ ...base, shipmentType: "reverse" }, { confirm: true }).code, "CANCELLATION_SHIPMENT_TYPE_UNSUPPORTED");
  assert.equal(evaluateCancellationPrerequisites({ ...base, shipmentType: "forward" }, { confirm: true }).ok, true);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, false);
});

test("STEP20 production booking paths stay closed with independent order 106 block", () => {
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED, false);
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
  assert.equal(isProductionBookingOrderBlocked("106"), true);
  assert.equal(isProductionBookingOrderBlocked("107"), false);
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_TRACKING_SCHEDULER_ENABLED, false);
  assert.equal(DELHIVERY_TRACKING_PERSIST_ENABLED, false);
  assert.equal(DELHIVERY_ORDER_STATUS_SYNC_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_DISPATCH_ENABLED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_INVENTORY_ON_AWB_ENABLED, false);
});

test("STEP20 booking reservation insert writes shipment_type forward", () => {
  const source = read("services/delhivery-booking-save.js");
  assert.match(source, /shipment_type/);
  assert.match(source, /'forward'/);
  assert.match(source, /INSERT INTO delhivery_shipments/);
});

test("STEP24H loadShipmentIdentity selects shipment_type AS shipmentType without defaulting forward", () => {
  const source = read("controllers/delhivery-admin.controller.js");
  const identityFn = source.match(/async function loadShipmentIdentity\([\s\S]*?\n\}/);
  assert.ok(identityFn, "loadShipmentIdentity function body");
  assert.match(identityFn[0], /s\.shipment_type\s+AS\s+shipmentType/);
  assert.equal(/COALESCE/i.test(identityFn[0]), false);
  assert.equal(/['"]forward['"]/.test(identityFn[0]), false);
  const durable = read("services/delhivery-shipment-lifecycle.js");
  assert.match(durable, /SELECT id, order_id, awb_number, booking_reference, booking_status, provider_status, shipment_type/);
  assert.match(durable, /shipmentType:\s*cleanText\(row\.shipment_type\)/);
});

test("STEP20 schema checklist documents migration order and startup behavior", () => {
  const checklist = read("scripts/delhivery-b107-b112-schema-compatibility-checklist.sql");
  assert.match(checklist, /delhivery-shipment-type-migration\.sql/);
  assert.match(checklist, /delhivery-cancellation-migration-production-candidate\.sql/);
  assert.match(checklist, /does not auto-apply/i);
  assert.match(checklist, /delhivery_notification_outbox|notification outbox/i);
  assert.match(checklist, /delhivery_scheduler_lock/);
});
