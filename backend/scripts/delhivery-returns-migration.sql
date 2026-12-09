-- Additive NDR, RTO, and reverse-pickup records. Replay-safe. Does not alter orders, payments, or inventory.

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
