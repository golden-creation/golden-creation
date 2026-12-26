import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { ensureD1CatalogSchema } from "./d1-catalog-fixture.js";
import {
  acquireInventoryFixtureLock,
  closeInventoryFixtureConnection,
} from "./isolated-admin-api-runtime.js";
import {
  REQUIRED_APPROVAL,
  REQUIRED_RECOVERY_APPROVAL,
  assertCompatibleInventorySchema,
  ensureDurableLock,
  finishDurableLock,
  loadExpectedInventoryColumns,
  reviewInventoryMigrationRequest,
  snapshotOperationalStock,
  stockSnapshotsEqual,
  verifyIsolatedInventoryMigration,
} from "../scripts/inventory-production-migration-runner.js";

function isolatedReady() {
  try {
    refuseInventorySchemaTarget(process.env.DB_NAME);
    return true;
  } catch {
    return false;
  }
}

async function connect() {
  return mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: refuseInventorySchemaTarget(process.env.DB_NAME),
  });
}

function writeBackupFixture() {
  const file = path.join(os.tmpdir(), `gc-q2-backup-${Date.now()}.sql`);
  fs.writeFileSync(file, [
    "CREATE TABLE `products` (id INT);",
    "CREATE TABLE `orders` (id INT);",
    "CREATE TABLE `checkout_attempts` (id INT);",
    "",
  ].join("\n"));
  return file;
}

function approvedEnv(backupFile, checksum) {
  return {
    GC_EXECUTE_INVENTORY_MIGRATION: "yes",
    GC_OWNER_APPROVAL: REQUIRED_APPROVAL,
    GC_TARGET_DB: "goldencreation_db",
    DB_NAME: "goldencreation_db",
    DB_HOST: "127.0.0.1",
    DB_PORT: "3306",
    DB_USER: "migration-review",
    GC_EXPECTED_HOSTNAME: "srv-example",
    GC_BACKUP_SOURCE_DB: "goldencreation_db",
    GC_BACKUP_FILE: backupFile,
    GC_BACKUP_SHA256: checksum,
    GC_BACKUP_RESTORE_VERIFIED: "yes",
    GC_BACKUP_RESTORE_SHA256: checksum,
    GC_BACKUP_RESTORE_TARGET: "gc_inventory_restore",
    GC_MIGRATION_OWNER: "q2-owner",
  };
}

test("migration request requires host identity, backup identity, and restore evidence", () => {
  const backupFile = writeBackupFixture();
  const checksum = "a".repeat(64);
  try {
    assert.throws(() => reviewInventoryMigrationRequest({
      ...approvedEnv(backupFile, checksum),
      DB_HOST: "",
    }, { checksumFile: () => checksum }), /DB_HOST is required/);
    assert.throws(() => reviewInventoryMigrationRequest({
      ...approvedEnv(backupFile, checksum),
      GC_EXPECTED_HOSTNAME: "",
    }, { checksumFile: () => checksum }), /GC_EXPECTED_HOSTNAME is required/);
    assert.throws(() => reviewInventoryMigrationRequest({
      ...approvedEnv(backupFile, checksum),
      GC_BACKUP_RESTORE_VERIFIED: "",
    }, { checksumFile: () => checksum }), /restore verification/);
    assert.throws(() => reviewInventoryMigrationRequest({
      ...approvedEnv(backupFile, checksum),
      GC_BACKUP_RESTORE_TARGET: "goldencreation_db",
    }, { checksumFile: () => checksum }), /isolated database/);
    const accepted = reviewInventoryMigrationRequest(approvedEnv(backupFile, checksum), {
      checksumFile: () => checksum,
    });
    assert.equal(accepted.targetDb, "goldencreation_db");
    assert.equal(accepted.owner, "q2-owner");
  } finally {
    fs.rmSync(backupFile, { force: true });
  }
});

test("expected inventory columns are loaded from the six schema helpers", () => {
  const expected = loadExpectedInventoryColumns();
  assert.equal(expected.busy_stock_snapshots.includes("file_sha256"), true);
  assert.equal(expected.inventory_count_sessions.includes("session_ref"), true);
  assert.equal(expected.inventory_register_batches.includes("posting_enabled"), true);
  assert.equal(expected.inventory_reconciliation_cases.includes("difference_sign"), true);
  assert.equal(expected.inventory_stock_transfers.includes("operational_application"), true);
  assert.equal(expected.inventory_website_sync_policies.includes("owner_approved"), true);
  assert.deepEqual(expected.inventory_schema_migrations, [
    "id", "lock_owner", "status", "started_at", "finished_at", "failure_message",
  ]);
});

