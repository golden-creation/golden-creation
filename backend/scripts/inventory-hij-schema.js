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

export async function ensureInventoryHijSchema(connection) {
  await assertStep43DdlAllowed(connection);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_stock_transfers (
      id INT AUTO_INCREMENT PRIMARY KEY,
      transfer_ref VARCHAR(40) NOT NULL,
      source_bucket VARCHAR(30) NOT NULL,
      destination_bucket VARCHAR(30) NOT NULL,
      transfer_date DATE NOT NULL,
      status VARCHAR(30) NOT NULL DEFAULT 'draft',
      remarks VARCHAR(500) NULL,
      staff_id INT NULL,
      staff_name VARCHAR(160) NULL,
      submitted_by INT NULL,
      submitted_at DATETIME NULL,
      approved_by INT NULL,
      approved_at DATETIME NULL,
      completed_by INT NULL,
      completed_at DATETIME NULL,
      rejected_by INT NULL,
      rejected_at DATETIME NULL,
      cancelled_by INT NULL,
      cancelled_at DATETIME NULL,
      operational_application VARCHAR(40) NOT NULL DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_stock_transfer_ref (transfer_ref),
      INDEX idx_inventory_stock_transfers_status (status, transfer_date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_stock_transfer_lines (
      id INT AUTO_INCREMENT PRIMARY KEY,
      transfer_id INT NOT NULL,
      product_id INT NOT NULL,
      variant_id INT NULL,
      item_code VARCHAR(120) NOT NULL,
      quantity DECIMAL(20,6) NOT NULL,
      inventory_uom VARCHAR(40) NOT NULL,
      expected_source_qty DECIMAL(20,6) NULL,
      source_before DECIMAL(20,6) NULL,
      source_after DECIMAL(20,6) NULL,
      destination_before DECIMAL(20,6) NULL,
      destination_after DECIMAL(20,6) NULL,
      application_status VARCHAR(40) NOT NULL DEFAULT 'pending',
      INDEX idx_inventory_stock_transfer_lines_transfer (transfer_id),
      CONSTRAINT fk_inventory_stock_transfer_lines_transfer
        FOREIGN KEY (transfer_id) REFERENCES inventory_stock_transfers(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_stock_transfer_audit (
      id INT AUTO_INCREMENT PRIMARY KEY,
      transfer_id INT NOT NULL,
      action VARCHAR(40) NOT NULL,
      actor_id INT NULL,
      notes VARCHAR(500) NULL,
      evidence_json JSON NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_inventory_stock_transfer_audit (transfer_id),
      CONSTRAINT fk_inventory_stock_transfer_audit
        FOREIGN KEY (transfer_id) REFERENCES inventory_stock_transfers(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_order_movements (
      id INT AUTO_INCREMENT PRIMARY KEY,
      movement_key VARCHAR(160) NOT NULL,
      order_id INT NULL,
      order_number VARCHAR(80) NULL,
      item_code VARCHAR(120) NULL,
      product_id INT NULL,
      variant_id INT NULL,
      location VARCHAR(40) NULL,
      quantity DECIMAL(20,6) NOT NULL,
      previous_balance DECIMAL(20,6) NULL,
      new_balance DECIMAL(20,6) NULL,
      movement_kind VARCHAR(60) NOT NULL,
      application_status VARCHAR(40) NOT NULL,
      actor VARCHAR(160) NULL,
      notes VARCHAR(500) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_order_movement_key (movement_key),
      INDEX idx_inventory_order_movements_order (order_id, movement_kind)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_lifecycle_settings (
      setting_key VARCHAR(80) PRIMARY KEY,
      setting_value VARCHAR(120) NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    INSERT IGNORE INTO inventory_lifecycle_settings (setting_key, setting_value)
    VALUES ('manual_order_stock_policy', 'pending_owner_approval')
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_sheet_configs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      spreadsheet_id VARCHAR(160) NOT NULL,
      worksheet_key VARCHAR(80) NOT NULL,
      worksheet_id VARCHAR(160) NOT NULL,
      mapping_json JSON NOT NULL,
      protected_fields_json JSON NOT NULL,
      live_execution_enabled TINYINT(1) NOT NULL DEFAULT 0,
      scheduler_enabled TINYINT(1) NOT NULL DEFAULT 0,
      updated_by INT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_sheet_config (spreadsheet_id, worksheet_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_sheet_sync_history (
      id INT AUTO_INCREMENT PRIMARY KEY,
      sync_ref VARCHAR(40) NOT NULL,
      spreadsheet_id VARCHAR(160) NOT NULL,
      worksheet_key VARCHAR(80) NOT NULL,
      row_count INT NOT NULL DEFAULT 0,
      accepted_count INT NOT NULL DEFAULT 0,
      rejected_count INT NOT NULL DEFAULT 0,
      conflict_count INT NOT NULL DEFAULT 0,
      status VARCHAR(40) NOT NULL,
      preview_only TINYINT(1) NOT NULL DEFAULT 1,
      actor_id INT NULL,
      error_json JSON NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_sheet_sync_ref (sync_ref)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_sheet_row_versions (
      id INT AUTO_INCREMENT PRIMARY KEY,
      spreadsheet_id VARCHAR(160) NOT NULL,
      worksheet_key VARCHAR(80) NOT NULL,
      row_identity VARCHAR(160) NOT NULL,
      row_version INT NOT NULL DEFAULT 1,
      row_hash CHAR(64) NOT NULL,
      payload_json JSON NOT NULL,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_sheet_row (spreadsheet_id, worksheet_key, row_identity)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_sheet_count_staging (
      id INT AUTO_INCREMENT PRIMARY KEY,
      staging_ref VARCHAR(40) NOT NULL,
      bucket VARCHAR(30) NOT NULL,
      item_code VARCHAR(120) NOT NULL,
      counted_qty DECIMAL(20,6) NULL,
      inventory_uom VARCHAR(40) NULL,
      row_hash CHAR(64) NOT NULL,
      status VARCHAR(40) NOT NULL DEFAULT 'staged',
      actor_id INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_sheet_count_staging (staging_ref, item_code)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  return {
    transfers: await tableExists(connection, "inventory_stock_transfers"),
    transferLines: await tableExists(connection, "inventory_stock_transfer_lines"),
    transferAudit: await tableExists(connection, "inventory_stock_transfer_audit"),
    orderMovements: await tableExists(connection, "inventory_order_movements"),
    lifecycleSettings: await tableExists(connection, "inventory_lifecycle_settings"),
    sheetConfigs: await tableExists(connection, "inventory_sheet_configs"),
    sheetHistory: await tableExists(connection, "inventory_sheet_sync_history"),
    sheetRows: await tableExists(connection, "inventory_sheet_row_versions"),
    sheetStaging: await tableExists(connection, "inventory_sheet_count_staging"),
  };
}

export { refuseInventorySchemaTarget };

const isDirectRun = process.argv[1] && process.argv[1].endsWith("inventory-hij-schema.js");
if (isDirectRun) {
  const database = refuseInventorySchemaTarget(process.env.DB_NAME);
  const connection = await mysql.createConnection({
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
    const result = await ensureInventoryHijSchema(connection);
    const second = await ensureInventoryHijSchema(connection);
    console.log(JSON.stringify({ applied: result, idempotent: second }));
  } finally {
    await connection.end();
  }
}
