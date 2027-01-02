import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";

export const STEP49B_UOM_TABLE = "inventory_verified_uom_conversions";

async function columnExists(connection, table, column) {
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return Number(rows[0]?.n || 0) > 0;
}

export async function ensureStep49bIsolatedUomSchema(connection, database) {
  refuseInventorySchemaTarget(database);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_verified_uom_conversions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      variant_id INT NULL,
      from_uom VARCHAR(40) NOT NULL,
      to_uom VARCHAR(40) NOT NULL,
      factor_to_base DECIMAL(28,10) NOT NULL,
      verified TINYINT(1) NOT NULL DEFAULT 1,
      approval_status VARCHAR(40) NOT NULL DEFAULT 'approved',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_step49b_verified_uom (product_id, from_uom, to_uom)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  if (!(await columnExists(connection, "inventory_verified_uom_conversions", "variant_id"))) {
    await connection.query("ALTER TABLE inventory_verified_uom_conversions ADD COLUMN variant_id INT NULL AFTER product_id");
  }
  if (!(await columnExists(connection, "inventory_verified_uom_conversions", "approval_status"))) {
    await connection.query("ALTER TABLE inventory_verified_uom_conversions ADD COLUMN approval_status VARCHAR(40) NOT NULL DEFAULT 'approved' AFTER verified");
  }
  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_verified_uom_conversion_history (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      variant_id INT NULL,
      from_uom VARCHAR(40) NOT NULL,
      to_uom VARCHAR(40) NOT NULL,
      factor_to_base DECIMAL(28,10) NOT NULL,
      approval_status VARCHAR(40) NOT NULL,
      source VARCHAR(80) NOT NULL,
      posting_identity VARCHAR(80) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_uom_conversion_history_product (product_id, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

export async function rollbackStep49bIsolatedUomSchema(connection, database) {
  refuseInventorySchemaTarget(database);
  await connection.query("DROP TABLE IF EXISTS inventory_verified_uom_conversion_history");
  await connection.query("DROP TABLE IF EXISTS inventory_verified_uom_conversions");
}
