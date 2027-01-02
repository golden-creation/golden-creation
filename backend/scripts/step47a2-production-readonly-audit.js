#!/usr/bin/env node
/**
 * STEP47-A2/A3 production read-only Delhivery audit.
 *
 * Safety:
 * - Read-only transaction only. Never writes, migrates, or calls Delhivery.
 * - Schema-aware: information_schema first; missing optional tables/columns skip.
 * - Every SQL statement is terminated before ROLLBACK so queries cannot concatenate.
 * - Schema-read failures abort the audit. They are not reported as empty results.
 * - Never prints credentials, .env, raw PM2 logs, or customer PII.
 * - Never repeats F78/F79 migrations.
 * - Order 106 stays blocked. Order 108 claims are observed only.
 *
 * CommonJS so the file can run from /tmp on the VPS without a nearby package.json.
 * Keep the .js copy in /tmp. Do not execute this file from a folder whose
 * package.json sets "type": "module".
 *
 * Owner VPS use (Hostinger browser terminal, no SSH/SCP):
 *   1. Open Hostinger hPanel → VPS → Browser terminal.
 *   2. Paste this file to /tmp/step47a2-production-readonly-audit.js
 *   3. cd /opt/goldencreation/current
 *   4. node /tmp/step47a2-production-readonly-audit.js
 *   The committed script already terminates SQL. Do not hand-edit a temporary copy.
 */

"use strict";

const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const EXPECTED_SHA = "9f03656e3b51a22a140a44efbe003f19f4f7f418";
const EXPECTED_RELEASE = "/opt/goldencreation/releases/20261224T054422Z";
const CURRENT_ROOT = "/opt/goldencreation/current";
const DEPLOY_LOG = "/opt/goldencreation/logs/deploy-20261224T054422Z.log";
const DB_NAME = process.env.STEP47_AUDIT_DB || "goldencreation_db";
const BLOCKED_ORDER_ID = 106;
const BLOCKED_ORDER_NUMBER = "106";
const PROTECTED_ORDER_NUMBER = "108";
const PROTECTED_AWB = "48351010003194";
const PROTECTED_PICKUP = "PU-1797419946890-1";

const notes = [];
const skipped = [];

function note(message) {
  notes.push(message);
}

function skip(message) {
  skipped.push(message);
}

function findClient() {
  for (const bin of ["mariadb", "mysql"]) {
    try {
      execFileSync(bin, ["--version"], { stdio: "ignore" });
      return bin;
    } catch {
      // Try the next client.
    }
  }
  throw new Error("Neither mariadb nor mysql client is available.");
}

let clientName = null;
let sqlExecutor = null;

function getClient() {
  if (!clientName) clientName = findClient();
  return clientName;
}

function terminateSql(sql) {
  const text = String(sql || "").trim().replace(/;+\s*$/g, "");
  if (!text) {
    throw new Error("Audit SQL is empty.");
  }
  return `${text};`;
}

function wrapReadOnlySql(sql, options = {}) {
  const statements = [];
  if (options.sessionReadOnly !== false) {
    statements.push("SET SESSION TRANSACTION READ ONLY;");
  }
  statements.push("START TRANSACTION READ ONLY;");
  statements.push(terminateSql(sql));
  statements.push("ROLLBACK;");
  const batch = `${statements.join("\n")}\n`;
  assertTerminatedReadOnlyBatch(batch);
  return batch;
}

function splitSqlStatements(batch) {
  return String(batch || "")
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
}

function assertTerminatedReadOnlyBatch(batch) {
  const text = String(batch || "");
  if (!/;\s*$/.test(text.trim())) {
    throw new Error("Audit SQL wrapper left the batch unterminated.");
  }
  const statements = splitSqlStatements(text);
  if (statements.length < 3) {
    throw new Error("Audit SQL wrapper produced an incomplete read-only batch.");
  }
  const rollback = statements[statements.length - 1];
  const query = statements[statements.length - 2];
  const start = statements[statements.length - 3];
  if (!/^ROLLBACK$/i.test(rollback)) {
    throw new Error("Audit SQL wrapper did not end with a separate ROLLBACK statement.");
  }
  if (!/^START TRANSACTION READ ONLY$/i.test(start)) {
    throw new Error("Audit SQL wrapper did not start a separate read-only transaction.");
  }
  if (/ROLLBACK/i.test(query) || /^START TRANSACTION/i.test(query) || /^SET SESSION/i.test(query)) {
    throw new Error("Audit SQL query was concatenated with a wrapper statement.");
  }
  if (statements[0] === "SET SESSION TRANSACTION READ ONLY" && statements.length < 4) {
    throw new Error("Audit SQL wrapper omitted the query statement.");
  }
  return statements;
}

