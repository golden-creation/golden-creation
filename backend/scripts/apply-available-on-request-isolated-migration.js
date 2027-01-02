import fs from "node:fs";
import mysql from "mysql2/promise";

const SQL_PATH = new URL("./available-on-request-migration.sql", import.meta.url);
const BLOCKED = new Set(["goldencreation_db", "goldencreation_local"]);

function refuseTarget(database) {
  const name = String(database || "").trim();
  if (!name) throw new Error("Database name is required");
  if (BLOCKED.has(name) || name === "goldencreation_db") {
    throw new Error(`Refusing Available on Request migration for ${name}`);
  }
  if (!name.endsWith("_itest") && name !== "gc_ci") {
    throw new Error(`Refusing Available on Request migration for non-isolated database ${name}`);
  }
  return name;
}

export async function applyAvailableOnRequestMigration(connection) {
  const sql = fs.readFileSync(SQL_PATH, "utf8");
  await connection.query(sql);
}

async function main() {
  const database = refuseTarget(process.env.DB_NAME);
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST || "127.0.0.1",
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || "root",
    password: process.env.DB_PASSWORD || "",
    database,
    multipleStatements: true,
    allowPublicKeyRetrieval: true,
  });
  try {
    await applyAvailableOnRequestMigration(connection);
    const [columns] = await connection.query(
      `SELECT COLUMN_NAME, COLUMN_DEFAULT
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'products'
          AND COLUMN_NAME = 'available_on_request'`
    );
    const [tables] = await connection.query(
      `SELECT TABLE_NAME
         FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'product_requests'`
    );
    if (!columns.length || String(columns[0].COLUMN_DEFAULT) !== "0") {
      throw new Error("available_on_request column missing or default is not 0");
    }
    if (!tables.length) throw new Error("product_requests table missing");
    console.log(`available_on_request_migration=ok database=${database}`);
  } finally {
    await connection.end();
  }
}

if (process.argv[1] && process.argv[1].endsWith("apply-available-on-request-isolated-migration.js")) {
  main().catch((error) => {
    console.error(error.message || error);
    process.exit(1);
  });
}
