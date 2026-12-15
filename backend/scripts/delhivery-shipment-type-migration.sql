-- Additive shipment_type column for delhivery_shipments.
-- MariaDB 10.11 / MySQL 8 compatible. Idempotent via information_schema.
-- Source only. Do not run from application startup.
-- Does not modify orders, payments, inventory, or booking-attempt tables.
--
-- Semantics:
--   forward  = outbound customer shipment (booking/cancellation path)
--   reverse  = return / reverse pickup lane
--   rto      = return-to-origin lane (when explicitly classified)
--   NULL     = unclassified historical or packing-only rows
--
-- Do NOT blindly backfill historical rows to 'forward'.
-- New booking reservations should write shipment_type = 'forward' in application code.
-- Cancellation is fail-closed until shipment_type is explicitly 'forward'.
--
-- Prerequisites (read-only before execution):
--   DATABASE() is the approved target (not executed here).
--   delhivery_shipments exists.
--   MariaDB 10.11 or MySQL 8 with InnoDB.
--
-- Preflight (read-only):
--   SELECT COUNT(*) FROM information_schema.COLUMNS
--    WHERE TABLE_SCHEMA = DATABASE()
--      AND TABLE_NAME = 'delhivery_shipments'
--      AND COLUMN_NAME = 'shipment_type';
--   Expect 0 before first apply, 1 after.
--   SELECT booking_status, COUNT(*) FROM delhivery_shipments GROUP BY booking_status;
--
-- Postflight (read-only):
--   Confirm COLUMN_TYPE / IS_NULLABLE for shipment_type.
--   Confirm no automatic mass update set every row to 'forward'.
--   SELECT shipment_type, COUNT(*) FROM delhivery_shipments GROUP BY shipment_type;
--   Expect existing rows NULL (or previously set values) until explicit owner-approved backfill.

SET @shipment_type_column := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'delhivery_shipments'
    AND COLUMN_NAME = 'shipment_type'
);

SET @shipment_type_sql := IF(
  @shipment_type_column = 0,
  'ALTER TABLE delhivery_shipments ADD COLUMN shipment_type VARCHAR(20) NULL DEFAULT NULL AFTER provider_status',
  'SELECT 1'
);

PREPARE shipment_type_stmt FROM @shipment_type_sql;
EXECUTE shipment_type_stmt;
DEALLOCATE PREPARE shipment_type_stmt;

SET @shipment_type_check := (
  SELECT COUNT(*)
  FROM information_schema.TABLE_CONSTRAINTS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'delhivery_shipments'
    AND CONSTRAINT_NAME = 'chk_delhivery_shipment_type'
);

-- Allowed values when set: forward, reverse, rto. NULL remains unclassified.
SET @shipment_type_check_sql := IF(
  @shipment_type_check = 0
    AND (
      SELECT COUNT(*)
      FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'delhivery_shipments'
        AND COLUMN_NAME = 'shipment_type'
    ) = 1,
  'ALTER TABLE delhivery_shipments ADD CONSTRAINT chk_delhivery_shipment_type CHECK (shipment_type IS NULL OR shipment_type IN (''forward'', ''reverse'', ''rto''))',
  'SELECT 1'
);

PREPARE shipment_type_check_stmt FROM @shipment_type_check_sql;
EXECUTE shipment_type_check_stmt;
DEALLOCATE PREPARE shipment_type_check_stmt;

-- Optional owner-approved backfill is intentionally omitted from this file.
-- Example (DO NOT RUN unless separately approved after row review):
--   UPDATE delhivery_shipments
--      SET shipment_type = 'forward'
--    WHERE booking_status = 'booked'
--      AND awb_number IS NOT NULL
--      AND shipment_type IS NULL
--      AND id IN (...owner-reviewed ids...);
