-- Additive Delhivery shipment storage. Replay-safe on MySQL 8 and MariaDB 10.11.
-- Does not alter orders, payments, inventory, or customer shipping rules.

CREATE TABLE IF NOT EXISTS delhivery_shipments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  order_id INT NOT NULL,
  order_number VARCHAR(40) NOT NULL,
  booking_reference VARCHAR(80) NOT NULL,
  awb_number VARCHAR(40) NULL,
  parcel_reference VARCHAR(40) NOT NULL,
  provider VARCHAR(40) NOT NULL DEFAULT 'delhivery',
  shipping_mode ENUM('surface','express') NOT NULL,
  payment_mode ENUM('prepaid','cod') NOT NULL,
  cod_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  pickup_location VARCHAR(120) NOT NULL,
  packed_weight_grams INT UNSIGNED NOT NULL,
  length_cm DECIMAL(10,2) NOT NULL,
  width_cm DECIMAL(10,2) NOT NULL,
  height_cm DECIMAL(10,2) NOT NULL,
  estimated_courier_cost DECIMAL(12,2) NULL,
  actual_courier_cost DECIMAL(12,2) NULL,
  booking_status VARCHAR(40) NOT NULL,
  provider_status VARCHAR(80) NULL,
  shipment_type VARCHAR(20) NULL DEFAULT NULL,
  active_parcel_key VARCHAR(120)
    GENERATED ALWAYS AS (
      CASE
        WHEN booking_status IN ('booking_pending', 'booked', 'reconciliation_required')
        THEN CONCAT(order_id, ':', parcel_reference)
        ELSE NULL
      END
    ) STORED,
  created_by INT NULL,
  updated_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_booking_reference (booking_reference),
  UNIQUE KEY uq_delhivery_awb (awb_number),
  UNIQUE KEY uq_delhivery_active_parcel (active_parcel_key),
  KEY idx_delhivery_shipment_order (order_id, order_number)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS delhivery_booking_attempts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  shipment_id BIGINT UNSIGNED NOT NULL,
  attempt_status VARCHAR(40) NOT NULL,
  provider_reference VARCHAR(80) NULL,
  error_code VARCHAR(80) NULL,
  created_by INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_delhivery_attempt_shipment (shipment_id, created_at),
  CONSTRAINT fk_delhivery_attempt_shipment
    FOREIGN KEY (shipment_id) REFERENCES delhivery_shipments(id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