function defaultRunSql(sql) {
  const client = getClient();
  const wrapped = wrapReadOnlySql(sql);
  try {
    return execFileSync(
      client,
      ["--protocol=socket", "--batch", "--raw", "--skip-column-names", DB_NAME],
      { input: wrapped, encoding: "utf8", maxBuffer: 8 * 1024 * 1024 }
    );
  } catch (error) {
    const message = String(error?.stderr || error?.message || error);
    if (/READ ONLY|read only/i.test(message)) {
      return execFileSync(
        client,
        ["--protocol=socket", "--batch", "--raw", "--skip-column-names", DB_NAME],
        {
          input: wrapReadOnlySql(sql, { sessionReadOnly: false }),
          encoding: "utf8",
          maxBuffer: 8 * 1024 * 1024,
        }
      );
    }
    throw error;
  }
}

function runSql(sql) {
  if (typeof sqlExecutor === "function") {
    wrapReadOnlySql(sql);
    return sqlExecutor(sql);
  }
  return defaultRunSql(sql);
}

function rows(sql) {
  const output = String(runSql(sql) || "").trim();
  if (!output) return [];
  return output.split(/\r?\n/).filter(Boolean).map((line) => line.split("\t"));
}

function scalar(sql) {
  const result = rows(sql);
  return result[0]?.[0] ?? null;
}

function setSqlExecutorForTests(fn) {
  sqlExecutor = typeof fn === "function" ? fn : null;
}

function safeIdent(name) {
  return String(name || "").replace(/[^A-Za-z0-9_]/g, "");
}

function tableExists(name) {
  const table = safeIdent(name);
  if (!table) return false;
  const count = scalar(
    `SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${table}'`
  );
  if (count === null || count === "") {
    throw new Error(`information_schema table check returned no result for ${table}.`);
  }
  const total = Number(count);
  if (!Number.isFinite(total)) {
    throw new Error(`information_schema table check returned a non-numeric result for ${table}.`);
  }
  return total > 0;
}

function columns(table) {
  const name = safeIdent(table);
  if (!name || !tableExists(name)) return new Set();
  return new Set(rows(
    `SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = '${name}'`
  ).map((row) => row[0]));
}

function has(cols, name) {
  return cols.has(name);
}

function hasAll(cols, names) {
  return names.every((name) => has(cols, name));
}

function selectExisting(cols, names) {
  return names.filter((name) => has(cols, name));
}

const failedSections = [];

function safeSection(label, fallback, fn) {
  try {
    return fn();
  } catch (error) {
    failedSections.push({ label, message: String(error.message || error) });
    skip(`${label} failed: ${error.message}`);
    return fallback;
  }
}

function readRequiredSchema() {
  try {
    const schema = schemaReport();
    if (!schema || !schema.tables || typeof schema.tables !== "object") {
      throw new Error("Audit schema report is incomplete.");
    }
    schema.readable = true;
    schema.failed = false;
    return schema;
  } catch (error) {
    throw new Error(`Audit schema could not be read: ${error.message}`);
  }
}

