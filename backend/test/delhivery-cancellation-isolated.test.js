/**
 * Isolated cancellation migration and acknowledgement checks.
 * Uses disposable MariaDB/MySQL databases only. No production data or live provider calls.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { requireShippingAccess } from "../controllers/delhivery-admin.controller.js";
import {
  executeAuthorizedShipmentCancellation,
  listCancellationAuditHistory,
  loadCancellationShipment,
} from "../services/delhivery-cancellation-operations.js";
import { reserveDurableCancellation } from "../services/delhivery-shipment-lifecycle.js";
import { DELHIVERY_CANCELLATION_RUNTIME_ENABLED_ENV } from "../services/delhivery-cancellation-execution-gate.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const isolatedMigrationFile = path.join(here, "..", "scripts", "delhivery-cancellation-migration.sql");
const productionCandidateFile = path.join(here, "..", "scripts", "delhivery-cancellation-migration-production-candidate.sql");
const shipmentMigrationFile = path.join(here, "..", "scripts", "delhivery-shipment-migration.sql");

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
      database: "gc_cancellation_maria_itest",
    },
    {
      name: "MySQL",
      bin: process.env.GC_MYSQL_BIN || (fs.existsSync(mysqlBinDefault) ? mysqlBinDefault : ""),
      port: process.env.GC_MYSQL_PORT || "3308",
      user: "root",
      password: process.env.GC_MYSQL_PASSWORD || "",
      database: "gc_cancellation_mysql_itest",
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
  assert.equal(client.applyFile(shipmentMigrationFile).status, 0, "shipment schema");
  assert.equal(client.runDb(`
    CREATE TABLE IF NOT EXISTS delhivery_tracking_events (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      awb_number VARCHAR(40) NOT NULL,
      raw_status VARCHAR(80) NOT NULL,
      status_type VARCHAR(20) NOT NULL,
      scanned_at VARCHAR(40) NOT NULL,
      location VARCHAR(160) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uq_delhivery_tracking_event (awb_number, scanned_at, raw_status, location),
      KEY idx_delhivery_tracking_awb (awb_number, scanned_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
  `).status, 0, "tracking schema");
}

function seedExistingRows(client) {
  assert.equal(client.runDb(`
    INSERT INTO delhivery_shipments
      (id, order_id, order_number, booking_reference, awb_number, parcel_reference, shipping_mode, payment_mode,
       pickup_location, packed_weight_grams, length_cm, width_cm, height_cm, booking_status, provider_status, shipment_type)
    VALUES
      (9, 4, '9001', 'GC-9001', 'LIVEAWB9001', 'P1', 'surface', 'prepaid',
       'Golden Creation Warehouse', 800, 20, 15, 10, 'booked', 'UD', 'forward'),
      (106, 106, '106', 'GC-106', 'LIVEAWB106', 'P1', 'surface', 'prepaid',
       'Golden Creation Warehouse', 800, 20, 15, 10, 'booked', 'UD', 'forward'),
      (108, 108, '108', 'GC-108', '48351010003194', 'P1', 'surface', 'prepaid',
       'Golden Creation Warehouse', 800, 20, 15, 10, 'booked', 'UD', 'forward');
    INSERT INTO delhivery_tracking_events (awb_number, raw_status, status_type, scanned_at, location)
    VALUES
      ('LIVEAWB9001', 'Manifested', 'UD', '2026-12-30 10:00:00', 'Warehouse'),
      ('LIVEAWB106', 'Manifested', 'UD', '2026-12-30 10:00:00', 'Warehouse'),
      ('48351010003194', 'Manifested', 'UD', '2026-12-30 10:00:00', 'Warehouse');
  `).status, 0, "seed cancellation rows");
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
    connectionLimit: 6,
  });
}

function callbackPersistence(pool) {
  return {
    getConnection(callback) {
      pool.getConnection().then((conn) => {
        callback(null, {
          beginTransaction(cb) { conn.beginTransaction().then(() => cb()).catch(cb); },
          commit(cb) { conn.commit().then(() => cb()).catch(cb); },
          rollback(cb) { conn.rollback().then(() => cb()).catch(cb); },
          release() { conn.release(); },
          destroy() { conn.destroy(); },
          query(sql, params, cb) {
            conn.query(sql, params).then(([rows]) => cb(null, rows)).catch(cb);
          },
        });
      }).catch((error) => callback(error));
    },
    async read(sql, params = []) {
      const [rows] = await pool.query(sql, params);
      return rows;
    },
  };
}

function queryFromPool(pool) {
  return async (sql, params = []) => {
    const [rows] = await pool.query(sql, params);
    return rows;
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function runtimeEnv() {
  return {
    NODE_ENV: "test",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "staging",
    DELHIVERY_STAGING_API_TOKEN: "cancellation-isolated-token",
    [DELHIVERY_CANCELLATION_RUNTIME_ENABLED_ENV]: "true",
  };
}

test("cancellation migration SQL is additive and replay-safe", () => {
  const isolated = fs.readFileSync(isolatedMigrationFile, "utf8");
  const candidate = fs.readFileSync(productionCandidateFile, "utf8");
  for (const sql of [isolated, candidate]) {
    assert.match(sql, /CREATE TABLE IF NOT EXISTS delhivery_cancellation_operations/);
    assert.match(sql, /uq_delhivery_cancellation_active/);
    assert.match(sql, /ON DELETE RESTRICT/);
    assert.equal(/\bDROP TABLE\b/i.test(sql), false);
    assert.equal(/\bDELETE FROM\b/i.test(sql), false);
    assert.equal(/\bUPDATE\s+orders\b/i.test(sql), false);
    assert.equal(/\bUPDATE\s+delhivery_shipments\b/i.test(sql), false);
  }
});

test("shipping access is required for cancellation authorization", () => {
  const denied = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  requireShippingAccess({ admin: { id: 4, role: "staff", permissions: [] } }, denied, () => {});
  assert.equal(denied.statusCode, 403);
});

for (const engine of isolatedEngineConfigs()) {
  test(`isolated ${engine.name}: cancellation migration preserves rows and is idempotent twice`, async (t) => {
    await withIsolatedEngine(t, engine, async (client) => {
      seedBaseSchema(client);
      seedExistingRows(client);
      const beforeShipments = client.runDb("SELECT id, order_number, awb_number, booking_status, provider_status FROM delhivery_shipments ORDER BY id");
      const beforeTracking = client.runDb("SELECT awb_number, raw_status, status_type FROM delhivery_tracking_events ORDER BY awb_number");

      const firstIsolated = client.applyFile(isolatedMigrationFile);
      assert.equal(firstIsolated.status, 0, `first isolated cancellation migration apply failed: ${firstIsolated.stderr}`);
      const secondIsolated = client.applyFile(isolatedMigrationFile);
      assert.equal(secondIsolated.status, 0, `second isolated cancellation migration apply failed: ${secondIsolated.stderr}`);

      assert.equal(client.runDb("DROP TABLE delhivery_cancellation_operations").status, 0);
      const firstCandidate = client.applyFile(productionCandidateFile);
      assert.equal(firstCandidate.status, 0, `first production-candidate cancellation migration apply failed: ${firstCandidate.stderr}`);
      const secondCandidate = client.applyFile(productionCandidateFile);
      assert.equal(secondCandidate.status, 0, `second production-candidate cancellation migration apply failed: ${secondCandidate.stderr}`);

      assert.equal(client.runDb("SELECT id, order_number, awb_number, booking_status, provider_status FROM delhivery_shipments ORDER BY id").stdout, beforeShipments.stdout);
      assert.equal(client.runDb("SELECT awb_number, raw_status, status_type FROM delhivery_tracking_events ORDER BY awb_number").stdout, beforeTracking.stdout);

      const uniqueKey = client.runDb("SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'delhivery_cancellation_operations' AND INDEX_NAME = 'uq_delhivery_cancellation_active'");
      assert.match(uniqueKey.stdout.replace(/\r/g, ""), /uq_delhivery_cancellation_active/);
      const fk = client.runDb("SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'delhivery_cancellation_operations' AND CONSTRAINT_TYPE = 'FOREIGN KEY'");
      assert.match(fk.stdout.replace(/\r/g, ""), /fk_delhivery_cancellation_shipment/);
    });
  });

  test(`isolated ${engine.name}: acknowledgement cannot refund, restore stock, or duplicate cancellation`, async (t) => {
    await withIsolatedEngine(t, engine, async (client) => {
      seedBaseSchema(client);
      seedExistingRows(client);
      assert.equal(client.applyFile(productionCandidateFile).status, 0);
      assert.equal(client.applyFile(productionCandidateFile).status, 0);
      const pool = await openPool(engine);
      try {
        const query = queryFromPool(pool);
        const persistence = callbackPersistence(pool);
        const shipment = await loadCancellationShipment(query, 9);
        assert.equal(shipment.rawStatus, "Manifested");
        assert.equal(shipment.orderNumber, "9001");

        const closed = await executeAuthorizedShipmentCancellation(shipment, {
          confirm: true,
          adminId: 7,
        }, {
          env: { NODE_ENV: "test", DELHIVERY_ENV: "staging" },
          persistence,
          fetchImpl: async () => { throw new Error("network"); },
        });
        assert.equal(closed.code, "CANCELLATION_EXECUTION_DISABLED");
        assert.equal(closed.providerRequest, false);
        assert.equal(closed.refundsPayment, false);
        assert.equal(closed.restoresStock, false);
        assert.equal(client.runDb("SELECT COUNT(*) FROM delhivery_cancellation_operations").stdout.replace(/\r/g, "").trim(), "0");

        let calls = 0;
        const acknowledged = await executeAuthorizedShipmentCancellation(shipment, {
          confirm: true,
          adminId: 7,
        }, {
          env: runtimeEnv(),
          persistence,
          fetchImpl: async () => {
            calls += 1;
            return jsonResponse({ status: true, remark: "Shipment has been cancelled.", waybill: "LIVEAWB9001" });
          },
        });
        assert.equal(calls, 1);
        assert.equal(acknowledged.cancelled, false);
        assert.equal(acknowledged.confirmed, false);
        assert.equal(acknowledged.refundsPayment, false);
        assert.equal(acknowledged.restoresStock, false);
        assert.equal(acknowledged.stillManifested, true);
        assert.equal(acknowledged.reconciliationRequired, true);
        assert.equal(client.runDb("SELECT booking_status, provider_status FROM delhivery_shipments WHERE id = 9").stdout.replace(/\r/g, ""), "booked\tUD\n");
        assert.equal(client.runDb("SELECT raw_status FROM delhivery_tracking_events WHERE awb_number = 'LIVEAWB9001'").stdout.replace(/\r/g, "").trim(), "Manifested");
        assert.equal(client.runDb("SELECT operation_status FROM delhivery_cancellation_operations WHERE shipment_id = 9").stdout.replace(/\r/g, "").trim(), "reconciliation_required");

        const duplicate = await executeAuthorizedShipmentCancellation(await loadCancellationShipment(query, 9), {
          confirm: true,
          adminId: 7,
        }, {
          env: runtimeEnv(),
          persistence,
          fetchImpl: async () => {
            calls += 1;
            return jsonResponse({ status: true, remark: "Shipment has been cancelled.", waybill: "LIVEAWB9001" });
          },
        });
        assert.equal(["CANCELLATION_DUPLICATE", "CANCELLATION_OPERATION_EXISTS"].includes(duplicate.code), true);
        assert.equal(duplicate.providerRequest, false);
        assert.equal(calls, 1);
        assert.equal(duplicate.refundsPayment, false);
        assert.equal(duplicate.restoresStock, false);

        const history = await listCancellationAuditHistory(query, { shipmentId: 9, limit: 10 });
        assert.equal(history.schemaReady, true);
        assert.equal(history.rows.length, 1);
        assert.equal(history.rows[0].cancelled, false);
        assert.equal(history.rows[0].refundsPayment, false);
        assert.equal(history.rows[0].restoresStock, false);
      } finally {
        await pool.end();
      }
    });
  });

  test(`isolated ${engine.name}: orders 106 and 108 remain protected and concurrent reservation is unique`, async (t) => {
    await withIsolatedEngine(t, engine, async (client) => {
      seedBaseSchema(client);
      seedExistingRows(client);
      assert.equal(client.applyFile(productionCandidateFile).status, 0);
      const pool = await openPool(engine);
      try {
        const query = queryFromPool(pool);
        const persistence = callbackPersistence(pool);
        const blocked106 = await reserveDurableCancellation({
          id: 106,
          rawStatus: "Manifested",
        }, { confirm: true, adminId: 7, shipmentId: 106 }, persistence);
        assert.equal(blocked106.code, "ORDER_106_BLOCKED");
        assert.equal(blocked106.reservationWritten, false);

        const blocked108 = await reserveDurableCancellation({
          id: 108,
          rawStatus: "Manifested",
        }, { confirm: true, adminId: 7, shipmentId: 108 }, persistence);
        assert.equal(blocked108.code, "PROTECTED_LIVE_SHIPMENT");
        assert.equal(blocked108.reservationWritten, false);

        const shipment = await loadCancellationShipment(query, 9);
        let calls = 0;
        const first = executeAuthorizedShipmentCancellation(shipment, { confirm: true, adminId: 7 }, {
          env: runtimeEnv(),
          persistence,
          fetchImpl: async () => {
            calls += 1;
            await new Promise((resolve) => setTimeout(resolve, 150));
            return jsonResponse({ status: true, remark: "Shipment has been cancelled.", waybill: "LIVEAWB9001" });
          },
        });
        const second = executeAuthorizedShipmentCancellation(shipment, { confirm: true, adminId: 8 }, {
          env: runtimeEnv(),
          persistence,
          fetchImpl: async () => {
            calls += 1;
            return jsonResponse({ status: true, remark: "Shipment has been cancelled.", waybill: "LIVEAWB9001" });
          },
        });
        const results = await Promise.all([first, second]);
        const acknowledged = results.filter((row) => row.reconciliationRequired === true && row.providerRequest === true);
        const blocked = results.filter((row) => row.providerRequest !== true);
        assert.equal(acknowledged.length, 1);
        assert.equal(blocked.length, 1);
        assert.equal(calls, 1);
        assert.equal(results.every((row) => row.cancelled === false && row.refundsPayment === false && row.restoresStock === false), true);
        assert.equal(client.runDb("SELECT COUNT(*) FROM delhivery_cancellation_operations WHERE shipment_id = 9").stdout.replace(/\r/g, "").trim(), "1");
        assert.equal(client.runDb("SELECT COUNT(*) FROM delhivery_cancellation_operations WHERE shipment_id IN (106, 108)").stdout.replace(/\r/g, "").trim(), "0");
        assert.equal(client.runDb("SELECT booking_status FROM delhivery_shipments WHERE id IN (106, 108) ORDER BY id").stdout.replace(/\r/g, ""), "booked\nbooked\n");
      } finally {
        await pool.end();
      }
    });
  });
}
