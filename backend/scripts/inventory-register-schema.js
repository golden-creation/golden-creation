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

export async function ensureRegisterStagingSchema(connection) {
  await assertStep43DdlAllowed(connection);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_register_batches (
      id INT AUTO_INCREMENT PRIMARY KEY,
      batch_ref VARCHAR(40) NOT NULL,
      import_kind VARCHAR(40) NOT NULL,
      file_name VARCHAR(255) NOT NULL,
      file_sha256 CHAR(64) NOT NULL,
      preview_token VARCHAR(80) NULL,
      date_from DATE NULL,
      date_to DATE NULL,
      bill_count INT NOT NULL DEFAULT 0,
      item_count INT NOT NULL DEFAULT 0,
      status VARCHAR(40) NOT NULL DEFAULT 'staged',
      posting_enabled TINYINT(1) NOT NULL DEFAULT 0,
      synthetic_fixture TINYINT(1) NOT NULL DEFAULT 0,
      imported_by INT NULL,
      imported_at DATETIME NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_register_batch_ref (batch_ref),
      UNIQUE KEY uq_inventory_register_batch_file (import_kind, file_sha256),
      INDEX idx_inventory_register_batches_kind (import_kind, imported_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_register_bills (
      id INT AUTO_INCREMENT PRIMARY KEY,
      batch_id INT NOT NULL,
      import_kind VARCHAR(40) NOT NULL,
      bill_no VARCHAR(80) NOT NULL,
      bill_date DATE NULL,
      particulars VARCHAR(255) NULL,
      material_centre VARCHAR(120) NULL,
      material_centre_status VARCHAR(40) NULL,
      bill_total DECIMAL(20,6) NULL,
      item_count INT NOT NULL DEFAULT 0,
      website_order_id INT NULL,
      review_status VARCHAR(40) NOT NULL DEFAULT 'staged',
      INDEX idx_inventory_register_bills_batch (batch_id),
      INDEX idx_inventory_register_bills_party (import_kind, particulars, bill_date),
      CONSTRAINT fk_inventory_register_bills_batch
        FOREIGN KEY (batch_id) REFERENCES inventory_register_batches(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_register_lines (
      id INT AUTO_INCREMENT PRIMARY KEY,
      batch_id INT NOT NULL,
      bill_id INT NOT NULL,
      import_kind VARCHAR(40) NOT NULL,
      source_row INT NOT NULL,
      bill_no VARCHAR(80) NOT NULL,
      bill_date DATE NULL,
      item_code VARCHAR(120) NOT NULL,
      item_details VARCHAR(255) NULL,
      qty DECIMAL(20,6) NULL,
      unit VARCHAR(40) NULL,
      mapped_uom VARCHAR(40) NULL,
      barcode VARCHAR(80) NULL,
      item_amount DECIMAL(20,6) NULL,
      product_id INT NULL,
      variant_id INT NULL,
      match_status VARCHAR(40) NOT NULL,
      website_already_deducted TINYINT(1) NOT NULL DEFAULT 0,
      website_order_id INT NULL,
      review_status VARCHAR(40) NOT NULL DEFAULT 'staged',
      movement_preview_qty DECIMAL(20,6) NULL,
      line_identity VARCHAR(255) NULL,
      INDEX idx_inventory_register_lines_batch (batch_id),
      INDEX idx_inventory_register_lines_identity (import_kind, bill_no, item_code),
      CONSTRAINT fk_inventory_register_lines_batch
        FOREIGN KEY (batch_id) REFERENCES inventory_register_batches(id)
        ON DELETE CASCADE,
      CONSTRAINT fk_inventory_register_lines_bill
        FOREIGN KEY (bill_id) REFERENCES inventory_register_bills(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  return {
    batches: await tableExists(connection, "inventory_register_batches"),
    bills: await tableExists(connection, "inventory_register_bills"),
    lines: await tableExists(connection, "inventory_register_lines"),
  };
}

export { refuseInventorySchemaTarget };

const isDirectRun = process.argv[1] && process.argv[1].endsWith("inventory-register-schema.js");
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
    const result = await ensureRegisterStagingSchema(connection);
    const second = await ensureRegisterStagingSchema(connection);
    console.log(JSON.stringify({ applied: result, idempotent: second }));
  } finally {
    await connection.end();
  }
}
