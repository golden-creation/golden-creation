import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";
import { assertStep43DdlAllowed } from "../services/inventory-schema-compat.js";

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

export async function ensureInventoryCountSchema(connection) {
  await assertStep43DdlAllowed(connection);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_count_sessions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      session_ref VARCHAR(40) NOT NULL,
      bucket VARCHAR(30) NOT NULL,
      source VARCHAR(20) NOT NULL DEFAULT 'manual',
      status VARCHAR(40) NOT NULL DEFAULT 'draft',
      counted_at DATETIME NOT NULL,
      counted_by INT NULL,
      submitted_by INT NULL,
      submitted_at DATETIME NULL,
      approved_by INT NULL,
      approved_at DATETIME NULL,
      rejected_by INT NULL,
      rejected_at DATETIME NULL,
      rejection_reason VARCHAR(500) NULL,
      applied_by INT NULL,
      applied_at DATETIME NULL,
      file_name VARCHAR(255) NULL,
      file_sha256 CHAR(64) NULL,
      semantic_sha256 CHAR(64) NULL,
      mapping_json JSON NULL,
      notes VARCHAR(500) NULL,
      synthetic_fixture TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_count_session_ref (session_ref),
      UNIQUE KEY uq_inventory_count_session_file (file_sha256),
      UNIQUE KEY uq_inventory_count_session_semantic (semantic_sha256),
      INDEX idx_inventory_count_sessions_bucket (bucket, status, counted_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_count_lines (
      id INT AUTO_INCREMENT PRIMARY KEY,
      session_id INT NOT NULL,
      item_code VARCHAR(120) NOT NULL,
      product_id INT NULL,
      variant_id INT NULL,
      inventory_uom VARCHAR(40) NULL,
      previous_qty DECIMAL(20,6) NULL,
      proposed_qty DECIMAL(20,6) NULL,
      quantity_difference DECIMAL(20,6) NULL,
      counted TINYINT(1) NOT NULL DEFAULT 0,
      match_status VARCHAR(40) NOT NULL DEFAULT 'mapped',
      verification_status VARCHAR(40) NOT NULL DEFAULT 'draft',
      operational_application VARCHAR(40) NOT NULL DEFAULT 'pending',
      notes VARCHAR(500) NULL,
      source_row INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_inventory_count_lines_session (session_id),
      INDEX idx_inventory_count_lines_item (item_code),
      CONSTRAINT fk_inventory_count_lines_session
        FOREIGN KEY (session_id) REFERENCES inventory_count_sessions(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_variant_stock_counts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      variant_id INT NOT NULL,
      bucket VARCHAR(30) NOT NULL,
      stock_on_hand DECIMAL(20,6) NOT NULL,
      inventory_uom VARCHAR(40) NOT NULL,
      verified TINYINT(1) NOT NULL DEFAULT 0,
      counted_at DATETIME NULL,
      counted_by INT NULL,
      session_id INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_variant_stock (variant_id, bucket),
      INDEX idx_inventory_variant_stock_product (product_id, bucket)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_verified_product_counts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      bucket VARCHAR(30) NOT NULL,
      counted_qty DECIMAL(20,6) NOT NULL,
      inventory_uom VARCHAR(40) NOT NULL,
      verified TINYINT(1) NOT NULL DEFAULT 1,
      operational_application VARCHAR(40) NOT NULL DEFAULT 'pending',
      counted_at DATETIME NULL,
      counted_by INT NULL,
      session_id INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_verified_product_count (product_id, bucket)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_count_audit_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      session_id INT NOT NULL,
      line_id INT NULL,
      action VARCHAR(40) NOT NULL,
      previous_qty DECIMAL(20,6) NULL,
      new_qty DECIMAL(20,6) NULL,
      actor_id INT NULL,
      notes VARCHAR(500) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_inventory_count_audit_session (session_id),
      CONSTRAINT fk_inventory_count_audit_session
        FOREIGN KEY (session_id) REFERENCES inventory_count_sessions(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_count_previews (
      id INT AUTO_INCREMENT PRIMARY KEY,
      preview_token VARCHAR(80) NOT NULL,
      bucket VARCHAR(30) NOT NULL,
      file_name VARCHAR(255) NOT NULL,
      file_sha256 CHAR(64) NOT NULL,
      semantic_sha256 CHAR(64) NOT NULL,
      mapping_json JSON NOT NULL,
      preview_json JSON NOT NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME NOT NULL,
      UNIQUE KEY uq_inventory_count_preview_token (preview_token)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_reconciliation_refs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      variant_id INT NULL,
      item_code VARCHAR(120) NOT NULL,
      busy_snapshot_id INT NULL,
      shop_session_id INT NULL,
      warehouse_session_id INT NULL,
      shop_count_version INT NULL,
      warehouse_count_version INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      INDEX idx_inventory_reconciliation_refs_item (item_code),
      INDEX idx_inventory_reconciliation_refs_product (product_id, variant_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_variant_reconciliations (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      bucket VARCHAR(30) NOT NULL,
      historical_aggregate_qty DECIMAL(20,6) NULL,
      status VARCHAR(40) NOT NULL DEFAULT 'pending',
      reviewed_by INT NULL,
      reviewed_at DATETIME NULL,
      notes VARCHAR(500) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_variant_reconciliation (product_id, bucket)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  return {
    sessions: await tableExists(connection, "inventory_count_sessions"),
    lines: await tableExists(connection, "inventory_count_lines"),
    variantCounts: await tableExists(connection, "inventory_variant_stock_counts"),
    verifiedProductCounts: await tableExists(connection, "inventory_verified_product_counts"),
    audit: await tableExists(connection, "inventory_count_audit_logs"),
    previews: await tableExists(connection, "inventory_count_previews"),
    reconciliationRefs: await tableExists(connection, "inventory_reconciliation_refs"),
    variantReconciliations: await tableExists(connection, "inventory_variant_reconciliations"),
  };
}

export { refuseInventorySchemaTarget };

const isDirectRun = process.argv[1] && process.argv[1].endsWith("inventory-count-schema.js");
if (isDirectRun) {
  const database = refuseInventorySchemaTarget(process.env.DB_NAME);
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
    console.log(JSON.stringify({ applying: true, identity: identity[0] }));
    const result = await ensureInventoryCountSchema(connection);
    const second = await ensureInventoryCountSchema(connection);
    console.log(JSON.stringify({ applied: result, idempotent: second }));
  } finally {
    await connection.end();
  }
}
