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
import mysql from "mysql2/promise";
import {
  executeAuthorizedReturnRefund,
  persistItemWiseInspection,
  restoreInspectedSellableStock,
} from "../services/delhivery-return-operations.js";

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

async function withMysqlConnection(engine, work) {
  const connection = await mysql.createConnection({
    host: "127.0.0.1",
    port: Number(engine.port),
    user: engine.user,
    password: engine.password,
    database: engine.database,
  });
  try {
    return await work(connection);
  } finally {
    await connection.end();
  }
}

function connectionDeps(connection, extras = {}) {
  const query = async (sql, params = []) => {
    const [rows] = await connection.query(sql, params);
    return rows;
  };
  return {
    query,
    adminId: 4,
    loadProductInventoryUom: async () => ({ uom: "Pcs.", blocked: false }),
    withTransaction: async (work) => {
      await connection.beginTransaction();
      try {
        const result = await work(query);
        if (result && result.ok === false) {
          await connection.rollback();
          return result;
        }
        await connection.commit();
        return result;
      } catch (error) {
        await connection.rollback();
        throw error;
      }
    },
    ...extras,
  };
}

for (const engine of isolatedEngineConfigs()) {
  test(`isolated ${engine.name}: concurrent inspections, refunds and restorations serialize on the same order`, async (t) => {
    await withIsolatedEngine(t, engine, async (client) => {
      assert.equal(client.runDb(`
        CREATE TABLE orders (
          id INT PRIMARY KEY,
          order_number VARCHAR(40) NOT NULL,
          order_status VARCHAR(40) NOT NULL,
          payment_method VARCHAR(40) NOT NULL,
          payment_status VARCHAR(40) NOT NULL,
          amount_paid DECIMAL(12,2) NOT NULL DEFAULT 0,
          cod_due DECIMAL(12,2) NOT NULL DEFAULT 0,
          total_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
          razorpay_payment_id VARCHAR(80) NULL,
          fulfillment_stock_source VARCHAR(20) NULL,
          delivered_at DATETIME NULL,
          cod_collected_at DATETIME NULL
        );
        CREATE TABLE order_items (
          id INT PRIMARY KEY,
          order_id INT NOT NULL,
          product_id INT NOT NULL,
          variant_id INT NULL,
          product_name VARCHAR(80) NULL,
          quantity INT NOT NULL,
          price DECIMAL(12,2) NOT NULL DEFAULT 0,
          line_total DECIMAL(12,2) NOT NULL DEFAULT 0
        );
        CREATE TABLE return_requests (
          id INT PRIMARY KEY,
          order_id INT NOT NULL,
          request_type VARCHAR(40) NOT NULL,
          status VARCHAR(40) NOT NULL
        );
        INSERT INTO orders (id, order_number, order_status, payment_method, payment_status, amount_paid, total_amount, razorpay_payment_id, fulfillment_stock_source)
        VALUES (20, '200', 'Delivered', 'Full Online', 'Paid', 200, 200, 'pay_iso', 'shop');
        INSERT INTO order_items (id, order_id, product_id, variant_id, product_name, quantity, price, line_total)
        VALUES (11, 20, 5, NULL, 'Iso Item', 2, 100, 200);
        INSERT INTO return_requests (id, order_id, request_type, status) VALUES (9, 20, 'Return', 'Approved'), (10, 20, 'Return', 'Approved');
      `).status, 0, "seed order tables");
      assert.equal(client.applyFile(returnsMigrationFile).status, 0, "returns schema");
      assert.equal(client.applyFile(operationsMigrationFile).status, 0, "operations schema");
      assert.equal(client.applyFile(safetyMigrationFile).status, 0, "safety schema");
      assert.equal(client.runDb(`
        INSERT INTO delhivery_return_inspections
          (id, return_request_id, order_id, physical_received, inspection_status, restore_location)
        VALUES (41, 9, 20, 1, 'received', 'shop'), (42, 10, 20, 1, 'received', 'shop');
      `).status, 0, "seed concurrent inspections");

      const inspectionItems = [{ orderItemId: 11, productId: 5, expectedQuantity: 2, receivedQuantity: 2, sellableQuantity: 2, damagedQuantity: 0, missingQuantity: 0 }];
      const inspectionResults = await Promise.all([41, 42].map((inspectionId) => withMysqlConnection(engine, (connection) => (
        persistItemWiseInspection({ inspectionId, confirm: true, items: inspectionItems }, connectionDeps(connection))
      ))));
      const inspectionWins = inspectionResults.filter((row) => row.ok === true);
      const inspectionLosses = inspectionResults.filter((row) => row.ok !== true);
      assert.equal(inspectionWins.length, 1, JSON.stringify(inspectionResults));
      assert.equal(inspectionLosses.length, 1, JSON.stringify(inspectionResults));
      assert.match(String(inspectionLosses[0].code), /INSPECTION_QUANTITY_EXHAUSTED|INSPECTION_EXPECTED_MISMATCH|INSPECTION_QUANTITY_EXCEEDS_ORDER/);

      const overlapSeed = client.runDb(`
        DELETE FROM delhivery_return_inspection_items WHERE inspection_id IN (41, 42);
        UPDATE delhivery_return_inspections SET inspection_status='accepted', sellable_quantity=2 WHERE id IN (41, 42);
        INSERT INTO delhivery_return_inspection_items
          (inspection_id, order_item_id, product_id, variant_id, expected_quantity, received_quantity, sellable_quantity, damaged_quantity, missing_quantity)
        VALUES (41, 11, 5, NULL, 2, 2, 2, 0, 0), (42, 11, 5, NULL, 2, 2, 2, 0, 0);
      `);
      assert.equal(overlapSeed.status, 0, overlapSeed.stderr || overlapSeed.stdout || "seed overlapping completed inspections");

      const refundResults = await Promise.all([41, 42].map((inspectionId) => withMysqlConnection(engine, (connection) => (
        executeAuthorizedReturnRefund({ inspectionId, confirm: true }, connectionDeps(connection, {
          env: { DELHIVERY_RETURN_REFUND_RUNTIME_ENABLED: "true" },
          fetchImpl: async () => ({ ok: true, json: async () => ({ id: `rfnd_${inspectionId}`, status: "pending", amount: 20000 }) }),
          keyId: "rzp_test",
          keySecret: "secret",
        }))
      ))));
      assert.equal(refundResults.filter((row) => row.ok === true).length, 1, JSON.stringify(refundResults));
      assert.equal(refundResults.filter((row) => row.code === "REFUND_QUANTITY_EXCEEDS_ORDER" || row.code === "REFUND_NOT_ELIGIBLE").length, 1, JSON.stringify(refundResults));

      const restoreResults = await Promise.all([41, 42].map((inspectionId) => withMysqlConnection(engine, (connection) => (
        restoreInspectedSellableStock({ inspectionId, confirm: true, restoreLocation: "shop" }, connectionDeps(connection, {
          env: {
            DELHIVERY_RETURN_STOCK_RUNTIME_ENABLED: "true",
            INTERNAL_PHYSICAL_INVENTORY_ENABLED: "true",
            INTERNAL_STOCK_ADJUSTMENT_ENABLED: "true",
            INTERNAL_STOCK_HISTORY_WRITES_ENABLED: "true",
          },
          writePhysicalStock: async () => ({ postingIdentity: `return-restore:${inspectionId}:11` }),
        }))
      ))));
      assert.equal(restoreResults.filter((row) => row.ok === true).length, 1, JSON.stringify(restoreResults));
      assert.equal(restoreResults.filter((row) => row.code === "RESTORE_QUANTITY_EXCEEDS_ORDER").length, 1, JSON.stringify(restoreResults));
    });
  });
}
