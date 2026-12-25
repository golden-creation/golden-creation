import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";

// PROHIBITED for production execution. Superseded by STEP49-F7.

async function columnExists(connection, table, column) {
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return Number(rows[0]?.n || 0) > 0;
}

async function indexExists(connection, table, indexName) {
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS n FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?`,
    [table, indexName]
  );
  return Number(rows[0]?.n || 0) > 0;
}

export async function applyStep49f4IsolatedMigration(connection, database) {
  refuseInventorySchemaTarget(database);
  const [tables] = await connection.query(
    `SELECT COUNT(*) AS n FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_stock_movements'`
  );
  if (Number(tables[0]?.n || 0) !== 1) {
    throw new Error("STOP: inventory_stock_movements is required before the F4 additive migration");
  }
  const [orderLedger] = await connection.query(
    `SELECT COUNT(*) AS n FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_order_movements'`
  );
  if (Number(orderLedger[0]?.n || 0) > 0) {
    throw new Error("STOP: refusing to create a second authoritative ledger beside inventory_order_movements");
  }
  if (!(await columnExists(connection, "inventory_stock_movements", "posting_identity"))) {
    await connection.query("ALTER TABLE inventory_stock_movements ADD COLUMN posting_identity VARCHAR(160) NULL");
  }
  if (!(await indexExists(connection, "inventory_stock_movements", "uq_inventory_stock_movement_posting_identity"))) {
    await connection.query(
      "ALTER TABLE inventory_stock_movements ADD UNIQUE KEY uq_inventory_stock_movement_posting_identity (posting_identity)"
    );
  }
  return { applied: true, ledger: "inventory_stock_movements", createdOrderMovements: false };
}

const isDirectRun = process.argv[1] && process.argv[1].endsWith("step49f4-apply-isolated-migration.js");
if (isDirectRun) {
  const database = refuseInventorySchemaTarget(process.env.DB_NAME);
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
    allowPublicKeyRetrieval: true,
  });
  try {
    const first = await applyStep49f4IsolatedMigration(connection, database);
    const second = await applyStep49f4IsolatedMigration(connection, database);
    console.log(JSON.stringify({ first, second }));
  } finally {
    await connection.end();
  }
}
