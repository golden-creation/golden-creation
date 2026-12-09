import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migration = fs.readFileSync(path.join(root, "scripts/production-mariadb-10.11-migration.sql"), "utf8");

test("historical numbering requires payment evidence for cancelled orders and preserves the counter", () => {
  assert.match(migration, /order_status <> 'Cancelled'/);
  assert.match(migration, /payment_status = 'Refunded'/);
  assert.match(migration, /payment_completed_at IS NOT NULL/);
  assert.match(migration, /evidence.status IN \('Paid', 'Refunded', 'Captured'\)/);
  assert.match(migration, /next_value < \(/);
  assert.doesNotMatch(migration, /UPDATE orders[\s\S]*SET sequential_order_no = NULL/);
});

test("MariaDB 10.11 applies the migration twice without collisions or unconfirmed numbers", (t) => {
  const mysql = process.env.GC_MARIADB_BIN;
  if (!mysql || !fs.existsSync(mysql)) {
    t.skip("isolated MariaDB 10.11 client is required");
    return;
  }
  const port = process.env.GC_MARIADB_PORT || "3307";
  const database = "gc_seq_migration_itest";
  const seed = `
    CREATE TABLE orders (
      id INT PRIMARY KEY,
      payment_status VARCHAR(30),
      order_status VARCHAR(30),
      payment_completed_at DATETIME NULL,
      created_at DATETIME NOT NULL,
      sequential_order_no BIGINT UNSIGNED NULL
    );
    CREATE TABLE payment_transactions (
      id INT PRIMARY KEY,
      order_id INT,
      status VARCHAR(30)
    );
    INSERT INTO orders (id, payment_status, order_status, payment_completed_at, created_at, sequential_order_no) VALUES
      (1, 'Paid', 'Processing', '2026-01-01 00:00:00', '2026-01-01 00:00:00', 7),
      (2, 'COD Due', 'Cancelled', NULL, '2026-01-02 00:00:00', NULL),
      (3, 'Paid', 'Cancelled', '2026-01-03 00:00:00', '2026-01-03 00:00:00', NULL),
      (4, 'Refunded', 'Cancelled', NULL, '2026-01-04 00:00:00', NULL),
      (5, 'Pending', 'Cancelled', NULL, '2026-01-05 00:00:00', NULL),
      (6, 'Paid', 'Failed', NULL, '2026-01-06 00:00:00', NULL);
    INSERT INTO payment_transactions (id, order_id, status) VALUES (1, 4, 'Refunded');
  `;
  const run = (sql) => spawnSync(mysql, ["-h", "127.0.0.1", "-P", port, "-u", "root", "-D", database, "-N", "-e", sql], { encoding: "utf8" });
  const reset = spawnSync(mysql, ["-h", "127.0.0.1", "-P", port, "-u", "root", "-e", `DROP DATABASE IF EXISTS ${database}; CREATE DATABASE ${database};`], { encoding: "utf8" });
  assert.equal(reset.status, 0, reset.stderr);
  assert.equal(run(seed).status, 0);
  assert.equal(spawnSync(mysql, ["-h", "127.0.0.1", "-P", port, "-u", "root", database], { input: migration, encoding: "utf8" }).status, 0);
  assert.equal(spawnSync(mysql, ["-h", "127.0.0.1", "-P", port, "-u", "root", database], { input: migration, encoding: "utf8" }).status, 0);
  const rows = run("SELECT id, IFNULL(CAST(sequential_order_no AS CHAR), 'NULL') FROM orders ORDER BY id");
  assert.equal(rows.stdout.replace(/\r/g, "").trim(), "1\t7\n2\tNULL\n3\t8\n4\t9\n5\tNULL\n6\tNULL");
  const counter = run("SELECT CAST(next_value AS CHAR) FROM sequential_order_counters WHERE counter_name='confirmed_order'");
  assert.equal(counter.stdout.trim(), "10");
  const duplicate = run("INSERT INTO orders (id, payment_status, order_status, created_at, sequential_order_no) VALUES (7, 'Pending', 'Processing', '2026-01-07', 7)");
  assert.notEqual(duplicate.status, 0);
});
