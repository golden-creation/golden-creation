-- Durable Delhivery cancellation operations.
-- Source only. Do not execute this file from the application startup path.
-- MySQL 8.0 compatible additive SQL. Existing order, payment, inventory,
-- shipment, and booking-attempt tables are not modified.
--
-- Migration compatibility is PROVISIONAL until gc_ci schema is verified
-- on the approved isolated identity. CREATE TABLE IF NOT EXISTS alone is
-- not proof that an existing table is compatible.
--
-- Prerequisites, verified read-only before any future execution:
--   DATABASE() is the approved isolated database.
--   delhivery_shipments exists.
--   delhivery_shipments.id is BIGINT UNSIGNED.
--   delhivery_shipments.awb_number is VARCHAR(40).
--   delhivery_shipments.booking_reference is VARCHAR(80).
--   admins.id is INT, used as owner_admin_id.
--   Existing InnoDB foreign-key support is available.
--
-- This file must not be executed against production, restore, or pilot databases.
-- Actual MySQL execution is a separately approved isolated step.
-- For production review, use the separately reviewable candidate:
--   delhivery-cancellation-migration-production-candidate.sql
-- (same DDL; different execution policy comments).

CREATE TABLE IF NOT EXISTS delhivery_cancellation_operations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  shipment_id BIGINT UNSIGNED NOT NULL,
  awb_number VARCHAR(40) NOT NULL,
  booking_reference VARCHAR(80) NOT NULL,
  owner_admin_id INT NOT NULL,
  operation_status VARCHAR(40) NOT NULL,
  provider_outcome VARCHAR(40) NULL,
  error_code VARCHAR(80) NULL,
  active_shipment_key BIGINT UNSIGNED
    GENERATED ALWAYS AS (
      CASE
        WHEN operation_status IN ('reserved', 'confirmed', 'reconciliation_required')
        THEN shipment_id
        ELSE NULL
      END
    ) STORED,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  resolved_at TIMESTAMP NULL DEFAULT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_cancellation_active (active_shipment_key),
  KEY idx_delhivery_cancellation_shipment (shipment_id, created_at),
  KEY idx_delhivery_cancellation_awb (awb_number),
  CONSTRAINT fk_delhivery_cancellation_shipment
    FOREIGN KEY (shipment_id) REFERENCES delhivery_shipments (id)
    ON DELETE RESTRICT
    ON UPDATE RESTRICT,
  CONSTRAINT chk_delhivery_cancellation_ids
    CHECK (shipment_id > 0 AND owner_admin_id > 0),
  CONSTRAINT chk_delhivery_cancellation_status
    CHECK (operation_status IN ('reserved', 'confirmed', 'rejected', 'reconciliation_required')),
  CONSTRAINT chk_delhivery_cancellation_active_status
    CHECK (
      (operation_status IN ('reserved', 'confirmed', 'reconciliation_required') AND active_shipment_key = shipment_id)
      OR (operation_status = 'rejected' AND active_shipment_key IS NULL)
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- A confirmed cancellation keeps the active key and continues to block a second
-- cancellation operation. Reserved and reconciliation_required also keep the key.
-- A rejected row releases the generated key only when the status is the rejected
-- value. Application release still requires a definitive verified rejection.
--
-- Post-migration verification, read-only, after a separately approved execution:
--   SHOW CREATE TABLE delhivery_cancellation_operations;
--   SHOW INDEX FROM delhivery_cancellation_operations;
--   Confirm PRIMARY KEY (id).
--   Confirm UNIQUE KEY uq_delhivery_cancellation_active (active_shipment_key).
--   Confirm KEY idx_delhivery_cancellation_shipment (shipment_id, created_at).
--   Confirm KEY idx_delhivery_cancellation_awb (awb_number).
--   Confirm FOREIGN KEY shipment_id -> delhivery_shipments(id) with RESTRICT.
--   Confirm CHECK constraints for positive ids, allowed statuses, and active key.
--   Confirm generated active_shipment_key is populated for reserved, confirmed,
--   and reconciliation_required, and NULL only for rejected.
--   If the table already existed, compare columns, indexes, and constraints
--   before treating the migration as successful. An incompatible existing
--   table is a failed verification, not an implicit success.
--
-- This source file does not claim MySQL migration success.
