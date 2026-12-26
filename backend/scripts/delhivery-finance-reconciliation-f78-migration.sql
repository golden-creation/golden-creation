-- STEP 29-F78 additive finance reconciliation schema.
-- MariaDB 10.11 / MySQL 8 compatible. Idempotent via information_schema.
-- Source only. Do not run from application startup.
-- Do NOT execute against production from Cursor without owner approval.
--
-- Purpose:
--   Extend courier expense ledger, wallet transactions, COD receivables,
--   settlement batches/entries, and invoice charge lines for operational
--   reconciliation without inventing provider APIs or posting accounts.
--
-- Prerequisite order (do not re-run historical migrations unnecessarily):
--   1. delhivery-courier-expense-migration.sql   (operational ledger CREATE)
--   2. delhivery-parcel-expense-migration.sql    (AWB / parcel columns on ledger)
--   3. delhivery-accounts-migration.sql          (wallet/COD/settlement/invoices;
--      CREATE IF NOT EXISTS must NOT replace an existing ledger — if ledger
--      already exists, accounts' invoice-line sketch of the same name is skipped)
--   4. THIS FILE (F78) — additive columns + delhivery_invoice_charge_lines
--   Optional prior: lifecycle/notification outbox migrations if those features
--   are already live; F78 does not depend on them.
--
-- Safety:
--   Additive NULL/DEFAULT columns and new tables only.
--   No historical expense or COD backfill of live protected shipments.
--   Unique settlement and wallet references preserved.
--   delhivery_invoice_charge_lines replaces the colliding invoice-line shape
--   formerly sketched as delhivery_courier_expenses in accounts-migration.sql;
--   the operational ledger remains delhivery_courier_expenses.

SET @db := DATABASE();

-- Invoice charge lines (non-colliding name for invoice line items).
CREATE TABLE IF NOT EXISTS delhivery_invoice_charge_lines (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_id BIGINT UNSIGNED NOT NULL,
  charge_type VARCHAR(40) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  awb_number VARCHAR(64) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_invoice_charge_line (invoice_id, charge_type, awb_number),
  KEY idx_delhivery_invoice_charge_awb (awb_number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Finance import batches (invoice / wallet / settlement CSV staging).
CREATE TABLE IF NOT EXISTS delhivery_finance_import_batches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  batch_type VARCHAR(40) NOT NULL,
  source_filename VARCHAR(191) NOT NULL DEFAULT '',
  row_count INT UNSIGNED NOT NULL DEFAULT 0,
  accepted_count INT UNSIGNED NOT NULL DEFAULT 0,
  rejected_count INT UNSIGNED NOT NULL DEFAULT 0,
  provider_format_verified TINYINT(1) NOT NULL DEFAULT 0,
  actor_admin_id BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_delhivery_finance_import_type (batch_type, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Courier expense ledger additive columns.
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_expenses' AND COLUMN_NAME='weight_adjustment');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_expenses ADD COLUMN weight_adjustment DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER reverse_amount', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_expenses' AND COLUMN_NAME='fuel_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_expenses ADD COLUMN fuel_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER weight_adjustment', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_expenses' AND COLUMN_NAME='invoice_reference');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_expenses ADD COLUMN invoice_reference VARCHAR(80) NULL AFTER verification_note', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_expenses' AND COLUMN_NAME='import_batch_id');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_expenses ADD COLUMN import_batch_id BIGINT UNSIGNED NULL AFTER invoice_reference', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Allow import source on expense_source when column is ENUM (best-effort widen via VARCHAR).
SET @col_type := (
  SELECT DATA_TYPE FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_expenses' AND COLUMN_NAME='expense_source'
);
SET @sql := IF(
  @col_type = 'enum',
  'ALTER TABLE delhivery_courier_expenses MODIFY COLUMN expense_source VARCHAR(20) NOT NULL DEFAULT ''manual''',
  'SELECT 1'
);
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Wallet transaction extensions.
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_wallet_transactions' AND COLUMN_NAME='transaction_type');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_wallet_transactions ADD COLUMN transaction_type VARCHAR(40) NOT NULL DEFAULT ''adjustment'' AFTER wallet_reference', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_wallet_transactions' AND COLUMN_NAME='awb_number');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_wallet_transactions ADD COLUMN awb_number VARCHAR(64) NULL AFTER amount', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_wallet_transactions' AND COLUMN_NAME='order_id');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_wallet_transactions ADD COLUMN order_id BIGINT UNSIGNED NULL AFTER awb_number', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_wallet_transactions' AND COLUMN_NAME='provider_reference');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_wallet_transactions ADD COLUMN provider_reference VARCHAR(120) NULL AFTER order_id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_wallet_transactions' AND COLUMN_NAME='match_status');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_wallet_transactions ADD COLUMN match_status VARCHAR(40) NOT NULL DEFAULT ''unmatched'' AFTER provider_reference', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_wallet_transactions' AND COLUMN_NAME='verified');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_wallet_transactions ADD COLUMN verified TINYINT(1) NOT NULL DEFAULT 0 AFTER match_status', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_wallet_transactions' AND COLUMN_NAME='import_batch_id');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_wallet_transactions ADD COLUMN import_batch_id BIGINT UNSIGNED NULL AFTER verified', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_wallet_transactions' AND COLUMN_NAME='transaction_date');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_wallet_transactions ADD COLUMN transaction_date DATE NULL AFTER import_batch_id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- COD receivables extensions.
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_cod_receivables' AND COLUMN_NAME='order_number');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_cod_receivables ADD COLUMN order_number VARCHAR(40) NULL AFTER order_id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_cod_receivables' AND COLUMN_NAME='payment_mode');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_cod_receivables ADD COLUMN payment_mode VARCHAR(40) NOT NULL DEFAULT '''' AFTER order_number', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_cod_receivables' AND COLUMN_NAME='confirmed_collection');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_cod_receivables ADD COLUMN confirmed_collection DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER expected_collection', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_cod_receivables' AND COLUMN_NAME='settled_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_cod_receivables ADD COLUMN settled_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER confirmed_collection', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_cod_receivables' AND COLUMN_NAME='deduction_total');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_cod_receivables ADD COLUMN deduction_total DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER settled_amount', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_cod_receivables' AND COLUMN_NAME='delivery_status');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_cod_receivables ADD COLUMN delivery_status VARCHAR(40) NOT NULL DEFAULT ''unknown'' AFTER deduction_total', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_cod_receivables' AND COLUMN_NAME='collection_status');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_cod_receivables ADD COLUMN collection_status VARCHAR(40) NOT NULL DEFAULT ''not_collected'' AFTER delivery_status', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_cod_receivables' AND COLUMN_NAME='settlement_status');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_cod_receivables ADD COLUMN settlement_status VARCHAR(40) NOT NULL DEFAULT ''unsettled'' AFTER collection_status', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_cod_receivables' AND COLUMN_NAME='last_settlement_reference');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_cod_receivables ADD COLUMN last_settlement_reference VARCHAR(80) NULL AFTER settlement_status', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_cod_receivables' AND COLUMN_NAME='last_settlement_date');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_cod_receivables ADD COLUMN last_settlement_date DATE NULL AFTER last_settlement_reference', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_cod_receivables' AND COLUMN_NAME='awb_number');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_cod_receivables ADD COLUMN awb_number VARCHAR(64) NULL AFTER last_settlement_date', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_cod_receivables' AND COLUMN_NAME='updated_at');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_cod_receivables ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Settlement batch extensions.
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_batches' AND COLUMN_NAME='settlement_date');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_batches ADD COLUMN settlement_date DATE NULL AFTER settlement_reference', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_batches' AND COLUMN_NAME='deduction_total');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_batches ADD COLUMN deduction_total DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER settlement_date', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_batches' AND COLUMN_NAME='gross_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_batches ADD COLUMN gross_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER deduction_total', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_batches' AND COLUMN_NAME='net_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_batches ADD COLUMN net_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER gross_amount', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_batches' AND COLUMN_NAME='import_batch_id');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_batches ADD COLUMN import_batch_id BIGINT UNSIGNED NULL AFTER status', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_batches' AND COLUMN_NAME='provider_format_verified');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_batches ADD COLUMN provider_format_verified TINYINT(1) NOT NULL DEFAULT 0 AFTER import_batch_id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Settlement entry extensions.
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_entries' AND COLUMN_NAME='order_id');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_entries ADD COLUMN order_id BIGINT UNSIGNED NULL AFTER awb_number', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_entries' AND COLUMN_NAME='order_number');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_entries ADD COLUMN order_number VARCHAR(40) NULL AFTER order_id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_entries' AND COLUMN_NAME='expected_cod_due');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_entries ADD COLUMN expected_cod_due DECIMAL(12,2) NULL AFTER order_number', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_entries' AND COLUMN_NAME='collected_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_entries ADD COLUMN collected_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER expected_cod_due', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_entries' AND COLUMN_NAME='deduction_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_entries ADD COLUMN deduction_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00 AFTER collected_amount', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_entries' AND COLUMN_NAME='entry_status');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_entries ADD COLUMN entry_status VARCHAR(40) NOT NULL DEFAULT ''pending'' AFTER bank_verified', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_entries' AND COLUMN_NAME='discrepancy_code');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_entries ADD COLUMN discrepancy_code VARCHAR(80) NULL AFTER entry_status', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Courier invoices additive.
SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='import_batch_id');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN import_batch_id BIGINT UNSIGNED NULL AFTER total_amount', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='invoice_date');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN invoice_date DATE NULL AFTER import_batch_id', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
