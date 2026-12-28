-- Pickup claim-scope migration: facility + IST pickup date uniqueness.
-- MariaDB 10.11 / MySQL 8 compatible. Idempotent via information_schema.
-- Source only. Do not run from application startup.
-- Do NOT execute against production from Cursor without owner approval.
--
-- Why required:
--   The original unique key uq_delhivery_pickup_active_location allows only one
--   open pickup per facility. Held request 1 (order 108 / PU-1797419946890-1)
--   therefore blocks every later pickup at the same warehouse, including a
--   different IST date. Official Delhivery pickup creation is scoped to
--   pickup_location + pickup_date; pickup_time is required on the request but
--   is not the uniqueness window. A second request for the same warehouse on
--   the same day is allowed only after the existing request is closed.
--
-- Safety:
--   Preserves every pickup request, attempt, shipment link, status and claim.
--   Does not release, overwrite, delete, retry or reconcile request 1.
--   Detects unknown request_status values and overlapping facility+date claims
--   before changing indexes. Replaces facility-only uniqueness with
--   facility+IST-date uniqueness. Pickup time is stored and sent, not keyed.
--
-- Rollback (only before any later active claim exists for the same facility):
--   1. Confirm at most one requested/reconciliation_required row per pickup_location.
--   2. Recreate UNIQUE KEY uq_delhivery_pickup_active_location (active_location_key).
--   3. Drop UNIQUE KEY uq_delhivery_pickup_active_facility_date.
--   4. Drop COLUMN active_facility_date_key.
--   After a later-date claim exists, restoring facility-only uniqueness fails
--   and must not be forced.

SET @db := DATABASE();

DROP TEMPORARY TABLE IF EXISTS delhivery_pickup_claim_scope_guard;
CREATE TEMPORARY TABLE delhivery_pickup_claim_scope_guard (
  guard_name VARCHAR(40) NOT NULL PRIMARY KEY,
  conflict_count INT NOT NULL,
  CONSTRAINT chk_delhivery_pickup_claim_scope_conflict CHECK (conflict_count = 0)
);

INSERT INTO delhivery_pickup_claim_scope_guard (guard_name, conflict_count)
SELECT 'unknown_status', COUNT(*)
  FROM delhivery_pickup_requests
 WHERE request_status NOT IN ('requested', 'reconciliation_required', 'failed', 'resolved_absent');

INSERT INTO delhivery_pickup_claim_scope_guard (guard_name, conflict_count)
SELECT 'facility_date_overlap', COUNT(*)
  FROM (
    SELECT pickup_location, pickup_date
      FROM delhivery_pickup_requests
     WHERE request_status IN ('requested', 'reconciliation_required')
     GROUP BY pickup_location, pickup_date
    HAVING COUNT(*) > 1
  ) overlapping_claims;

INSERT INTO delhivery_pickup_claim_scope_guard (guard_name, conflict_count)
SELECT 'missing_scope', COUNT(*)
  FROM delhivery_pickup_requests
 WHERE pickup_location IS NULL
    OR TRIM(pickup_location) = ''
    OR pickup_date IS NULL;

SET @col := (
  SELECT COUNT(*) FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_pickup_requests'
     AND COLUMN_NAME='active_facility_date_key'
);
SET @sql := IF(
  @col=0,
  'ALTER TABLE delhivery_pickup_requests ADD COLUMN active_facility_date_key VARCHAR(160) GENERATED ALWAYS AS (CASE WHEN request_status IN (''requested'', ''reconciliation_required'') THEN CONCAT(pickup_location, ''|'', pickup_date) ELSE NULL END) STORED',
  'SELECT 1'
);
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @idx := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_pickup_requests'
     AND INDEX_NAME='uq_delhivery_pickup_active_facility_date'
);
SET @sql := IF(
  @idx=0,
  'ALTER TABLE delhivery_pickup_requests ADD UNIQUE KEY uq_delhivery_pickup_active_facility_date (active_facility_date_key)',
  'SELECT 1'
);
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @old := (
  SELECT COUNT(*) FROM information_schema.STATISTICS
   WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_pickup_requests'
     AND INDEX_NAME='uq_delhivery_pickup_active_location'
);
SET @sql := IF(
  @old>0,
  'ALTER TABLE delhivery_pickup_requests DROP INDEX uq_delhivery_pickup_active_location',
  'SELECT 1'
);
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

DROP TEMPORARY TABLE IF EXISTS delhivery_pickup_claim_scope_guard;
