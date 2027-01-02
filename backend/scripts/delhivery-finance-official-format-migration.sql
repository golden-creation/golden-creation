-- Official Delhivery finance format storage. Additive and replay-safe on MySQL 8 and MariaDB 10.11.
-- Prerequisites: delhivery-finance-reconciliation-f78-migration.sql, then
-- delhivery-invoice-charge-line-awb-unique-f38a-migration.sql.
-- Source only. Do not run from application startup. Apply only after owner approval.
-- Extends the existing invoice and settlement tables. No backfill and no data changes.
-- The charge line unique key gains provider_line_id in one statement, so several VAS
-- messages on one AWB can coexist. Existing rows keep '' and stay unique as before.

SET @db := DATABASE();

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='invoice_kind');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN invoice_kind VARCHAR(40) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='taxable_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN taxable_amount DECIMAL(12,2) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='cgst_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN cgst_amount DECIMAL(12,2) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='sgst_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN sgst_amount DECIMAL(12,2) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='igst_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN igst_amount DECIMAL(12,2) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='source_taxable_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN source_taxable_amount DECIMAL(12,2) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='source_cgst_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN source_cgst_amount DECIMAL(12,2) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='source_sgst_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN source_sgst_amount DECIMAL(12,2) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='source_igst_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN source_igst_amount DECIMAL(12,2) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='source_total_amount');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN source_total_amount DECIMAL(12,2) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='rounding_difference');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN rounding_difference DECIMAL(12,2) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='reconciliation_status');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN reconciliation_status VARCHAR(40) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='source_csv_sha256');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN source_csv_sha256 CHAR(64) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_courier_invoices' AND COLUMN_NAME='source_pdf_sha256');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_courier_invoices ADD COLUMN source_pdf_sha256 CHAR(64) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_invoice_charge_lines' AND COLUMN_NAME='provider_line_id');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_invoice_charge_lines ADD COLUMN provider_line_id VARCHAR(100) NOT NULL DEFAULT ''''', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_invoice_charge_lines' AND COLUMN_NAME='charge_category');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_invoice_charge_lines ADD COLUMN charge_category VARCHAR(40) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_invoice_charge_lines' AND COLUMN_NAME='source_column');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_invoice_charge_lines ADD COLUMN source_column VARCHAR(40) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_invoice_charge_lines' AND COLUMN_NAME='source_row');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_invoice_charge_lines ADD COLUMN source_row INT UNSIGNED NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_invoice_charge_lines' AND COLUMN_NAME='order_id');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_invoice_charge_lines ADD COLUMN order_id BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_batches' AND COLUMN_NAME='provider_status');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_batches ADD COLUMN provider_status VARCHAR(40) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_batches' AND COLUMN_NAME='provider_transaction_id');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_batches ADD COLUMN provider_transaction_id VARCHAR(80) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_batches' AND COLUMN_NAME='metadata_source');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_batches ADD COLUMN metadata_source VARCHAR(40) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_batches' AND COLUMN_NAME='source_csv_sha256');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_batches ADD COLUMN source_csv_sha256 CHAR(64) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_settlement_entries' AND COLUMN_NAME='provider_order_reference');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_settlement_entries ADD COLUMN provider_order_reference VARCHAR(80) NULL', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @idx := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_invoice_charge_lines' AND INDEX_NAME='uq_delhivery_invoice_charge_identity');
SET @old := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_invoice_charge_lines' AND INDEX_NAME='uq_delhivery_invoice_charge_line');
SET @sql := IF(@idx>0, 'SELECT 1', IF(@old>0,
  'ALTER TABLE delhivery_invoice_charge_lines DROP INDEX uq_delhivery_invoice_charge_line, ADD UNIQUE KEY uq_delhivery_invoice_charge_identity (invoice_id, charge_type, awb_number, provider_line_id)',
  'ALTER TABLE delhivery_invoice_charge_lines ADD UNIQUE KEY uq_delhivery_invoice_charge_identity (invoice_id, charge_type, awb_number, provider_line_id)'));
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @idx := (SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_invoice_charge_lines' AND INDEX_NAME='idx_delhivery_invoice_charge_provider');
SET @sql := IF(@idx=0, 'ALTER TABLE delhivery_invoice_charge_lines ADD KEY idx_delhivery_invoice_charge_provider (provider_line_id)', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

-- Source amounts of each CSV row, exactly as issued.
CREATE TABLE IF NOT EXISTS delhivery_invoice_source_rows (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_id BIGINT UNSIGNED NOT NULL,
  source_row INT UNSIGNED NOT NULL,
  awb_number VARCHAR(64) NOT NULL,
  provider_line_id VARCHAR(100) NOT NULL DEFAULT '',
  provider_order_reference VARCHAR(80) NULL,
  provider_channel VARCHAR(40) NULL,
  provider_status VARCHAR(40) NULL,
  provider_timestamp VARCHAR(40) NULL,
  provider_charge_vas DECIMAL(12,2) NULL,
  taxable_amount DECIMAL(12,2) NOT NULL,
  cgst_amount DECIMAL(12,2) NOT NULL,
  sgst_amount DECIMAL(12,2) NOT NULL,
  igst_amount DECIMAL(12,2) NOT NULL,
  total_amount DECIMAL(12,2) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_invoice_source_row (invoice_id, source_row)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS delhivery_invoice_rounding_differences (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_id BIGINT UNSIGNED NOT NULL,
  scope VARCHAR(20) NOT NULL,
  field_name VARCHAR(20) NOT NULL,
  source_row INT UNSIGNED NOT NULL DEFAULT 0,
  stated_amount DECIMAL(12,2) NOT NULL,
  compared_amount DECIMAL(12,2) NOT NULL,
  difference_amount DECIMAL(12,2) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_invoice_rounding (invoice_id, scope, field_name, source_row)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS delhivery_finance_notes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  memo_number VARCHAR(80) NOT NULL,
  note_type VARCHAR(20) NOT NULL,
  classification VARCHAR(60) NOT NULL,
  document_title VARCHAR(80) NOT NULL,
  note_date DATE NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  amount_basis VARCHAR(20) NOT NULL,
  gst_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  reason VARCHAR(500) NOT NULL,
  referenced_document VARCHAR(80) NULL,
  source_reference VARCHAR(120) NULL,
  awb_number VARCHAR(64) NULL,
  wallet_match_status VARCHAR(40) NOT NULL,
  wallet_reference VARCHAR(80) NULL,
  wallet_match_verified TINYINT(1) NOT NULL DEFAULT 0,
  source_pdf_sha256 CHAR(64) NULL,
  import_batch_id BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_finance_note_memo (memo_number),
  UNIQUE KEY uq_delhivery_finance_note_wallet (wallet_reference)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
