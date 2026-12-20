-- Golden Creation Packaging Master rollback.
-- DO NOT EXECUTE unless separately authorized after a fresh backup
-- and after checkout flags are confirmed closed.
-- Drops only the four packaging tables and their append-only triggers.

DROP TRIGGER IF EXISTS packaging_audit_log_no_update;
DROP TRIGGER IF EXISTS packaging_audit_log_no_delete;

DROP TABLE IF EXISTS packaging_audit_log;
DROP TABLE IF EXISTS packaging_sku_eligibility;
DROP TABLE IF EXISTS packaging_measurement_history;
DROP TABLE IF EXISTS packaging_master;
