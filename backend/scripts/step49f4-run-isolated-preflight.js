import fs from "node:fs";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";

const database = refuseInventorySchemaTarget(process.env.DB_NAME);
if (![3308, 3312].includes(Number(process.env.DB_PORT))) {
  throw new Error("Refusing non-isolated preflight port");
}
const sql = fs.readFileSync(new URL("./step49f4-production-readonly-preflight.sql", import.meta.url), "utf8");
const statements = sql
  .split(/;\s*(?:\r?\n|$)/)
  .map((part) => part.replace(/^\s*--.*$/gm, "").trim())
  .filter(Boolean);
const connection = await mysql.createConnection({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database,
  multipleStatements: false,
  allowPublicKeyRetrieval: true,
});
try {
  await connection.query("SET SESSION TRANSACTION READ ONLY");
  await connection.query("START TRANSACTION READ ONLY");
  const results = [];
  for (const statement of statements) {
    const [rows] = await connection.query(statement);
    results.push({ statement: statement.slice(0, 80), rows: Array.isArray(rows) ? rows.length : 0 });
  }
  await connection.query("ROLLBACK");
  console.log(JSON.stringify({
    database,
    port: Number(process.env.DB_PORT),
    statements: results.length,
    first: results[0],
    ok: true,
  }));
} finally {
  await connection.end();
}
