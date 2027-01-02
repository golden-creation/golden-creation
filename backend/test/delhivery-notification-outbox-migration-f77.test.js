/**
 * STEP 29-F77 — Notification outbox migration compatibility (MariaDB 10.11).
 * Uses isolated MariaDB only when GC_MARIADB_BIN is configured.
 * Authenticates with the isolated MariaDB root secret. Never targets production.
 */
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const migrationPath = path.join(root, "scripts/delhivery-notification-outbox-f76-migration.sql");
const basePath = path.join(root, "scripts/delhivery-lifecycle-migration.sql");
const migration = fs.readFileSync(migrationPath, "utf8");
const base = fs.readFileSync(basePath, "utf8");

function isolatedMariaDbRootPassword(env = process.env) {
  const explicit = String(env.GC_MARIADB_PASSWORD || "").trim();
  if (explicit) return explicit;
  const secretPath = String(env.GC_MARIADB_ROOT_SECRET || "").trim();
  if (secretPath && fs.existsSync(secretPath)) {
    return fs.readFileSync(secretPath, "utf8").trim();
  }
  const localDefault = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";
  if (fs.existsSync(localDefault)) {
    return fs.readFileSync(localDefault, "utf8").trim();
  }
  const host = String(env.DB_HOST || "").trim().toLowerCase();
  const dbName = String(env.DB_NAME || "").trim();
  const dbUser = String(env.DB_USER || "").trim();
  const isolatedHost = host === "127.0.0.1" || host === "localhost";
  if (isolatedHost && dbName === "gc_ci" && dbUser === "root" && env.DB_PASSWORD) {
    return String(env.DB_PASSWORD);
  }
  return "";
}

test("F77 isolated MariaDB credentials stay out of source and skip without a configured client", () => {
  const source = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  assert.equal(/MYSQL_PWD:\s*["'][^"']+["']/.test(source), false);
  assert.match(source, /isolatedMariaDbRootPassword/);
  assert.match(source, /env\.DB_PASSWORD/);
});

test("F77 migration SQL is additive, idempotent, and preserves unique event_reference", () => {
  assert.match(migration, /information_schema\.COLUMNS/);
  assert.match(migration, /claim_owner/);
  assert.match(migration, /claim_expires_at/);
  assert.match(migration, /last_error_code/);
  assert.match(migration, /awb_number/);
  assert.match(migration, /order_number/);
  assert.match(migration, /idx_delhivery_notification_claim/);
  assert.match(migration, /CHARACTER_MAXIMUM_LENGTH/);
  assert.match(migration, /delivery_status VARCHAR\(40\)/);
  assert.doesNotMatch(migration, /DROP TABLE/i);
  assert.doesNotMatch(migration, /DROP COLUMN/i);
  assert.doesNotMatch(migration, /DROP INDEX|DROP KEY/i);
  assert.doesNotMatch(migration, /UPDATE\s+delhivery_notification_outbox\s+SET/i);
  assert.doesNotMatch(migration, /INSERT\s+INTO\s+delhivery_notification_outbox/i);
  assert.match(base, /UNIQUE KEY uq_delhivery_notification_event/);
  assert.match(base, /delivery_status VARCHAR\(40\)/);
  assert.match(migration, /Preserve unique event_reference/i);
  // MariaDB 10.11-safe: no multi-add IF NOT EXISTS bundle.
  assert.doesNotMatch(migration, /ADD COLUMN IF NOT EXISTS/);
});