function readDeployIdentity() {
  const identity = {
    currentRoot: CURRENT_ROOT,
    currentExists: fs.existsSync(CURRENT_ROOT),
    flattenedServices: fs.existsSync(path.join(CURRENT_ROOT, "services")),
    nestedBackendServices: fs.existsSync(path.join(CURRENT_ROOT, "backend", "services")),
    deployLogExists: fs.existsSync(DEPLOY_LOG),
    approvedCommit: "",
    commit: "",
    deploymentStatus: "",
    matchesExpectedSha: false,
    expectedRelease: EXPECTED_RELEASE,
    expectedSha: EXPECTED_SHA,
  };
  if (!identity.deployLogExists) {
    skip("Deploy log was not readable; SHA was not confirmed from the log.");
    return identity;
  }
  const text = fs.readFileSync(DEPLOY_LOG, "utf8");
  identity.approvedCommit = (text.match(/approved_commit=([0-9a-f]{7,40})/i) || [])[1] || "";
  identity.commit = (text.match(/(?:^|\n)commit=([0-9a-f]{7,40})/i) || [])[1] || "";
  identity.deploymentStatus = (text.match(/deployment_status=([A-Za-z0-9_-]+)/) || [])[1] || "";
  identity.matchesExpectedSha = [identity.approvedCommit, identity.commit]
    .some((value) => value && EXPECTED_SHA.startsWith(value));
  return identity;
}

function schemaReport() {
  const tables = [
    "orders",
    "order_items",
    "delhivery_shipments",
    "delhivery_booking_attempts",
    "delhivery_tracking_events",
    "delhivery_pickup_requests",
    "delhivery_pickup_attempts",
    "delhivery_pickup_shipments",
    "delhivery_courier_expenses",
    "delhivery_wallet_transactions",
    "delhivery_invoice_charge_lines",
  ];
  const present = {};
  for (const table of tables) present[table] = tableExists(table);
  const shipmentCols = columns("delhivery_shipments");
  const orderCols = columns("orders");
  const pickupCols = columns("delhivery_pickup_requests");
  const trackingCols = columns("delhivery_tracking_events");
  const attemptCols = columns("delhivery_booking_attempts");
  const f78 = {
    invoiceChargeLines: present.delhivery_invoice_charge_lines === true,
    walletAwb: has(columns("delhivery_wallet_transactions"), "awb_number"),
    courierInvoiceReference: has(columns("delhivery_courier_expenses"), "invoice_reference"),
  };
  const f79 = {
    pickupOutcome: has(pickupCols, "reconciliation_outcome"),
    pickupEvidenceType: has(pickupCols, "reconciliation_evidence_type"),
    pickupAttemptDetail: has(columns("delhivery_pickup_attempts"), "provider_detail"),
  };
  return {
    tables: present,
    orderColumns: selectExisting(orderCols, [
      "id", "order_number", "order_status", "payment_method", "payment_status",
      "amount_paid", "cod_due", "delivery_method", "zip_code", "pin",
    ]),
    shipmentColumns: selectExisting(shipmentCols, [
      "id", "order_id", "order_number", "awb_number", "parcel_reference",
      "booking_status", "provider_status", "shipment_type", "active_parcel_key",
      "packed_weight_grams", "length_cm", "width_cm", "height_cm",
    ]),
    trackingColumns: selectExisting(trackingCols, [
      "id", "awb_number", "raw_status", "status_type", "scanned_at", "location",
    ]),
    bookingAttemptColumns: selectExisting(attemptCols, [
      "id", "shipment_id", "attempt_status", "error_code",
    ]),
    f78Present: f78,
    f79Present: f79,
    migrationsRepeated: false,
  };
}

function order106Report(schema) {
  if (!schema.tables.orders) {
    skip("orders table missing; order 106 protection could not be read.");
    return { readable: false, blockedIndependently: true };
  }
  const cols = columns("orders");
  if (!hasAll(cols, ["id", "order_number"])) {
    skip("orders.id or orders.order_number missing.");
    return { readable: false, blockedIndependently: true };
  }
  const statusExpr = has(cols, "order_status") ? "order_status" : "NULL";
  const found = rows(
    `SELECT id, order_number, ${statusExpr} FROM orders WHERE id = ${BLOCKED_ORDER_ID} OR order_number = '${BLOCKED_ORDER_NUMBER}' LIMIT 5`
  ).map((row) => ({ id: Number(row[0]), orderNumber: row[1], orderStatus: row[2] }));
  let shipments = [];
  if (schema.tables.delhivery_shipments) {
    const shipCols = columns("delhivery_shipments");
    const fields = selectExisting(shipCols, ["id", "order_id", "order_number", "booking_status", "parcel_reference"]);
    const where = [];
    if (has(shipCols, "order_id")) where.push(`order_id = ${BLOCKED_ORDER_ID}`);
    if (has(shipCols, "order_number")) where.push(`order_number = '${BLOCKED_ORDER_NUMBER}'`);
    if (fields.length && where.length) {
      shipments = rows(
        `SELECT ${fields.join(", ")} FROM delhivery_shipments WHERE ${where.join(" OR ")}`
      ).map((row) => Object.fromEntries(fields.map((field, index) => [field, row[index]])));
    } else {
      skip("Order 106 shipments unread because identifying shipment columns are missing.");
    }
  }
  return {
    readable: true,
    blockedIndependently: true,
    matches: found,
    shipmentCount: shipments.length,
    shipments,
  };
}

