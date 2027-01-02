-- Golden Creation Packaging Master forward migration.
-- MariaDB 10.11 compatible. Additive only.
-- Does not alter products, product_variants, orders, payments, stock, or Delhivery tables.
-- Does NOT seed verified packaging rows or SKU eligibility mappings.
-- Checkout must stay closed until staff-approved verified assignments exist.
--
-- DO NOT EXECUTE until explicit owner authorization after a verified goldencreation_db backup.
-- Isolated test only until that authorization. Do not apply to lekhanmart.
-- Do not run this file from deploy.sh.
-- packaging_verify is an application permission and is not granted by this SQL.
--
-- Required parent columns before apply:
--   products.id
--   product_variants.id
-- Foreign keys use INT and RESTRICT. Do not add ON UPDATE CASCADE on
-- packaging_sku_eligibility: MariaDB 10.11 raises ERROR 1901 with the stored generated columns.

CREATE TABLE IF NOT EXISTS packaging_master (
  id VARCHAR(48) NOT NULL,
  name VARCHAR(120) NOT NULL,
  inner_length DECIMAL(10, 3) NULL,
  inner_width DECIMAL(10, 3) NULL,
  inner_height DECIMAL(10, 3) NULL,
  outer_length DECIMAL(10, 3) NULL,
  outer_width DECIMAL(10, 3) NULL,
  outer_height DECIMAL(10, 3) NULL,
  empty_weight DECIMAL(10, 3) NULL,
  dimension_unit VARCHAR(16) NOT NULL DEFAULT 'cm',
  weight_unit VARCHAR(16) NOT NULL DEFAULT 'g',
  status ENUM('active', 'inactive') NOT NULL DEFAULT 'inactive',
  measurement_status ENUM('verified', 'unverified', 'incomplete') NOT NULL DEFAULT 'incomplete',
  measurement_version INT UNSIGNED NOT NULL DEFAULT 1,
  row_version INT UNSIGNED NOT NULL DEFAULT 1,
  notes VARCHAR(500) NULL,
  created_by INT NULL,
  updated_by INT NULL,
  verified_by INT NULL,
  verified_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_packaging_master_status (status, measurement_status),
  KEY idx_packaging_master_verified_by (verified_by),
  KEY idx_packaging_master_updated (updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS packaging_measurement_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  packaging_id VARCHAR(48) NOT NULL,
  measurement_version INT UNSIGNED NOT NULL,
  previous_measurement_version INT UNSIGNED NULL,
  action ENUM(
    'created',
    'measured',
    'verified',
    'unverified',
    'status_changed',
    'corrected'
  ) NOT NULL,
  inner_length DECIMAL(10, 3) NULL,
  inner_width DECIMAL(10, 3) NULL,
  inner_height DECIMAL(10, 3) NULL,
  outer_length DECIMAL(10, 3) NULL,
  outer_width DECIMAL(10, 3) NULL,
  outer_height DECIMAL(10, 3) NULL,
  empty_weight DECIMAL(10, 3) NULL,
  dimension_unit VARCHAR(16) NULL,
  weight_unit VARCHAR(16) NULL,
  measurement_status ENUM('verified', 'unverified', 'incomplete') NOT NULL,
  previous_inner_length DECIMAL(10, 3) NULL,
  previous_inner_width DECIMAL(10, 3) NULL,
  previous_inner_height DECIMAL(10, 3) NULL,
  previous_outer_length DECIMAL(10, 3) NULL,
  previous_outer_width DECIMAL(10, 3) NULL,
  previous_outer_height DECIMAL(10, 3) NULL,
  previous_empty_weight DECIMAL(10, 3) NULL,
  previous_dimension_unit VARCHAR(16) NULL,
  previous_weight_unit VARCHAR(16) NULL,
  previous_measurement_status ENUM('verified', 'unverified', 'incomplete') NULL,
  actor_admin_id INT NULL,
  actor_name VARCHAR(160) NULL,
  notes VARCHAR(500) NULL,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY uq_packaging_measurement_version (packaging_id, measurement_version),
  KEY idx_packaging_measurement_actor (actor_admin_id, created_at),
  KEY idx_packaging_measurement_created (created_at),
  CONSTRAINT fk_packaging_measurement_master
    FOREIGN KEY (packaging_id) REFERENCES packaging_master (id)
    ON DELETE RESTRICT
    ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS packaging_sku_eligibility (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  product_id INT NOT NULL,
  variant_id INT NULL,
  packaging_id VARCHAR(48) NOT NULL,
  is_default TINYINT(1) NOT NULL DEFAULT 0,
  status ENUM('active', 'inactive') NOT NULL DEFAULT 'inactive',
  approved_by INT NULL,
  approved_at DATETIME NULL,
  notes VARCHAR(500) NULL,
  created_by INT NULL,
  updated_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  variant_key INT GENERATED ALWAYS AS (IFNULL(variant_id, 0)) STORED,
  default_scope_key VARCHAR(64) GENERATED ALWAYS AS (
    CASE
      WHEN is_default = 1 AND status = 'active'
      THEN CONCAT(product_id, ':', IFNULL(variant_id, 0))
      ELSE NULL
    END
  ) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_packaging_sku_eligibility (product_id, variant_key, packaging_id),
  UNIQUE KEY uq_packaging_sku_default (default_scope_key),
  KEY idx_packaging_sku_product (product_id, status),
  KEY idx_packaging_sku_variant (variant_id, status),
  KEY idx_packaging_sku_packaging (packaging_id, status),
  CONSTRAINT fk_packaging_sku_packaging
    FOREIGN KEY (packaging_id) REFERENCES packaging_master (id),
  CONSTRAINT fk_packaging_sku_product
    FOREIGN KEY (product_id) REFERENCES products (id),
  CONSTRAINT fk_packaging_sku_variant
    FOREIGN KEY (variant_id) REFERENCES product_variants (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS packaging_audit_log (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  created_at TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  actor_admin_id INT NULL,
  actor_name VARCHAR(160) NULL,
  actor_email VARCHAR(190) NULL,
  actor_role VARCHAR(80) NULL,
  action_name VARCHAR(80) NOT NULL,
  entity_type VARCHAR(40) NOT NULL,
  entity_id VARCHAR(64) NOT NULL,
  packaging_id VARCHAR(48) NULL,
  before_summary JSON NULL,
  after_summary JSON NULL,
  detail JSON NULL,
  request_id CHAR(36) NULL,
  ip_address VARCHAR(64) NULL,
  PRIMARY KEY (id),
  KEY idx_packaging_audit_created (created_at),
  KEY idx_packaging_audit_packaging (packaging_id, created_at),
  KEY idx_packaging_audit_actor (actor_admin_id, created_at),
  KEY idx_packaging_audit_entity (entity_type, entity_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

DROP TRIGGER IF EXISTS packaging_audit_log_no_update;
CREATE TRIGGER packaging_audit_log_no_update
BEFORE UPDATE ON packaging_audit_log
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Packaging audit records are append-only';

DROP TRIGGER IF EXISTS packaging_audit_log_no_delete;
CREATE TRIGGER packaging_audit_log_no_delete
BEFORE DELETE ON packaging_audit_log
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Packaging audit records are append-only';
