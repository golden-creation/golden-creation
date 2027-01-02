-- STEP 29-F76 / F77 additive notification outbox columns.
-- MariaDB 10.11 / MySQL 8 compatible. Idempotent via information_schema.
-- Source only. Do not run from application startup.
-- Do NOT execute against production from Cursor.
--
-- Purpose:
--   Enable durable multi-process worker claims, sanitized failure reporting,
--   and AWB/order_number display without joining.
--   Widen delivery_status so reconciliation_required fits (was VARCHAR(20)).
--
-- Safety:
--   Additive NULL columns + one non-destructive MODIFY widen.
--   Existing outbox rows are preserved.
--   Unique key uq_delhivery_notification_event is untouched.
--   No historical notification backfill / no status rewrites.
--
-- Mandatory before enabling notification worker in multi-process production.
-- Optional for gated-off deploys that only list base columns.
--
-- Preflight (read-only):
--   SELECT COLUMN_NAME FROM information_schema.COLUMNS
--    WHERE TABLE_SCHEMA = DATABASE()
--      AND TABLE_NAME = 'delhivery_notification_outbox'
--    ORDER BY ORDINAL_POSITION;
--
-- Postflight:
--   Re-run this script (second apply must be a no-op).
--   Confirm UNIQUE event_reference still present.
--   Confirm no rows changed delivery_status.

SET @db := DATABASE();

-- reconciliation_required (23) exceeds original VARCHAR(20); widen before status writes.
SET @len_delivery_status := (
  SELECT CHARACTER_MAXIMUM_LENGTH FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'delhivery_notification_outbox' AND COLUMN_NAME = 'delivery_status'
);
SET @sql_delivery_status := IF(
  @len_delivery_status IS NOT NULL AND @len_delivery_status < 40,
  'ALTER TABLE delhivery_notification_outbox MODIFY COLUMN delivery_status VARCHAR(40) NOT NULL DEFAULT ''pending''',
  'SELECT 1'
);
PREPARE stmt_delivery_status FROM @sql_delivery_status;
EXECUTE stmt_delivery_status;
DEALLOCATE PREPARE stmt_delivery_status;

SET @col_order_number := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'delhivery_notification_outbox' AND COLUMN_NAME = 'order_number'
);
SET @sql_order_number := IF(
  @col_order_number = 0,
  'ALTER TABLE delhivery_notification_outbox ADD COLUMN order_number VARCHAR(40) NULL AFTER order_id',
  'SELECT 1'
);
PREPARE stmt_order_number FROM @sql_order_number;
EXECUTE stmt_order_number;
DEALLOCATE PREPARE stmt_order_number;

SET @col_awb := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'delhivery_notification_outbox' AND COLUMN_NAME = 'awb_number'
);
SET @sql_awb := IF(
  @col_awb = 0,
  'ALTER TABLE delhivery_notification_outbox ADD COLUMN awb_number VARCHAR(40) NULL AFTER shipment_id',
  'SELECT 1'
);
PREPARE stmt_awb FROM @sql_awb;
EXECUTE stmt_awb;
DEALLOCATE PREPARE stmt_awb;

SET @col_err_code := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'delhivery_notification_outbox' AND COLUMN_NAME = 'last_error_code'
);
SET @sql_err_code := IF(
  @col_err_code = 0,
  'ALTER TABLE delhivery_notification_outbox ADD COLUMN last_error_code VARCHAR(80) NULL AFTER attempt_count',
  'SELECT 1'
);
PREPARE stmt_err_code FROM @sql_err_code;
EXECUTE stmt_err_code;
DEALLOCATE PREPARE stmt_err_code;

SET @col_err_detail := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'delhivery_notification_outbox' AND COLUMN_NAME = 'last_error_detail'
);
SET @sql_err_detail := IF(
  @col_err_detail = 0,
  'ALTER TABLE delhivery_notification_outbox ADD COLUMN last_error_detail VARCHAR(240) NULL AFTER last_error_code',
  'SELECT 1'
);
PREPARE stmt_err_detail FROM @sql_err_detail;
EXECUTE stmt_err_detail;
DEALLOCATE PREPARE stmt_err_detail;

SET @col_attempt_at := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'delhivery_notification_outbox' AND COLUMN_NAME = 'last_attempt_at'
);
SET @sql_attempt_at := IF(
  @col_attempt_at = 0,
  'ALTER TABLE delhivery_notification_outbox ADD COLUMN last_attempt_at TIMESTAMP NULL AFTER last_error_detail',
  'SELECT 1'
);
PREPARE stmt_attempt_at FROM @sql_attempt_at;
EXECUTE stmt_attempt_at;
DEALLOCATE PREPARE stmt_attempt_at;

SET @col_claim_owner := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'delhivery_notification_outbox' AND COLUMN_NAME = 'claim_owner'
);
SET @sql_claim_owner := IF(
  @col_claim_owner = 0,
  'ALTER TABLE delhivery_notification_outbox ADD COLUMN claim_owner VARCHAR(80) NULL AFTER last_attempt_at',
  'SELECT 1'
);
PREPARE stmt_claim_owner FROM @sql_claim_owner;
EXECUTE stmt_claim_owner;
DEALLOCATE PREPARE stmt_claim_owner;

SET @col_claim_expires := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'delhivery_notification_outbox' AND COLUMN_NAME = 'claim_expires_at'
);
SET @sql_claim_expires := IF(
  @col_claim_expires = 0,
  'ALTER TABLE delhivery_notification_outbox ADD COLUMN claim_expires_at TIMESTAMP NULL AFTER claim_owner',
  'SELECT 1'
);
PREPARE stmt_claim_expires FROM @sql_claim_expires;
EXECUTE stmt_claim_expires;
DEALLOCATE PREPARE stmt_claim_expires;

SET @col_provider_accepted := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'delhivery_notification_outbox' AND COLUMN_NAME = 'provider_accepted_at'
);
SET @sql_provider_accepted := IF(
  @col_provider_accepted = 0,
  'ALTER TABLE delhivery_notification_outbox ADD COLUMN provider_accepted_at TIMESTAMP NULL AFTER claim_expires_at',
  'SELECT 1'
);
PREPARE stmt_provider_accepted FROM @sql_provider_accepted;
EXECUTE stmt_provider_accepted;
DEALLOCATE PREPARE stmt_provider_accepted;

-- Preserve unique event_reference (no DROP / no recreate).
-- Index helper for claim recovery scans (idempotent).
SET @idx_claim := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = @db
    AND TABLE_NAME = 'delhivery_notification_outbox'
    AND INDEX_NAME = 'idx_delhivery_notification_claim'
);
SET @sql_idx_claim := IF(
  @idx_claim = 0,
  'ALTER TABLE delhivery_notification_outbox ADD KEY idx_delhivery_notification_claim (delivery_status, claim_expires_at, id)',
  'SELECT 1'
);
PREPARE stmt_idx_claim FROM @sql_idx_claim;
EXECUTE stmt_idx_claim;
DEALLOCATE PREPARE stmt_idx_claim;
