import { refuseInventorySchemaTarget } from "./inventory-busy-schema.js";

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

export async function ensureHistoricalCatalogFixture(connection, database) {
  refuseInventorySchemaTarget(database);
  if (!(await tableExists(connection, "admins"))) {
    await connection.query(`
      CREATE TABLE admins (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(120) NOT NULL,
        email VARCHAR(190) NOT NULL,
        password VARCHAR(255) NOT NULL,
        role VARCHAR(40) NOT NULL DEFAULT 'Staff',
        status VARCHAR(40) NOT NULL DEFAULT 'Active'
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }
  if (!(await tableExists(connection, "products"))) {
    await connection.query(`
      CREATE TABLE products (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        sku VARCHAR(120) NULL,
        name VARCHAR(255) NOT NULL,
        image VARCHAR(255) NULL,
        category_id INT NULL,
        brand_id INT NULL,
        stock_quantity DECIMAL(20,6) NOT NULL DEFAULT 0,
        reorder_level INT NOT NULL DEFAULT 0,
        deleted_at DATETIME NULL,
        active_unit_config_id BIGINT NULL,
        busy_snapshot_at DATETIME NULL,
        inventory_group VARCHAR(255) NULL,
        inventory_imported TINYINT NOT NULL DEFAULT 0
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }
  if (!(await tableExists(connection, "product_variants"))) {
    await connection.query(`
      CREATE TABLE product_variants (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        sku VARCHAR(120) NULL,
        stock DECIMAL(20,6) NOT NULL DEFAULT 0,
        image VARCHAR(255) NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }
  if (!(await tableExists(connection, "product_stock_counts"))) {
    await connection.query(`
      CREATE TABLE product_stock_counts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        bucket VARCHAR(30) NOT NULL,
        stock_on_hand DECIMAL(20,6) NULL,
        reserved_stock INT NOT NULL DEFAULT 0,
        reorder_level INT NOT NULL DEFAULT 0,
        UNIQUE KEY uq_product_stock_bucket (product_id, bucket)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }
  if (!(await tableExists(connection, "categories"))) {
    await connection.query(`
      CREATE TABLE categories (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(120) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }
  if (!(await tableExists(connection, "brands"))) {
    await connection.query(`
      CREATE TABLE brands (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(120) NOT NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }
  if (!(await tableExists(connection, "orders"))) {
    await connection.query(`
      CREATE TABLE orders (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        order_number VARCHAR(80) NULL,
        sequential_order_no VARCHAR(40) NULL,
        order_status VARCHAR(40) NULL,
        payment_status VARCHAR(40) NULL,
        physical_stock_deducted_at DATETIME NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }
}

async function addColumnIfMissing(connection, table, column, definition) {
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS n
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
        AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (Number(rows[0]?.n || 0) > 0) return;
  await connection.query(`ALTER TABLE \`${table}\` ADD COLUMN ${definition}`);
}

export async function ensureHistoricalInventoryFixtureSchema(connection, database) {
  refuseInventorySchemaTarget(database);
  await addColumnIfMissing(connection, "products", "active_unit_config_id", "active_unit_config_id BIGINT NULL");
  await addColumnIfMissing(connection, "products", "busy_snapshot_at", "busy_snapshot_at DATETIME NULL");
  await addColumnIfMissing(connection, "products", "inventory_group", "inventory_group VARCHAR(255) NULL");
  await addColumnIfMissing(connection, "products", "inventory_imported", "inventory_imported TINYINT NOT NULL DEFAULT 0");

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_unit_master (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      code VARCHAR(40) NOT NULL,
      print_name VARCHAR(80) NOT NULL,
      normalized_code VARCHAR(80) NOT NULL,
      measurement_category VARCHAR(30) NOT NULL,
      status VARCHAR(20) NOT NULL,
      created_by INT NULL,
      created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_unit_master_normalized (normalized_code),
      CONSTRAINT fk_inventory_unit_master_admin FOREIGN KEY (created_by) REFERENCES admins(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_unit_aliases (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      unit_id BIGINT NOT NULL,
      alias VARCHAR(80) NOT NULL,
      normalized_alias VARCHAR(80) NOT NULL,
      source_system VARCHAR(40) NOT NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_inventory_unit_alias_normalized (normalized_alias),
      CONSTRAINT fk_inventory_unit_alias_unit FOREIGN KEY (unit_id) REFERENCES inventory_unit_master(id),
      CONSTRAINT fk_inventory_unit_alias_admin FOREIGN KEY (created_by) REFERENCES admins(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS product_unit_config_versions (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      version_no INT NOT NULL,
      main_unit_id BIGINT NOT NULL,
      base_unit_id BIGINT NOT NULL,
      website_unit_id BIGINT NOT NULL,
      website_price DECIMAL(18,2) NULL,
      quantity_precision TINYINT UNSIGNED NOT NULL,
      quantity_increment DECIMAL(20,6) NOT NULL,
      allow_fractional TINYINT NOT NULL,
      change_type VARCHAR(40) NOT NULL,
      reason VARCHAR(500) NULL,
      is_active TINYINT NOT NULL,
      effective_from DATETIME NOT NULL,
      created_by INT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_product_unit_config_version (product_id, version_no),
      CONSTRAINT fk_product_unit_config_product FOREIGN KEY (product_id) REFERENCES products(id),
      CONSTRAINT fk_product_unit_config_main FOREIGN KEY (main_unit_id) REFERENCES inventory_unit_master(id),
      CONSTRAINT fk_product_unit_config_base FOREIGN KEY (base_unit_id) REFERENCES inventory_unit_master(id),
      CONSTRAINT fk_product_unit_config_website FOREIGN KEY (website_unit_id) REFERENCES inventory_unit_master(id),
      CONSTRAINT fk_product_unit_config_admin FOREIGN KEY (created_by) REFERENCES admins(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS product_unit_conversions (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      config_version_id BIGINT NOT NULL,
      unit_id BIGINT NOT NULL,
      factor_to_base DECIMAL(28,10) NOT NULL,
      created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_product_unit_conversion (config_version_id, unit_id),
      CONSTRAINT fk_product_unit_conversion_config
        FOREIGN KEY (config_version_id) REFERENCES product_unit_config_versions(id) ON DELETE CASCADE,
      CONSTRAINT fk_product_unit_conversion_unit
        FOREIGN KEY (unit_id) REFERENCES inventory_unit_master(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_import_batches (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      status VARCHAR(40) NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS busy_stock_snapshots (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      batch_id BIGINT NULL,
      effective_cutoff DATETIME NULL,
      source_name VARCHAR(190) NULL,
      status VARCHAR(40) NULL,
      actor_id INT NULL,
      created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS busy_stock_snapshot_lines (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      snapshot_id BIGINT NOT NULL,
      product_id INT NOT NULL,
      external_item_code VARCHAR(120) NOT NULL,
      original_quantity DECIMAL(20,6) NOT NULL,
      original_unit VARCHAR(80) NOT NULL,
      factor_to_base DECIMAL(28,10) NOT NULL,
      base_quantity DECIMAL(20,6) NOT NULL,
      previous_base_quantity DECIMAL(20,6) NOT NULL,
      unit_config_version_id BIGINT NOT NULL,
      source_sheet VARCHAR(190) NOT NULL,
      source_row INT NOT NULL,
      UNIQUE KEY uq_busy_stock_snapshot_product (snapshot_id, product_id),
      CONSTRAINT fk_busy_hist_line_snapshot FOREIGN KEY (snapshot_id) REFERENCES busy_stock_snapshots(id) ON DELETE CASCADE,
      CONSTRAINT fk_busy_hist_line_product FOREIGN KEY (product_id) REFERENCES products(id),
      CONSTRAINT fk_busy_hist_line_config FOREIGN KEY (unit_config_version_id) REFERENCES product_unit_config_versions(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_locations (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      code VARCHAR(40) NOT NULL,
      name VARCHAR(120) NOT NULL,
      stock_bucket VARCHAR(40) NOT NULL,
      website_eligible TINYINT NOT NULL,
      status VARCHAR(40) NOT NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS bill_to_cut_records (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      original_quantity DECIMAL(14,3) NOT NULL,
      remaining_quantity DECIMAL(14,3) NOT NULL,
      awaiting_sync_quantity DECIMAL(14,3) NOT NULL,
      quarantined_quantity DECIMAL(14,3) NOT NULL,
      quarantine_initialized_at DATETIME NULL,
      suspected_location VARCHAR(80) NULL,
      reason VARCHAR(80) NULL,
      status VARCHAR(40) NULL,
      created_by INT NULL,
      created_by_name VARCHAR(160) NULL,
      resolved_at DATETIME NULL,
      created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS bill_to_cut_history (
      id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      record_id INT NOT NULL,
      action VARCHAR(80) NOT NULL,
      quantity DECIMAL(14,3) NOT NULL,
      suspected_location VARCHAR(30) NULL,
      add_to_physical_count TINYINT NULL,
      busy_reference VARCHAR(190) NULL,
      notes TEXT NULL,
      previous_remaining_quantity DECIMAL(14,3) NULL,
      new_remaining_quantity DECIMAL(14,3) NULL,
      previous_awaiting_quantity DECIMAL(14,3) NULL,
      new_awaiting_quantity DECIMAL(14,3) NULL,
      performed_by INT NULL,
      actor VARCHAR(190) NULL,
      external_event_key VARCHAR(255) NULL,
      created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_bill_to_cut_history_event (external_event_key),
      CONSTRAINT fk_bill_to_cut_history_record FOREIGN KEY (record_id) REFERENCES bill_to_cut_records(id),
      CONSTRAINT fk_bill_to_cut_history_admin FOREIGN KEY (performed_by) REFERENCES admins(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS accounting_vouchers (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      company_scope VARCHAR(120) NOT NULL,
      financial_year VARCHAR(20) NOT NULL,
      transaction_type VARCHAR(30) NOT NULL,
      series VARCHAR(80) NOT NULL,
      voucher_number VARCHAR(120) NOT NULL,
      source_id VARCHAR(190) NOT NULL,
      voucher_date DATE NOT NULL,
      party VARCHAR(255) NULL,
      location_id BIGINT NULL,
      amount_total DECIMAL(18,2) NULL,
      line_total DECIMAL(18,2) NULL,
      bill_total DECIMAL(18,2) NULL,
      content_hash CHAR(64) NULL,
      batch_id BIGINT NULL,
      status VARCHAR(30) NULL,
      stock_effect_status VARCHAR(30) NULL,
      original_voucher_id BIGINT NULL,
      correction_reason VARCHAR(500) NULL,
      posted_by INT NULL,
      posted_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      reversed_at DATETIME NULL,
      UNIQUE KEY uq_accounting_voucher_identity (company_scope, financial_year, transaction_type, series, voucher_number, source_id),
      CONSTRAINT fk_accounting_voucher_batch FOREIGN KEY (batch_id) REFERENCES inventory_import_batches(id),
      CONSTRAINT fk_accounting_voucher_location FOREIGN KEY (location_id) REFERENCES inventory_locations(id),
      CONSTRAINT fk_accounting_voucher_admin FOREIGN KEY (posted_by) REFERENCES admins(id),
      CONSTRAINT fk_accounting_voucher_original FOREIGN KEY (original_voucher_id) REFERENCES accounting_vouchers(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS accounting_voucher_lines (
      id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
      voucher_id BIGINT NOT NULL,
      line_no INT NOT NULL,
      product_id INT NULL,
      external_item_code VARCHAR(120) NULL,
      item_description VARCHAR(500) NULL,
      location_id BIGINT NULL,
      original_quantity DECIMAL(20,6) NULL,
      original_unit VARCHAR(80) NULL,
      factor_to_base DECIMAL(28,10) NULL,
      base_quantity DECIMAL(20,6) NULL,
      unit_config_version_id BIGINT NULL,
      item_amount DECIMAL(18,2) NULL,
      amount DECIMAL(18,2) NULL,
      total DECIMAL(18,2) NULL,
      bill_total DECIMAL(18,2) NULL,
      stock_effect_status VARCHAR(30) NULL,
      source_sheet VARCHAR(190) NULL,
      source_row INT NULL,
      raw_json JSON NULL,
      created_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uq_accounting_voucher_line (voucher_id, line_no),
      CONSTRAINT fk_accounting_voucher_line_voucher FOREIGN KEY (voucher_id) REFERENCES accounting_vouchers(id),
      CONSTRAINT fk_accounting_voucher_line_product FOREIGN KEY (product_id) REFERENCES products(id),
      CONSTRAINT fk_accounting_voucher_line_location FOREIGN KEY (location_id) REFERENCES inventory_locations(id),
      CONSTRAINT fk_accounting_voucher_line_config FOREIGN KEY (unit_config_version_id) REFERENCES product_unit_config_versions(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  for (const table of [
    "inventory_import_profiles",
    "inventory_matching_queue",
    "inventory_physical_counts",
    "inventory_staged_rows",
    "inventory_stock_movements",
  ]) {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS \`${table}\` (
        id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
  }
  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_transfers (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS inventory_transfer_lines (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      transfer_id BIGINT UNSIGNED NOT NULL,
      product_id INT NOT NULL,
      entered_quantity DECIMAL(18,6) NOT NULL,
      entered_unit_code VARCHAR(40) NOT NULL,
      actual_unit_code VARCHAR(40) NOT NULL,
      factor_to_base DECIMAL(18,6) NOT NULL DEFAULT 1,
      base_quantity DECIMAL(18,6) NOT NULL,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT fk_inventory_transfer_line_transfer
        FOREIGN KEY (transfer_id) REFERENCES inventory_transfers(id),
      CONSTRAINT fk_inventory_transfer_line_product
        FOREIGN KEY (product_id) REFERENCES products(id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
}

export async function seedHistoricalInventoryFixture(connection, { productId, unconfiguredProductId = null, adminId, sku }) {
  const [pcs] = await connection.query(
    `INSERT INTO inventory_unit_master (code, print_name, normalized_code, measurement_category, status, created_by)
     VALUES ('PCS', 'Pcs', 'pcs', 'count', 'Active', ?)`,
    [adminId]
  );
  const [box] = await connection.query(
    `INSERT INTO inventory_unit_master (code, print_name, normalized_code, measurement_category, status, created_by)
     VALUES ('BOX', 'Box', 'box', 'count', 'Active', ?)`,
    [adminId]
  );
  const pcsId = pcs.insertId;
  const boxId = box.insertId;
  await connection.query(
    `INSERT INTO inventory_unit_aliases (unit_id, alias, normalized_alias, source_system, created_by)
     VALUES (?, 'Pcs.', 'pcs.', 'busy', ?), (?, 'PCS', 'pcs', 'busy', ?), (?, 'BOX', 'box', 'busy', ?)`,
    [pcsId, adminId, pcsId, adminId, boxId, adminId]
  );
  const [config] = await connection.query(
    `INSERT INTO product_unit_config_versions
      (product_id, version_no, main_unit_id, base_unit_id, website_unit_id, website_price,
       quantity_precision, quantity_increment, allow_fractional, change_type, reason, is_active, effective_from, created_by)
     VALUES (?, 1, ?, ?, ?, 10.00, 6, 0.200000, 1, 'import', 'SYNTHETIC Q4 historical fixture', 1, NOW(), ?)`,
    [productId, pcsId, pcsId, boxId, adminId]
  );
  await connection.query(
    `INSERT INTO product_unit_conversions (config_version_id, unit_id, factor_to_base)
     VALUES (?, ?, 0.2000000000), (?, ?, 10.0000000000)`,
    [config.insertId, pcsId, config.insertId, boxId]
  );
  await connection.query(
    `UPDATE products
        SET active_unit_config_id = ?, busy_snapshot_at = NOW(), inventory_group = 'SYNTHETIC', inventory_imported = 1
      WHERE id = ?`,
    [config.insertId, productId]
  );
  const [postedBatch] = await connection.query("INSERT INTO inventory_import_batches (status) VALUES ('Posted')");
  const [stagedBatch] = await connection.query("INSERT INTO inventory_import_batches (status) VALUES ('Staged')");
  const [first] = await connection.query(
    `INSERT INTO busy_stock_snapshots (batch_id, effective_cutoff, source_name, status, actor_id)
     VALUES (?, '2026-12-10 00:00:00', 'SYNTHETIC_Q5_SUPERSEDED', 'Superseded', ?)`,
    [postedBatch.insertId, adminId]
  );
  const [second] = await connection.query(
    `INSERT INTO busy_stock_snapshots (batch_id, effective_cutoff, source_name, status, actor_id)
     VALUES (?, '2026-12-19 00:00:00', 'SYNTHETIC_Q5_POSTED', 'Posted', ?)`,
    [postedBatch.insertId, adminId]
  );
  await connection.query(
    `INSERT INTO busy_stock_snapshot_lines
      (snapshot_id, product_id, external_item_code, original_quantity, original_unit, factor_to_base,
       base_quantity, previous_base_quantity, unit_config_version_id, source_sheet, source_row)
     VALUES
      (?, ?, ?, 10.000000, 'Pcs.', 0.2000000000, 2.000000, 0.000000, ?, 'Sheet1', 8),
      (?, ?, ?, 5.000000, 'Pcs.', 0.2000000000, 1.000000, 2.000000, ?, 'Sheet1', 8)`,
    [first.insertId, productId, sku, config.insertId, second.insertId, productId, sku, config.insertId]
  );
  await connection.query(
    `INSERT INTO inventory_locations (id, code, name, stock_bucket, website_eligible, status)
     VALUES (1, 'MAIN_STORE', 'Main Store', 'shop', 1, 'Active')`
  );
  const [btc] = await connection.query(
    `INSERT INTO bill_to_cut_records
      (product_id, original_quantity, remaining_quantity, awaiting_sync_quantity, quarantined_quantity, reason, status, created_by, created_by_name)
     VALUES (?, 1.250, 1.250, 0.000, 0.000, 'bill_to_cut', 'open', ?, 'Q5 fixture')`,
    [productId, adminId]
  );
  await connection.query(
    `INSERT INTO bill_to_cut_history
      (record_id, action, quantity, suspected_location, add_to_physical_count, busy_reference, notes,
       previous_remaining_quantity, new_remaining_quantity, previous_awaiting_quantity, new_awaiting_quantity,
       performed_by, actor, external_event_key)
     VALUES
      (?, 'recorded', 1.250, 'MAIN_STORE', NULL, 'SYNTHETIC-BTC', 'Q6 historical BTC audit', 0.000, 1.250, 0.000, 0.000, ?, 'Q6 fixture', NULL),
      (?, 'noted', 1.250, 'MAIN_STORE', 0, 'SYNTHETIC-BTC', 'Second audit row without relying on nullable unique keys', 1.250, 1.250, 0.000, 0.000, ?, 'Q6 fixture', NULL)`,
    [btc.insertId, adminId, btc.insertId, adminId]
  );
  await connection.query("INSERT INTO inventory_physical_counts () VALUES ()");
  const [transfer] = await connection.query("INSERT INTO inventory_transfers () VALUES ()");
  await connection.query(
    `INSERT INTO inventory_transfer_lines
      (transfer_id, product_id, entered_quantity, entered_unit_code, actual_unit_code, factor_to_base, base_quantity)
     VALUES (?, ?, 10.000000, 'Pcs.', 'PCS', 0.200000, 2.000000)`,
    [transfer.insertId, productId]
  );
  await connection.query("INSERT INTO inventory_stock_movements () VALUES ()");
  if (unconfiguredProductId) {
    await connection.query(
      `UPDATE products
          SET active_unit_config_id = NULL, inventory_imported = 0
        WHERE id = ?`,
      [unconfiguredProductId]
    );
  }
  return {
    pcsId,
    boxId,
    configId: config.insertId,
    firstSnapshotId: first.insertId,
    secondSnapshotId: second.insertId,
    transferId: transfer.insertId,
    postedBatchId: postedBatch.insertId,
    stagedBatchId: stagedBatch.insertId,
    btcRecordId: btc.insertId,
  };
}

export async function seedHistoricalQ5SnapshotCases(connection, { productId, sku, configId, adminId }) {
  const [emptyPostedBatch] = await connection.query("INSERT INTO inventory_import_batches (status) VALUES ('Posted')");
  const [partialBatch] = await connection.query("INSERT INTO inventory_import_batches (status) VALUES ('Posted')");
  const [conflictBatch] = await connection.query("INSERT INTO inventory_import_batches (status) VALUES ('Posted')");
  const [emptyPosted] = await connection.query(
    `INSERT INTO busy_stock_snapshots (batch_id, effective_cutoff, source_name, status, actor_id)
     VALUES (?, '2026-12-18 00:00:00', 'SYNTHETIC_Q5_EMPTY_POSTED', 'Posted', ?)`,
    [emptyPostedBatch.insertId, adminId]
  );
  const [partial] = await connection.query(
    `INSERT INTO busy_stock_snapshots (batch_id, effective_cutoff, source_name, status, actor_id)
     VALUES (?, '2026-12-21 00:00:00', 'SYNTHETIC_Q5_PARTIAL_LATEST', 'Posted', ?)`,
    [partialBatch.insertId, adminId]
  );
  const [conflict] = await connection.query(
    `INSERT INTO busy_stock_snapshots (batch_id, effective_cutoff, source_name, status, actor_id)
     VALUES (?, '2026-12-19 00:00:00', 'SYNTHETIC_Q5_SAME_CUTOFF', 'Posted', ?)`,
    [conflictBatch.insertId, adminId]
  );
  await connection.query(
    `INSERT INTO busy_stock_snapshot_lines
      (snapshot_id, product_id, external_item_code, original_quantity, original_unit, factor_to_base,
       base_quantity, previous_base_quantity, unit_config_version_id, source_sheet, source_row)
     VALUES
      (?, ?, ?, 4.000000, 'Pcs.', 0.2000000000, 0.800000, 1.000000, ?, 'Sheet1', 8),
      (?, ?, ?, 8.000000, 'Pcs.', 0.2000000000, 1.600000, 1.000000, ?, 'Sheet1', 8)`,
    [partial.insertId, productId, sku, configId, conflict.insertId, productId, sku, configId]
  );
  return {
    emptyPostedSnapshotId: emptyPosted.insertId,
    partialSnapshotId: partial.insertId,
    conflictSnapshotId: conflict.insertId,
  };
}
