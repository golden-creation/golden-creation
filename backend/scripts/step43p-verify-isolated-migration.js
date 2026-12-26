import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";
import { verifyIsolatedInventoryMigration } from "./inventory-production-migration-runner.js";

const database = refuseInventorySchemaTarget(process.env.DB_NAME);
const connection = await mysql.createConnection({ allowPublicKeyRetrieval: true,
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database,
});

async function stockSnapshot() {
  const [[products]] = await connection.query("SELECT COUNT(*) AS n, COALESCE(SUM(stock_quantity),0) AS qty FROM products");
  const [[counts]] = await connection.query("SELECT COALESCE(SUM(stock_on_hand),0) AS qty FROM product_stock_counts").catch(() => [[{ qty: null }]]);
  const [[maps]] = await connection.query("SELECT COUNT(*) AS n FROM inventory_item_map").catch(() => [[{ n: 0 }]]);
  return {
    products: Number(products.n),
    websiteQty: Number(products.qty),
    physicalQty: counts.qty == null ? null : Number(counts.qty),
    itemMaps: Number(maps.n),
  };
}

try {
  const before = await stockSnapshot();
  const result = await verifyIsolatedInventoryMigration(connection, database, process.env);
  const after = await stockSnapshot();
  const required = [
    "inventory_item_map",
    "busy_stock_snapshots",
    "inventory_count_sessions",
    "inventory_register_batches",
    "inventory_reconciliation_cases",
    "inventory_stock_transfers",
    "inventory_busy_adjustments",
  ];
  const present = {};
  for (const table of required) {
    const [rows] = await connection.query(
      "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
      [table]
    );
    present[table] = Number(rows[0]?.n || 0) === 1;
  }
  const stockChanged = before.websiteQty !== after.websiteQty || before.physicalQty !== after.physicalQty || before.itemMaps !== after.itemMaps;
  const payload = { ...result, before, after, present, stockChanged };
  console.log(JSON.stringify(payload, null, 2));
  if (stockChanged || Object.values(present).some((value) => value !== true)) process.exit(1);
} finally {
  await connection.end();
}
