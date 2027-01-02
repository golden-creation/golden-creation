/** Pickup safety on disposable isolated databases with the real schema. Provider is mocked. */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import mysql from "mysql2/promise";

import {
  DELHIVERY_AUTHORIZED_PICKUP_AWB as HELD_AWB,
  DELHIVERY_AUTHORIZED_PICKUP_DATE as HELD_DATE,
  DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE as HELD_MANIFEST,
  DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE as HELD_REQUEST,
  DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV as MANUAL,
  addIstCalendarDays,
  istPickupCalendarDate,
} from "../services/delhivery-pickup.js";
import { buildProductionPickupRequestDeps, previewAdminDelhiveryPickup, runAdminDelhiveryPickup } from "../services/delhivery-admin-pickup-flow.js";
import defaultDb from "../config/db.js";
import { CANCELLATION_PICKUP_CONFLICT_CODE as CONFLICT } from "../services/delhivery-pickup-claim-guard.js";
import { createCancellationPersistence } from "../services/delhivery-cancellation-operations.js";
import { reserveDurableCancellation } from "../services/delhivery-shipment-lifecycle.js";
import { cancelStoredOrder } from "../services/order-cancellation-store.js";
import { ISOLATED_UNRESTRICTED_PICKUP } from "../services/delhivery-pickup-pilot-scope.js";
import { loadEligibleAutomaticPickupShipments, loadOccupiedPickupDates } from "../services/delhivery-pickup-scheduler.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY as FACILITY } from "../services/delhivery-serviceability.js";
import { createProductionBookingRunTransaction } from "../controllers/delhivery-admin.controller.js";
import { FIXTURE_ORDER_TABLES, fixtureOrder, insertFixtureOrder } from "./delhivery-pickup-eligibility-fixtures.js";

const sqlFile = (name) => fs.readFileSync(new URL(`../scripts/${name}`, import.meta.url), "utf8");
const secret = process.env.GC_MARIADB_ROOT_SECRET || "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";
const ci = process.env.GITHUB_ACTIONS === "true" && process.env.DB_PORT === "3306" && process.env.DB_USER === "root" && process.env.DB_NAME === "gc_ci";
const engines = ci
  ? [{ name: "CI database", port: 3306, password: process.env.DB_PASSWORD }]
  : [
    { name: "MariaDB", port: Number(process.env.GC_MARIADB_PORT || 3312), password: process.env.GC_MARIADB_PASSWORD || (fs.existsSync(secret) ? fs.readFileSync(secret, "utf8").trim() : null) },
    { name: "MySQL", port: Number(process.env.GC_MYSQL_PORT || 3308), password: process.env.GC_MYSQL_PASSWORD || "" },
  ];

const day = (n) => addIstCalendarDays(istPickupCalendarDate(), n);
const ADMIN = { id: 7, role: "operations", permissions: ["shipping"] };
const env = {
  NODE_ENV: "production", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "production",
  DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com", DELHIVERY_PRODUCTION_API_TOKEN: "fake-production-token-iso",
  DELHIVERY_ORIGIN_PIN: "122011", DELHIVERY_PICKUP_LOCATION: FACILITY, DELHIVERY_TIMEOUT_MS: "10000", [MANUAL]: "true",
};
const reply = (payload) => ({ ok: true, status: 200, text: async () => JSON.stringify(payload) });

