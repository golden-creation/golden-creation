/**
 * Isolated return-operations migration and duplicate checks.
 * Uses disposable MariaDB/MySQL databases only. No production refund or stock write.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const returnsMigrationFile = path.join(here, "..", "scripts", "delhivery-returns-migration.sql");
const operationsMigrationFile = path.join(here, "..", "scripts", "delhivery-return-operations-migration.sql");
const safetyMigrationFile = path.join(here, "..", "scripts", "delhivery-return-operations-safety-migration.sql");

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
      database: "gc_return_ops_maria_itest",
    },
    {
      name: "MySQL",
      bin: process.env.GC_MYSQL_BIN || (fs.existsSync(mysqlBinDefault) ? mysqlBinDefault : ""),
      port: process.env.GC_MYSQL_PORT || "3308",
      user: "root",
      password: process.env.GC_MYSQL_PASSWORD || "",
      database: "gc_return_ops_mysql_itest",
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

test("return operations SQL is additive and replay-safe", () => {
  const sql = fs.readFileSync(operationsMigrationFile, "utf8");
  assert.match(sql, /CREATE TABLE IF NOT EXISTS delhivery_return_inspection_items/);
  assert.match(sql, /uq_delhivery_return_refund_active/);
  assert.match(sql, /uq_delhivery_return_stock_active/);
  assert.equal(/\bDROP TABLE\b/i.test(sql), false);
  assert.equal(/\bDELETE FROM\b/i.test(sql), false);
  const safety = fs.readFileSync(safetyMigrationFile, "utf8");
  assert.match(safety, /uq_delhivery_return_receipt_active/);
  assert.match(safety, /cod_payout_reference/);
  assert.match(safety, /variant_id/);
  assert.equal(/\bDROP TABLE\b/i.test(safety), false);
  assert.equal(/\bDELETE FROM\b/i.test(safety), false);
});

for (const engine of isolatedEngineConfigs()) {
  test(`isolated ${engine.name}: return operations migration is idempotent twice`, async (t) => {
    await withIsolatedEngine(t, engine, async (client) => {
      assert.equal(client.applyFile(returnsMigrationFile).status, 0, "returns schema");
      assert.equal(client.runDb(`
        INSERT INTO delhivery_rto_records (awb_number, phase, provider_status)
        VALUES ('LIVEAWB200', 'rto_in_transit', 'RTO In Transit');
        INSERT INTO delhivery_return_inspections (physical_received, inspection_status, damaged_quantity, missing_quantity)
        VALUES (0, 'pending', 0, 0);
      `).status, 0, "seed existing return rows");
      const first = client.applyFile(operationsMigrationFile);
      assert.equal(first.status, 0, first.stderr || first.stdout);
      const second = client.applyFile(operationsMigrationFile);
      assert.equal(second.status, 0, second.stderr || second.stdout);
      const safetyFirst = client.applyFile(safetyMigrationFile);
      assert.equal(safetyFirst.status, 0, safetyFirst.stderr || safetyFirst.stdout);
      const safetySecond = client.applyFile(safetyMigrationFile);
      assert.equal(safetySecond.status, 0, safetySecond.stderr || safetySecond.stdout);
      const preserved = client.runDb("SELECT COUNT(*) FROM delhivery_rto_records; SELECT COUNT(*) FROM delhivery_return_inspections;");
      assert.match(preserved.stdout, /1\s+1/);
      const indexes = client.runDb(`
        SELECT INDEX_NAME FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA='${engine.database}'
           AND INDEX_NAME IN ('uq_delhivery_rto_awb','uq_delhivery_return_refund_active','uq_delhivery_return_stock_active')
         GROUP BY INDEX_NAME ORDER BY INDEX_NAME;
      `);
      assert.match(indexes.stdout, /uq_delhivery_return_refund_active/);
      assert.match(indexes.stdout, /uq_delhivery_return_stock_active/);
      assert.match(indexes.stdout, /uq_delhivery_rto_awb/);
      const receiptIndex = client.runDb(`
        SELECT INDEX_NAME FROM information_schema.STATISTICS
         WHERE TABLE_SCHEMA='${engine.database}'
           AND INDEX_NAME='uq_delhivery_return_receipt_active'
         LIMIT 1;
      `);
      assert.match(receiptIndex.stdout, /uq_delhivery_return_receipt_active/);
      const receipt = client.runDb(`
        INSERT INTO delhivery_return_inspections
          (return_request_id, order_id, rto_record_id, physical_received, inspection_status)
        VALUES (9, 20, NULL, 1, 'received');
      `);
      assert.equal(receipt.status, 0, receipt.stderr);
      const receiptDup = client.runDb(`
        INSERT INTO delhivery_return_inspections
          (return_request_id, order_id, rto_record_id, physical_received, inspection_status)
        VALUES (9, 20, NULL, 1, 'received');
      `);
      assert.notEqual(receiptDup.status, 0);
      const dup = client.runDb(`
        INSERT INTO delhivery_return_refund_operations
          (order_id, order_number, payment_method, refund_kind, eligible_amount, razorpay_amount, cod_amount, operation_status)
        VALUES (20, '200', 'Full Online', 'full', 200, 200, 0, 'reserved');
      `);
      assert.equal(dup.status, 0, dup.stderr);
      const dupAgain = client.runDb(`
        INSERT INTO delhivery_return_refund_operations
          (order_id, order_number, payment_method, refund_kind, eligible_amount, razorpay_amount, cod_amount, operation_status)
        VALUES (20, '200', 'Full Online', 'full', 200, 200, 0, 'reserved');
      `);
      assert.notEqual(dupAgain.status, 0);
    });
  });
}