function order108Report(schema) {
  const report = {
    observedOnly: true,
    claimsMutated: false,
    order: null,
    shipments: [],
    pickup: null,
  };
  if (schema.tables.orders) {
    const cols = columns("orders");
    if (hasAll(cols, ["id", "order_number"])) {
      const statusExpr = has(cols, "order_status") ? "order_status" : "NULL";
      const found = rows(
        `SELECT id, order_number, ${statusExpr} FROM orders WHERE order_number = '${PROTECTED_ORDER_NUMBER}' LIMIT 1`
      )[0];
      if (found) report.order = { id: Number(found[0]), orderNumber: found[1], orderStatus: found[2] };
    } else {
      skip("Order 108 unread because orders.id or orders.order_number is missing.");
    }
  }
  if (schema.tables.delhivery_shipments) {
    const cols = columns("delhivery_shipments");
    const fields = selectExisting(cols, ["id", "order_id", "order_number", "awb_number", "booking_status", "provider_status", "parcel_reference"]);
    const where = [];
    if (has(cols, "order_number")) where.push(`order_number = '${PROTECTED_ORDER_NUMBER}'`);
    if (has(cols, "awb_number")) where.push(`awb_number = '${PROTECTED_AWB}'`);
    if (fields.length && where.length) {
      report.shipments = rows(
        `SELECT ${fields.join(", ")} FROM delhivery_shipments WHERE ${where.join(" OR ")}`
      ).map((row) => Object.fromEntries(fields.map((field, index) => [field, row[index]])));
    } else {
      skip("Order 108 shipments unread because identifying shipment columns are missing.");
    }
  }
  if (schema.tables.delhivery_pickup_requests) {
    const cols = columns("delhivery_pickup_requests");
    const fields = selectExisting(cols, ["id", "request_reference", "request_status"]);
    if (fields.includes("request_reference")) {
      const found = rows(
        `SELECT ${fields.join(", ")} FROM delhivery_pickup_requests WHERE request_reference = '${PROTECTED_PICKUP}' LIMIT 1`
      )[0];
      if (found) report.pickup = Object.fromEntries(fields.map((field, index) => [field, found[index]]));
    } else {
      skip("Order 108 pickup unread because request_reference is missing.");
    }
  }
  return report;
}

function activeParcelKeys(schema) {
  if (!schema.tables.delhivery_shipments) {
    skip("delhivery_shipments missing; active parcel keys unread.");
    return [];
  }
  const cols = columns("delhivery_shipments");
  const fields = selectExisting(cols, ["id", "order_id", "order_number", "parcel_reference", "booking_status", "awb_number", "active_parcel_key"]);
  if (!fields.includes("booking_status")) {
    skip("delhivery_shipments.booking_status missing.");
    return [];
  }
  const orderBy = has(cols, "id") ? "id ASC" : "booking_status ASC";
  return rows(
    `SELECT ${fields.join(", ")} FROM delhivery_shipments
      WHERE booking_status IN ('booking_pending', 'booked', 'reconciliation_required')
      ORDER BY ${orderBy} LIMIT 200`
  ).map((row) => Object.fromEntries(fields.map((field, index) => [field, row[index]])));
}

