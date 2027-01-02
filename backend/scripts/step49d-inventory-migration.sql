-- STEP49-D additive inventory migration package.
-- PROHIBITED for production execution. Superseded by STEP49-F7.
-- Do not execute against production from this file.
-- Compatible with existing physical stock, audit, website-sync and historical UOM tables.
-- Does not create a second authoritative stock balance.
-- Does not replace product_unit_conversions or historical inventory_stock_movements.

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS inventory_verified_uom_conversions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  product_id INT NOT NULL,
  variant_id INT NULL,
  from_uom VARCHAR(40) NOT NULL,
  to_uom VARCHAR(40) NOT NULL,
  factor_to_base DECIMAL(28,10) NOT NULL,
  verified TINYINT(1) NOT NULL DEFAULT 0,
  approval_status VARCHAR(40) NOT NULL DEFAULT 'unverified',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_inventory_verified_uom (product_id, from_uom, to_uom)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS inventory_website_sync_policies (
  policy_key VARCHAR(80) PRIMARY KEY,
  policy_value VARCHAR(80) NOT NULL,
  owner_approved TINYINT(1) NOT NULL DEFAULT 0,
  updated_by INT NULL,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO inventory_website_sync_policies (policy_key, policy_value, owner_approved)
VALUES ('sellable_stock_policy', 'pending_owner_approval', 0);
