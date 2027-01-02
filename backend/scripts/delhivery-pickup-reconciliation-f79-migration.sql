-- STEP 29-F79 additive pickup reconciliation audit columns.
-- MariaDB 10.11 / MySQL 8 compatible. Idempotent via information_schema.
-- Source only. Do not run from application startup.
-- Do NOT execute against production from Cursor without owner approval.
--
-- Why required:
--   Durable manual reconciliation of uncertain pickup requests (e.g. id 1) needs
--   audited outcome, evidence type/ref, reason, reconciler identity and timestamp
--   without deleting request/attempt history. Attempt rows also need a sanitized
--   provider_detail column for diagnostics (tokens/PII stripped in application).
--
-- Prerequisite: delhivery-tracking-migration.sql (pickup_requests / attempts exist).
-- Safety: additive NULL columns only. No DROP, no historical backfill, no claim release.

SET @db := DATABASE();

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_pickup_requests' AND COLUMN_NAME='reconciliation_outcome');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_pickup_requests ADD COLUMN reconciliation_outcome VARCHAR(40) NULL AFTER request_status', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_pickup_requests' AND COLUMN_NAME='reconciliation_evidence_type');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_pickup_requests ADD COLUMN reconciliation_evidence_type VARCHAR(40) NULL AFTER reconciliation_outcome', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_pickup_requests' AND COLUMN_NAME='reconciliation_evidence_ref');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_pickup_requests ADD COLUMN reconciliation_evidence_ref VARCHAR(160) NULL AFTER reconciliation_evidence_type', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_pickup_requests' AND COLUMN_NAME='reconciliation_reason');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_pickup_requests ADD COLUMN reconciliation_reason VARCHAR(255) NULL AFTER reconciliation_evidence_ref', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_pickup_requests' AND COLUMN_NAME='reconciled_by');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_pickup_requests ADD COLUMN reconciled_by INT NULL AFTER reconciliation_reason', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_pickup_requests' AND COLUMN_NAME='reconciled_at');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_pickup_requests ADD COLUMN reconciled_at TIMESTAMP NULL AFTER reconciled_by', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;

SET @col := (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=@db AND TABLE_NAME='delhivery_pickup_attempts' AND COLUMN_NAME='provider_detail');
SET @sql := IF(@col=0, 'ALTER TABLE delhivery_pickup_attempts ADD COLUMN provider_detail VARCHAR(240) NULL AFTER error_code', 'SELECT 1');
PREPARE s FROM @sql; EXECUTE s; DEALLOCATE PREPARE s;
