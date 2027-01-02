-- PRODUCTION CANDIDATE — RTO reconciliation, item-wise inspection, refund and stock-restoration operations.
-- Reuses backend/scripts/delhivery-returns-migration.sql tables when present.
-- This candidate is NOT executed by application startup.
-- Do not run until a separate owner approval names this exact file.
-- Compatible with MariaDB 10.11 and MySQL 8 InnoDB.
--
-- Why required:
--   Existing return inspections store header damaged/missing quantities only.
--   Refund and stock-restoration operations have no durable reservation,
--   duplicate key, or reconciliation status. Application writes fail closed
--   until this additive schema is present.
--
-- Safety:
--   Preserves existing return, RTO, reverse, order, payment, and inventory rows.
--   Does not restore stock or issue refunds.
--   Effective refund and stock-restoration runtime remain OFF until later approval.

CREATE TABLE IF NOT EXISTS delhivery_rto_records (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  awb_number VARCHAR(40) NOT NULL,
  phase VARCHAR(40) NOT NULL,
  provider_status VARCHAR(80) NULL,
  returned_date VARCHAR(40) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_delhivery_rto_awb (awb_number, phase)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delhivery_return_inspections (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  reverse_request_id BIGINT UNSIGNED NULL,
  rto_record_id BIGINT UNSIGNED NULL,
  physical_received TINYINT(1) NOT NULL DEFAULT 0,
  inspection_status VARCHAR(40) NOT NULL,
  damaged_quantity INT UNSIGNED NOT NULL DEFAULT 0,
  missing_quantity INT UNSIGNED NOT NULL DEFAULT 0,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @db := DATABASE();

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_rto_records' AND COLUMN_NAME='shipment_id'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_rto_records ADD COLUMN shipment_id BIGINT UNSIGNED NULL AFTER id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_rto_records' AND COLUMN_NAME='order_number'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_rto_records ADD COLUMN order_number VARCHAR(40) NULL AFTER shipment_id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_rto_records' AND COLUMN_NAME='reconciliation_status'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_rto_records ADD COLUMN reconciliation_status VARCHAR(40) NOT NULL DEFAULT ''tracking_recorded'' AFTER returned_date', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_rto_records' AND COLUMN_NAME='inspection_required'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_rto_records ADD COLUMN inspection_required TINYINT(1) NOT NULL DEFAULT 0 AFTER reconciliation_status', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_rto_records' AND INDEX_NAME='uq_delhivery_rto_awb'
);
SET @sql := IF(@idx=0, 'ALTER TABLE delhivery_rto_records ADD UNIQUE KEY uq_delhivery_rto_awb (awb_number)', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_return_inspections' AND COLUMN_NAME='return_request_id'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_return_inspections ADD COLUMN return_request_id INT NULL AFTER id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_return_inspections' AND COLUMN_NAME='order_id'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_return_inspections ADD COLUMN order_id INT NULL AFTER return_request_id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_return_inspections' AND COLUMN_NAME='restore_location'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_return_inspections ADD COLUMN restore_location VARCHAR(20) NULL AFTER missing_quantity', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_return_inspections' AND COLUMN_NAME='sellable_quantity'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_return_inspections ADD COLUMN sellable_quantity INT UNSIGNED NOT NULL DEFAULT 0 AFTER restore_location', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_return_inspections' AND COLUMN_NAME='received_at'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_return_inspections ADD COLUMN received_at TIMESTAMP NULL AFTER physical_received', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

CREATE TABLE IF NOT EXISTS delhivery_return_inspection_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  inspection_id BIGINT UNSIGNED NOT NULL,
  order_item_id INT NOT NULL,
  product_id INT NULL,
  expected_quantity INT UNSIGNED NOT NULL,
  received_quantity INT UNSIGNED NOT NULL DEFAULT 0,
  sellable_quantity INT UNSIGNED NOT NULL DEFAULT 0,
  damaged_quantity INT UNSIGNED NOT NULL DEFAULT 0,
  missing_quantity INT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_return_inspection_item (inspection_id, order_item_id),
  CONSTRAINT fk_delhivery_return_inspection_item
    FOREIGN KEY (inspection_id) REFERENCES delhivery_return_inspections(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delhivery_return_refund_operations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  return_request_id INT NULL,
  inspection_id BIGINT UNSIGNED NULL,
  order_id INT NOT NULL,
  order_number VARCHAR(40) NOT NULL,
  payment_method VARCHAR(40) NOT NULL,
  refund_kind VARCHAR(20) NOT NULL,
  eligible_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  razorpay_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  cod_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  operation_status VARCHAR(40) NOT NULL,
  provider_reference VARCHAR(80) NULL,
  error_code VARCHAR(80) NULL,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  active_refund_key VARCHAR(80)
    GENERATED ALWAYS AS (
      CASE WHEN operation_status IN ('reserved', 'requested', 'reconciliation_required', 'succeeded')
        THEN CONCAT(order_id, ':', IFNULL(return_request_id, 0), ':', IFNULL(inspection_id, 0))
        ELSE NULL END
    ) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_return_refund_active (active_refund_key),
  KEY idx_delhivery_return_refund_order (order_id, operation_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delhivery_return_stock_operations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  inspection_id BIGINT UNSIGNED NOT NULL,
  return_request_id INT NULL,
  order_id INT NOT NULL,
  restore_location VARCHAR(20) NOT NULL,
  sellable_quantity INT UNSIGNED NOT NULL DEFAULT 0,
  operation_status VARCHAR(40) NOT NULL,
  ledger_identity VARCHAR(80) NULL,
  error_code VARCHAR(80) NULL,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  active_restore_key BIGINT UNSIGNED
    GENERATED ALWAYS AS (
      CASE WHEN operation_status IN ('reserved', 'succeeded') THEN inspection_id ELSE NULL END
    ) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_return_stock_active (active_restore_key),
  KEY idx_delhivery_return_stock_order (order_id, operation_status),
  CONSTRAINT fk_delhivery_return_stock_inspection
    FOREIGN KEY (inspection_id) REFERENCES delhivery_return_inspections(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
