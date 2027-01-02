-- PRODUCTION CANDIDATE — separately reviewable Delhivery NDR schema.
-- Reuses backend/scripts/delhivery-returns-migration.sql tables when present.
-- This candidate is NOT executed by application startup.
-- Do not run until a separate owner approval names this exact file.
-- Compatible with MariaDB 10.11 and MySQL 8 InnoDB.
--
-- Why required:
--   Existing NDR tables, when present, store case/action rows but do not bind
--   an action to shipment_id/AWB, persist UPL reconciliation fields, or enforce
--   one open action per AWB. Application NDR execution fails closed until this
--   additive schema is present.
--
-- Safety:
--   Preserves existing NDR cases and actions.
--   Does not change orders, payments, inventory, refunds, or pickup request 1.
--   Effective NDR remains OFF until a later runtime-flag approval.

CREATE TABLE IF NOT EXISTS delhivery_ndr_cases (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  awb_number VARCHAR(40) NOT NULL,
  failure_reason VARCHAR(160) NOT NULL,
  status_code VARCHAR(40) NULL,
  attempt_count INT UNSIGNED NOT NULL DEFAULT 1,
  case_status VARCHAR(40) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_delhivery_ndr_awb (awb_number, case_status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delhivery_ndr_actions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ndr_case_id BIGINT UNSIGNED NOT NULL,
  action_code VARCHAR(40) NOT NULL,
  provider_reference VARCHAR(80) NULL,
  action_status VARCHAR(40) NOT NULL,
  active_case_key BIGINT UNSIGNED
    GENERATED ALWAYS AS (
      CASE WHEN action_status IN ('requested', 'reconciliation_required') THEN ndr_case_id ELSE NULL END
    ) STORED,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_ndr_open_action (active_case_key),
  CONSTRAINT fk_delhivery_ndr_action_case
    FOREIGN KEY (ndr_case_id) REFERENCES delhivery_ndr_cases(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @db := DATABASE();

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_ndr_cases' AND COLUMN_NAME='shipment_id'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_ndr_cases ADD COLUMN shipment_id BIGINT UNSIGNED NULL AFTER id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_ndr_cases' AND COLUMN_NAME='order_number'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_ndr_cases ADD COLUMN order_number VARCHAR(40) NULL AFTER shipment_id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_ndr_cases' AND COLUMN_NAME='shipment_status'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_ndr_cases ADD COLUMN shipment_status VARCHAR(80) NULL AFTER status_code', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_ndr_actions' AND COLUMN_NAME='shipment_id'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_ndr_actions ADD COLUMN shipment_id BIGINT UNSIGNED NULL AFTER ndr_case_id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_ndr_actions' AND COLUMN_NAME='awb_number'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_ndr_actions ADD COLUMN awb_number VARCHAR(40) NULL AFTER shipment_id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_ndr_actions' AND COLUMN_NAME='error_code'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_ndr_actions ADD COLUMN error_code VARCHAR(80) NULL AFTER action_status', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_ndr_actions' AND COLUMN_NAME='final_success'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_ndr_actions ADD COLUMN final_success TINYINT(1) NOT NULL DEFAULT 0 AFTER error_code', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_ndr_actions' AND COLUMN_NAME='updated_at'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_ndr_actions ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_ndr_actions' AND COLUMN_NAME='active_awb_key'
);
SET @sql := IF(
  @col=0,
  'ALTER TABLE delhivery_ndr_actions ADD COLUMN active_awb_key VARCHAR(40) GENERATED ALWAYS AS (CASE WHEN action_status IN (''requested'', ''reconciliation_required'') THEN awb_number ELSE NULL END) STORED',
  'SELECT 1'
);
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_ndr_actions' AND INDEX_NAME='uq_delhivery_ndr_open_awb'
);
SET @sql := IF(@idx=0, 'ALTER TABLE delhivery_ndr_actions ADD UNIQUE KEY uq_delhivery_ndr_open_awb (active_awb_key)', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_ndr_actions' AND INDEX_NAME='idx_delhivery_ndr_action_awb'
);
SET @sql := IF(@idx=0, 'ALTER TABLE delhivery_ndr_actions ADD KEY idx_delhivery_ndr_action_awb (awb_number, created_at)', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
