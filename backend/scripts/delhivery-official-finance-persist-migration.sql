-- Official Delhivery finance persistence support. Additive and replay-safe on MySQL 8 and MariaDB 10.11.
-- Prerequisites: F78, then F38-A, then delhivery-finance-official-format-migration.sql.
-- Source only. Do not run from application startup. Apply only after owner approval.
-- No backfill, no data rewrite, and no accounts posting.

CREATE TABLE IF NOT EXISTS delhivery_official_expense_ledger (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  ledger_identity VARCHAR(191) NOT NULL,
  source_kind VARCHAR(40) NOT NULL,
  source_reference VARCHAR(80) NOT NULL,
  direction VARCHAR(20) NOT NULL,
  category VARCHAR(40) NOT NULL,
  awb_number VARCHAR(64) NOT NULL DEFAULT '',
  order_id BIGINT UNSIGNED NULL,
  order_number VARCHAR(40) NULL,
  taxable_amount DECIMAL(12,2) NOT NULL,
  gst_amount DECIMAL(12,2) NOT NULL,
  total_amount DECIMAL(12,2) NOT NULL,
  import_batch_id BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_official_ledger_identity (ledger_identity),
  KEY idx_delhivery_official_ledger_awb (awb_number),
  KEY idx_delhivery_official_ledger_source (source_kind, source_reference)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS delhivery_official_overlap_resolutions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  memo_number VARCHAR(80) NOT NULL,
  wallet_reference VARCHAR(80) NOT NULL,
  evidence_basis VARCHAR(60) NOT NULL,
  evidence_note VARCHAR(255) NOT NULL DEFAULT '',
  actor_admin_id BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_official_overlap_memo (memo_number),
  UNIQUE KEY uq_delhivery_official_overlap_wallet (wallet_reference)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
