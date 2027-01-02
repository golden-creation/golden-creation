-- Additive orders shipping snapshot columns for MariaDB 10.11.
-- Required by GET /api/admin/orders/:id. Not applied by deploy.sh.
--
-- Each ALTER commits immediately. MariaDB DDL cannot be rolled back inside a
-- transaction. A failure after one column leaves that column in place. Run
-- this file again; a matching column is left unchanged.
--
-- Existing orders receive NULL. This file does not UPDATE or backfill
-- shipping_mode, courier charges, payment amounts, shipping_fee, stock, or
-- fulfilment status. NULL is missing history, not a zero charge or Surface.
--
-- Run only after owner approval, against goldencreation_db, with the client
-- stopping on the first error. Do not use --force.
--
-- Definitions:
--   shipping_mode ENUM('surface','express') NULL
--     same values as delhivery_shipments.shipping_mode, nullable for history
--   estimated_courier_charge DECIMAL(12,2) NULL
--   shipping_contribution DECIMAL(12,2) NULL
--   shipping_coupon_discount DECIMAL(12,2) NULL
--   shipping_threshold DECIMAL(12,2) NULL
--   shipping_cap DECIMAL(12,2) NULL
--     same scale as delhivery_shipments.estimated_courier_cost
--
-- An existing column with a different type, nullability, or default aborts
-- that step by selecting an unknown sentinel. It is not altered in place.

SET @shipping_mode_present := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND COLUMN_NAME = 'shipping_mode'
);
SET @shipping_mode_match := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND COLUMN_NAME = 'shipping_mode'
    AND COLUMN_TYPE = 'enum(''surface'',''express'')'
    AND IS_NULLABLE = 'YES'
    AND (COLUMN_DEFAULT IS NULL OR COLUMN_DEFAULT = 'NULL')
);
SET @shipping_mode_sql := IF(
  @shipping_mode_present = 0,
  'ALTER TABLE orders ADD COLUMN shipping_mode ENUM(''surface'',''express'') NULL AFTER shipping_fee',
  IF(@shipping_mode_match = 1, 'SELECT 1', 'SELECT incompatible_orders_shipping_mode')
);
PREPARE order_shipping_mode_stmt FROM @shipping_mode_sql;
EXECUTE order_shipping_mode_stmt;
DEALLOCATE PREPARE order_shipping_mode_stmt;

SET @estimated_courier_charge_present := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND COLUMN_NAME = 'estimated_courier_charge'
);
SET @estimated_courier_charge_match := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND COLUMN_NAME = 'estimated_courier_charge'
    AND COLUMN_TYPE = 'decimal(12,2)'
    AND IS_NULLABLE = 'YES'
    AND (COLUMN_DEFAULT IS NULL OR COLUMN_DEFAULT = 'NULL')
);
SET @estimated_courier_charge_sql := IF(
  @estimated_courier_charge_present = 0,
  'ALTER TABLE orders ADD COLUMN estimated_courier_charge DECIMAL(12,2) NULL AFTER shipping_mode',
  IF(@estimated_courier_charge_match = 1, 'SELECT 1', 'SELECT incompatible_orders_estimated_courier_charge')
);
PREPARE order_estimated_courier_charge_stmt FROM @estimated_courier_charge_sql;
EXECUTE order_estimated_courier_charge_stmt;
DEALLOCATE PREPARE order_estimated_courier_charge_stmt;

SET @shipping_contribution_present := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND COLUMN_NAME = 'shipping_contribution'
);
SET @shipping_contribution_match := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND COLUMN_NAME = 'shipping_contribution'
    AND COLUMN_TYPE = 'decimal(12,2)'
    AND IS_NULLABLE = 'YES'
    AND (COLUMN_DEFAULT IS NULL OR COLUMN_DEFAULT = 'NULL')
);
SET @shipping_contribution_sql := IF(
  @shipping_contribution_present = 0,
  'ALTER TABLE orders ADD COLUMN shipping_contribution DECIMAL(12,2) NULL AFTER estimated_courier_charge',
  IF(@shipping_contribution_match = 1, 'SELECT 1', 'SELECT incompatible_orders_shipping_contribution')
);
PREPARE order_shipping_contribution_stmt FROM @shipping_contribution_sql;
EXECUTE order_shipping_contribution_stmt;
DEALLOCATE PREPARE order_shipping_contribution_stmt;

SET @shipping_coupon_discount_present := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND COLUMN_NAME = 'shipping_coupon_discount'
);
SET @shipping_coupon_discount_match := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND COLUMN_NAME = 'shipping_coupon_discount'
    AND COLUMN_TYPE = 'decimal(12,2)'
    AND IS_NULLABLE = 'YES'
    AND (COLUMN_DEFAULT IS NULL OR COLUMN_DEFAULT = 'NULL')
);
SET @shipping_coupon_discount_sql := IF(
  @shipping_coupon_discount_present = 0,
  'ALTER TABLE orders ADD COLUMN shipping_coupon_discount DECIMAL(12,2) NULL AFTER shipping_contribution',
  IF(@shipping_coupon_discount_match = 1, 'SELECT 1', 'SELECT incompatible_orders_shipping_coupon_discount')
);
PREPARE order_shipping_coupon_discount_stmt FROM @shipping_coupon_discount_sql;
EXECUTE order_shipping_coupon_discount_stmt;
DEALLOCATE PREPARE order_shipping_coupon_discount_stmt;

SET @shipping_threshold_present := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND COLUMN_NAME = 'shipping_threshold'
);
SET @shipping_threshold_match := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND COLUMN_NAME = 'shipping_threshold'
    AND COLUMN_TYPE = 'decimal(12,2)'
    AND IS_NULLABLE = 'YES'
    AND (COLUMN_DEFAULT IS NULL OR COLUMN_DEFAULT = 'NULL')
);
SET @shipping_threshold_sql := IF(
  @shipping_threshold_present = 0,
  'ALTER TABLE orders ADD COLUMN shipping_threshold DECIMAL(12,2) NULL AFTER shipping_coupon_discount',
  IF(@shipping_threshold_match = 1, 'SELECT 1', 'SELECT incompatible_orders_shipping_threshold')
);
PREPARE order_shipping_threshold_stmt FROM @shipping_threshold_sql;
EXECUTE order_shipping_threshold_stmt;
DEALLOCATE PREPARE order_shipping_threshold_stmt;

SET @shipping_cap_present := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND COLUMN_NAME = 'shipping_cap'
);
SET @shipping_cap_match := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND COLUMN_NAME = 'shipping_cap'
    AND COLUMN_TYPE = 'decimal(12,2)'
    AND IS_NULLABLE = 'YES'
    AND (COLUMN_DEFAULT IS NULL OR COLUMN_DEFAULT = 'NULL')
);
SET @shipping_cap_sql := IF(
  @shipping_cap_present = 0,
  'ALTER TABLE orders ADD COLUMN shipping_cap DECIMAL(12,2) NULL AFTER shipping_threshold',
  IF(@shipping_cap_match = 1, 'SELECT 1', 'SELECT incompatible_orders_shipping_cap')
);
PREPARE order_shipping_cap_stmt FROM @shipping_cap_sql;
EXECUTE order_shipping_cap_stmt;
DEALLOCATE PREPARE order_shipping_cap_stmt;
