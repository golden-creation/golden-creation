-- Additive reverse booking storage. Replay-safe on MySQL 8 and MariaDB 10.11.
-- Source only. Do not run from application startup.
-- Does not alter orders, payments, inventory, refunds, or the original forward AWB.
-- Apply only after owner approval.

CREATE TABLE IF NOT EXISTS delhivery_reverse_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id INT NOT NULL,
  forward_awb VARCHAR(40) NOT NULL,
  reverse_reference VARCHAR(80) NOT NULL,
  reverse_awb VARCHAR(40) NULL,
  approval_status VARCHAR(40) NOT NULL,
  request_status VARCHAR(40) NOT NULL,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_reverse_reference (reverse_reference)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delhivery_reverse_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  reverse_request_id BIGINT UNSIGNED NOT NULL,
  order_item_id INT NOT NULL,
  quantity INT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_reverse_item (reverse_request_id, order_item_id),
  CONSTRAINT fk_delhivery_reverse_item
    FOREIGN KEY (reverse_request_id) REFERENCES delhivery_reverse_requests(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @return_request_column := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'delhivery_reverse_requests'
    AND COLUMN_NAME = 'return_request_id'
);
SET @return_request_sql := IF(
  @return_request_column = 0,
  'ALTER TABLE delhivery_reverse_requests ADD COLUMN return_request_id INT NULL AFTER order_id',
  'SELECT 1'
);
PREPARE return_request_stmt FROM @return_request_sql;
EXECUTE return_request_stmt;
DEALLOCATE PREPARE return_request_stmt;

SET @reverse_awb_unique := (
  SELECT COUNT(*)
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'delhivery_reverse_requests'
    AND INDEX_NAME = 'uq_delhivery_reverse_awb'
);
SET @reverse_awb_sql := IF(
  @reverse_awb_unique = 0,
  'ALTER TABLE delhivery_reverse_requests ADD UNIQUE KEY uq_delhivery_reverse_awb (reverse_awb)',
  'SELECT 1'
);
PREPARE reverse_awb_stmt FROM @reverse_awb_sql;
EXECUTE reverse_awb_stmt;
DEALLOCATE PREPARE reverse_awb_stmt;

SET @active_reverse_column := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'delhivery_reverse_requests'
    AND COLUMN_NAME = 'active_return_key'
);
SET @active_reverse_sql := IF(
  @active_reverse_column = 0,
  'ALTER TABLE delhivery_reverse_requests ADD COLUMN active_return_key INT GENERATED ALWAYS AS (CASE WHEN request_status IN (''booking_pending'', ''booked'', ''reconciliation_required'') THEN return_request_id ELSE NULL END) STORED, ADD UNIQUE KEY uq_delhivery_reverse_active_return (active_return_key)',
  'SELECT 1'
);
PREPARE active_reverse_stmt FROM @active_reverse_sql;
EXECUTE active_reverse_stmt;
DEALLOCATE PREPARE active_reverse_stmt;

CREATE TABLE IF NOT EXISTS delhivery_reverse_attempts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  reverse_request_id BIGINT UNSIGNED NOT NULL,
  attempt_status VARCHAR(40) NOT NULL,
  provider_reference VARCHAR(80) NULL,
  error_code VARCHAR(80) NULL,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_delhivery_reverse_attempt (reverse_request_id, created_at),
  CONSTRAINT fk_delhivery_reverse_attempt
    FOREIGN KEY (reverse_request_id) REFERENCES delhivery_reverse_requests(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
