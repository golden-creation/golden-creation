import bcrypt from "bcrypt";
import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";
import { ensureStep49f4ProductionSchemaReplica } from "./step49f4-production-schema-fixture.js";

export const STEP49F7_SKU = "49F7-LIFE";
export const STEP49F7_ZERO_SKU = "49F7-ZERO";
export const STEP49F7_ADMIN_EMAIL = "step49f7-approver@goldencreation.test";

async function tableColumns(connection, table) {
  const [rows] = await connection.query(
    `SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table]
  );
  return rows.map((row) => row.name);
}

export async function ensureStep49f7ProductionSchemaReplica(connection, database) {
  refuseInventorySchemaTarget(database);
  await ensureStep49f4ProductionSchemaReplica(connection, database);
  const locationColumns = await tableColumns(connection, "inventory_locations");
  if (!locationColumns.includes("normalized_name")) {
    await connection.query(
      "ALTER TABLE inventory_locations ADD COLUMN normalized_name VARCHAR(120) NOT NULL AFTER name"
    );
  }
  return { replica: true, normalizedName: true };
}

async function upsertAdmin(connection) {
  const hash = await bcrypt.hash("Step49F7-isolated-pass", 10);
  const [rows] = await connection.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [STEP49F7_ADMIN_EMAIL]);
  if (rows[0]) return rows[0].id;
  const columns = await tableColumns(connection, "admins");
  if (columns.includes("permissions")) {
    const [result] = await connection.query(
      `INSERT INTO admins (name, email, password, role, status, permissions)
       VALUES ('STEP49F7 Approver', ?, ?, 'Super Admin', 'Active', ?)`,
      [STEP49F7_ADMIN_EMAIL, hash, JSON.stringify(["dashboard", "inventory", "inventory_approve"])]
    );
    return result.insertId;
  }
  const [result] = await connection.query(
    `INSERT INTO admins (name, email, password, role, status)
     VALUES ('STEP49F7 Approver', ?, ?, 'Super Admin', 'Active')`,
    [STEP49F7_ADMIN_EMAIL, hash]
  );
  return result.insertId;
}

async function upsertProduct(connection, sku, name, websiteStock) {
  const [rows] = await connection.query("SELECT id FROM products WHERE sku = ? LIMIT 1", [sku]);
  if (rows[0]) return rows[0].id;
  const [result] = await connection.query(
    `INSERT INTO products (sku, name, stock_quantity, reorder_level, deleted_at, inventory_imported)
     VALUES (?, ?, ?, 0, NULL, 1)`,
    [sku, name, websiteStock]
  );
  return result.insertId;
}

export async function seedStep49f7ProductionSchemaReplica(connection, database) {
  refuseInventorySchemaTarget(database);
  await ensureStep49f7ProductionSchemaReplica(connection, database);
  const adminId = await upsertAdmin(connection);
  const productId = await upsertProduct(connection, STEP49F7_SKU, "STEP49F7 life product", 7);
  const zeroProductId = await upsertProduct(connection, STEP49F7_ZERO_SKU, "STEP49F7 zero product", 0);

  const [existingUnits] = await connection.query("SELECT id, normalized_code FROM inventory_unit_master");
  let pcsId = existingUnits.find((row) => row.normalized_code === "pcs")?.id;
  if (!pcsId) {
    const [pcs] = await connection.query(
      `INSERT INTO inventory_unit_master (code, print_name, normalized_code, measurement_category, status, created_by)
       VALUES ('PCS', 'Pcs', 'pcs', 'count', 'Active', ?)`,
      [adminId]
    );
    pcsId = pcs.insertId;
  }
  const [aliasRows] = await connection.query(
    "SELECT id FROM inventory_unit_aliases WHERE normalized_alias IN ('pcs.', 'pcs') LIMIT 1"
  );
  if (!aliasRows[0]) {
    await connection.query(
      `INSERT INTO inventory_unit_aliases (unit_id, alias, normalized_alias, source_system, created_by)
       VALUES (?, 'Pcs.', 'pcs.', 'busy', ?), (?, 'PCS', 'pcs', 'busy', ?)`,
      [pcsId, adminId, pcsId, adminId]
    );
  }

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
       VALUES (?, 1, ?, ?, ?, 10.00, 6, 0.000001, 1, 'import', 'STEP49F7 production replica', 1, NOW(), ?)`,
      [targetProductId, pcsId, pcsId, pcsId, adminId]
    );
    await connection.query(
      `INSERT INTO product_unit_conversions (config_version_id, unit_id, factor_to_base)
       VALUES (?, ?, 1.0000000000)`,
      [config.insertId, pcsId]
    );
    await connection.query(
      "UPDATE products SET active_unit_config_id = ?, inventory_imported = 1, inventory_group = 'STEP49F7' WHERE id = ?",
      [config.insertId, targetProductId]
    );
    return config.insertId;
  }

  const configId = await ensureConfig(productId);
  const zeroConfigId = await ensureConfig(zeroProductId);

  const [locations] = await connection.query("SELECT id FROM inventory_locations WHERE code = 'MAIN_STORE' LIMIT 1");
  if (!locations[0]) {
    await connection.query(
      `INSERT INTO inventory_locations
        (id, code, name, normalized_name, stock_bucket, website_eligible, status)
       VALUES (1, 'MAIN_STORE', 'Main Store', 'mainstore', 'shop', 1, 'Active')`
    );
  } else {
    await connection.query(
      `UPDATE inventory_locations
          SET code = 'MAIN_STORE',
              name = 'Main Store',
              normalized_name = 'mainstore',
              stock_bucket = 'shop',
              website_eligible = 1,
              status = 'Active'
        WHERE id = 1`
    );
  }

  await connection.query(
    `INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level)
     VALUES (?, 'shop', 10.500000, 1.000000, 0), (?, 'warehouse', 4.000000, 0, 0),
            (?, 'shop', 0.000000, 0, 0), (?, 'warehouse', 0.000000, 0, 0)
     ON DUPLICATE KEY UPDATE stock_on_hand = VALUES(stock_on_hand), reserved_stock = VALUES(reserved_stock)`,
    [productId, productId, zeroProductId, zeroProductId]
  );

  const [historical] = await connection.query(
    "SELECT id FROM inventory_stock_movements WHERE source_reference = 'F7-HIST-1' LIMIT 1"
  );
  let historicalMovementId = historical[0]?.id;
  if (!historicalMovementId) {
    const [inserted] = await connection.query(
      `INSERT INTO inventory_stock_movements
        (product_id, location_id, signed_base_quantity, balance_after, movement_type, source_type, source_reference,
         source_line_id, effective_at, original_quantity, original_unit, factor_to_base, unit_config_version_id, actor_id, reason)
       VALUES (?, 1, 1.250000, 10.500000, 'historical_import', 'busy_voucher', 'F7-HIST-1',
               NULL, '2026-12-01 00:00:00', 1.250000, 'Pcs.', 1.0000000000, ?, ?, 'Preserved historical movement')`,
      [productId, configId, adminId]
    );
    historicalMovementId = inserted.insertId;
  }

  return {
    adminId,
    productId,
    zeroProductId,
    configId,
    zeroConfigId,
    shopLocationId: 1,
    historicalMovementId,
    pcsId,
  };
}

