-- Checkout shipment-update permission. Additive and backward compatible.
-- MariaDB 10.11 / MySQL 8 compatible. Idempotent via information_schema.
-- Source only. Do not run from application startup.
-- Do NOT execute against production from Cursor without owner approval.
--
-- Purpose:
--   Persist genuine per-order shipment email/SMS permission captured at checkout.
--   Keep shipment updates separate from marketing consent.
--
-- Safety:
--   Adds nullable/default-off columns only.
--   Existing orders stay shipment_email_updates=0 and shipment_sms_updates=0.
--   Existing customers are not assumed to have granted consent.
--   No historical notification backfill.
--   Does not add or change marketing consent.
--
-- Preflight (read-only):
--   SELECT COLUMN_NAME FROM information_schema.COLUMNS
--    WHERE TABLE_SCHEMA = DATABASE()
--      AND TABLE_NAME = 'orders'
--      AND COLUMN_NAME IN (
--        'shipment_email_updates',
--        'shipment_sms_updates',
--        'shipment_updates_captured_at'
--      );
--
-- Postflight:
--   Re-run this script (second apply must be a no-op).
--   Confirm existing order permission flags remain 0 unless a later checkout captured them.

SET @db := DATABASE();

SET @col_email := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'shipment_email_updates'
);
SET @sql_email := IF(
  @col_email = 0,
  'ALTER TABLE orders ADD COLUMN shipment_email_updates TINYINT(1) NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt_email FROM @sql_email;
EXECUTE stmt_email;
DEALLOCATE PREPARE stmt_email;

SET @col_sms := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'shipment_sms_updates'
);
SET @sql_sms := IF(
  @col_sms = 0,
  'ALTER TABLE orders ADD COLUMN shipment_sms_updates TINYINT(1) NOT NULL DEFAULT 0',
  'SELECT 1'
);
PREPARE stmt_sms FROM @sql_sms;
EXECUTE stmt_sms;
DEALLOCATE PREPARE stmt_sms;

SET @col_captured := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'orders' AND COLUMN_NAME = 'shipment_updates_captured_at'
);
SET @sql_captured := IF(
  @col_captured = 0,
  'ALTER TABLE orders ADD COLUMN shipment_updates_captured_at TIMESTAMP NULL DEFAULT NULL',
  'SELECT 1'
);
PREPARE stmt_captured FROM @sql_captured;
EXECUTE stmt_captured;
DEALLOCATE PREPARE stmt_captured;
