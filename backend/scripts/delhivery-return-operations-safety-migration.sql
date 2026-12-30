-- PRODUCTION CANDIDATE — return-operations safety closure.
-- Additive on top of backend/scripts/delhivery-return-operations-migration.sql.
-- This candidate is NOT executed by application startup.
-- Do not run until a separate owner approval names this exact file.
-- Compatible with MariaDB 10.11 and MySQL 8 InnoDB.
--
-- Why required:
--   Physical receipts have no durable unique key, so concurrent receipts can
--   both insert. Inspection items do not persist verified variant identity.
--   Refund rows cannot keep online and COD components pending independently,
--   and COD success has no payout-evidence column.
--
-- Safety:
--   Preserves existing return, RTO, reverse, order, payment, and inventory rows.
--   Does not restore stock or issue refunds.
--   Effective refund and stock-restoration runtime remain OFF until later approval.

SET @db := DATABASE();

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_return_inspections' AND COLUMN_NAME='active_receipt_key'
);
SET @sql := IF(@col=0,
  'ALTER TABLE delhivery_return_inspections ADD COLUMN active_receipt_key VARCHAR(80) GENERATED ALWAYS AS (CASE WHEN physical_received = 1 THEN CONCAT(IFNULL(order_id, 0), CHAR(58), IFNULL(return_request_id, 0), CHAR(58), IFNULL(rto_record_id, 0)) ELSE NULL END) STORED',
  'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_return_inspections' AND INDEX_NAME='uq_delhivery_return_receipt_active'
);
SET @sql := IF(@idx=0, 'ALTER TABLE delhivery_return_inspections ADD UNIQUE KEY uq_delhivery_return_receipt_active (active_receipt_key)', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_return_inspection_items' AND COLUMN_NAME='variant_id'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_return_inspection_items ADD COLUMN variant_id INT NULL AFTER product_id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_return_refund_operations' AND COLUMN_NAME='razorpay_component_status'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_return_refund_operations ADD COLUMN razorpay_component_status VARCHAR(40) NULL AFTER operation_status', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_return_refund_operations' AND COLUMN_NAME='cod_component_status'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_return_refund_operations ADD COLUMN cod_component_status VARCHAR(40) NULL AFTER razorpay_component_status', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_return_refund_operations' AND COLUMN_NAME='cod_payout_reference'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_return_refund_operations ADD COLUMN cod_payout_reference VARCHAR(80) NULL AFTER provider_reference', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_return_stock_operations' AND COLUMN_NAME='posted_quantity'
);
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_return_stock_operations ADD COLUMN posted_quantity INT UNSIGNED NOT NULL DEFAULT 0 AFTER sellable_quantity', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