export async function resetStep49f7IsolatedPreMigrationState(connection, database) {
  refuseInventorySchemaTarget(database);
  const columns = await tableColumns(connection, "inventory_stock_movements");
  if (columns.includes("posting_identity")) {
    await connection.query("DELETE FROM inventory_physical_counts WHERE location_id <> 1");
    await connection.query("DELETE FROM inventory_stock_movements WHERE posting_identity IS NOT NULL");
    const [indexes] = await connection.query(
      `SELECT COUNT(*) AS n FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'inventory_stock_movements'
          AND INDEX_NAME = 'uq_inventory_stock_movement_posting_identity'`
    );
    if (Number(indexes[0].n) > 0) {
      await connection.query("ALTER TABLE inventory_stock_movements DROP INDEX uq_inventory_stock_movement_posting_identity");
    }
    await connection.query("ALTER TABLE inventory_stock_movements DROP COLUMN posting_identity");
  }
  await connection.query("DELETE FROM inventory_locations WHERE code <> 'MAIN_STORE'");
  await connection.query(
    `UPDATE inventory_locations
        SET code = 'MAIN_STORE',
            name = 'Main Store',
            normalized_name = 'mainstore',
            stock_bucket = 'shop',
            website_eligible = 1,
            status = 'Active'
      WHERE id = 1`
  );
  await connection.query(
    `UPDATE product_stock_counts s
        JOIN products p ON p.id = s.product_id
        SET s.stock_on_hand = CASE
              WHEN p.sku = ? AND s.bucket = 'shop' THEN 10.500000
              WHEN p.sku = ? AND s.bucket = 'warehouse' THEN 4.000000
              ELSE 0.000000
            END,
            s.reserved_stock = CASE
              WHEN p.sku = ? AND s.bucket = 'shop' THEN 1.000000
              ELSE 0.000000
            END
      WHERE p.sku IN (?, ?)`,
    [STEP49F7_SKU, STEP49F7_SKU, STEP49F7_SKU, STEP49F7_SKU, STEP49F7_ZERO_SKU]
  );
}

export async function snapshotStep49f7Balances(connection) {
  const [locations] = await connection.query(
    `SELECT id, code, name, normalized_name, stock_bucket, website_eligible, status
       FROM inventory_locations
      ORDER BY id`
  );
  const [stock] = await connection.query(
    `SELECT product_id, bucket, stock_on_hand, reserved_stock, reorder_level
       FROM product_stock_counts
      ORDER BY product_id, bucket`
  );
  const [website] = await connection.query(
    "SELECT id, sku, stock_quantity, active_unit_config_id FROM products WHERE sku IN (?, ?) ORDER BY sku",
    [STEP49F7_SKU, STEP49F7_ZERO_SKU]
  );
  const [uom] = await connection.query(
    `SELECT c.product_id, c.version_no, c.main_unit_id, c.base_unit_id, v.unit_id, v.factor_to_base
       FROM product_unit_config_versions c
       JOIN product_unit_conversions v ON v.config_version_id = c.id
      ORDER BY c.product_id, v.unit_id`
  );
  const [history] = await connection.query(
    `SELECT id, product_id, location_id, signed_base_quantity, balance_after, reason
       FROM inventory_stock_movements
      WHERE source_reference = 'F7-HIST-1'`
  );
  return {
    locations,
    stock: stock.map((row) => ({
      ...row,
      stock_on_hand: String(row.stock_on_hand),
      reserved_stock: String(row.reserved_stock),
      reorder_level: String(row.reorder_level),
    })),
    website: website.map((row) => ({ ...row, stock_quantity: String(row.stock_quantity) })),
    uom: uom.map((row) => ({ ...row, factor_to_base: String(row.factor_to_base) })),
    history,
  };
}
