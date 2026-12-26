import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import {
  applyStep52AuditDecimalIsolatedMigration,
  inspectStep52AuditDecimalState,
} from "../scripts/step52-audit-decimal-apply-isolated.js";

const STEP52_AUDIT_DB = "gc_52_audit_itest";

function isolatedReady() {
  return ["127.0.0.1", "localhost"].includes(String(process.env.DB_HOST || "127.0.0.1"))
    && Number(process.env.DB_PORT) === 3312;
}

async function rootPassword() {
  return fs.readFileSync("D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt", "utf8").trim();
}

test("STEP52 audit decimal migration SQL is non-destructive", () => {
  const sql = fs.readFileSync(new URL("../scripts/step52-audit-decimal-migration.sql", import.meta.url), "utf8");
  const statements = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
  assert.match(statements, /DECIMAL\(20,6\)/);
  assert.doesNotMatch(statements, /\b(DROP|TRUNCATE|DELETE|INSERT|UPDATE)\b/i);
});

test("STEP52 isolated historical audit columns widen to DECIMAL without losing rows", { skip: !isolatedReady(), timeout: 60000 }, async () => {
  const host = process.env.DB_HOST || "127.0.0.1";
  const port = Number(process.env.DB_PORT);
  const root = await mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password: await rootPassword() });
  const [identity] = await root.query("SELECT @@port AS port, @@datadir AS datadir, @@version AS version");
  assert.equal(Number(identity[0].port), 3312);
  assert.match(String(identity[0].datadir).toLowerCase(), /mariadb-10\.11\.14-step370/);
  await root.query(`DROP DATABASE IF EXISTS \`${STEP52_AUDIT_DB}\``);
  await root.query(`CREATE DATABASE \`${STEP52_AUDIT_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await root.query(`GRANT ALL PRIVILEGES ON \`${STEP52_AUDIT_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
  await root.query(`GRANT ALL PRIVILEGES ON \`${STEP52_AUDIT_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
  await root.end();

  const connection = await mysql.createConnection({
    host,
    port,
    user: process.env.DB_USER || "gc_ci_user",
    password: process.env.DB_PASSWORD || "gc-ci-local-only",
    database: refuseInventorySchemaTarget(STEP52_AUDIT_DB),
    allowPublicKeyRetrieval: true,
  });
  try {
    await connection.query(`
      CREATE TABLE products (
        id INT AUTO_INCREMENT PRIMARY KEY,
        sku VARCHAR(80) NOT NULL
      )
    `);
    await connection.query("INSERT INTO products (sku) VALUES ('52-AUDIT')");
    await connection.query(`
      CREATE TABLE product_stock_audit_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        bucket VARCHAR(30) NOT NULL,
        previous_stock INT NOT NULL DEFAULT 0,
        new_stock INT NOT NULL DEFAULT 0,
        previous_reorder_level INT NULL,
        new_reorder_level INT NULL,
        adjustment_type VARCHAR(30) NOT NULL DEFAULT 'set',
        quantity_delta INT NOT NULL DEFAULT 0,
        reason VARCHAR(255) NULL,
        changed_by INT NULL,
        actor VARCHAR(190) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);
    await connection.query(
      `INSERT INTO product_stock_audit_logs
        (product_id, bucket, previous_stock, new_stock, previous_reorder_level, new_reorder_level, adjustment_type, quantity_delta, reason, actor)
       VALUES (1, 'shop', 10, 11, 0, 0, 'increase', 1, 'preserved integer audit', 'STEP52'),
              (1, 'warehouse', 20, 22, 0, 0, 'transfer_in', 2, 'preserved transfer audit', 'STEP52')`
    );
    const before = await inspectStep52AuditDecimalState(connection);
    assert.equal(before.decimalReady, false);
    assert.equal(before.rowCount, 2);

    process.env.DB_HOST = host;
    process.env.DB_PORT = String(port);
    const first = await applyStep52AuditDecimalIsolatedMigration(connection, STEP52_AUDIT_DB);
    const second = await applyStep52AuditDecimalIsolatedMigration(connection, STEP52_AUDIT_DB);
    assert.equal(first.productionExecuted, false);
    assert.equal(first.after.decimalReady, true);
    assert.equal(second.after.decimalReady, true);
    assert.equal(second.after.rowCount, 2);
    assert.deepEqual(second.after.ids, before.ids);

    const [preserved] = await connection.query(
      "SELECT id, previous_stock, new_stock, quantity_delta, reason FROM product_stock_audit_logs ORDER BY id"
    );
    assert.equal(Number(preserved[0].previous_stock), 10);
    assert.equal(Number(preserved[0].new_stock), 11);
    assert.equal(preserved[0].reason, "preserved integer audit");
    assert.equal(Number(preserved[1].previous_stock), 20);
    assert.equal(Number(preserved[1].new_stock), 22);

    await connection.query(
      `INSERT INTO product_stock_audit_logs
        (product_id, bucket, previous_stock, new_stock, quantity_delta, adjustment_type, reason, actor)
       VALUES (1, 'shop', 10.500000, 10.750000, 0.250000, 'increase', 'fractional audit', 'STEP52')`
    );
    const [fractional] = await connection.query(
      "SELECT previous_stock, new_stock, quantity_delta FROM product_stock_audit_logs WHERE reason = 'fractional audit'"
    );
    assert.equal(Number(fractional[0].previous_stock), 10.5);
    assert.equal(Number(fractional[0].new_stock), 10.75);
    assert.equal(Number(fractional[0].quantity_delta), 0.25);
  } finally {
    await connection.end();
  }
});
