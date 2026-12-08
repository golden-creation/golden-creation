-- Additive pickup and tracking storage. Replay-safe. Does not alter orders, payments, or inventory.

CREATE TABLE IF NOT EXISTS delhivery_pickup_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  request_reference VARCHAR(80) NOT NULL,
  pickup_location VARCHAR(120) NOT NULL,
  pickup_date DATE NOT NULL,
  pickup_time TIME NOT NULL,
  expected_package_count INT UNSIGNED NOT NULL,
  manifest_reference VARCHAR(80) NULL,
  provider_reference VARCHAR(80) NULL,
  request_status VARCHAR(40) NOT NULL,
  active_location_key VARCHAR(160)
    GENERATED ALWAYS AS (
      CASE WHEN request_status IN ('requested', 'reconciliation_required') THEN pickup_location ELSE NULL END
    ) STORED,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_pickup_reference (request_reference),
  UNIQUE KEY uq_delhivery_pickup_active_location (active_location_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delhivery_pickup_shipments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  pickup_request_id BIGINT UNSIGNED NOT NULL,
  shipment_id BIGINT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_pickup_shipment (pickup_request_id, shipment_id),
  CONSTRAINT fk_delhivery_pickup_shipment_request
    FOREIGN KEY (pickup_request_id) REFERENCES delhivery_pickup_requests(id),
  CONSTRAINT fk_delhivery_pickup_shipment
    FOREIGN KEY (shipment_id) REFERENCES delhivery_shipments(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delhivery_pickup_attempts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  pickup_request_id BIGINT UNSIGNED NOT NULL,
  attempt_status VARCHAR(40) NOT NULL,
  error_code VARCHAR(80) NULL,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_delhivery_pickup_attempt (pickup_request_id, created_at),
  CONSTRAINT fk_delhivery_pickup_attempt
    FOREIGN KEY (pickup_request_id) REFERENCES delhivery_pickup_requests(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delhivery_tracking_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  awb_number VARCHAR(40) NOT NULL,
  raw_status VARCHAR(80) NOT NULL,
  status_type VARCHAR(20) NOT NULL,
  scanned_at VARCHAR(40) NOT NULL,
  location VARCHAR(160) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_tracking_event (awb_number, scanned_at, raw_status, location),
  KEY idx_delhivery_tracking_awb (awb_number, scanned_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delhivery_scheduler_lock (
  lock_name VARCHAR(80) NOT NULL,
  owner_id VARCHAR(80) NOT NULL,
  expires_at DATETIME NOT NULL,
  PRIMARY KEY (lock_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delhivery_scheduler_runs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  lock_name VARCHAR(80) NOT NULL,
  owner_id VARCHAR(80) NOT NULL,
  status VARCHAR(40) NOT NULL,
  started_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TIMESTAMP NULL,
  PRIMARY KEY (id),
  KEY idx_delhivery_scheduler_lock (lock_name, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
