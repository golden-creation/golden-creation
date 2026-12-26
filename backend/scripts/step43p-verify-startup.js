import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";
import { verifyIsolatedInventoryMigration } from "./inventory-production-migration-runner.js";
import {
  isolatedServerEnv,
  stopIsolatedApi,
  waitForListenPort,
  waitForOwnedHealth,
} from "../test/isolated-admin-api-runtime.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const database = refuseInventorySchemaTarget(process.env.DB_NAME);
const inventoryTables = [
  "inventory_website_sync_audit",
  "inventory_website_sync_lines",
  "inventory_website_sync_batches",
  "inventory_website_sync_policies",
  "inventory_busy_adjustment_audit",
  "inventory_busy_adjustment_lines",
  "inventory_busy_adjustments",
  "inventory_sheet_count_staging",
  "inventory_sheet_row_versions",
  "inventory_sheet_sync_history",
  "inventory_sheet_configs",
  "inventory_lifecycle_settings",
  "inventory_order_movements",
  "inventory_stock_transfer_audit",
  "inventory_stock_transfer_lines",
  "inventory_stock_transfers",
  "inventory_btc_audit_logs",
  "inventory_btc_allocations",
  "inventory_reconciliation_cases",
  "inventory_register_lines",
  "inventory_register_bills",
  "inventory_register_batches",
  "inventory_variant_reconciliations",
  "inventory_reconciliation_refs",
  "inventory_count_previews",
  "inventory_count_audit_logs",
  "inventory_verified_product_counts",
  "inventory_variant_stock_counts",
  "inventory_count_lines",
  "inventory_count_sessions",
  "inventory_import_previews",
  "inventory_import_errors",
  "busy_stock_snapshot_lines",
  "busy_stock_snapshots",
  "inventory_item_map",
  "inventory_mapping_profiles",
  "inventory_schema_migrations",
];

async function connect() {
  return mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
  });
}

async function inventoryTableCount(connection) {
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS n
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME IN (${inventoryTables.map(() => "?").join(",")})`,
    inventoryTables
  );
  return Number(rows[0]?.n || 0);
}

async function startAndCheck(label) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(here, ".."),
    env: isolatedServerEnv({
      PORT: "5001",
      GC_ISOLATED_TEST: "true",
      DOTENV_CONFIG_PATH: process.env.DOTENV_CONFIG_PATH,
      DB_HOST: process.env.DB_HOST,
      DB_PORT: process.env.DB_PORT,
      DB_USER: process.env.DB_USER,
      DB_PASSWORD: process.env.DB_PASSWORD,
      DB_NAME: process.env.DB_NAME,
      JWT_SECRET: process.env.JWT_SECRET || "step43p-jwt",
      RUN_STARTUP_JOBS: "false",
      ALLOW_DATA_SEED: "no",
      MAILER_CLOUD_ENABLED: "false",
      NIMBUS_SMS_ENABLED: "false",
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => { output += chunk; });
  child.stderr.on("data", (chunk) => { output += chunk; });
  try {
    const port = await waitForListenPort(child, () => output);
    const health = await waitForOwnedHealth(child, port);
    const body = await health.json();
    return { label, ok: health.ok && body.status === "ok", port, status: body.status };
  } catch (error) {
    error.message = `${label}: ${error.message}\n${output}`;
    throw error;
  } finally {
    await stopIsolatedApi(child, 5001);
  }
}

const connection = await connect();
try {
  const [[identity]] = await connection.query("SELECT DATABASE() AS db_name, @@port AS port");
  if (identity.db_name !== database) throw new Error("STOP: startup verification identity mismatch");
  await connection.query("SET FOREIGN_KEY_CHECKS = 0");
  for (const table of inventoryTables) {
    await connection.query(`DROP TABLE IF EXISTS \`${table}\``);
  }
  await connection.query("SET FOREIGN_KEY_CHECKS = 1");
  const beforeCount = await inventoryTableCount(connection);
  if (beforeCount !== 0) throw new Error("STOP: inventory tables remained before startup check");
  const before = await startAndCheck("before_inventory_tables");
  const afterStartupCount = await inventoryTableCount(connection);
  if (afterStartupCount !== 0) throw new Error("STOP: startup created inventory tables");
  await verifyIsolatedInventoryMigration(connection, database, process.env);
  const afterCount = await inventoryTableCount(connection);
  const after = await startAndCheck("after_inventory_tables");
  console.log(JSON.stringify({
    database,
    port: Number(identity.port),
    beforeTables: beforeCount,
    afterStartupTables: afterStartupCount,
    afterMigrationTables: afterCount,
    before,
    after,
    startupAppliedMigration: false,
  }, null, 2));
} finally {
  await connection.end();
}