test("durable lock uses UTC, refuses automatic takeover, and protects owner cleanup", { timeout: 30000 }, async (t) => {
  if (!isolatedReady()) {
    t.skip("Isolated inventory database is required");
    return;
  }
  const connection = await connect();
  try {
    await connection.query("DROP TABLE IF EXISTS inventory_schema_migrations");
    await ensureDurableLock(connection, "owner-a", {});
    const [[first]] = await connection.query(
      "SELECT lock_owner, status, started_at, UTC_TIMESTAMP() AS utc_now FROM inventory_schema_migrations WHERE id = 1"
    );
    assert.equal(first.lock_owner, "owner-a");
    assert.equal(first.status, "running");
    const started = new Date(first.started_at).getTime();
    const utcNow = new Date(first.utc_now).getTime();
    assert.equal(Math.abs(utcNow - started) < 5 * 60 * 1000, true);

    await connection.query(
      "UPDATE inventory_schema_migrations SET started_at = UTC_TIMESTAMP() - INTERVAL 2 HOUR WHERE id = 1"
    );
    await assert.rejects(
      () => ensureDurableLock(connection, "owner-b", {}),
      /explicit reviewed recovery/
    );
    const [[stillOwned]] = await connection.query(
      "SELECT lock_owner, status FROM inventory_schema_migrations WHERE id = 1"
    );
    assert.equal(stillOwned.lock_owner, "owner-a");
    assert.equal(stillOwned.status, "running");

    await assert.rejects(
      () => finishDurableLock(connection, "owner-b", "failed", "should not overwrite"),
      /owner mismatch/
    );
    const [[afterFailedCleanup]] = await connection.query(
      "SELECT lock_owner, status FROM inventory_schema_migrations WHERE id = 1"
    );
    assert.equal(afterFailedCleanup.lock_owner, "owner-a");
    assert.equal(afterFailedCleanup.status, "running");

    await ensureDurableLock(connection, "owner-b", {
      GC_RECOVER_INTERRUPTED_INVENTORY_MIGRATION: "yes",
      GC_RECOVERY_APPROVAL: REQUIRED_RECOVERY_APPROVAL,
    });
    const [[recovered]] = await connection.query(
      "SELECT lock_owner, status FROM inventory_schema_migrations WHERE id = 1"
    );
    assert.equal(recovered.lock_owner, "owner-b");
    assert.equal(recovered.status, "running");
    await finishDurableLock(connection, "owner-b", "completed");
  } finally {
    await connection.query("DROP TABLE IF EXISTS inventory_schema_migrations").catch(() => {});
    await connection.end();
  }
});

test("incompatible pre-existing inventory tables are refused before additional DDL", { timeout: 30000 }, async (t) => {
  if (!isolatedReady()) {
    t.skip("Isolated inventory database is required");
    return;
  }
  const connection = await connect();
  try {
    await connection.query("DROP TABLE IF EXISTS inventory_schema_migrations");
    await connection.query(`
      CREATE TABLE inventory_schema_migrations (
        id INT NOT NULL PRIMARY KEY,
        lock_owner VARCHAR(80) NOT NULL
      ) ENGINE=InnoDB
    `);
    await assert.rejects(
      () => assertCompatibleInventorySchema(connection),
      /incompatible pre-existing inventory table definitions/
    );
  } finally {
    await connection.query("DROP TABLE IF EXISTS inventory_schema_migrations").catch(() => {});
    await connection.end();
  }
});

test("isolated migration records stock evidence instead of an unverified stockChanged flag", { timeout: 60000 }, async (t) => {
  if (!isolatedReady()) {
    t.skip("Isolated inventory database is required");
    return;
  }
  const connection = await connect();
  await acquireInventoryFixtureLock(connection);
  try {
    await ensureD1CatalogSchema(connection, ["STEP43Q2 Category", "step43q2-category", "STEP43Q2 Category B", "step43q2-category-b"]);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS product_stock_counts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        bucket VARCHAR(30) NOT NULL,
        stock_on_hand INT NOT NULL DEFAULT 0,
        reserved_stock INT NOT NULL DEFAULT 0,
        reorder_level INT NOT NULL DEFAULT 0,
        UNIQUE KEY uq_product_stock_bucket (product_id, bucket)
      ) ENGINE=InnoDB
    `);
    const before = await snapshotOperationalStock(connection);
    const result = await verifyIsolatedInventoryMigration(connection, process.env.DB_NAME, process.env);
    const after = await snapshotOperationalStock(connection);
    assert.equal(result.ok, true);
    assert.equal(result.stockChanged, false);
    assert.equal(stockSnapshotsEqual(result.stockEvidence.before, result.stockEvidence.after), true);
    assert.equal(stockSnapshotsEqual(before, after), true);
    assert.equal(typeof result.stockEvidence.before.websiteQty, "number");
  } finally {
    await closeInventoryFixtureConnection(connection);
  }
});
