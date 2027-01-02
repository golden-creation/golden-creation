-- Read-only B107–B112 schema compatibility checklist for MariaDB 10.11.
-- Do not execute DML/DDL from this file. Use as operator checklist / copy-paste
-- SELECT statements under separate approval.
--
-- Recommended migration order for Delhivery (additive):
--   1. delhivery-shipment-migration.sql          (greenfield table create)
--   2. delhivery-shipment-type-migration.sql     (existing DBs missing shipment_type)
--   3. delhivery-manifest-migration.sql
--   4. delhivery-tracking-migration.sql          (events + scheduler_lock)
--   5. delhivery-returns-migration.sql
--   6. delhivery-accounts-migration.sql
--   7. delhivery-courier-expense-migration.sql
--   8. delhivery-policy-migration.sql
--   9. delhivery-lifecycle-migration.sql         (notification outbox)
--  10. delhivery-cancellation-migration-production-candidate.sql
--      (separate approval; isolated file remains non-production)
--  11. shipping-contribution-migration.sql
--  12. order-shipping-snapshot-migration.sql
--  13. delhivery-parcel-expense-migration.sql
--  14. packaging-master-migration.sql            (as required)
--  15. payment-policy-migration.sql / admin-audit-migration.sql
--      only after isolated DB verification of skipped tests
--
-- Startup behavior:
--   Application startup does not auto-apply these SQL files.
--   Missing shipment_type breaks cancellation SELECT until migration 2.
--   Missing delhivery_cancellation_operations blocks durable cancellation
--   persistence until migration 10; execution gate remains false.

-- Tables
SELECT TABLE_NAME
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME IN (
     'delhivery_shipments',
     'delhivery_booking_attempts',
     'delhivery_pickup_requests',
     'delhivery_tracking_events',
     'delhivery_scheduler_lock',
     'delhivery_notification_outbox',
     'delhivery_cancellation_operations',
     'delhivery_manifests',
     'packaging_master'
   )
 ORDER BY TABLE_NAME;

-- Critical columns on delhivery_shipments
SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'delhivery_shipments'
   AND COLUMN_NAME IN (
     'id', 'order_id', 'awb_number', 'booking_reference', 'booking_status',
     'provider_status', 'shipment_type', 'packed_weight_grams',
     'length_cm', 'width_cm', 'height_cm', 'active_parcel_key'
   )
 ORDER BY ORDINAL_POSITION;

-- shipment_type distribution (must not imply blind forward backfill)
SELECT shipment_type, booking_status, COUNT(*) AS rows_n
  FROM delhivery_shipments
 GROUP BY shipment_type, booking_status
 ORDER BY booking_status, shipment_type;

-- Cancellation uniqueness / FK presence
SELECT CONSTRAINT_NAME, CONSTRAINT_TYPE
  FROM information_schema.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'delhivery_cancellation_operations'
 ORDER BY CONSTRAINT_NAME;
