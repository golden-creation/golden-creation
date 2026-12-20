-- Rollback for order-shipping-snapshot-migration.sql. MariaDB 10.11.
-- Owner approval required. Do not run as part of deployment.
--
-- All six columns are checked before any DROP. A missing column or any
-- non-NULL snapshot value aborts with no DROP. Payment amounts, shipping_fee,
-- stock, and fulfilment status are not modified.
--
-- Each DROP still commits immediately. The precheck is what prevents an
-- earlier NULL column from being removed when a later column has data.
-- Do not use --force.

SET @shipping_snapshot_populated := (
  SELECT
    (SELECT COUNT(*) FROM orders WHERE shipping_mode IS NOT NULL)
    + (SELECT COUNT(*) FROM orders WHERE estimated_courier_charge IS NOT NULL)
    + (SELECT COUNT(*) FROM orders WHERE shipping_contribution IS NOT NULL)
    + (SELECT COUNT(*) FROM orders WHERE shipping_coupon_discount IS NOT NULL)
    + (SELECT COUNT(*) FROM orders WHERE shipping_threshold IS NOT NULL)
    + (SELECT COUNT(*) FROM orders WHERE shipping_cap IS NOT NULL)
);
SET @shipping_snapshot_guard := IF(
  @shipping_snapshot_populated = 0,
  'SELECT 1',
  'SELECT stop_rollback_orders_shipping_snapshot_has_values'
);
PREPARE order_shipping_snapshot_guard FROM @shipping_snapshot_guard;
EXECUTE order_shipping_snapshot_guard;
DEALLOCATE PREPARE order_shipping_snapshot_guard;

ALTER TABLE orders DROP COLUMN shipping_mode;
ALTER TABLE orders DROP COLUMN estimated_courier_charge;
ALTER TABLE orders DROP COLUMN shipping_contribution;
ALTER TABLE orders DROP COLUMN shipping_coupon_discount;
ALTER TABLE orders DROP COLUMN shipping_threshold;
ALTER TABLE orders DROP COLUMN shipping_cap;
