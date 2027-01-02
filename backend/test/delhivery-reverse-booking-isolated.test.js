/**
 * Isolated reverse booking migration and concurrency checks.
 * Uses disposable MariaDB/MySQL databases only. No production data or provider calls.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { ISOLATED_FAKE_REVERSE } from "../services/delhivery-returns.js";
import { executeAuthorizedReverseBooking } from "../services/delhivery-reverse-booking.js";
import { requireShippingAccess } from "../controllers/delhivery-admin.controller.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationFile = path.join(here, "..", "scripts", "delhivery-reverse-booking-migration.sql");
const returnsMigrationFile = path.join(here, "..", "scripts", "delhivery-returns-migration.sql");

function isolatedEngineConfigs() {
  const mariaBinDefault = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\binaries\\mariadb-10.11.14-winx64\\bin\\mysql.exe";
  const mariaSecretDefault = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";
  const mysqlBinDefault = "C:\\Program Files\\MySQL\\MySQL Server 8.0\\bin\\mysql.exe";
  return [
    {
      name: "MariaDB",
      bin: process.env.GC_MARIADB_BIN || (fs.existsSync(mariaBinDefault) ? mariaBinDefault : ""),
      port: process.env.GC_MARIADB_PORT || "3312",
      user: "root",
      password: process.env.GC_MARIADB_PASSWORD
        || (fs.existsSync(process.env.GC_MARIADB_ROOT_SECRET || mariaSecretDefault)
          ? fs.readFileSync(process.env.GC_MARIADB_ROOT_SECRET || mariaSecretDefault, "utf8").trim()
          : ""),
      database: "gc_reverse_booking_maria_itest",
    },
    {
      name: "MySQL",
      bin: process.env.GC_MYSQL_BIN || (fs.existsSync(mysqlBinDefault) ? mysqlBinDefault : ""),
      port: process.env.GC_MYSQL_PORT || "3308",
      user: "root",
      password: process.env.GC_MYSQL_PASSWORD || "",
      database: "gc_reverse_booking_mysql_itest",
    },
  ];
}

function createSqlClient(engine) {
  const env = { ...process.env };
  if (engine.password) env.MYSQL_PWD = engine.password;
  const args = ["-h", "127.0.0.1", "-P", String(engine.port), "-u", engine.user];
  return {
    runRoot(sql) {
      return spawnSync(engine.bin, [...args, "-e", sql], { encoding: "utf8", env });
    },
    runDb(sql) {
      return spawnSync(engine.bin, [...args, "-D", engine.database, "-N", "-e", sql], { encoding: "utf8", env });
    },
    applyFile(filePath) {
      return spawnSync(engine.bin, [...args, engine.database], {
        input: fs.readFileSync(filePath, "utf8"),
        encoding: "utf8",
        env,
      });
    },
  };
}

async function withIsolatedEngine(t, engine, work) {
  if (!engine.bin || !fs.existsSync(engine.bin)) {
    t.skip(`isolated ${engine.name} client is required`);
    return;
  }
  const client = createSqlClient(engine);
  const reset = client.runRoot(`DROP DATABASE IF EXISTS ${engine.database}; CREATE DATABASE ${engine.database};`);
  if (reset.status !== 0) {
    const detail = `${reset.stderr || ""} ${reset.stdout || ""}`;
    if (/can't connect|10061|2002|2003|refused|Access denied/i.test(detail)) {
      t.skip(`isolated ${engine.name} server is not reachable`);
      return;
    }
    assert.equal(reset.status, 0, detail);
  }
  try {
    await work(client, engine);
  } finally {
    client.runRoot(`DROP DATABASE IF EXISTS ${engine.database};`);
  }
}

function seedBaseSchema(client) {
  assert.equal(client.runDb(`
    CREATE TABLE orders (
      id INT NOT NULL PRIMARY KEY,
      order_number VARCHAR(40) NOT NULL,
      order_status VARCHAR(40) NOT NULL,
      delivery_method VARCHAR(40) NOT NULL,
      customer_name VARCHAR(120) NOT NULL,
      customer_phone VARCHAR(40) NOT NULL,
      street_address VARCHAR(255) NOT NULL,
      city VARCHAR(80) NOT NULL,
      state VARCHAR(80) NOT NULL,
      zip_code VARCHAR(12) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    CREATE TABLE order_items (
      id INT NOT NULL PRIMARY KEY,
      order_id INT NOT NULL,
      product_name VARCHAR(255) NOT NULL,
      quantity INT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    CREATE TABLE return_requests (
      id INT NOT NULL PRIMARY KEY,
      order_id INT NOT NULL,
      request_type VARCHAR(40) NOT NULL,
      status VARCHAR(80) NOT NULL,
      reason TEXT NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
    CREATE TABLE delhivery_shipments (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      order_id INT NOT NULL,
      order_number VARCHAR(40) NOT NULL,
      booking_reference VARCHAR(80) NOT NULL,
      awb_number VARCHAR(40) NULL,
      parcel_reference VARCHAR(40) NOT NULL,
      provider VARCHAR(40) NOT NULL DEFAULT 'delhivery',
      shipping_mode ENUM('surface','express') NOT NULL,
      payment_mode ENUM('prepaid','cod') NOT NULL,
      cod_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
      pickup_location VARCHAR(120) NOT NULL,
      packed_weight_grams INT UNSIGNED NOT NULL,
      length_cm DECIMAL(10,2) NOT NULL,
      width_cm DECIMAL(10,2) NOT NULL,
      height_cm DECIMAL(10,2) NOT NULL,
      booking_status VARCHAR(40) NOT NULL,
      provider_status VARCHAR(80) NULL,
      shipment_type VARCHAR(20) NULL,
      created_by INT NULL,
      updated_by INT NULL,
      PRIMARY KEY (id),
      UNIQUE KEY uq_delhivery_booking_reference (booking_reference),
      UNIQUE KEY uq_delhivery_awb (awb_number)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
  `).status, 0, "base reverse booking schema");
}

function seedExistingRows(client) {
  assert.equal(client.runDb(`
    INSERT INTO orders
      (id, order_number, order_status, delivery_method, customer_name, customer_phone, street_address, city, state, zip_code)
    VALUES
      (21, '9001', 'Delivered', 'Standard', 'Asha', '9999999999', '12 Market Road', 'Delhi', 'DL', '110001');
    INSERT INTO order_items (id, order_id, product_name, quantity) VALUES (31, 21, 'Kurta', 2);
    INSERT INTO return_requests (id, order_id, request_type, status, reason)
    VALUES (7, 21, 'Return', 'Approved', 'Size issue'), (8, 21, 'Return', 'Approved', 'Second request');
    INSERT INTO delhivery_shipments
      (id, order_id, order_number, booking_reference, awb_number, parcel_reference, shipping_mode, payment_mode,
       pickup_location, packed_weight_grams, length_cm, width_cm, height_cm, booking_status, shipment_type)
    VALUES
      (41, 21, '9001', '9001-P1', '48351010009999', 'P1', 'surface', 'prepaid',
       'Golden Creation Warehouse', 800, 20, 15, 10, 'booked', 'forward');
  `).status, 0, "seed existing reverse booking rows");
}

function seedLegacyReverseRows(client) {
  assert.equal(client.applyFile(returnsMigrationFile).status, 0, "legacy returns migration");
  assert.equal(client.runDb(`
    INSERT INTO delhivery_reverse_requests
      (id, order_id, forward_awb, reverse_reference, reverse_awb, approval_status, request_status, created_by)
    VALUES
      (3, 21, '48351010009999', 'RVP-LEGACY-3', NULL, 'approved', 'failed', 1);
    INSERT INTO delhivery_reverse_items (reverse_request_id, order_item_id, quantity)
    VALUES (3, 31, 1);
  `).status, 0, "legacy reverse rows");
}

async function openPool(engine) {
  return mysql.createPool({
    allowPublicKeyRetrieval: true,
    host: "127.0.0.1",
    port: Number(engine.port),
    user: engine.user,
    password: engine.password || undefined,
    database: engine.database,
    waitForConnections: true,
    connectionLimit: 4,
  });
}

function bookingDeps(pool, extras = {}) {
  const query = async (sql, params = []) => {
    const [rows] = await pool.execute(sql, params);
    return rows;
  };
  const runTransaction = async (work) => {
    const conn = await pool.getConnection();
    try {
      await conn.beginTransaction();
      const txQuery = async (sql, params = []) => {
        const [rows] = await conn.execute(sql, params);
        return rows;
      };
      const result = await work(txQuery);
      await conn.commit();
      return result;
    } catch (error) {
      await conn.rollback();
      throw error;
    } finally {
      conn.release();
    }
  };
  return {
    query,
    runTransaction,
    isolatedFakeReverse: ISOLATED_FAKE_REVERSE,
    readConfig: () => ({ pickupLocation: "Golden Creation Warehouse", originPin: "110020" }),
    adminId: 1,
    ...extras,
  };
}

test("reverse booking migration SQL is additive and replay-safe", () => {
  const sql = fs.readFileSync(migrationFile, "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS delhivery_reverse_requests/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS delhivery_reverse_attempts/);
  assert.match(sql, /ADD COLUMN return_request_id/);
  assert.match(sql, /uq_delhivery_reverse_awb/);
  assert.match(sql, /uq_delhivery_reverse_active_return/);
  assert.equal(/\bDROP TABLE\b/i.test(sql), false);
  assert.equal(/\bDELETE FROM\b/i.test(sql), false);
  assert.equal(/\bUPDATE\s+orders\b/i.test(sql), false);
});

test("shipping access is required for reverse booking authorization", () => {
  const denied = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  requireShippingAccess({ admin: { id: 4, role: "staff", permissions: [] } }, denied, () => {});
  assert.equal(denied.statusCode, 403);
});

for (const engine of isolatedEngineConfigs()) {
  test(`isolated ${engine.name}: reverse migration preserves rows and is idempotent`, async (t) => {
    await withIsolatedEngine(t, engine, async (client) => {
      seedBaseSchema(client);
      seedExistingRows(client);
      seedLegacyReverseRows(client);
      const beforeOrders = client.runDb("SELECT id, order_number, order_status FROM orders ORDER BY id");
      const beforeShipments = client.runDb("SELECT id, awb_number, booking_status, shipment_type FROM delhivery_shipments ORDER BY id");
      const beforeReverse = client.runDb("SELECT id, reverse_reference, request_status, IFNULL(reverse_awb,'NULL') FROM delhivery_reverse_requests ORDER BY id");
      const beforeItems = client.runDb("SELECT reverse_request_id, order_item_id, quantity FROM delhivery_reverse_items ORDER BY id");

      const firstApply = client.applyFile(migrationFile);
      assert.equal(firstApply.status, 0, `first reverse migration apply failed: ${firstApply.stderr}`);
      const secondApply = client.applyFile(migrationFile);
      assert.equal(secondApply.status, 0, `second reverse migration apply failed: ${secondApply.stderr}`);

      assert.equal(client.runDb("SELECT id, order_number, order_status FROM orders ORDER BY id").stdout, beforeOrders.stdout);
      assert.equal(client.runDb("SELECT id, awb_number, booking_status, shipment_type FROM delhivery_shipments ORDER BY id").stdout, beforeShipments.stdout);
      assert.equal(client.runDb("SELECT id, reverse_reference, request_status, IFNULL(reverse_awb,'NULL') FROM delhivery_reverse_requests ORDER BY id").stdout, beforeReverse.stdout);
      assert.equal(client.runDb("SELECT reverse_request_id, order_item_id, quantity FROM delhivery_reverse_items ORDER BY id").stdout, beforeItems.stdout);

      const columns = client.runDb("SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'delhivery_reverse_requests' AND COLUMN_NAME IN ('return_request_id','active_return_key') ORDER BY COLUMN_NAME");
      assert.match(columns.stdout.replace(/\r/g, ""), /active_return_key/);
      assert.match(columns.stdout.replace(/\r/g, ""), /return_request_id/);
      const attempts = client.runDb("SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'delhivery_reverse_attempts'");
      assert.match(attempts.stdout.replace(/\r/g, ""), /1/);
    });
  });

  test(`isolated ${engine.name}: duplicate reverse AWB and open return claims are rejected`, async (t) => {
    await withIsolatedEngine(t, engine, async (client) => {
      seedBaseSchema(client);
      seedExistingRows(client);
      assert.equal(client.applyFile(migrationFile).status, 0);
      assert.equal(client.runDb(`
        INSERT INTO delhivery_reverse_requests
          (order_id, return_request_id, forward_awb, reverse_reference, reverse_awb, approval_status, request_status)
        VALUES
          (21, 7, '48351010009999', 'RVP-9001-7', '86579810000022', 'approved', 'booked');
      `).status, 0);
      const duplicateAwb = client.runDb(`
        INSERT INTO delhivery_reverse_requests
          (order_id, return_request_id, forward_awb, reverse_reference, reverse_awb, approval_status, request_status)
        VALUES
          (21, 8, '48351010009999', 'RVP-9001-8', '86579810000022', 'approved', 'booked');
      `);
      assert.notEqual(duplicateAwb.status, 0);
      const duplicateOpen = client.runDb(`
        INSERT INTO delhivery_reverse_requests
          (order_id, return_request_id, forward_awb, reverse_reference, reverse_awb, approval_status, request_status)
        VALUES
          (21, 7, '48351010009999', 'RVP-9001-7B', NULL, 'approved', 'reconciliation_required');
      `);
      assert.notEqual(duplicateOpen.status, 0);
      const preserved = client.runDb("SELECT reverse_reference, reverse_awb FROM delhivery_reverse_requests WHERE return_request_id = 7");
      assert.match(preserved.stdout.replace(/\r/g, ""), /RVP-9001-7/);
      assert.match(preserved.stdout.replace(/\r/g, ""), /86579810000022/);
    });
  });

  test(`isolated ${engine.name}: missing reverse storage fails closed and concurrent quantities stay within delivered stock`, async (t) => {
    await withIsolatedEngine(t, engine, async (client) => {
      seedBaseSchema(client);
      seedExistingRows(client);
      const pool = await openPool(engine);
      try {
        const missing = await executeAuthorizedReverseBooking({
          returnRequestId: 7,
          orderNumber: "9001",
          items: [{ orderItemId: 31, quantity: 1 }],
          confirm: true,
          reason: "Approved customer return",
        }, bookingDeps(pool, {
          providerResponse: {
            success: true,
            pickups_count: 1,
            packages: [{ payment: "Pickup", status: "Success", waybill: "86579810000022" }],
          },
        }));
        assert.equal(missing.code, "REVERSE_SCHEMA_MISSING");
        assert.equal(missing.providerRequest, false);

        assert.equal(client.applyFile(migrationFile).status, 0);
        const closed = await executeAuthorizedReverseBooking({
          returnRequestId: 7,
          orderNumber: "9001",
          items: [{ orderItemId: 31, quantity: 1 }],
          confirm: true,
          reason: "Approved customer return",
        }, {
          ...bookingDeps(pool),
          isolatedFakeReverse: undefined,
        });
        assert.equal(closed.code, "REVERSE_EXECUTION_DISABLED");
        assert.equal(closed.providerRequest, false);

        let calls = 0;
        const first = executeAuthorizedReverseBooking({
          returnRequestId: 7,
          orderNumber: "9001",
          items: [{ orderItemId: 31, quantity: 2 }],
          confirm: true,
          reason: "Approved customer return",
        }, bookingDeps(pool, {
          createReverse: async () => {
            calls += 1;
            await new Promise((resolve) => setTimeout(resolve, 150));
            return { outcome: "booked", awbs: ["86579810000022"], requests: 1, pickupScheduledAutomatically: true };
          },
        }));
        const second = executeAuthorizedReverseBooking({
          returnRequestId: 8,
          orderNumber: "9001",
          items: [{ orderItemId: 31, quantity: 1 }],
          confirm: true,
          reason: "Approved customer return",
        }, bookingDeps(pool, {
          createReverse: async () => {
            calls += 1;
            return { outcome: "booked", awbs: ["86579810000023"], requests: 1, pickupScheduledAutomatically: true };
          },
        }));
        const results = await Promise.all([first, second]);
        const booked = results.filter((row) => row.ok === true);
        const blocked = results.filter((row) => row.ok !== true);
        assert.equal(booked.length, 1);
        assert.equal(blocked.length, 1);
        assert.equal(["REVERSE_INELIGIBLE", "REVERSE_DUPLICATE"].includes(blocked[0].code), true);
        assert.equal(calls, 1);
        const reserved = client.runDb("SELECT COALESCE(SUM(quantity),0) FROM delhivery_reverse_items");
        assert.match(reserved.stdout.replace(/\r/g, ""), /^2\s*$/);
        const forward = client.runDb("SELECT awb_number FROM delhivery_shipments WHERE shipment_type = 'forward'");
        assert.match(forward.stdout.replace(/\r/g, ""), /48351010009999/);
      } finally {
        await pool.end();
      }
    });
  });
}
