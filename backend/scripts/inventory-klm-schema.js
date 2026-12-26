import dotenv from "dotenv";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";
import { assertStep43DdlAllowed } from "../services/inventory-schema-compat.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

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

export async function ensureInventoryKlmSchema(connection) {
  await assertStep43DdlAllowed(connection);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_busy_adjustments (
      id INT AUTO_INCREMENT PRIMARY KEY,
      adjustment_ref VARCHAR(40) NOT NULL,
      source_kind VARCHAR(40) NOT NULL,
      btc_case_id INT NULL,
      register_batch_id INT NULL,
      item_code VARCHAR(120) NOT NULL,
      product_id INT NULL,
      variant_id INT NULL,
      busy_snapshot_id INT NULL,
      shop_session_id INT NULL,
      warehouse_session_id INT NULL,
      inventory_uom VARCHAR(40) NULL,
      proposed_direction VARCHAR(20) NOT NULL,
      quantity DECIMAL(20,6) NOT NULL,
      status VARCHAR(40) NOT NULL DEFAULT 'draft',
      staff_id INT NULL,
      staff_name VARCHAR(160) NULL,
      approved_by INT NULL,
      approved_at DATETIME NULL,
      posting_evidence_json JSON NULL,
      posting_confirmed_by INT NULL,
      posting_confirmed_at DATETIME NULL,
      verification_snapshot_id INT NULL,
      verification_evidence_json JSON NULL,
      verified_by INT NULL,
      verified_at DATETIME NULL,
      rejected_by INT NULL,
      rejected_at DATETIME NULL,
      remarks VARCHAR(500) NULL,
      busy_api_enabled TINYINT(1) NOT NULL DEFAULT 0,
      official_busy_import_format TINYINT(1) NOT NULL DEFAULT 0,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_busy_adjustment_ref (adjustment_ref),
      INDEX idx_inventory_busy_adjustments_status (status, item_code),
      INDEX idx_inventory_busy_adjustments_case (btc_case_id, status)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_busy_adjustment_lines (
      id INT AUTO_INCREMENT PRIMARY KEY,
      adjustment_id INT NOT NULL,
      reason_category VARCHAR(40) NOT NULL,
      quantity DECIMAL(20,6) NOT NULL,
      proposed_direction VARCHAR(20) NOT NULL,
      remarks VARCHAR(500) NULL,
      INDEX idx_inventory_busy_adjustment_lines (adjustment_id),
      CONSTRAINT fk_inventory_busy_adjustment_lines
        FOREIGN KEY (adjustment_id) REFERENCES inventory_busy_adjustments(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_busy_adjustment_audit (
      id INT AUTO_INCREMENT PRIMARY KEY,
      adjustment_id INT NOT NULL,
      action VARCHAR(40) NOT NULL,
      actor_id INT NULL,
      notes VARCHAR(500) NULL,
      evidence_json JSON NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_inventory_busy_adjustment_audit (adjustment_id),
      CONSTRAINT fk_inventory_busy_adjustment_audit
        FOREIGN KEY (adjustment_id) REFERENCES inventory_busy_adjustments(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_website_sync_policies (
      policy_key VARCHAR(80) PRIMARY KEY,
      policy_value VARCHAR(80) NOT NULL,
      owner_approved TINYINT(1) NOT NULL DEFAULT 0,
      updated_by INT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    INSERT IGNORE INTO inventory_website_sync_policies (policy_key, policy_value, owner_approved)
    VALUES ('sellable_stock_policy', 'pending_owner_approval', 0)
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_website_sync_batches (
      id INT AUTO_INCREMENT PRIMARY KEY,
      batch_ref VARCHAR(40) NOT NULL,
      policy_value VARCHAR(80) NOT NULL,
      busy_snapshot_id INT NULL,
      preview_hash CHAR(64) NOT NULL,
      status VARCHAR(40) NOT NULL DEFAULT 'preview',
      applied TINYINT(1) NOT NULL DEFAULT 0,
      website_stock_changed TINYINT(1) NOT NULL DEFAULT 0,
      created_by INT NULL,
      applied_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      applied_at DATETIME NULL,
      UNIQUE KEY uq_inventory_website_sync_batch_ref (batch_ref),
      UNIQUE KEY uq_inventory_website_sync_preview_hash (preview_hash),
      INDEX idx_inventory_website_sync_batches_status (status, created_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_website_sync_lines (
      id INT AUTO_INCREMENT PRIMARY KEY,
      batch_id INT NOT NULL,
      item_code VARCHAR(120) NOT NULL,
      product_id INT NULL,
      variant_id INT NULL,
      inventory_uom VARCHAR(40) NULL,
      busy_book_stock DECIMAL(20,6) NULL,
      shop_stock DECIMAL(20,6) NULL,
      warehouse_stock DECIMAL(20,6) NULL,
      damaged_non_sellable DECIMAL(20,6) NULL,
      outstanding_commitments DECIMAL(20,6) NULL,
      current_website_stock DECIMAL(20,6) NULL,
      proposed_website_stock DECIMAL(20,6) NULL,
      website_version CHAR(64) NULL,
      sku_status VARCHAR(40) NOT NULL,
      application_status VARCHAR(40) NOT NULL DEFAULT 'preview',
      reason VARCHAR(255) NULL,
      source_refs_json JSON NULL,
      previous_website_stock DECIMAL(20,6) NULL,
      new_website_stock DECIMAL(20,6) NULL,
      INDEX idx_inventory_website_sync_lines_batch (batch_id),
      CONSTRAINT fk_inventory_website_sync_lines_batch
        FOREIGN KEY (batch_id) REFERENCES inventory_website_sync_batches(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_website_sync_audit (
      id INT AUTO_INCREMENT PRIMARY KEY,
      batch_id INT NOT NULL,
      action VARCHAR(40) NOT NULL,
      actor_id INT NULL,
      notes VARCHAR(500) NULL,
      evidence_json JSON NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_inventory_website_sync_audit (batch_id),
      CONSTRAINT fk_inventory_website_sync_audit
        FOREIGN KEY (batch_id) REFERENCES inventory_website_sync_batches(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  return {
    adjustments: await tableExists(connection, "inventory_busy_adjustments"),
    adjustmentLines: await tableExists(connection, "inventory_busy_adjustment_lines"),
    adjustmentAudit: await tableExists(connection, "inventory_busy_adjustment_audit"),
    syncPolicies: await tableExists(connection, "inventory_website_sync_policies"),
    syncBatches: await tableExists(connection, "inventory_website_sync_batches"),
    syncLines: await tableExists(connection, "inventory_website_sync_lines"),
    syncAudit: await tableExists(connection, "inventory_website_sync_audit"),
  };
}

export { refuseInventorySchemaTarget };

const isDirectRun = process.argv[1] && process.argv[1].endsWith("inventory-klm-schema.js");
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
    const result = await ensureInventoryKlmSchema(connection);
    const second = await ensureInventoryKlmSchema(connection);
    console.log(JSON.stringify({ applied: result, idempotent: second }));
  } finally {
    await connection.end();
  }
}
