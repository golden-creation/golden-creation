/**
 * Guarded additive inventory migration runner.
 * Covers BUSY, count, register, BTC, HIJ, and KLM schemas.
 * Never runs from application startup.
 * Do not execute without explicit owner approval, verified database identity,
 * and a checksummed backup. Isolated schema helpers remain isolated-only.
 */
import fs from "node:fs";
import crypto from "node:crypto";
import mysql from "mysql2/promise";
import { ensureBusyInventorySchema, refuseInventorySchemaTarget } from "./inventory-busy-schema.js";
import { ensureInventoryCountSchema } from "./inventory-count-schema.js";
import { ensureRegisterStagingSchema } from "./inventory-register-schema.js";
import { ensureBtcReconciliationSchema } from "./inventory-btc-schema.js";
import { ensureInventoryHijSchema } from "./inventory-hij-schema.js";
import { ensureInventoryKlmSchema } from "./inventory-klm-schema.js";

export const INVENTORY_SCHEMA_STEPS = [
  { id: "busy", apply: ensureBusyInventorySchema },
  { id: "count", apply: ensureInventoryCountSchema },
  { id: "register", apply: ensureRegisterStagingSchema },
  { id: "btc", apply: ensureBtcReconciliationSchema },
  { id: "hij", apply: ensureInventoryHijSchema },
  { id: "klm", apply: ensureInventoryKlmSchema },
];

export const REQUIRED_APPROVAL = "STEP43-O-INVENTORY-MIGRATION-APPROVED";
export const PRODUCTION_TARGET = "goldencreation_db";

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

export function reviewInventoryMigrationRequest(env = process.env, { backupExists = fs.existsSync, backupSize = (file) => fs.statSync(file).size, checksumFile = sha256File } = {}) {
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
  const backupFile = required(env, "GC_BACKUP_FILE");
  const expectedChecksum = required(env, "GC_BACKUP_SHA256").toLowerCase();
  if (!backupExists(backupFile) || !backupSize(backupFile)) {
    throw new Error("STOP: verified database backup file is missing");
  }
  if (checksumFile(backupFile) !== expectedChecksum) {
    throw new Error("STOP: backup SHA-256 checksum mismatch");
  }
  return { targetDb, backupFile, expectedChecksum };
}

function progress(step, detail = "") {
  console.error(`migration_progress=${step}${detail ? ` ${detail}` : ""}`);
}

export async function applyInventorySchemas(connection) {
  for (const step of INVENTORY_SCHEMA_STEPS) {
    progress(`apply_${step.id}`);
    await step.apply(connection);
    progress(`reapply_${step.id}`);
    await step.apply(connection);
  }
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
  const steps = await applyInventorySchemas(connection);
  return { ok: true, database: name, port: Number(identity.port), version: identity.version, steps, stockChanged: false };
}

async function ensureDurableLock(connection, owner) {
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
  const [rows] = await connection.query("SELECT id, status, started_at FROM inventory_schema_migrations WHERE id = 1");
  const current = rows[0];
  if (current?.status === "running") {
    const started = new Date(current.started_at).getTime();
    if (Number.isFinite(started) && Date.now() - started < 30 * 60 * 1000) {
      throw new Error("STOP: durable inventory migration lock is already held");
    }
  }
  if (current) {
    await connection.query(
      "UPDATE inventory_schema_migrations SET lock_owner = ?, status = 'running', started_at = NOW(), finished_at = NULL, failure_message = NULL WHERE id = 1",
      [owner]
    );
  } else {
    await connection.query(
      "INSERT INTO inventory_schema_migrations (id, lock_owner, status, started_at) VALUES (1, ?, 'running', NOW())",
      [owner]
    );
  }
}

async function finishDurableLock(connection, status, message = "") {
  await connection.query(
    "UPDATE inventory_schema_migrations SET status = ?, finished_at = NOW(), failure_message = ? WHERE id = 1",
    [status, String(message || "").slice(0, 500)]
  );
}

export async function runInventoryProductionMigration(env = process.env) {
  const request = reviewInventoryMigrationRequest(env);
  const connection = await mysql.createConnection({
    host: env.DB_HOST,
    port: Number(env.DB_PORT) || 3306,
    user: env.DB_USER,
    password: env.DB_PASSWORD,
    database: request.targetDb,
  });
  progress("connected");
  let locked = false;
  try {
    const [[identity]] = await connection.query("SELECT DATABASE() AS db_name, @@hostname AS host_name, @@port AS port");
    const expectedPort = Number(env.DB_PORT) || 3306;
    if (identity.db_name !== request.targetDb || identity.db_name !== PRODUCTION_TARGET) {
      throw new Error("STOP: connected database identity does not match the approved production target");
    }
    if (Number(identity.port) !== expectedPort) {
      throw new Error("STOP: connected port does not match the approved DB_PORT");
    }
    progress("identity_verified", `db=${identity.db_name} port=${identity.port}`);
    const [lockRows] = await connection.query("SELECT GET_LOCK(?, 30) AS locked", ["inventory_production_migration"]);
    if (Number(lockRows[0]?.locked) !== 1) {
      throw new Error("STOP: inventory migration lock was not acquired");
    }
    locked = true;
    await ensureDurableLock(connection, String(env.GC_MIGRATION_OWNER || "owner-approved"));
    progress("lock_acquired");
    const steps = await applyInventorySchemas(connection);
    await finishDurableLock(connection, "completed");
    progress("completed");
    return { ok: true, targetDb: request.targetDb, steps, stockChanged: false };
  } catch (error) {
    progress("failed", error.message);
    if (locked) {
      try {
        await finishDurableLock(connection, "failed", error.message);
      } catch {
        // Failure logging must not hide the original error.
      }
    }
    throw error;
  } finally {
    if (locked) {
      try {
        await connection.query("SELECT RELEASE_LOCK(?)", ["inventory_production_migration"]);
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
  const connection = await mysql.createConnection({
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
    if (isolated) console.log(JSON.stringify(result));
  }).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
