/**
 * Guarded additive inventory migration runner.
 * Covers BUSY, count, register, BTC, HIJ, and KLM schemas.
 * Never runs from application startup.
 * Do not execute without explicit owner approval, verified database identity,
 * and independently restore-verified backup evidence. Isolated schema helpers
 * remain isolated-only.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { ensureBusyInventorySchema, refuseInventorySchemaTarget } from "./inventory-busy-schema.js";
import {
  HISTORICAL_EXISTING_TABLES,
  SCHEMA_KIND,
  connectionAsQuery,
  detectInventorySchema,
} from "../services/inventory-schema-compat.js";
import { ensureInventoryCountSchema } from "./inventory-count-schema.js";
import { ensureRegisterStagingSchema } from "./inventory-register-schema.js";
import { ensureBtcReconciliationSchema } from "./inventory-btc-schema.js";
import { ensureInventoryHijSchema } from "./inventory-hij-schema.js";
import { ensureInventoryKlmSchema } from "./inventory-klm-schema.js";

const here = path.dirname(fileURLToPath(import.meta.url));

export const INVENTORY_SCHEMA_STEPS = [
  { id: "busy", apply: ensureBusyInventorySchema },
  { id: "count", apply: ensureInventoryCountSchema },
  { id: "register", apply: ensureRegisterStagingSchema },
  { id: "btc", apply: ensureBtcReconciliationSchema },
  { id: "hij", apply: ensureInventoryHijSchema },
  { id: "klm", apply: ensureInventoryKlmSchema },
];

export const REQUIRED_APPROVAL = "STEP43-O-INVENTORY-MIGRATION-APPROVED";
export const REQUIRED_RECOVERY_APPROVAL = "STEP43-Q2-INVENTORY-MIGRATION-RECOVERY-APPROVED";
export const PRODUCTION_TARGET = "goldencreation_db";
export const MIGRATION_LOCK_NAME = "inventory_production_migration";

const SCHEMA_FILES = [
  "inventory-busy-schema.js",
  "inventory-count-schema.js",
  "inventory-register-schema.js",
  "inventory-btc-schema.js",
  "inventory-hij-schema.js",
  "inventory-klm-schema.js",
];

const LOCK_TABLE_COLUMNS = ["id", "lock_owner", "status", "started_at", "finished_at", "failure_message"];
const BACKUP_MARKERS = ["CREATE TABLE `products`", "CREATE TABLE `orders`", "CREATE TABLE `checkout_attempts`"];

function required(env, name) {
  const value = String(env[name] || "").trim();
  if (!value) throw new Error(`STOP: ${name} is required`);
  return value;
}

export function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

export function assertIsolatedGuardsPreserved() {
  for (const database of ["goldencreation_db", "goldencreation_local", ""]) {
    let refused = false;
    try {
      refuseInventorySchemaTarget(database);
    } catch {
      refused = true;
    }
    if (!refused) throw new Error(`STOP: isolated schema guard no longer refuses ${database || "(missing)"}`);
  }
  if (refuseInventorySchemaTarget("gc_ci") !== "gc_ci") {
    throw new Error("STOP: isolated schema guard no longer allows gc_ci");
  }
  return true;
}

function parseExpectedColumnsFromSchemaSource(source) {
  const expected = {};
  const blocks = String(source).split("CREATE TABLE IF NOT EXISTS ");
  for (const block of blocks.slice(1)) {
    const nameMatch = block.match(/^`?([A-Za-z0-9_]+)`?/);
    if (!nameMatch) continue;
    const open = block.indexOf("(");
    const close = block.indexOf(") ENGINE=");
    if (open < 0 || close < 0 || close <= open) continue;
    const columns = [];
    for (const line of block.slice(open + 1, close).split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || /^(PRIMARY|UNIQUE|INDEX|CONSTRAINT|KEY|FOREIGN|ON|REFERENCES)\b/i.test(trimmed)) continue;
      const column = trimmed.match(/^`?([A-Za-z0-9_]+)`?\s+/);
      if (column) columns.push(column[1]);
    }
    expected[nameMatch[1]] = columns;
  }
  return expected;
}

export function loadExpectedInventoryColumns() {
  const expected = {
    inventory_schema_migrations: [...LOCK_TABLE_COLUMNS],
  };
  for (const file of SCHEMA_FILES) {
    Object.assign(expected, parseExpectedColumnsFromSchemaSource(fs.readFileSync(path.join(here, file), "utf8")));
  }
  return expected;
}

export function assertBackupDumpIdentity(backupFile, sourceDb, dumpText = fs.readFileSync(backupFile, "utf8")) {
  if (sourceDb !== PRODUCTION_TARGET) {
    throw new Error("STOP: backup source database must be goldencreation_db");
  }
  if (/CREATE DATABASE/i.test(dumpText)) {
    throw new Error("STOP: backup contains CREATE DATABASE");
  }
  for (const marker of BACKUP_MARKERS) {
    if (!dumpText.includes(marker) && !dumpText.includes(marker.replace(/`/g, ""))) {
      throw new Error(`STOP: backup is missing ${marker}`);
    }
  }
  return true;
}

export function reviewInventoryMigrationRequest(env = process.env, {
  backupExists = fs.existsSync,
  backupSize = (file) => fs.statSync(file).size,
  checksumFile = sha256File,
  dumpText = (file) => fs.readFileSync(file, "utf8"),
} = {}) {
  if (String(env.GC_EXECUTE_INVENTORY_MIGRATION || "").trim() !== "yes") {
    throw new Error("STOP: inventory migration runner is prepared and not executed");
  }
  if (required(env, "GC_OWNER_APPROVAL") !== REQUIRED_APPROVAL) {
    throw new Error("STOP: explicit owner approval is required");
  }
  const targetDb = required(env, "GC_TARGET_DB");
  if (targetDb !== PRODUCTION_TARGET) {
    throw new Error("STOP: GC_TARGET_DB must be goldencreation_db; local catalog and isolated databases are refused");
  }
  if (String(env.DB_NAME || "").trim() !== targetDb) {
    throw new Error("STOP: DB_NAME does not match the approved target database");
  }
  if (targetDb === "gc_ci" || targetDb.endsWith("_itest")) {
    throw new Error("STOP: isolated synthetic databases are not production migration targets");
  }
  const dbHost = required(env, "DB_HOST");
  const dbPort = required(env, "DB_PORT");
  if (!/^\d+$/.test(dbPort)) {
    throw new Error("STOP: DB_PORT must be an explicit numeric port");
  }
  required(env, "DB_USER");
  const expectedHostname = required(env, "GC_EXPECTED_HOSTNAME");
  const backupSourceDb = required(env, "GC_BACKUP_SOURCE_DB");
  if (backupSourceDb !== PRODUCTION_TARGET) {
    throw new Error("STOP: GC_BACKUP_SOURCE_DB must be goldencreation_db");
  }
  const backupFile = required(env, "GC_BACKUP_FILE");
  const expectedChecksum = required(env, "GC_BACKUP_SHA256").toLowerCase();
  if (!backupExists(backupFile) || !backupSize(backupFile)) {
    throw new Error("STOP: verified database backup file is missing");
  }
  if (checksumFile(backupFile) !== expectedChecksum) {
    throw new Error("STOP: backup SHA-256 checksum mismatch");
  }
  assertBackupDumpIdentity(backupFile, backupSourceDb, dumpText(backupFile));
  if (String(env.GC_BACKUP_RESTORE_VERIFIED || "").trim() !== "yes") {
    throw new Error("STOP: independent backup restore verification is required");
  }
  const restoreChecksum = required(env, "GC_BACKUP_RESTORE_SHA256").toLowerCase();
  if (restoreChecksum !== expectedChecksum) {
    throw new Error("STOP: restore-verification SHA-256 does not match the backup checksum");
  }
  const restoreTarget = required(env, "GC_BACKUP_RESTORE_TARGET");
  if (restoreTarget === PRODUCTION_TARGET || restoreTarget === "goldencreation_local") {
    throw new Error("STOP: restore verification must use an isolated database");
  }
  if (!(restoreTarget === "gc_ci" || restoreTarget.endsWith("_itest") || restoreTarget.endsWith("_restore"))) {
    throw new Error("STOP: restore verification target must be an isolated restore database");
  }
  const owner = required(env, "GC_MIGRATION_OWNER");
  return {
    targetDb,
    dbHost,
    dbPort: Number(dbPort),
    expectedHostname,
    backupFile,
    expectedChecksum,
    restoreTarget,
    owner,
  };
}

function progress(step, detail = "") {
  console.error(`migration_progress=${step}${detail ? ` ${detail}` : ""}`);
}

export async function snapshotOperationalStock(connection) {
  const [[products]] = await connection.query(
    "SELECT COUNT(*) AS n, COALESCE(SUM(stock_quantity),0) AS qty FROM products"
  );
  let variants = { n: 0, qty: 0 };
  try {
    const [[row]] = await connection.query(
      "SELECT COUNT(*) AS n, COALESCE(SUM(stock),0) AS qty FROM product_variants"
    );
    variants = { n: Number(row.n), qty: Number(row.qty) };
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE") throw error;
  }
  const [countRows] = await connection.query(
    "SELECT bucket, COUNT(*) AS n, COALESCE(SUM(stock_on_hand),0) AS qty FROM product_stock_counts GROUP BY bucket ORDER BY bucket"
  ).catch((error) => {
    if (error?.code === "ER_NO_SUCH_TABLE") return [[]];
    throw error;
  });
  const counts = {};
  for (const row of countRows) {
    counts[row.bucket] = { rows: Number(row.n), qty: Number(row.qty) };
  }
  return {
    products: Number(products.n),
    websiteQty: Number(products.qty),
    variants: variants.n,
    variantQty: variants.qty,
    shopQty: counts.shop?.qty ?? null,
    warehouseQty: counts.warehouse?.qty ?? null,
    counts,
  };
}

export function stockSnapshotsEqual(before, after) {
  return JSON.stringify(before) === JSON.stringify(after);
}

async function tableColumns(connection, table) {
  const [rows] = await connection.query(
    `SELECT COLUMN_NAME AS name
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
      ORDER BY ORDINAL_POSITION`,
    [table]
  );
  return rows.map((row) => row.name);
}

export async function assertCompatibleInventorySchema(connection, expected = loadExpectedInventoryColumns()) {
  const detection = await detectInventorySchema(connectionAsQuery(connection));
  if ([SCHEMA_KIND.HISTORICAL, SCHEMA_KIND.MIXED, SCHEMA_KIND.UNKNOWN, SCHEMA_KIND.INCOMPLETE].includes(detection.kind)) {
    const detail = detection.issues?.length ? detection.issues.join("; ") : detection.kind;
    throw new Error(`STOP: historical or incompatible inventory schema ${detection.kind}: ${detail}`);
  }
  const overlappingSnapshotTables = new Set(["busy_stock_snapshots", "busy_stock_snapshot_lines"]);
  if (HISTORICAL_EXISTING_TABLES.some((table) => !overlappingSnapshotTables.has(table) && Object.prototype.hasOwnProperty.call(expected, table))) {
    throw new Error("STOP: STEP 43 migration must not define or replace historical inventory tables, including product_unit_conversions");
  }
  const conversionColumns = await tableColumns(connection, "product_unit_conversions");
  if (conversionColumns.length && detection.kind !== SCHEMA_KIND.STEP43) {
    throw new Error("STOP: product_unit_conversions is a preserved historical table and cannot be migrated");
  }
  const incompatible = [];
  for (const [table, columns] of Object.entries(expected)) {
    const present = await tableColumns(connection, table);
    if (!present.length) continue;
    const missing = columns.filter((column) => !present.includes(column));
    if (missing.length) {
      incompatible.push(`${table} missing ${missing.join(",")}`);
    }
  }
  if (incompatible.length) {
    throw new Error(`STOP: incompatible pre-existing inventory table definitions: ${incompatible.join("; ")}`);
  }
  return true;
}

export async function applyInventorySchemas(connection) {
  await assertCompatibleInventorySchema(connection);
  for (const step of INVENTORY_SCHEMA_STEPS) {
    progress(`apply_${step.id}`);
    await step.apply(connection);
    progress(`reapply_${step.id}`);
    await step.apply(connection);
  }
  await assertCompatibleInventorySchema(connection);
  return INVENTORY_SCHEMA_STEPS.map((step) => step.id);
}

export async function verifyIsolatedInventoryMigration(connection, database, env = process.env) {
  const name = refuseInventorySchemaTarget(database);
  const [[identity]] = await connection.query("SELECT DATABASE() AS db_name, @@port AS port, @@version AS version");
  if (identity.db_name !== name) {
    throw new Error("STOP: isolated database identity does not match the requested target");
  }
  const expectedPort = Number(env.DB_PORT) || 0;
  if (expectedPort && Number(identity.port) !== expectedPort) {
    throw new Error("STOP: isolated port does not match DB_PORT");
  }
  const before = await snapshotOperationalStock(connection);
  const steps = await applyInventorySchemas(connection);
  const after = await snapshotOperationalStock(connection);
  const stockChanged = !stockSnapshotsEqual(before, after);
  if (stockChanged) {
    throw new Error("STOP: isolated inventory migration changed operational stock evidence");
  }
  return {
    ok: true,
    database: name,
    port: Number(identity.port),
    version: identity.version,
    steps,
    stockChanged,
    stockEvidence: { before, after },
  };
}

function recoveryApproved(env) {
  return String(env.GC_RECOVER_INTERRUPTED_INVENTORY_MIGRATION || "").trim() === "yes"
    && String(env.GC_RECOVERY_APPROVAL || "").trim() === REQUIRED_RECOVERY_APPROVAL;
}

export async function ensureDurableLock(connection, owner, env = process.env) {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_schema_migrations (
      id INT NOT NULL PRIMARY KEY,
      lock_owner VARCHAR(80) NOT NULL,
      status VARCHAR(20) NOT NULL,
      started_at DATETIME NOT NULL,
      finished_at DATETIME NULL,
      failure_message VARCHAR(500) NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await assertCompatibleInventorySchema(connection, { inventory_schema_migrations: LOCK_TABLE_COLUMNS });
  await connection.query("START TRANSACTION");
  try {
    const [rows] = await connection.query(
      "SELECT id, lock_owner, status, started_at FROM inventory_schema_migrations WHERE id = 1 FOR UPDATE"
    );
    const current = rows[0];
    if (current && (current.status === "running" || current.status === "failed")) {
      if (!recoveryApproved(env)) {
        throw new Error("STOP: interrupted inventory migration requires explicit reviewed recovery");
      }
    }
    if (current) {
      await connection.query(
        "UPDATE inventory_schema_migrations SET lock_owner = ?, status = 'running', started_at = UTC_TIMESTAMP(), finished_at = NULL, failure_message = NULL WHERE id = 1",
        [owner]
      );
    } else {
      await connection.query(
        "INSERT INTO inventory_schema_migrations (id, lock_owner, status, started_at) VALUES (1, ?, 'running', UTC_TIMESTAMP())",
        [owner]
      );
    }
    await connection.query("COMMIT");
  } catch (error) {
    await connection.query("ROLLBACK").catch(() => {});
    throw error;
  }
  return owner;
}

export async function finishDurableLock(connection, owner, status, message = "") {
  const [result] = await connection.query(
    "UPDATE inventory_schema_migrations SET status = ?, finished_at = UTC_TIMESTAMP(), failure_message = ? WHERE id = 1 AND lock_owner = ? AND status = 'running'",
    [status, String(message || "").slice(0, 500), owner]
  );
  if (Number(result?.affectedRows || 0) !== 1) {
    throw new Error("STOP: durable migration lock owner mismatch; refusing to overwrite another owner");
  }
}

export async function runInventoryProductionMigration(env = process.env) {
  const request = reviewInventoryMigrationRequest(env);
  const connection = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: request.dbHost,
    port: request.dbPort,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: request.targetDb,
  });
  progress("connected");
  let sessionLocked = false;
  let durableOwned = false;
  try {
    const [[identity]] = await connection.query(
      "SELECT DATABASE() AS db_name, @@hostname AS host_name, @@port AS port, @@version AS version"
    );
    if (identity.db_name !== request.targetDb || identity.db_name !== PRODUCTION_TARGET) {
      throw new Error("STOP: connected database identity does not match the approved production target");
    }
    if (Number(identity.port) !== request.dbPort) {
      throw new Error("STOP: connected port does not match the approved DB_PORT");
    }
    if (String(identity.host_name) !== request.expectedHostname) {
      throw new Error("STOP: connected hostname does not match GC_EXPECTED_HOSTNAME");
    }
    progress("identity_verified", `db=${identity.db_name} host=${identity.host_name} port=${identity.port}`);
    const [lockRows] = await connection.query("SELECT GET_LOCK(?, 30) AS locked", [MIGRATION_LOCK_NAME]);
    if (Number(lockRows[0]?.locked) !== 1) {
      throw new Error("STOP: inventory migration lock was not acquired");
    }
    sessionLocked = true;
    await assertCompatibleInventorySchema(connection);
    const before = await snapshotOperationalStock(connection);
    await ensureDurableLock(connection, request.owner, env);
    durableOwned = true;
    progress("lock_acquired");
    const steps = await applyInventorySchemas(connection);
    const after = await snapshotOperationalStock(connection);
    const stockChanged = !stockSnapshotsEqual(before, after);
    if (stockChanged) {
      throw new Error("STOP: operational stock evidence changed during inventory migration");
    }
    await finishDurableLock(connection, request.owner, "completed");
    durableOwned = false;
    progress("completed");
    return {
      ok: true,
      targetDb: request.targetDb,
      host: identity.host_name,
      port: Number(identity.port),
      steps,
      stockChanged,
      stockEvidence: { before, after },
    };
  } catch (error) {
    progress("failed", error.message);
    if (durableOwned) {
      try {
        await finishDurableLock(connection, request.owner, "failed", error.message);
      } catch {
        // Failure logging must not hide the original error or overwrite another owner.
      }
    }
    throw error;
  } finally {
    if (sessionLocked) {
      try {
        await connection.query("SELECT RELEASE_LOCK(?)", [MIGRATION_LOCK_NAME]);
      } catch {
        // Lock release failure is reported by connection close.
      }
    }
    await connection.end();
  }
}

async function runIsolatedVerificationFromEnv(env = process.env) {
  if (String(env.GC_VERIFY_ISOLATED_INVENTORY_MIGRATION || "").trim() !== "yes") {
    throw new Error("STOP: isolated inventory migration verification is not requested");
  }
  const database = refuseInventorySchemaTarget(env.DB_NAME);
  const connection = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: env.DB_HOST,
    port: Number(env.DB_PORT) || 3306,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database,
  });
  try {
    return await verifyIsolatedInventoryMigration(connection, database, env);
  } finally {
    await connection.end();
  }
}

const invokedDirectly = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("inventory-production-migration-runner.js");
if (invokedDirectly) {
  const isolated = String(process.env.GC_VERIFY_ISOLATED_INVENTORY_MIGRATION || "").trim() === "yes";
  const run = isolated ? runIsolatedVerificationFromEnv() : runInventoryProductionMigration();
  run.then((result) => {
    console.log(JSON.stringify(result));
  }).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
