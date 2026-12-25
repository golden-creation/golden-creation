/**
 * STEP49-D additive inventory migration runner.
 * Isolated databases only. Never runs against production.
 * Never runs from application startup.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";
import { ensureStep49bIsolatedUomSchema } from "./step49b-isolated-uom-schema.js";

const here = path.dirname(fileURLToPath(import.meta.url));
// PROHIBITED for production execution. Superseded by STEP49-F7.
const SQL_PATH = path.join(here, "step49d-inventory-migration.sql");

export function sha256File(filePath) {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

export async function applyStep49dIsolatedMigration(connection, database) {
  refuseInventorySchemaTarget(database);
  const sql = fs.readFileSync(SQL_PATH, "utf8");
  for (const statement of sql.split(";").map((part) => part.trim()).filter((part) => part && !part.startsWith("--"))) {
    await connection.query(statement);
  }
  await ensureStep49bIsolatedUomSchema(connection, database);
  return {
    database,
    sqlChecksum: sha256File(SQL_PATH),
    productionExecuted: false,
  };
}

async function main() {
  const database = refuseInventorySchemaTarget(process.env.DB_NAME);
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
    allowPublicKeyRetrieval: true,
  });
  const first = await applyStep49dIsolatedMigration(connection, database);
  const second = await applyStep49dIsolatedMigration(connection, database);
  console.log(JSON.stringify({ first, second, idempotent: first.sqlChecksum === second.sqlChecksum }));
  await connection.end();
}

if (process.argv[1] && path.normalize(process.argv[1]) === path.normalize(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
