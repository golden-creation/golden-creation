import mysql from "mysql2/promise";
import { assertStep43DdlAllowed } from "../services/inventory-schema-compat.js";

export function refuseInventorySchemaTarget(database) {
  const name = String(database || "").trim();
  if (!name || name === "goldencreation_db" || name === "goldencreation_local") {
    throw new Error(`Refusing inventory schema target ${name || "(missing)"}`);
  }
  if (name === "gc_ci" || name.endsWith("_itest")) return name;
  throw new Error(`Refusing inventory schema target ${name}`);
}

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

export async function ensureBusyInventorySchema(connection) {
  await assertStep43DdlAllowed(connection);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_mapping_profiles (
      id INT AUTO_INCREMENT PRIMARY KEY,
      profile_name VARCHAR(120) NOT NULL,
      import_kind VARCHAR(40) NOT NULL,
      worksheet_name VARCHAR(120) NULL,
      header_row INT NOT NULL DEFAULT 1,
      mapping_json JSON NOT NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_mapping_profile (profile_name, import_kind)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_item_map (
      id INT AUTO_INCREMENT PRIMARY KEY,
      item_code VARCHAR(120) NOT NULL,
      product_id INT NOT NULL,
      variant_id INT NULL,
      inventory_uom VARCHAR(40) NOT NULL,
      mapping_status VARCHAR(40) NOT NULL DEFAULT 'mapped',
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_item_map_code (item_code),
      INDEX idx_inventory_item_map_product (product_id, variant_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS busy_stock_snapshots (
      id INT AUTO_INCREMENT PRIMARY KEY,
      file_name VARCHAR(255) NOT NULL,
      file_sha256 CHAR(64) NOT NULL,
      semantic_sha256 CHAR(64) NOT NULL,
      snapshot_kind VARCHAR(40) NOT NULL DEFAULT 'busy_stock_status',
      snapshot_date DATE NOT NULL,
      mapping_json JSON NOT NULL,
      imported_by INT NULL,
      imported_at DATETIME NOT NULL,
      row_count INT NOT NULL DEFAULT 0,
      accepted_count INT NOT NULL DEFAULT 0,
      rejected_count INT NOT NULL DEFAULT 0,
      status VARCHAR(40) NOT NULL DEFAULT 'confirmed',
      synthetic_fixture TINYINT(1) NOT NULL DEFAULT 0,
      UNIQUE KEY uq_busy_stock_snapshots_file (file_sha256),
      UNIQUE KEY uq_busy_stock_snapshots_semantic (semantic_sha256),
      INDEX idx_busy_stock_snapshots_date (snapshot_date, imported_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS busy_stock_snapshot_lines (
      id INT AUTO_INCREMENT PRIMARY KEY,
      snapshot_id INT NOT NULL,
      item_code VARCHAR(120) NOT NULL,
      item_name VARCHAR(255) NULL,
      uom VARCHAR(40) NULL,
      opening_qty DECIMAL(20,6) NULL,
      closing_qty DECIMAL(20,6) NULL,
      source_row INT NOT NULL,
      match_status VARCHAR(40) NOT NULL,
      product_id INT NULL,
      variant_id INT NULL,
      INDEX idx_busy_snapshot_lines_code (item_code),
      INDEX idx_busy_snapshot_lines_snapshot (snapshot_id),
      CONSTRAINT fk_busy_snapshot_lines_snapshot
        FOREIGN KEY (snapshot_id) REFERENCES busy_stock_snapshots(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_import_errors (
      id INT AUTO_INCREMENT PRIMARY KEY,
      import_kind VARCHAR(40) NOT NULL,
      preview_token VARCHAR(80) NULL,
      snapshot_id INT NULL,
      source_row INT NULL,
      item_code VARCHAR(120) NULL,
      error_code VARCHAR(60) NOT NULL,
      error_message VARCHAR(500) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_inventory_import_errors_preview (preview_token),
      INDEX idx_inventory_import_errors_snapshot (snapshot_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_import_previews (
      id INT AUTO_INCREMENT PRIMARY KEY,
      preview_token VARCHAR(80) NOT NULL,
      import_kind VARCHAR(40) NOT NULL,
      file_name VARCHAR(255) NOT NULL,
      file_sha256 CHAR(64) NOT NULL,
      semantic_sha256 CHAR(64) NOT NULL,
      snapshot_date DATE NOT NULL,
      mapping_json JSON NOT NULL,
      preview_json JSON NOT NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      expires_at DATETIME NOT NULL,
      UNIQUE KEY uq_inventory_import_preview_token (preview_token)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  return {
    mappingProfiles: await tableExists(connection, "inventory_mapping_profiles"),
    itemMap: await tableExists(connection, "inventory_item_map"),
    snapshots: await tableExists(connection, "busy_stock_snapshots"),
    snapshotLines: await tableExists(connection, "busy_stock_snapshot_lines"),
    importErrors: await tableExists(connection, "inventory_import_errors"),
    previews: await tableExists(connection, "inventory_import_previews"),
  };
}

const isDirectRun = process.argv[1] && process.argv[1].endsWith("inventory-busy-schema.js");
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
    console.log(JSON.stringify({ applying: true, identity: identity[0] }));
    const result = await ensureBusyInventorySchema(connection);
    const second = await ensureBusyInventorySchema(connection);
    console.log(JSON.stringify({ applied: result, idempotent: second }));
  } finally {
    await connection.end();
  }
}
