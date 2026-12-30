/**
 * Isolated NDR migration and duplicate checks.
 * Uses disposable MariaDB/MySQL databases only. No production data or live provider calls.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import {
  executeAuthorizedNdrAction,
  loadNdrShipment,
} from "../services/delhivery-ndr-operations.js";
import { DELHIVERY_NDR_RUNTIME_ENABLED_ENV } from "../services/delhivery-ndr-execution-gate.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const returnsMigrationFile = path.join(here, "..", "scripts", "delhivery-returns-migration.sql");
const productionCandidateFile = path.join(here, "..", "scripts", "delhivery-ndr-migration-production-candidate.sql");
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
      database: "gc_ndr_maria_itest",
    },
    {
      name: "MySQL",
      bin: process.env.GC_MYSQL_BIN || (fs.existsSync(mysqlBinDefault) ? mysqlBinDefault : ""),
      port: process.env.GC_MYSQL_PORT || "3308",
      user: "root",
      password: process.env.GC_MYSQL_PASSWORD || "",
      database: "gc_ndr_mysql_itest",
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
      PRIMARY KEY (id)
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
      ('LIVEAWB9001', 'Pending EOD-74', 'UD', '2026-12-30 10:00:00', 'Hub'),
      ('LIVEAWB106', 'Pending EOD-74', 'UD', '2026-12-30 10:00:00', 'Hub'),
      ('48351010003194', 'Pending EOD-74', 'UD', '2026-12-30 10:00:00', 'Hub');
  `).status, 0, "seed ndr rows");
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

function queryFromPool(pool) {
  return async (sql, params = []) => {
    const [rows] = await pool.query(sql, params);
    return rows;
  };
}

test("NDR production-candidate SQL is additive and replay-safe", () => {
  const sql = fs.readFileSync(productionCandidateFile, "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS delhivery_ndr_cases/);
  assert.match(sql, /uq_delhivery_ndr_open_awb/);
  assert.equal(/\bDROP TABLE\b/i.test(sql), false);
  assert.equal(/\bDELETE FROM\b/i.test(sql), false);
});

for (const engine of isolatedEngineConfigs()) {
  test(`isolated ${engine.name}: NDR migration preserves rows and is idempotent twice`, async (t) => {
    await withIsolatedEngine(t, engine, async (client) => {
      seedBaseSchema(client);
      seedExistingRows(client);
      assert.equal(client.applyFile(returnsMigrationFile).status, 0, "returns migration");
      const before = client.runDb("SELECT id, order_number, awb_number FROM delhivery_shipments ORDER BY id");
      const first = client.applyFile(productionCandidateFile);
      assert.equal(first.status, 0, `first NDR candidate apply failed: ${first.stderr}`);
      const second = client.applyFile(productionCandidateFile);
      assert.equal(second.status, 0, `second NDR candidate apply failed: ${second.stderr}`);
      assert.equal(client.runDb("SELECT id, order_number, awb_number FROM delhivery_shipments ORDER BY id").stdout, before.stdout);
      const uniqueKey = client.runDb("SELECT INDEX_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'delhivery_ndr_actions' AND INDEX_NAME = 'uq_delhivery_ndr_open_awb'");
      assert.match(uniqueKey.stdout.replace(/\r/g, ""), /uq_delhivery_ndr_open_awb/);
    });
  });

  test(`isolated ${engine.name}: NDR reservation blocks duplicates and protects 106/108`, async (t) => {
    await withIsolatedEngine(t, engine, async (client) => {
      seedBaseSchema(client);
      seedExistingRows(client);
      assert.equal(client.applyFile(returnsMigrationFile).status, 0);
      assert.equal(client.applyFile(productionCandidateFile).status, 0);
      const pool = await openPool(engine);
      try {
        const query = queryFromPool(pool);
        const env = {
          NODE_ENV: "test",
          DELHIVERY_ENABLED: "true",
          DELHIVERY_ENV: "staging",
          DELHIVERY_STAGING_API_TOKEN: "ndr-isolated-token",
          [DELHIVERY_NDR_RUNTIME_ENABLED_ENV]: "true",
        };
        const shipment = await loadNdrShipment(query, 9);
        const first = await executeAuthorizedNdrAction(shipment, {
          action: "RE-ATTEMPT",
          confirm: true,
          adminId: 4,
        }, {
          env,
          query,
          fetchImpl: async () => ({
            ok: true,
            status: 200,
            text: async () => JSON.stringify({ message: "Request submitted successfully!", request_id: "UPL-ISO-1" }),
          }),
        });
        assert.equal(first.acknowledged, true, first.code || first.message || "NDR acknowledgement missing");
        assert.equal(first.finalSuccess, false);
        const reloaded = await loadNdrShipment(query, 9);
        const duplicate = await executeAuthorizedNdrAction(reloaded, {
          action: "RE-ATTEMPT",
          confirm: true,
          adminId: 4,
        }, { env, query, fetchImpl: async () => ({ ok: true, status: 200, text: async () => "{}" }) });
        assert.equal(duplicate.code, "NDR_DUPLICATE");
        const blocked106 = await executeAuthorizedNdrAction(await loadNdrShipment(query, 106), {
          action: "RE-ATTEMPT",
          confirm: true,
          adminId: 4,
        }, { env, query });
        assert.equal(blocked106.code, "ORDER_106_BLOCKED");
        const held108 = await executeAuthorizedNdrAction(await loadNdrShipment(query, 108), {
          action: "RE-ATTEMPT",
          confirm: true,
          adminId: 4,
        }, { env, query });
        assert.equal(held108.code, "PROTECTED_LIVE_SHIPMENT");
      } finally {
        await pool.end();
      }
    });
  });
}