function unresolvedAttempts(schema) {
  const result = { bookingAttempts: [], pickupRequests: [] };
  if (schema.tables.delhivery_booking_attempts && schema.tables.delhivery_shipments) {
    const attemptCols = columns("delhivery_booking_attempts");
    const shipCols = columns("delhivery_shipments");
    if (hasAll(attemptCols, ["id", "shipment_id", "attempt_status"]) && hasAll(shipCols, ["id", "order_id", "order_number", "booking_status"])) {
      const errorExpr = has(attemptCols, "error_code") ? "a.error_code" : "NULL";
      result.bookingAttempts = rows(
        `SELECT a.id, a.shipment_id, a.attempt_status, ${errorExpr}, s.order_id, s.order_number, s.booking_status
           FROM delhivery_booking_attempts a
           JOIN delhivery_shipments s ON s.id = a.shipment_id
          WHERE a.attempt_status IN ('reconciliation_required', 'in_flight')
          ORDER BY a.id ASC LIMIT 200`
      ).map((row) => ({
        id: Number(row[0]),
        shipmentId: Number(row[1]),
        attemptStatus: row[2],
        errorCode: row[3],
        orderId: Number(row[4]),
        orderNumber: row[5],
        bookingStatus: row[6],
      }));
    } else {
      skip("Booking attempts unread because a required column is missing.");
    }
  } else {
    skip("Booking attempts unread because a required table is missing.");
  }
  if (schema.tables.delhivery_pickup_requests) {
    const cols = columns("delhivery_pickup_requests");
    const fields = selectExisting(cols, ["id", "request_reference", "request_status"]);
    if (fields.includes("request_status")) {
      const orderBy = has(cols, "id") ? "id ASC" : "request_status ASC";
      result.pickupRequests = rows(
        `SELECT ${fields.join(", ")} FROM delhivery_pickup_requests
          WHERE request_status IN ('requested', 'reconciliation_required')
          ORDER BY ${orderBy} LIMIT 50`
      ).map((row) => Object.fromEntries(fields.map((field, index) => [field, row[index]])));
    } else {
      skip("Pickup requests unread because request_status is missing.");
    }
  } else {
    skip("Pickup requests table missing.");
  }
  return result;
}

function trackingConflicts(schema) {
  if (!schema.tables.delhivery_tracking_events || !schema.tables.delhivery_shipments) {
    skip("Tracking conflict scan skipped; tracking tables missing.");
    return [];
  }
  const shipCols = columns("delhivery_shipments");
  const eventCols = columns("delhivery_tracking_events");
  if (!hasAll(shipCols, ["id", "order_id", "order_number", "awb_number", "booking_status", "provider_status"])) {
    skip("Tracking conflict scan skipped; shipment columns missing.");
    return [];
  }
  if (!hasAll(eventCols, ["awb_number", "raw_status", "status_type", "scanned_at", "id"])) {
    skip("Tracking conflict scan skipped; tracking event columns missing.");
    return [];
  }
  return rows(
    `SELECT s.id, s.order_id, s.order_number, s.awb_number, s.booking_status, s.provider_status,
            (SELECT e.raw_status FROM delhivery_tracking_events e WHERE e.awb_number = s.awb_number ORDER BY e.scanned_at DESC, e.id DESC LIMIT 1) AS latest_raw,
            (SELECT e.status_type FROM delhivery_tracking_events e WHERE e.awb_number = s.awb_number ORDER BY e.scanned_at DESC, e.id DESC LIMIT 1) AS latest_type
       FROM delhivery_shipments s
      WHERE s.booking_status = 'booked'
        AND s.awb_number IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM delhivery_tracking_events d
           WHERE d.awb_number = s.awb_number
             AND d.status_type = 'DL'
             AND LOWER(d.raw_status) IN ('delivered', 'shipment delivered', 'delivered to consignee')
        )
        AND EXISTS (
          SELECT 1 FROM delhivery_tracking_events x
           WHERE x.awb_number = s.awb_number
             AND (
               LOWER(x.raw_status) LIKE '%lost%'
               OR LOWER(x.raw_status) LIKE '%damag%'
               OR LOWER(x.raw_status) LIKE '%missing%'
               OR LOWER(x.raw_status) LIKE '%undeliver%'
               OR LOWER(x.raw_status) LIKE '%not delivered%'
               OR LOWER(x.raw_status) LIKE '%rto%'
               OR LOWER(x.raw_status) LIKE '%cancel%'
             )
        )
      ORDER BY s.id ASC LIMIT 100`
  ).map((row) => ({
    shipmentId: Number(row[0]),
    orderId: Number(row[1]),
    orderNumber: row[2],
    awb: row[3],
    bookingStatus: row[4],
    providerStatus: row[5],
    latestRaw: row[6],
    latestType: row[7],
  }));
}

