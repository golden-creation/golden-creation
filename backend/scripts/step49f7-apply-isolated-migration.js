import fs from "node:fs";
import { spawnSync } from "node:child_process";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";

const MARIADB_BIN = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\binaries\\mariadb-10.11.14-winx64\\bin\\mysql.exe";
const SQL_PATH = new URL("./step49f7-inventory-migration.sql", import.meta.url);
const ALLOWED = new Set(["gc_49f7_itest", "gc_49f7_conflict_itest", "gc_49f7_partial_itest"]);

function refuseF7Target(database) {
  const name = refuseInventorySchemaTarget(database);
  if (!ALLOWED.has(name)) throw new Error(`Refusing F7 isolated database ${name}`);
  return name;
}

export async function inspectStep49f7MigrationState(connection) {
  const [column] = await connection.query(
    `SELECT COLUMN_TYPE AS column_type, IS_NULLABLE AS is_nullable
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'inventory_stock_movements'
        AND COLUMN_NAME = 'posting_identity'`
  );
  const [indexRows] = await connection.query(
    `SELECT NON_UNIQUE AS non_unique, COLUMN_NAME AS column_name, SEQ_IN_INDEX AS seq
       FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'inventory_stock_movements'
        AND INDEX_NAME = 'uq_inventory_stock_movement_posting_identity'
      ORDER BY SEQ_IN_INDEX`
  );
  const [locations] = await connection.query(
    `SELECT id, code, name, normalized_name, stock_bucket, website_eligible, status
       FROM inventory_locations
      ORDER BY id`
  );
  const postingIdentity = column[0] || null;
  const uniqueIndex = indexRows.length === 1
    && Number(indexRows[0].non_unique) === 0
    && indexRows[0].column_name === "posting_identity";
  const mainStore = locations.find((row) => Number(row.id) === 1) || null;
  const mainStorePreserved = Boolean(
    mainStore
    && mainStore.code === "MAIN_STORE"
    && mainStore.name === "Main Store"
    && mainStore.normalized_name === "mainstore"
    && mainStore.stock_bucket === "shop"
    && Number(mainStore.website_eligible) === 1
    && mainStore.status === "Active"
  );
  const warehouseExact = locations.filter((row) => (
    row.code === "WAREHOUSE"
    && row.name === "Warehouse"
    && row.normalized_name === "warehouse"
    && row.stock_bucket === "warehouse"
    && Number(row.website_eligible) === 0
    && row.status === "Active"
  ));
  const activeShop = locations.filter((row) => row.stock_bucket === "shop" && row.status === "Active");
  const activeWarehouse = locations.filter((row) => row.stock_bucket === "warehouse" && row.status === "Active");
  const godown = locations.filter((row) => (
    String(row.code).toLowerCase() === "godown"
    || String(row.name).toLowerCase() === "godown"
    || String(row.normalized_name).toLowerCase() === "godown"
    || String(row.stock_bucket).toLowerCase() === "godown"
  ));
  const pieces = {
    postingIdentity: Boolean(postingIdentity),
    uniqueIndex,
    warehouse: warehouseExact.length === 1,
  };
  const appliedCount = Object.values(pieces).filter(Boolean).length;
  let status = "not_applied";
  if (appliedCount === 3 && mainStorePreserved && activeShop.length === 1 && activeWarehouse.length === 1 && godown.length === 0) {
    status = "complete";
  } else if (appliedCount > 0 && appliedCount < 3) {
    status = "partial";
  } else if (appliedCount === 3) {
    status = "complete_with_location_issue";
  }
  return {
    status,
    pieces,
    postingIdentity,
    uniqueIndex,
    mainStorePreserved,
    warehouseExact,
    activeShop: activeShop.length,
    activeWarehouse: activeWarehouse.length,
    godown: godown.length,
    locations,
    recoverableByRerun: status === "partial" || status === "not_applied",
  };
}

export function applyStep49f7IsolatedSql({
  host = process.env.DB_HOST,
  port = Number(process.env.DB_PORT),
  user = process.env.DB_USER,
  password = process.env.DB_PASSWORD,
  database = process.env.DB_NAME,
} = {}) {
  const target = refuseF7Target(database);
  if (!["127.0.0.1", "localhost"].includes(String(host || "")) || Number(port) !== 3312) {
    throw new Error("Refusing non-isolated MariaDB F7 migration target");
  }
  if (!fs.existsSync(MARIADB_BIN)) {
    throw new Error("Isolated MariaDB client is missing");
  }
  const sql = fs.readFileSync(SQL_PATH, "utf8");
  const result = spawnSync(
    MARIADB_BIN,
    ["-h", host, "-P", String(port), "-u", user, "--database", target, "--default-character-set=utf8mb4"],
    {
      input: sql,
      env: { ...process.env, MYSQL_PWD: password },
      encoding: "utf8",
    }
  );
  if (result.status !== 0) {
    const error = new Error(String(result.stderr || result.stdout || "F7 isolated migration failed").trim());
    error.status = result.status;
    throw error;
  }
  return { applied: true, database: target, stdout: String(result.stdout || "") };
}

const isDirectRun = process.argv[1] && process.argv[1].endsWith("step49f7-apply-isolated-migration.js");
if (isDirectRun) {
  const database = refuseF7Target(process.env.DB_NAME);
  const first = applyStep49f7IsolatedSql({ database });
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
    allowPublicKeyRetrieval: true,
  });
  try {
    const afterFirst = await inspectStep49f7MigrationState(connection);
    const second = applyStep49f7IsolatedSql({ database });
    const afterSecond = await inspectStep49f7MigrationState(connection);
    console.log(JSON.stringify({ first, afterFirst, second, afterSecond }, null, 2));
  } finally {
    await connection.end();
  }
}
