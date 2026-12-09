CREATE TABLE IF NOT EXISTS delhivery_cod_receivables (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id BIGINT UNSIGNED NOT NULL,
  stored_cod_due DECIMAL(12,2) NOT NULL,
  expected_collection DECIMAL(12,2) NOT NULL,
  status VARCHAR(40) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_cod_order (order_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS delhivery_settlement_batches (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  settlement_reference VARCHAR(80) NOT NULL,
  status VARCHAR(40) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_settlement_reference (settlement_reference)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS delhivery_settlement_entries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  batch_id BIGINT UNSIGNED NOT NULL,
  awb_number VARCHAR(40) NOT NULL,
  remittance_amount DECIMAL(12,2) NOT NULL,
  utr_reference VARCHAR(80) NULL,
  bank_verified TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_settlement_awb (batch_id, awb_number),
  CONSTRAINT fk_delhivery_settlement_batch FOREIGN KEY (batch_id) REFERENCES delhivery_settlement_batches (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS delhivery_courier_invoices (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_reference VARCHAR(80) NOT NULL,
  gst_amount DECIMAL(12,2) NOT NULL DEFAULT 0,
  total_amount DECIMAL(12,2) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_invoice_reference (invoice_reference)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS delhivery_courier_expenses (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  invoice_id BIGINT UNSIGNED NOT NULL,
  charge_type VARCHAR(40) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_expense_line (invoice_id, charge_type),
  CONSTRAINT fk_delhivery_expense_invoice FOREIGN KEY (invoice_id) REFERENCES delhivery_courier_invoices (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS delhivery_wallet_transactions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  wallet_reference VARCHAR(80) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_wallet_reference (wallet_reference)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS delhivery_finance_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  event_type VARCHAR(40) NOT NULL,
  reference_key VARCHAR(120) NOT NULL,
  actor_admin_id BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_delhivery_finance_reference (reference_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
