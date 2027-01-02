-- Additive payment_settings columns for checkout packaging allowance.
-- MySQL 8.0.46 rejects ADD COLUMN IF NOT EXISTS.
-- Not applied by deploy.sh. Run only after owner approval.
--
-- Defaults: 10 percent of total product weight, minimum 50 grams.
-- Existing payment_settings rows receive the defaults.
-- This file does not UPDATE or ALTER historical orders.

SET @packaging_allowance_percent_present := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'payment_settings'
    AND COLUMN_NAME = 'packaging_allowance_percent'
);
SET @packaging_allowance_percent_match := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'payment_settings'
    AND COLUMN_NAME = 'packaging_allowance_percent'
    AND COLUMN_TYPE = 'decimal(5,2)'
    AND IS_NULLABLE = 'NO'
    AND COLUMN_DEFAULT = '10.00'
);
SET @packaging_allowance_percent_sql := IF(
  @packaging_allowance_percent_present = 0,
  'ALTER TABLE payment_settings ADD COLUMN packaging_allowance_percent DECIMAL(5,2) NOT NULL DEFAULT 10.00',
  IF(@packaging_allowance_percent_match = 1, 'SELECT 1', 'SELECT incompatible_payment_settings_packaging_allowance_percent')
);
PREPARE packaging_allowance_percent_stmt FROM @packaging_allowance_percent_sql;
EXECUTE packaging_allowance_percent_stmt;
DEALLOCATE PREPARE packaging_allowance_percent_stmt;

SET @packaging_allowance_minimum_grams_present := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'payment_settings'
    AND COLUMN_NAME = 'packaging_allowance_minimum_grams'
);
SET @packaging_allowance_minimum_grams_match := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'payment_settings'
    AND COLUMN_NAME = 'packaging_allowance_minimum_grams'
    AND COLUMN_TYPE = 'decimal(10,3)'
    AND IS_NULLABLE = 'NO'
    AND COLUMN_DEFAULT = '50.000'
);
SET @packaging_allowance_minimum_grams_sql := IF(
  @packaging_allowance_minimum_grams_present = 0,
  'ALTER TABLE payment_settings ADD COLUMN packaging_allowance_minimum_grams DECIMAL(10,3) NOT NULL DEFAULT 50.000',
  IF(@packaging_allowance_minimum_grams_match = 1, 'SELECT 1', 'SELECT incompatible_payment_settings_packaging_allowance_minimum_grams')
);
PREPARE packaging_allowance_minimum_grams_stmt FROM @packaging_allowance_minimum_grams_sql;
EXECUTE packaging_allowance_minimum_grams_stmt;
DEALLOCATE PREPARE packaging_allowance_minimum_grams_stmt;