function eligibilityCandidates(schema) {
  if (!schema.tables.orders) {
    skip("orders table missing; eligibility unread.");
    return [];
  }
  const cols = columns("orders");
  const required = ["id", "order_number", "order_status", "payment_method", "payment_status"];
  if (required.some((name) => !has(cols, name))) {
    skip("orders is missing an eligibility column.");
    return [];
  }
  const pinExpr = has(cols, "zip_code") ? "zip_code" : (has(cols, "pin") ? "pin" : "NULL");
  const amountExpr = has(cols, "amount_paid") ? "amount_paid" : "NULL";
  const codExpr = has(cols, "cod_due") ? "cod_due" : "NULL";
  const deliveryExpr = has(cols, "delivery_method") ? "delivery_method" : "NULL";
  const nameExpr = has(cols, "customer_name") ? "CASE WHEN customer_name IS NULL OR TRIM(customer_name) = '' THEN 0 ELSE 1 END" : "0";
  const mobileExpr = has(cols, "customer_phone") ? "CASE WHEN customer_phone IS NULL OR TRIM(customer_phone) = '' THEN 0 ELSE 1 END"
    : (has(cols, "mobile") ? "CASE WHEN mobile IS NULL OR TRIM(mobile) = '' THEN 0 ELSE 1 END" : "0");
  const emailExpr = has(cols, "customer_email") ? "CASE WHEN customer_email IS NULL OR TRIM(customer_email) = '' THEN 0 ELSE 1 END"
    : (has(cols, "email") ? "CASE WHEN email IS NULL OR TRIM(email) = '' THEN 0 ELSE 1 END" : "0");
  const addressExpr = has(cols, "street_address") ? "CASE WHEN street_address IS NULL OR TRIM(street_address) = '' THEN 0 ELSE 1 END"
    : (has(cols, "address") ? "CASE WHEN address IS NULL OR TRIM(address) = '' THEN 0 ELSE 1 END" : "0");

  const orders = rows(
    `SELECT id, order_number, order_status, payment_method, payment_status, ${amountExpr}, ${codExpr}, ${deliveryExpr},
            CASE WHEN ${pinExpr} IS NULL OR TRIM(${pinExpr}) = '' THEN 0 ELSE 1 END,
            ${nameExpr}, ${mobileExpr}, ${emailExpr}, ${addressExpr}
       FROM orders
      WHERE LOWER(order_status) IN ('processing', 'confirmed', 'packed', 'ready to ship', 'ready_to_ship')
        AND id <> ${BLOCKED_ORDER_ID}
        AND order_number <> '${BLOCKED_ORDER_NUMBER}'
      ORDER BY id DESC
      LIMIT 40`
  );

  const shipCols = schema.tables.delhivery_shipments ? columns("delhivery_shipments") : new Set();
  const attemptCols = schema.tables.delhivery_booking_attempts ? columns("delhivery_booking_attempts") : new Set();
  const canReadPacking = schema.tables.delhivery_shipments && hasAll(shipCols, ["order_id", "booking_status"]);
  const canReadAttempts = canReadPacking
    && schema.tables.delhivery_booking_attempts
    && hasAll(attemptCols, ["shipment_id", "attempt_status"])
    && has(shipCols, "id");

  return orders.map((row) => {
    const orderId = Number(row[0]);
    const orderNumber = row[1];
    let packingSaved = false;
    let activeShipments = 0;
    let unresolved = 0;
    if (canReadPacking) {
      packingSaved = Number(scalar(
        `SELECT COUNT(*) FROM delhivery_shipments WHERE order_id = ${orderId} AND booking_status = 'packing_saved'`
      )) > 0;
      activeShipments = Number(scalar(
        `SELECT COUNT(*) FROM delhivery_shipments WHERE order_id = ${orderId} AND booking_status IN ('booking_pending', 'booked', 'reconciliation_required')`
      )) || 0;
      if (canReadAttempts) {
        unresolved = Number(scalar(
          `SELECT COUNT(*) FROM delhivery_booking_attempts a
             JOIN delhivery_shipments s ON s.id = a.shipment_id
            WHERE s.order_id = ${orderId}
              AND a.attempt_status IN ('reconciliation_required', 'in_flight')`
        )) || 0;
      }
    } else if (schema.tables.delhivery_shipments) {
      skip("Eligibility packing/shipment counts skipped because shipment columns are missing.");
    }
    const paymentMethod = row[3];
    const paymentStatus = String(row[4] || "").toLowerCase();
    const amountPaid = Number(row[5]);
    const codDue = Number(row[6]);
    const paymentOk = paymentMethod === "Full Online"
      ? paymentStatus === "paid" && Number(row[6] || 0) === 0
      : paymentMethod === "Full COD"
        ? Number.isFinite(codDue) && codDue > 0
        : paymentMethod === "Partial COD"
          ? (paymentStatus === "paid" || paymentStatus === "partially paid") && amountPaid > 0 && codDue > 0
          : false;
    const locallyEligible = paymentOk
      && packingSaved
      && activeShipments === 0
      && unresolved === 0
      && row[8] === "1"
      && row[9] === "1"
      && row[10] === "1"
      && row[11] === "1"
      && row[12] === "1"
      && String(row[7] || "").toLowerCase() !== "porter"
      && orderNumber !== PROTECTED_ORDER_NUMBER;
    return {
      orderId,
      orderNumber,
      orderStatus: row[2],
      paymentMethod,
      paymentStatus: row[4],
      deliveryMethod: row[7],
      pinPresent: row[8] === "1",
      contactComplete: row[9] === "1" && row[10] === "1" && row[11] === "1" && row[12] === "1",
      packingSaved,
      activeShipments,
      unresolvedAttempts: unresolved,
      paymentLocallyEligible: paymentOk,
      serviceabilityChecked: false,
      locallyEligibleWithoutProvider: locallyEligible,
      blockedOrder: false,
    };
  });
}

