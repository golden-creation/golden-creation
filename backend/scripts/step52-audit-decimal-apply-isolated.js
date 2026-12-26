/**
 * STEP52-FINAL isolated audit decimal migration helper.
 * Isolated databases only. Never runs against production or port 3306.
 * Never runs from application startup.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SQL_PATH = path.join(here, "step52-audit-decimal-migration.sql");
const DECIMAL_COLUMNS = [
  "previous_stock",
  "new_stock",
  "quantity_delta",
  "previous_reorder_level",
  "new_reorder_level",
];

export function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function refuseIsolatedApplyTarget({ host, port, database }) {
  const name = refuseInventorySchemaTarget(database);
  if (!["127.0.0.1", "localhost"].includes(String(host || ""))) {
    throw new Error("Refusing non-local audit decimal migration target");
  }
  if (Number(port) === 3306) throw new Error("Refusing port 3306");
  if (![3308, 3312].includes(Number(port))) {
    throw new Error("Refusing non-isolated audit decimal migration port");
  }
  return name;
}

export async function inspectStep52AuditDecimalState(connection) {
  const [tables] = await connection.query(
    `SELECT COUNT(*) AS n FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_stock_audit_logs'`
  );
  if (Number(tables[0]?.n || 0) !== 1) {
    throw new Error("STOP: product_stock_audit_logs is required");
  }
  const [columns] = await connection.query(
    `SELECT COLUMN_NAME AS column_name, COLUMN_TYPE AS column_type
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'product_stock_audit_logs'
        AND COLUMN_NAME IN (${DECIMAL_COLUMNS.map(() => "?").join(",")})`,
    DECIMAL_COLUMNS
  );
  const types = Object.fromEntries(columns.map((row) => [row.column_name, String(row.column_type || "").toLowerCase()]));
  const decimalReady = DECIMAL_COLUMNS.every((name) => String(types[name] || "").startsWith("decimal"));
  const [countRows] = await connection.query("SELECT COUNT(*) AS n FROM product_stock_audit_logs");
  const [idRows] = await connection.query("SELECT id FROM product_stock_audit_logs ORDER BY id");
  return {
    decimalReady,
    types,
    rowCount: Number(countRows[0]?.n || 0),
    ids: idRows.map((row) => Number(row.id)),
  };
}

export async function applyStep52AuditDecimalIsolatedMigration(connection, database, env = process.env) {
  refuseIsolatedApplyTarget({
    host: env.DB_HOST,
    port: env.DB_PORT,
    database,
  });
  const before = await inspectStep52AuditDecimalState(connection);
  if (!before.decimalReady) {
    const sql = fs.readFileSync(SQL_PATH, "utf8");
    for (const statement of sql.split(";").map((part) => part.replace(/^\s*--.*$/gm, "").trim()).filter(Boolean)) {
      await connection.query(statement);
    }
  }
  const after = await inspectStep52AuditDecimalState(connection);
  if (!after.decimalReady) throw new Error("STOP: audit quantity columns are not DECIMAL after migration");
  if (after.rowCount !== before.rowCount) throw new Error("STOP: audit row count changed during migration");
  if (after.ids.join(",") !== before.ids.join(",")) throw new Error("STOP: audit identities changed during migration");
  return {
    database,
    sqlChecksum: sha256File(SQL_PATH),
    productionExecuted: false,
    before,
    after,
  };
}

async function main() {
  const database = refuseIsolatedApplyTarget({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    database: process.env.DB_NAME,
  });
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
    allowPublicKeyRetrieval: true,
  });
  try {
    const first = await applyStep52AuditDecimalIsolatedMigration(connection, database);
    const second = await applyStep52AuditDecimalIsolatedMigration(connection, database);
    console.log(JSON.stringify({ first, second, idempotent: first.sqlChecksum === second.sqlChecksum && second.after.decimalReady }, null, 2));
  } finally {
    await connection.end();
  }
}

const isDirectRun = process.argv[1] && process.argv[1].endsWith("step52-audit-decimal-apply-isolated.js");
if (isDirectRun) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exitCode = 1;
  });
}