for (const engine of engines) {
  test(`pickup safety on isolated ${engine.name}`, { timeout: 90000 }, async (t) => {
    if (engine.password == null || (engine.port === 3306 && !ci)) return t.skip("isolated database is not configured");
    const conn = { host: "127.0.0.1", port: engine.port, user: "root", password: engine.password, allowPublicKeyRetrieval: true, connectTimeout: 3000 };
    let root;
    try { root = await mysql.createConnection({ ...conn, multipleStatements: true }); } catch { return t.skip(`isolated ${engine.name} is not reachable`); }
    const db = "gc_pickup_safety_itest";
    let pool;
    try {
      await root.query(`DROP DATABASE IF EXISTS ${db}; CREATE DATABASE ${db}; USE ${db};`);
      for (const file of ["delhivery-shipment-migration.sql", "delhivery-shipment-type-migration.sql", "delhivery-manifest-migration.sql",
        "delhivery-tracking-migration.sql", "delhivery-pickup-claim-scope-migration.sql", "delhivery-cancellation-migration-production-candidate.sql"]) {
        await root.query(sqlFile(file));
      }
      await root.query(FIXTURE_ORDER_TABLES);
      pool = mysql.createPool({ ...conn, database: db, connectionLimit: 8 });
      const query = async (sql, params) => (await pool.query(sql, params))[0];
      const runTransaction = createProductionBookingRunTransaction((cb) => pool.pool.getConnection(cb));

      for (const [id, ref] of [[1, HELD_MANIFEST], [2, "GC-MF-A"], [3, "GC-MF-B"]]) {
        await query("INSERT INTO delhivery_manifests (id, manifest_reference, pickup_location, shipping_mode, manifest_status) VALUES (?, ?, ?, 'surface', 'active')", [id, ref, FACILITY]);
      }
      const seed = async (id, { order = 1000 + id, awb = `4835101000${String(id).padStart(4, "0")}`, manifest = 2, cod = false } = {}) => {
        await insertFixtureOrder(query, fixtureOrder(order, String(order), cod ? { payment_method: "Full COD", payment_status: "Pending", amount_paid: 0, cod_due: 500 } : {}));
        const insert = "INSERT INTO delhivery_shipments (id, order_id, order_number, booking_reference, awb_number, parcel_reference, shipping_mode, payment_mode, cod_amount, pickup_location, packed_weight_grams, length_cm, width_cm, height_cm, booking_status, provider_status, shipment_type) VALUES (?, ?, ?, ?, ?, ?, 'surface', ?, ?, ?, 250, 20.5, 10, 5, ?, ?, ?)";
        await query(insert, [1000 + id, order, String(order), `packing-${order}`, null, "packing", "prepaid", 0, "", "packing_saved", null, null]);
        await query(insert, [id, order, String(order), `B${id}`, awb, "1", cod ? "cod" : "prepaid", cod ? 500 : 0, FACILITY, "booked", "UD", "forward"]);
        await query("INSERT INTO delhivery_booking_attempts (shipment_id, attempt_status) VALUES (?, 'booked')", [id]);
        await query("INSERT INTO delhivery_manifest_entries (manifest_id, shipment_id, entry_status) VALUES (?, ?, 'active')", [manifest, id]);
        await query("INSERT INTO delhivery_tracking_events (awb_number, raw_status, status_type, scanned_at, location) VALUES (?, 'Manifested', 'UD', '2026-12-30T10:00:00', 'Hub')", [awb]);
      };
      await seed(4, { order: 108, awb: HELD_AWB, manifest: 1, cod: true });
      await query("INSERT INTO delhivery_pickup_requests (id, request_reference, pickup_location, pickup_date, pickup_time, expected_package_count, manifest_reference, request_status) VALUES (1, ?, ?, ?, '12:00:00', 1, ?, 'reconciliation_required')", [HELD_REQUEST, FACILITY, HELD_DATE, HELD_MANIFEST]);
      await query("INSERT INTO delhivery_pickup_shipments (pickup_request_id, shipment_id) VALUES (1, 4)");
      const heldBefore = await query("SELECT * FROM delhivery_pickup_requests WHERE id = 1");
      for (const id of [10, 11, 12, 13, 14, 15, 16]) await seed(id, { manifest: id % 2 ? 3 : 2, cod: id === 11 });

      let calls = 0;
      let respond = () => reply({ pickup_id: 700000 + calls });
      const deps = buildProductionPickupRequestDeps({
        env, query, runTransaction, readConfig: () => ({ pickupLocation: FACILITY }),
        providerTransport: async () => { calls += 1; await new Promise((r) => setTimeout(r, 30)); return respond(); },
      });
      // Multi-shipment coverage. The pilot restriction is exercised separately below.
      deps.isolatedUnrestrictedPickup = ISOLATED_UNRESTRICTED_PICKUP;
      const body = (id, n, o = {}) => ({ pickupLocation: FACILITY, pickupDate: day(n), pickupTime: "13:00:00", manifestReference: id % 2 ? "GC-MF-B" : "GC-MF-A", shipmentIds: [id], ...o });
      const submit = (id, n, o, d = deps) => runAdminDelhiveryPickup({ admin: ADMIN, body: body(id, n, o) }, d);
      const preview = (id, n, o) => previewAdminDelhiveryPickup({ admin: ADMIN, body: body(id, n, o) }, deps);
      const claims = async () => Number((await query("SELECT COUNT(*) AS n FROM delhivery_pickup_requests"))[0].n);

      assert.equal((await preview(10, 1)).httpStatus, 200);
      assert.equal((await preview(11, 1)).httpStatus, 200);
      assert.equal((await submit(4, 1, { manifestReference: HELD_MANIFEST })).body.code, "PICKUP_HISTORICAL_HOLD");
      assert.equal((await submit(10, 1, { manifestReference: "GC-MF-B" })).body.code, "PICKUP_MANIFEST_MEMBERSHIP_INVALID");
      assert.equal(await claims(), 1);

      // A cancellation committed while the claim waits for the shipment lock is observed.
      const other = await pool.getConnection();
      await other.beginTransaction();
      await other.query("SELECT id FROM delhivery_shipments WHERE id = 10 FOR UPDATE");
      await other.query("INSERT INTO delhivery_cancellation_operations (shipment_id, awb_number, booking_reference, owner_admin_id, operation_status) VALUES (10, '48351010000010', 'B10', 7, 'reserved')");
      let reached;
      const waiting = new Promise((r) => { reached = r; });
      const pending = submit(10, 1, {}, { ...deps, runTransaction: (work) => { reached(); return runTransaction(work); } });
      await waiting;
      await new Promise((r) => setTimeout(r, 200));
      await other.commit();
      other.release();
      assert.equal((await pending).body.code, "PICKUP_CANCELLATION_ACTIVE");
      assert.equal(calls, 0);

      // Same shipment, different dates.
      const cross = await Promise.all([submit(12, 1), submit(12, 2)]);
      assert.deepEqual(cross.map((r) => r.httpStatus).sort(), [201, 409], JSON.stringify(cross.map((r) => r.body.code)));
      assert.ok(cross.some((r) => r.body.code === "PICKUP_SHIPMENT_ALREADY_CLAIMED"));
      assert.equal(calls, 1);

      // Different shipments and manifests, same facility and date.
      const same = await Promise.all([submit(11, 3), submit(14, 3)]);
      assert.deepEqual(same.map((r) => r.httpStatus).sort(), [201, 409], JSON.stringify(same.map((r) => r.body.code)));
      assert.equal(calls, 2);

      respond = () => reply({ error: { code: 669, message: "A Pickup Request Already Exist" }, pickup_id: 800001, pr_exist: true, status: true, success: false });
      const dup = await submit(16, 4);
      assert.equal(dup.body.code, "PICKUP_DUPLICATE");
      const [row] = await query("SELECT request_status, provider_reference, active_facility_date_key FROM delhivery_pickup_requests WHERE id = ?", [dup.body.pickupRequestId]);
      assert.equal(row.request_status, "reconciliation_required");
      assert.equal(row.provider_reference, null);
      assert.equal(row.active_facility_date_key, `${FACILITY}|${day(4)}`);
      const [attempt] = await query("SELECT error_code FROM delhivery_pickup_attempts WHERE pickup_request_id = ? ORDER BY id DESC LIMIT 1", [dup.body.pickupRequestId]);
      assert.equal(attempt.error_code, "PICKUP_DUPLICATE:800001");
      assert.equal((await submit(15, 4)).body.code, "PICKUP_DUPLICATE");
      assert.equal((await submit(16, 5)).body.code, "PICKUP_SHIPMENT_ALREADY_CLAIMED");
      assert.equal(calls, 3);

      respond = () => { throw Object.assign(new Error("aborted"), { name: "AbortError" }); };
      assert.equal((await submit(15, 5)).body.requestStatus, "reconciliation_required");
      assert.equal(calls, 4);

      const occupied = await loadOccupiedPickupDates(query, FACILITY);
      assert.ok([HELD_DATE, day(3), day(4), day(5)].every((d) => occupied.includes(d)), occupied.join());
      const loser = same[0].httpStatus === 201 ? 14 : 11;
      const candidates = await loadEligibleAutomaticPickupShipments(query, { verifyEligibility: true });
      assert.deepEqual(candidates.map((c) => Number(c.id)), [loser, 13].sort((a, b) => a - b));

      // Cancellation conflicts with an active claim, including one committed while it waits.
      await root.query(`ALTER TABLE order_items ADD product_id INT NULL, ADD variant_id INT NULL, ADD item_type VARCHAR(20) NULL, ADD bundle_items TEXT NULL;
        CREATE TABLE product_stock_audit_logs (id INT AUTO_INCREMENT PRIMARY KEY, adjustment_type VARCHAR(40), reason VARCHAR(160));
        CREATE TABLE order_status_history (id INT AUTO_INCREMENT PRIMARY KEY, order_id INT, status VARCHAR(40), fulfillment_stock_source VARCHAR(20), changed_by VARCHAR(160));`);
      const persistence = createCancellationPersistence(pool.pool);
      const cancelShipment = (id) => reserveDurableCancellation({ id }, { confirm: true, adminId: 7, shipmentId: id }, persistence);
      const cancelOrder = async (id) => {
        const original = defaultDb.getConnection;
        defaultDb.getConnection = (cb) => pool.pool.getConnection(cb);
        try { return await cancelStoredOrder({ orderId: 1000 + id, reason: "Fixture reason" }); } finally { defaultDb.getConnection = original; }
      };
      for (const id of [12, 16]) {
        assert.equal((await cancelShipment(id)).code, CONFLICT);
        assert.equal((await cancelOrder(id)).code, CONFLICT);
      }
      assert.equal((await query("SELECT order_status FROM orders WHERE id = 1012"))[0].order_status, "Processing");

      for (const [id, cancel] of [[20, cancelShipment], [21, cancelOrder]]) {
        await seed(id);
        const claimer = await pool.getConnection();
        await claimer.beginTransaction();
        await claimer.query("SELECT id FROM orders WHERE id = ? FOR UPDATE", [1000 + id]);
        await claimer.query("SELECT id FROM delhivery_shipments WHERE id = ? FOR UPDATE", [id]);
        await claimer.query("INSERT INTO delhivery_pickup_requests (id, request_reference, pickup_location, pickup_date, pickup_time, expected_package_count, manifest_reference, request_status) VALUES (?, ?, ?, ?, '13:00:00', 1, 'GC-MF-A', 'reconciliation_required')", [900 + id, `PU-RACE-${id}`, FACILITY, day(id - 40)]);
        await claimer.query("INSERT INTO delhivery_pickup_shipments (pickup_request_id, shipment_id) VALUES (?, ?)", [900 + id, id]);
        const racing = cancel(id);
        await new Promise((r) => setTimeout(r, 200));
        await claimer.commit();
        claimer.release();
        assert.equal((await racing).code, CONFLICT);
      }

      // The pilot restriction on the real schema.
      respond = () => reply({ pickup_id: 700000 + calls });
      const pilot = (flags) => ({ ...deps, isolatedUnrestrictedPickup: undefined, env: { ...env, ...flags } });
      assert.equal((await submit(13, 6, {}, pilot({}))).body.code, "PICKUP_PILOT_SCOPE_REQUIRED");
      const scoped = pilot({ DELHIVERY_PICKUP_PILOT_ORDER_NUMBER: "1013", DELHIVERY_PICKUP_PILOT_DATE: day(6) });
      assert.equal((await submit(13, 7, {}, scoped)).body.code, "PICKUP_PILOT_DATE_NOT_AUTHORIZED");
      assert.equal((await submit(loser, 6, {}, scoped)).body.code, "PICKUP_PILOT_ORDER_NOT_AUTHORIZED");
      assert.equal(calls, 4);
      assert.equal((await submit(13, 6, {}, scoped)).httpStatus, 201);
      assert.equal((await cancelShipment(13)).code, CONFLICT);

      // Released claims and unclaimed shipments can still be cancelled.
      await query("UPDATE delhivery_pickup_requests SET request_status = 'resolved_absent' WHERE id = 920");
      assert.equal((await cancelShipment(20)).code, "CANCELLATION_RESERVED");
      await seed(22);
      assert.equal((await cancelOrder(22)).ok, true);
      assert.deepEqual(await query("SELECT * FROM delhivery_pickup_requests WHERE id = 1"), heldBefore);
    } finally {
      if (pool) await pool.end();
      await root.query(`DROP DATABASE IF EXISTS ${db}`);
      await root.end();
    }
  });
}