function main() {
  failedSections.length = 0;
  const database = scalar("SELECT DATABASE()");
  if (database !== DB_NAME) {
    throw new Error(`Connected database is not ${DB_NAME}.`);
  }
  const schema = readRequiredSchema();
  const report = {
    step: "STEP47-A3",
    readOnly: true,
    providerCalls: false,
    migrationsExecuted: false,
    piiPrinted: false,
    credentialsPrinted: false,
    pm2LogsPrinted: false,
    sqlTerminated: true,
    schemaReadable: true,
    database,
    deploy: safeSection("deploy identity", { matchesExpectedSha: false, authoritative: false }, readDeployIdentity),
    schema,
    order106: safeSection("order 106", { readable: false, blockedIndependently: true, authoritative: false }, () => order106Report(schema)),
    order108: safeSection("order 108", { observedOnly: true, claimsMutated: false, authoritative: false }, () => order108Report(schema)),
    activeParcelKeys: safeSection("active parcel keys", [], () => activeParcelKeys(schema)),
    unresolved: safeSection("unresolved attempts", { bookingAttempts: [], pickupRequests: [], authoritative: false }, () => unresolvedAttempts(schema)),
    deliveredThenException: safeSection("tracking conflicts", [], () => trackingConflicts(schema)),
    eligibilityCandidates: safeSection("eligibility", [], () => eligibilityCandidates(schema)),
    notes,
    skipped,
    failedSections,
    auditComplete: failedSections.length === 0,
    resultsAuthoritative: failedSections.length === 0,
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  if (failedSections.length) {
    throw new Error(`Audit section failed: ${failedSections.map((item) => item.label).join(", ")}`);
  }
}

module.exports = {
  terminateSql,
  wrapReadOnlySql,
  splitSqlStatements,
  assertTerminatedReadOnlyBatch,
  schemaReport,
  readRequiredSchema,
  setSqlExecutorForTests,
};

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`STEP47-A3 audit failed closed: ${error.message}\n`);
    process.exit(1);
  }
}
