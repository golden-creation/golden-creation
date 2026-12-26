import bcrypt from "bcrypt";
import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";
import {
  ensureHistoricalCatalogFixture,
  ensureHistoricalInventoryFixtureSchema,
} from "./inventory-historical-fixture.js";
import { ensureInventorySheetPersistenceSchema } from "./inventory-sheet-persistence-schema.js";

export const STEP49F4_SKU = "49F4-LIFE";
export const STEP49F4_BOX_SKU = "49F4-BOX";
export const STEP49F4_ADMIN_EMAIL = "step49f4-approver@goldencreation.test";

async function tableColumns(connection, table) {
  const [rows] = await connection.query(
    `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table]
  );
  return rows.map((row) => row.name);
}

async function tableExists(connection, table) {
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS n FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table]
  );
  return Number(rows[0]?.n || 0) > 0;
}

async function replaceStubTable(connection, table, createSql) {
  if (await tableExists(connection, table)) {
    const columns = await tableColumns(connection, table);
    if (columns.length <= 1) {
      await connection.query(`DROP TABLE \`${table}\``);
    } else {
      return;
    }
  }
  await connection.query(createSql);
}

export async function ensureStep49f4ProductionSchemaReplica(connection, database) {
  refuseInventorySchemaTarget(database);
  await ensureHistoricalCatalogFixture(connection, database);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS product_stock_counts (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      bucket VARCHAR(30) NOT NULL,
      stock_on_hand DECIMAL(20,6) NULL,
      reserved_stock DECIMAL(20,6) NOT NULL DEFAULT 0,
      reorder_level DECIMAL(20,6) NOT NULL DEFAULT 0,
      UNIQUE KEY uq_product_stock_bucket (product_id, bucket)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await connection.query("ALTER TABLE product_stock_counts MODIFY stock_on_hand DECIMAL(20,6) NULL");
  await connection.query("ALTER TABLE product_stock_counts MODIFY reserved_stock DECIMAL(20,6) NOT NULL DEFAULT 0");
  await connection.query("ALTER TABLE product_stock_counts MODIFY reorder_level DECIMAL(20,6) NOT NULL DEFAULT 0");
  await connection.query(`
    CREATE TABLE IF NOT EXISTS product_stock_audit_logs (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      bucket VARCHAR(30) NOT NULL,
      previous_stock DECIMAL(20,6) NOT NULL DEFAULT 0,
      new_stock DECIMAL(20,6) NOT NULL DEFAULT 0,
      previous_reorder_level DECIMAL(20,6) NULL,
      new_reorder_level DECIMAL(20,6) NULL,
      adjustment_type VARCHAR(30) NOT NULL DEFAULT 'set',
      quantity_delta DECIMAL(20,6) NOT NULL DEFAULT 0,
      reason VARCHAR(255) NULL,
      changed_by INT NULL,
      actor VARCHAR(190) NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await connection.query("ALTER TABLE product_stock_audit_logs MODIFY previous_stock DECIMAL(20,6) NOT NULL DEFAULT 0");
  await connection.query("ALTER TABLE product_stock_audit_logs MODIFY new_stock DECIMAL(20,6) NOT NULL DEFAULT 0");
  await connection.query("ALTER TABLE product_stock_audit_logs MODIFY quantity_delta DECIMAL(20,6) NOT NULL DEFAULT 0");
  await connection.query("ALTER TABLE product_stock_audit_logs MODIFY previous_reorder_level DECIMAL(20,6) NULL");
  await connection.query("ALTER TABLE product_stock_audit_logs MODIFY new_reorder_level DECIMAL(20,6) NULL");
  await ensureHistoricalInventoryFixtureSchema(connection, database);
  await replaceStubTable(connection, "inventory_stock_movements", `
    CREATE TABLE inventory_stock_movements (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      location_id BIGINT NOT NULL,
      signed_base_quantity DECIMAL(20,6) NOT NULL,
      balance_after DECIMAL(20,6) NOT NULL,
      movement_type VARCHAR(40) NOT NULL,
      source_type VARCHAR(40) NOT NULL,
      source_reference VARCHAR(190) NOT NULL,
      source_line_id BIGINT NULL,
      effective_at DATETIME NOT NULL,
      original_quantity DECIMAL(20,6) NOT NULL,
      original_unit VARCHAR(80) NOT NULL,
      factor_to_base DECIMAL(28,10) NOT NULL,
      unit_config_version_id BIGINT NOT NULL,
      reversal_of_id BIGINT NULL,
      actor_id INT NULL,
      reason VARCHAR(500) NULL,
      UNIQUE KEY uq_inventory_stock_movement_source (source_type, source_reference, product_id, location_id, source_line_id),
      CONSTRAINT fk_f4_movement_product FOREIGN KEY (product_id) REFERENCES products(id),
      CONSTRAINT fk_f4_movement_location FOREIGN KEY (location_id) REFERENCES inventory_locations(id),
      CONSTRAINT fk_f4_movement_line FOREIGN KEY (source_line_id) REFERENCES accounting_voucher_lines(id),
      CONSTRAINT fk_f4_movement_config FOREIGN KEY (unit_config_version_id) REFERENCES product_unit_config_versions(id),
      CONSTRAINT fk_f4_movement_reversal FOREIGN KEY (reversal_of_id) REFERENCES inventory_stock_movements(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await replaceStubTable(connection, "inventory_physical_counts", `
    CREATE TABLE inventory_physical_counts (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      location_id BIGINT NOT NULL,
      counted_quantity DECIMAL(20,6) NOT NULL,
      movement_id BIGINT NULL,
      counted_at DATETIME NOT NULL,
      CONSTRAINT fk_f4_count_product FOREIGN KEY (product_id) REFERENCES products(id),
      CONSTRAINT fk_f4_count_location FOREIGN KEY (location_id) REFERENCES inventory_locations(id),
      CONSTRAINT fk_f4_count_movement FOREIGN KEY (movement_id) REFERENCES inventory_stock_movements(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await ensureInventorySheetPersistenceSchema(connection);
  if (await tableExists(connection, "inventory_order_movements")) {
    throw new Error("STOP: production replica must not contain inventory_order_movements");
  }
  if (await tableExists(connection, "inventory_verified_uom_conversions")) {
    throw new Error("STOP: production replica must not contain inventory_verified_uom_conversions");
  }
  return { replica: true };
}

async function upsertAdmin(connection) {
  const hash = await bcrypt.hash("Step49F4-isolated-pass", 10);
  const [rows] = await connection.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [STEP49F4_ADMIN_EMAIL]);
  if (rows[0]) return rows[0].id;
  const columns = await tableColumns(connection, "admins");
  if (columns.includes("permissions")) {
    const [result] = await connection.query(
      `INSERT INTO admins (name, email, password, role, status, permissions)
       VALUES ('STEP49F4 Approver', ?, ?, 'Super Admin', 'Active', ?)`,
      [STEP49F4_ADMIN_EMAIL, hash, JSON.stringify(["dashboard", "inventory", "inventory_approve"])]
    );
    return result.insertId;
  }
  const [result] = await connection.query(
    `INSERT INTO admins (name, email, password, role, status)
     VALUES ('STEP49F4 Approver', ?, ?, 'Super Admin', 'Active')`,
    [STEP49F4_ADMIN_EMAIL, hash]
  );
  return result.insertId;
}

async function upsertProduct(connection, sku, name) {
  const [rows] = await connection.query("SELECT id FROM products WHERE sku = ? LIMIT 1", [sku]);
  if (rows[0]) return rows[0].id;
  const [result] = await connection.query(
    `INSERT INTO products (sku, name, stock_quantity, reorder_level, deleted_at, inventory_imported)
     VALUES (?, ?, 7.000000, 0, NULL, 1)`,
    [sku, name]
  );
  return result.insertId;
}

export async function seedStep49f4ProductionSchemaReplica(connection, database) {
  refuseInventorySchemaTarget(database);
  await ensureStep49f4ProductionSchemaReplica(connection, database);
  const adminId = await upsertAdmin(connection);
  const productId = await upsertProduct(connection, STEP49F4_SKU, "STEP49F4 life product");
  const boxProductId = await upsertProduct(connection, STEP49F4_BOX_SKU, "STEP49F4 box product");

  const [existingUnits] = await connection.query("SELECT id, normalized_code FROM inventory_unit_master");
  let pcsId = existingUnits.find((row) => row.normalized_code === "pcs")?.id;
  let boxId = existingUnits.find((row) => row.normalized_code === "box")?.id;
  if (!pcsId) {
    const [pcs] = await connection.query(
      `INSERT INTO inventory_unit_master (code, print_name, normalized_code, measurement_category, status, created_by)
       VALUES ('PCS', 'Pcs', 'pcs', 'count', 'Active', ?)`,
      [adminId]
    );
    pcsId = pcs.insertId;
  }
  if (!boxId) {
    const [box] = await connection.query(
      `INSERT INTO inventory_unit_master (code, print_name, normalized_code, measurement_category, status, created_by)
       VALUES ('BOX', 'Box', 'box', 'count', 'Active', ?)`,
      [adminId]
    );
    boxId = box.insertId;
  }
  await connection.query(
    `INSERT IGNORE INTO inventory_unit_aliases (unit_id, alias, normalized_alias, source_system, created_by)
     VALUES (?, 'Pcs.', 'pcs.', 'busy', ?), (?, 'PCS', 'pcs', 'busy', ?), (?, 'BOX', 'box', 'busy', ?)`,
    [pcsId, adminId, pcsId, adminId, boxId, adminId]
  );

  async function ensureConfig(targetProductId) {
    const [rows] = await connection.query(
      "SELECT id FROM product_unit_config_versions WHERE product_id = ? AND version_no = 1 LIMIT 1",
      [targetProductId]
    );
    if (rows[0]) return rows[0].id;
    const [config] = await connection.query(
      `INSERT INTO product_unit_config_versions
        (product_id, version_no, main_unit_id, base_unit_id, website_unit_id, website_price,
         quantity_precision, quantity_increment, allow_fractional, change_type, reason, is_active, effective_from, created_by)
       VALUES (?, 1, ?, ?, ?, 10.00, 6, 0.000001, 1, 'import', 'STEP49F4 production replica', 1, NOW(), ?)`,
      [targetProductId, pcsId, pcsId, pcsId, adminId]
    );
    await connection.query(
      `INSERT INTO product_unit_conversions (config_version_id, unit_id, factor_to_base)
       VALUES (?, ?, 1.0000000000), (?, ?, 12.0000000000)`,
      [config.insertId, pcsId, config.insertId, boxId]
    );
    await connection.query(
      "UPDATE products SET active_unit_config_id = ?, inventory_imported = 1, inventory_group = 'STEP49F4' WHERE id = ?",
      [config.insertId, targetProductId]
    );
    return config.insertId;
  }

  const configId = await ensureConfig(productId);
  const boxConfigId = await ensureConfig(boxProductId);

  const [locations] = await connection.query("SELECT id, code FROM inventory_locations");
  if (!locations.some((row) => row.code === "SHOP")) {
    await connection.query(
      `INSERT INTO inventory_locations (code, name, stock_bucket, website_eligible, status)
       VALUES ('SHOP', 'Shop', 'shop', 1, 'Active'), ('WAREHOUSE', 'Warehouse', 'warehouse', 0, 'Active')`
    );
  }
  const [shopLoc] = await connection.query("SELECT id FROM inventory_locations WHERE code = 'SHOP' LIMIT 1");
  const [warehouseLoc] = await connection.query("SELECT id FROM inventory_locations WHERE code = 'WAREHOUSE' LIMIT 1");

  await connection.query(
    `INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level)
     VALUES (?, 'shop', 10.500000, 0, 0), (?, 'warehouse', 20.250000, 0, 0),
            (?, 'shop', 4.000000, 0, 0), (?, 'warehouse', 8.000000, 0, 0)
     ON DUPLICATE KEY UPDATE stock_on_hand = VALUES(stock_on_hand)`,
    [productId, productId, boxProductId, boxProductId]
  );

  const [historical] = await connection.query(
    "SELECT id FROM inventory_stock_movements WHERE source_reference = 'F4-HIST-1' LIMIT 1"
  );
  let historicalMovementId = historical[0]?.id;
  if (!historicalMovementId) {
    const [inserted] = await connection.query(
      `INSERT INTO inventory_stock_movements
        (product_id, location_id, signed_base_quantity, balance_after, movement_type, source_type, source_reference,
         source_line_id, effective_at, original_quantity, original_unit, factor_to_base, unit_config_version_id, actor_id, reason)
       VALUES (?, ?, 1.250000, 10.500000, 'historical_import', 'busy_voucher', 'F4-HIST-1',
               NULL, '2026-12-01 00:00:00', 1.250000, 'Pcs.', 1.0000000000, ?, ?, 'Preserved historical movement')`,
      [productId, shopLoc[0].id, configId, adminId]
    );
    historicalMovementId = inserted.insertId;
  }
  const [countRows] = await connection.query("SELECT id FROM inventory_physical_counts WHERE movement_id = ? LIMIT 1", [historicalMovementId]);
  if (!countRows[0]) {
    await connection.query(
      `INSERT INTO inventory_physical_counts (product_id, location_id, counted_quantity, movement_id, counted_at)
       VALUES (?, ?, 10.500000, ?, '2026-12-01 00:00:00')`,
      [productId, shopLoc[0].id, historicalMovementId]
    );
  }
  const [transferRows] = await connection.query("SELECT id FROM inventory_transfers LIMIT 1");
  let transferId = transferRows[0]?.id;
  if (!transferId) {
    const [transfer] = await connection.query("INSERT INTO inventory_transfers () VALUES ()");
    transferId = transfer.insertId;
    await connection.query(
      `INSERT INTO inventory_transfer_lines
        (transfer_id, product_id, entered_quantity, entered_unit_code, actual_unit_code, factor_to_base, base_quantity)
       VALUES (?, ?, 2.000000, 'BOX', 'BOX', 12.000000, 24.000000)`,
      [transferId, productId]
    );
  }

  return {
    adminId,
    productId,
    boxProductId,
    configId,
    boxConfigId,
    shopLocationId: shopLoc[0].id,
    warehouseLocationId: warehouseLoc[0].id,
    historicalMovementId,
    transferId,
    pcsId,
    boxId,
  };
}
