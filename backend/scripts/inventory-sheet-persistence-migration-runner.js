/**
 * Guarded production runner for the four Google Sheets persistence tables.
 * Prepared only. Never runs from startup. Do not execute without owner approval,
 * verified goldencreation_db identity, and restore-verified backup evidence.
 */
import fs from "node:fs";
import mysql from "mysql2/promise";
import {
  SHEET_PERSISTENCE_TABLES,
  ensureInventorySheetPersistenceSchema,
  inspectSheetPersistenceSchema,
} from "./inventory-sheet-persistence-schema.js";
import {
  assertBackupDumpIdentity,
  sha256File,
  snapshotOperationalStock,
  stockSnapshotsEqual,
} from "./inventory-production-migration-runner.js";

export const REQUIRED_APPROVAL = "STEP43-R6A-SHEET-PERSISTENCE-MIGRATION-APPROVED";
export const PRODUCTION_TARGET = "goldencreation_db";

function required(env, name) {
  const value = String(env[name] || "").trim();
  if (!value) throw new Error(`STOP: ${name} is required`);
  return value;
}

export function reviewSheetPersistenceMigrationRequest(env = process.env, {
  backupExists = fs.existsSync,
  backupSize = (file) => fs.statSync(file).size,
  checksumFile = sha256File,
  dumpText = (file) => fs.readFileSync(file, "utf8"),
} = {}) {
  if (String(env.GC_EXECUTE_SHEET_PERSISTENCE_MIGRATION || "").trim() !== "yes") {
    throw new Error("STOP: sheet persistence migration runner is prepared and not executed");
  }
  if (required(env, "GC_OWNER_APPROVAL") !== REQUIRED_APPROVAL) {
    throw new Error("STOP: explicit owner approval is required");
  }
  const targetDb = required(env, "GC_TARGET_DB");
  if (targetDb !== PRODUCTION_TARGET) {
    throw new Error("STOP: GC_TARGET_DB must be goldencreation_db");
  }
  if (String(env.DB_NAME || "").trim() !== targetDb) {
    throw new Error("STOP: DB_NAME does not match the approved target database");
  }
  if (targetDb === "gc_ci" || targetDb.endsWith("_itest")) {
    throw new Error("STOP: isolated synthetic databases are not production migration targets");
  }
  required(env, "DB_HOST");
  const dbPort = required(env, "DB_PORT");
  if (!/^\d+$/.test(dbPort)) {
    throw new Error("STOP: DB_PORT must be an explicit numeric port");
  }
  required(env, "DB_USER");
  required(env, "GC_EXPECTED_HOSTNAME");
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
  required(env, "GC_MIGRATION_OWNER");
  return { targetDb, tables: SHEET_PERSISTENCE_TABLES, backupFile, expectedChecksum, restoreTarget };
}

export async function applySheetPersistenceMigration(connection) {
  const beforeStock = await snapshotOperationalStock(connection);
  const before = await inspectSheetPersistenceSchema(connection);
  if (before.incompatible.length) {
    throw new Error(`STOP: incompatible existing sheet tables: ${before.incompatible.join("; ")}`);
  }
  const applied = await ensureInventorySheetPersistenceSchema(connection);
  const second = await ensureInventorySheetPersistenceSchema(connection);
  const afterStock = await snapshotOperationalStock(connection);
  if (!stockSnapshotsEqual(beforeStock, afterStock)) {
    throw new Error("STOP: sheet persistence migration changed operational stock evidence");
  }
  return {
    tables: SHEET_PERSISTENCE_TABLES,
    ready: applied.ready && second.ready,
    stockChanged: false,
    duplicateLedgerCreated: false,
  };
}

const isDirectRun = process.argv[1] && process.argv[1].endsWith("inventory-sheet-persistence-migration-runner.js");
if (isDirectRun) {
  reviewSheetPersistenceMigrationRequest(process.env);
  const connection = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  try {
    const [identity] = await connection.query("SELECT DATABASE() AS db_name, @@hostname AS host_name, @@version AS version");
    if (identity[0].db_name !== PRODUCTION_TARGET) throw new Error("STOP: database identity mismatch");
    if (String(identity[0].host_name) !== String(process.env.GC_EXPECTED_HOSTNAME)) {
      throw new Error("STOP: hostname identity mismatch");
    }
    const result = await applySheetPersistenceMigration(connection);
    console.log(JSON.stringify(result));
  } finally {
    await connection.end();
  }
}
