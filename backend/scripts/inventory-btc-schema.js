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

export async function ensureBtcReconciliationSchema(connection) {
  await assertStep43DdlAllowed(connection);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_reconciliation_cases (
      id INT AUTO_INCREMENT PRIMARY KEY,
      case_ref VARCHAR(40) NOT NULL,
      product_id INT NOT NULL,
      variant_id INT NULL,
      item_code VARCHAR(120) NOT NULL,
      busy_qty DECIMAL(20,6) NULL,
      shop_qty DECIMAL(20,6) NULL,
      warehouse_qty DECIMAL(20,6) NULL,
      physical_total DECIMAL(20,6) NULL,
      btc_difference DECIMAL(20,6) NULL,
      difference_sign VARCHAR(20) NOT NULL,
      busy_snapshot_id INT NULL,
      shop_session_id INT NULL,
      warehouse_session_id INT NULL,
      status VARCHAR(20) NOT NULL DEFAULT 'pending',
      remarks VARCHAR(500) NULL,
      evidence_json JSON NULL,
      posting_required TINYINT(1) NOT NULL DEFAULT 0,
      posting_confirmed TINYINT(1) NOT NULL DEFAULT 0,
      posting_confirmed_by INT NULL,
      posting_confirmed_at DATETIME NULL,
      opened_by INT NULL,
      opened_at DATETIME NOT NULL,
      approved_by INT NULL,
      approved_at DATETIME NULL,
      rejected_by INT NULL,
      rejected_at DATETIME NULL,
      rejection_reason VARCHAR(500) NULL,
      resolved_by INT NULL,
      resolved_at DATETIME NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_reconciliation_case_ref (case_ref),
      INDEX idx_inventory_reconciliation_cases_item (item_code, status),
      INDEX idx_inventory_reconciliation_cases_refs (busy_snapshot_id, shop_session_id, warehouse_session_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_btc_allocations (
      id INT AUTO_INCREMENT PRIMARY KEY,
      case_id INT NOT NULL,
      reason_category VARCHAR(40) NOT NULL,
      quantity DECIMAL(20,6) NOT NULL,
      remarks VARCHAR(500) NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_inventory_btc_allocations_case (case_id),
      CONSTRAINT fk_inventory_btc_allocations_case
        FOREIGN KEY (case_id) REFERENCES inventory_reconciliation_cases(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_btc_audit_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      case_id INT NOT NULL,
      action VARCHAR(40) NOT NULL,
      actor_id INT NULL,
      notes VARCHAR(500) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      INDEX idx_inventory_btc_audit_case (case_id),
      CONSTRAINT fk_inventory_btc_audit_case
        FOREIGN KEY (case_id) REFERENCES inventory_reconciliation_cases(id)
        ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  return {
    cases: await tableExists(connection, "inventory_reconciliation_cases"),
    allocations: await tableExists(connection, "inventory_btc_allocations"),
    audit: await tableExists(connection, "inventory_btc_audit_logs"),
  };
}

export { refuseInventorySchemaTarget };

const isDirectRun = process.argv[1] && process.argv[1].endsWith("inventory-btc-schema.js");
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
    const result = await ensureBtcReconciliationSchema(connection);
    const second = await ensureBtcReconciliationSchema(connection);
    console.log(JSON.stringify({ applied: result, idempotent: second }));
  } finally {
    await connection.end();
  }
}
