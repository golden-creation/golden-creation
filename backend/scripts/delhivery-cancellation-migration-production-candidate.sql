-- PRODUCTION CANDIDATE — separately reviewable Delhivery cancellation schema.
-- Preserves the isolated-only source file:
--   backend/scripts/delhivery-cancellation-migration.sql
-- This candidate is NOT executed by application startup.
-- Do not run until a separate owner approval names this exact file.
-- Compatible with MariaDB 10.11 and MySQL 8 InnoDB.
--
-- Relationship to isolated migration:
--   DDL matches delhivery-cancellation-migration.sql (unique active key,
--   FK RESTRICT, CHECK constraints). Only the execution policy comments differ.
--
-- Prerequisites (read-only before any future execution):
--   Fresh verified production backup exists.
--   DATABASE() is the approved production schema under change control.
--   delhivery_shipments exists with id BIGINT UNSIGNED.
--   delhivery_shipments.awb_number VARCHAR(40), booking_reference VARCHAR(80).
--   Prefer applying delhivery-shipment-type-migration.sql first so cancellation
--   SELECTs that read shipment_type do not fail.
--   Effective cancellation remains OFF until a later runtime-flag approval.
--   Source readiness alone does not authorize production cancellation.
--
-- Preflight:
--   SELECT COUNT(*) FROM information_schema.TABLES
--    WHERE TABLE_SCHEMA = DATABASE()
--      AND TABLE_NAME = 'delhivery_cancellation_operations';
--   Expect 0 before first create.
--
-- Postflight:
--   SHOW CREATE TABLE delhivery_cancellation_operations;
--   Confirm UNIQUE KEY uq_delhivery_cancellation_active (active_shipment_key).
--   Confirm FK shipment_id -> delhivery_shipments(id) ON DELETE/UPDATE RESTRICT.
--   Confirm CHECK constraints for ids, statuses, and active key.
--   Confirm generated active_shipment_key behavior for reserved/confirmed/
--   reconciliation_required vs rejected.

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

-- A confirmed cancellation keeps the active key and blocks a second cancellation.
-- Reserved and reconciliation_required also keep the key.
-- Rejected releases the generated key. Application release still requires a
-- definitive verified rejection. Effective cancellation stays OFF until a
-- separate runtime activation approval.