test("F77 isolated MariaDB 10.11 applies notification migration twice without data loss", (t) => {
  const mysql = process.env.GC_MARIADB_BIN;
  if (!mysql || !fs.existsSync(mysql)) {
    t.skip("isolated MariaDB 10.11 client is required");
    return;
  }
  const port = String(process.env.GC_MARIADB_PORT || process.env.DB_PORT || "3312");
  const databaseName = String(process.env.DB_NAME || "").trim();
  if (databaseName === "goldencreation_db" || databaseName === "goldencreation_local") {
    throw new Error("F77 refuses a production or local catalog database");
  }
  if (port === "3306" && databaseName !== "gc_ci") {
    throw new Error("F77 refuses port 3306 unless the isolated gc_ci database is selected");
  }
  const password = isolatedMariaDbRootPassword(process.env);
  if (!password) {
    throw new Error("isolated MariaDB root secret is required");
  }
  const database = "gc_notif_f77_itest";
  const clientEnv = { ...process.env, MYSQL_PWD: password };
  const runRoot = (sql) => spawnSync(
    mysql,
    ["-h", "127.0.0.1", "-P", port, "-u", "root", "-e", sql],
    { encoding: "utf8", env: clientEnv }
  );
  const runDb = (sql) => spawnSync(
    mysql,
    ["-h", "127.0.0.1", "-P", port, "-u", "root", "-D", database, "-N", "-e", sql],
    { encoding: "utf8", env: clientEnv }
  );
  const applyFile = (filePath) => spawnSync(
    mysql,
    ["-h", "127.0.0.1", "-P", port, "-u", "root", database],
    { input: fs.readFileSync(filePath, "utf8"), encoding: "utf8", env: clientEnv }
  );

  const reset = runRoot(`DROP DATABASE IF EXISTS ${database}; CREATE DATABASE ${database};`);
  if (reset.status !== 0) {
    const detail = `${reset.stderr || ""} ${reset.stdout || ""}`;
    if (/can't connect|10061|2002|2003|refused/i.test(detail)) {
      t.skip("isolated MariaDB 10.11 server is not reachable on the configured port");
      return;
    }
    assert.equal(reset.status, 0, detail);
  }

  assert.equal(applyFile(basePath).status, 0, "base outbox table must create");
  assert.equal(runDb(`
    INSERT INTO delhivery_notification_outbox
      (event_reference, order_id, shipment_id, event_type, channel, template_reference, delivery_status, attempt_count)
    VALUES ('108|4|delivered|email', 108, 4, 'delivered', 'email', 'shipment_delivered', 'pending', 0)
  `).status, 0);

  assert.equal(applyFile(migrationPath).status, 0, "first migration apply");
  assert.equal(applyFile(migrationPath).status, 0, "second migration apply must be idempotent");

  const columns = runDb(`
    SELECT COLUMN_NAME FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = '${database}'
       AND TABLE_NAME = 'delhivery_notification_outbox'
       AND COLUMN_NAME IN ('claim_owner','claim_expires_at','last_error_code','awb_number','order_number','provider_accepted_at','last_error_detail','last_attempt_at')
     ORDER BY COLUMN_NAME
  `);
  assert.equal(columns.status, 0, columns.stderr);
  assert.match(columns.stdout.replace(/\r/g, ""), /awb_number/);
  assert.match(columns.stdout, /claim_expires_at/);
  assert.match(columns.stdout, /claim_owner/);
  assert.match(columns.stdout, /last_error_code/);
  assert.match(columns.stdout, /last_error_detail/);
  assert.match(columns.stdout, /last_attempt_at/);
  assert.match(columns.stdout, /order_number/);
  assert.match(columns.stdout, /provider_accepted_at/);

  const statusLen = runDb(`
    SELECT CHARACTER_MAXIMUM_LENGTH FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = '${database}'
       AND TABLE_NAME = 'delhivery_notification_outbox'
       AND COLUMN_NAME = 'delivery_status'
  `);
  assert.ok(Number(statusLen.stdout.trim()) >= 40, "delivery_status must fit reconciliation_required");

  const preserved = runDb("SELECT event_reference, delivery_status, attempt_count FROM delhivery_notification_outbox");
  assert.equal(preserved.stdout.replace(/\r/g, "").trim(), "108|4|delivered|email\tpending\t0");

  const uniq = runDb(`
    SELECT CONSTRAINT_NAME FROM information_schema.TABLE_CONSTRAINTS
     WHERE TABLE_SCHEMA = '${database}'
       AND TABLE_NAME = 'delhivery_notification_outbox'
       AND CONSTRAINT_TYPE = 'UNIQUE'
  `);
  assert.match(uniq.stdout, /uq_delhivery_notification_event/);

  const dup = runDb(`
    INSERT INTO delhivery_notification_outbox
      (event_reference, order_id, event_type, channel, template_reference)
    VALUES ('108|4|delivered|email', 108, 'delivered', 'email', 'shipment_delivered')
  `);
  assert.notEqual(dup.status, 0, "unique event_reference must still reject duplicates");

  const recon = runDb(`
    UPDATE delhivery_notification_outbox
       SET delivery_status = 'reconciliation_required'
     WHERE event_reference = '108|4|delivered|email'
  `);
  assert.equal(recon.status, 0, "reconciliation_required must fit delivery_status");
  const reconRow = runDb("SELECT delivery_status FROM delhivery_notification_outbox WHERE event_reference = '108|4|delivered|email'");
  assert.equal(reconRow.stdout.replace(/\r/g, "").trim(), "reconciliation_required");
});
