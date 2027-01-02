-- STEP 38-A / 38-B — Invoice charge-line AWB uniqueness correction.
-- MariaDB 10.11 / MySQL 8 compatible.
-- Source only. Do NOT execute against production without owner approval.
-- Apply with default mysql/mariadb client stop-on-error (never -f / --force).
-- Conflict preflight must abort the script; do not continue after ER_NO_SUCH_TABLE.
--
-- Defect:
--   UNIQUE KEY uq_delhivery_invoice_charge_line (invoice_id, charge_type, awb_number)
--   allows multiple rows when awb_number IS NULL (NULL ≠ NULL in unique indexes).
--
-- Design (no automatic delete/merge of financial rows):
--   1) Preflight: abort if any (invoice_id, charge_type) group would collide after
--      normalizing NULL and '' AWB keys together.
--   2) When safe, UPDATE remaining NULL awb_number → ''.
--   3) When still nullable, MODIFY awb_number to NOT NULL DEFAULT ''.
--   4) Idempotent: second apply is a no-op when already normalized.
--
-- Prerequisite: F78 finance reconciliation migration already applied.
-- Does NOT re-run F78. Does NOT touch wallet, COD, courier expense ledger rows,
-- accounts posting, notifications, booking, pickup, or Order 108 / AWB 48351010003194
-- business amounts (invoice charge-line uniqueness only).

SET @db := DATABASE();

-- Already corrected?
SET @nullable := (
  SELECT IS_NULLABLE
    FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = @db
     AND TABLE_NAME = 'delhivery_invoice_charge_lines'
     AND COLUMN_NAME = 'awb_number'
   LIMIT 1
);
SET @null_remaining := (
  SELECT COUNT(*)
    FROM delhivery_invoice_charge_lines
   WHERE awb_number IS NULL
);

-- Preflight: groups that would collide when NULL and '' share the same unique key.
-- Conflicting = more than one row per (invoice_id, charge_type, COALESCE(awb_number,'')).
SET @conflict_groups := (
  SELECT COUNT(*) FROM (
    SELECT invoice_id, charge_type, COALESCE(awb_number, '') AS awb_key, COUNT(*) AS c
      FROM delhivery_invoice_charge_lines
     GROUP BY invoice_id, charge_type, COALESCE(awb_number, '')
    HAVING c > 1
  ) x
);

-- Abort safely when conflicts exist — operator must resolve manually; no DELETE/MERGE.
-- SIGNAL cannot run inside PREPARE; reference a non-existent table so the client
-- stops with ER_NO_SUCH_TABLE before any UPDATE/ALTER mutates rows.
-- Error text includes F38A_ABORT_CONFLICTING_CHARGE_LINES:<count>.
SET @abort_sql := IF(
  @conflict_groups > 0,
  CONCAT(
    'SELECT * FROM `F38A_ABORT_CONFLICTING_CHARGE_LINES_',
    @conflict_groups,
    '`'
  ),
  'SELECT ''F38A_PREFLIGHT_OK'' AS f38a_preflight'
);
PREPARE abort_stmt FROM @abort_sql;
EXECUTE abort_stmt;
DEALLOCATE PREPARE abort_stmt;

-- Normalize NULL → '' only when preflight passed.
UPDATE delhivery_invoice_charge_lines
   SET awb_number = ''
 WHERE awb_number IS NULL;

-- Enforce NOT NULL DEFAULT '' when still nullable.
SET @nullable := (
  SELECT IS_NULLABLE
    FROM information_schema.COLUMNS
   WHERE TABLE_SCHEMA = @db
     AND TABLE_NAME = 'delhivery_invoice_charge_lines'
     AND COLUMN_NAME = 'awb_number'
   LIMIT 1
);
SET @sql := IF(
  @nullable = 'YES',
  'ALTER TABLE delhivery_invoice_charge_lines MODIFY COLUMN awb_number VARCHAR(64) NOT NULL DEFAULT ''''',
  'SELECT ''F38A_COLUMN_ALREADY_NOT_NULL'' AS f38a_status'
);
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SELECT 'F38A_MIGRATION_COMPLETE' AS f38a_status;
