/**
 * Additive Google Sheets persistence tables only.
 * Reuses the HIJ table definitions. Does not create transfer, movement,
 * lifecycle, or other STEP 43 ledgers. No foreign keys.
 * Never runs from application startup.
 */
import dotenv from "dotenv";
import mysql from "mysql2/promise";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

export const SHEET_PERSISTENCE_TABLES = [
  "inventory_sheet_configs",
  "inventory_sheet_sync_history",
  "inventory_sheet_row_versions",
  "inventory_sheet_count_staging",
];

export const SHEET_PERSISTENCE_COLUMNS = {
  inventory_sheet_configs: [
    "id",
    "spreadsheet_id",
    "worksheet_key",
    "worksheet_id",
    "mapping_json",
    "protected_fields_json",
    "live_execution_enabled",
    "scheduler_enabled",
    "updated_by",
    "updated_at",
  ],
  inventory_sheet_sync_history: [
    "id",
    "sync_ref",
    "spreadsheet_id",
    "worksheet_key",
    "row_count",
    "accepted_count",
    "rejected_count",
    "conflict_count",
    "status",
    "preview_only",
    "actor_id",
    "error_json",
    "created_at",
  ],
  inventory_sheet_row_versions: [
    "id",
    "spreadsheet_id",
    "worksheet_key",
    "row_identity",
    "row_version",
    "row_hash",
    "payload_json",
    "updated_at",
  ],
  inventory_sheet_count_staging: [
    "id",
    "staging_ref",
    "bucket",
    "item_code",
    "counted_qty",
    "inventory_uom",
    "row_hash",
    "status",
    "actor_id",
    "created_at",
  ],
};

const CREATE_SQL = {
  inventory_sheet_configs: `
    CREATE TABLE IF NOT EXISTS inventory_sheet_configs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      spreadsheet_id VARCHAR(160) NOT NULL,
      worksheet_key VARCHAR(80) NOT NULL,
      worksheet_id VARCHAR(160) NOT NULL,
      mapping_json JSON NOT NULL,
      protected_fields_json JSON NOT NULL,
      live_execution_enabled TINYINT(1) NOT NULL DEFAULT 0,
      scheduler_enabled TINYINT(1) NOT NULL DEFAULT 0,
      updated_by INT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_sheet_config (spreadsheet_id, worksheet_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `,
  inventory_sheet_sync_history: `
    CREATE TABLE IF NOT EXISTS inventory_sheet_sync_history (
      id INT AUTO_INCREMENT PRIMARY KEY,
      sync_ref VARCHAR(40) NOT NULL,
      spreadsheet_id VARCHAR(160) NOT NULL,
      worksheet_key VARCHAR(80) NOT NULL,
      row_count INT NOT NULL DEFAULT 0,
      accepted_count INT NOT NULL DEFAULT 0,
      rejected_count INT NOT NULL DEFAULT 0,
      conflict_count INT NOT NULL DEFAULT 0,
      status VARCHAR(40) NOT NULL,
      preview_only TINYINT(1) NOT NULL DEFAULT 1,
      actor_id INT NULL,
      error_json JSON NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_sheet_sync_ref (sync_ref)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `,
  inventory_sheet_row_versions: `
    CREATE TABLE IF NOT EXISTS inventory_sheet_row_versions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      spreadsheet_id VARCHAR(160) NOT NULL,
      worksheet_key VARCHAR(80) NOT NULL,
      row_identity VARCHAR(160) NOT NULL,
      row_version INT NOT NULL DEFAULT 1,
      row_hash CHAR(64) NOT NULL,
      payload_json JSON NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_sheet_row (spreadsheet_id, worksheet_key, row_identity)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `,
  inventory_sheet_count_staging: `
    CREATE TABLE IF NOT EXISTS inventory_sheet_count_staging (
      id INT AUTO_INCREMENT PRIMARY KEY,
      staging_ref VARCHAR(40) NOT NULL,
      bucket VARCHAR(30) NOT NULL,
      item_code VARCHAR(120) NOT NULL,
      counted_qty DECIMAL(20,6) NULL,
      inventory_uom VARCHAR(40) NULL,
      row_hash CHAR(64) NOT NULL,
      status VARCHAR(40) NOT NULL DEFAULT 'staged',
      actor_id INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_sheet_count_staging (staging_ref, item_code)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `,
};

async function tableExists(connection, table) {
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS n
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?`,
    [table]
  );
  return Number(rows[0]?.n || 0) > 0;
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

async function foreignKeys(connection, table) {
  const [rows] = await connection.query(
    `SELECT CONSTRAINT_NAME AS name
       FROM information_schema.TABLE_CONSTRAINTS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
        AND CONSTRAINT_TYPE = 'FOREIGN KEY'`,
    [table]
  );
  return rows.map((row) => row.name);
}

export async function inspectSheetPersistenceSchema(connection) {
  const tables = {};
  const incompatible = [];
  for (const table of SHEET_PERSISTENCE_TABLES) {
    const present = await tableExists(connection, table);
    const columns = present ? await tableColumns(connection, table) : [];
    const missing = present
      ? SHEET_PERSISTENCE_COLUMNS[table].filter((column) => !columns.includes(column))
      : [];
    const keys = present ? await foreignKeys(connection, table) : [];
    if (missing.length) incompatible.push(`${table} missing ${missing.join(",")}`);
    if (keys.length) incompatible.push(`${table} has unexpected foreign keys ${keys.join(",")}`);
    tables[table] = { present, columns, missing, foreignKeys: keys };
  }
  return {
    tables,
    ready: SHEET_PERSISTENCE_TABLES.every((table) => tables[table].present && tables[table].missing.length === 0),
    incompatible,
    duplicateLedgerCreated: false,
  };
}

export async function ensureInventorySheetPersistenceSchema(connection) {
  const before = await inspectSheetPersistenceSchema(connection);
  if (before.incompatible.length) {
    throw new Error(`STOP: incompatible sheet persistence tables: ${before.incompatible.join("; ")}`);
  }
  for (const table of SHEET_PERSISTENCE_TABLES) {
    await connection.query(CREATE_SQL[table]);
  }
  const after = await inspectSheetPersistenceSchema(connection);
  if (!after.ready || after.incompatible.length) {
    throw new Error(`STOP: sheet persistence schema is incomplete: ${after.incompatible.join("; ") || "missing tables"}`);
  }
  return after;
}

export function refuseSheetPersistenceProductionTarget(database) {
  const name = String(database || "").trim();
  if (name === "gc_ci" || name.endsWith("_itest")) return name;
  throw new Error(`Refusing isolated sheet persistence target ${name || "(missing)"}`);
}

const isDirectRun = process.argv[1] && process.argv[1].endsWith("inventory-sheet-persistence-schema.js");
if (isDirectRun) {
  const database = refuseSheetPersistenceProductionTarget(process.env.DB_NAME);
  const connection = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
  });
  try {
    const [identity] = await connection.query("SELECT DATABASE() AS db_name, @@hostname AS host_name, @@version AS version");
    if (identity[0].db_name !== database) throw new Error("Database identity mismatch");
    const first = await ensureInventorySheetPersistenceSchema(connection);
    const second = await ensureInventorySheetPersistenceSchema(connection);
    console.log(JSON.stringify({ applied: first.ready, idempotent: second.ready, tables: SHEET_PERSISTENCE_TABLES }));
  } finally {
    await connection.end();
  }
}
