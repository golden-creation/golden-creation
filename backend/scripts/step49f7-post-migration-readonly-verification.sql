-- STEP49-F7 post-migration read-only verification.
-- No INSERT, UPDATE, DELETE, ALTER, CREATE, DROP, GRANT, REPLACE, TRUNCATE, or LOCK.
-- Execute only after owner-authorized migration and only in a read-only session.
-- Compare stock aggregates with the F6 preflight baseline. Recorded balances are not verified physical counts.

SET SESSION TRANSACTION READ ONLY;
START TRANSACTION READ ONLY;

SELECT VERSION() AS version,
       DATABASE() AS database_name,
       @@session.tx_read_only AS tx_read_only;

SELECT id, code, name, normalized_name, stock_bucket, website_eligible, status
  FROM inventory_locations
 ORDER BY id;

SELECT stock_bucket, status, COUNT(*) AS location_rows
  FROM inventory_locations
 GROUP BY stock_bucket, status
 ORDER BY stock_bucket, status;

SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'inventory_stock_movements'
   AND COLUMN_NAME = 'posting_identity';

SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME, SEQ_IN_INDEX
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'inventory_stock_movements'
   AND INDEX_NAME = 'uq_inventory_stock_movement_posting_identity'
 ORDER BY SEQ_IN_INDEX;

SELECT COUNT(*) AS historical_posting_identity_non_null
  FROM inventory_stock_movements
 WHERE posting_identity IS NOT NULL;

SELECT bucket,
       COUNT(*) AS record_count,
       SUM(stock_on_hand > 0) AS positive_count,
       SUM(stock_on_hand = 0) AS zero_count,
       SUM(stock_on_hand) AS stock_on_hand_sum,
       SUM(reserved_stock) AS reserved_stock_sum
  FROM product_stock_counts
 GROUP BY bucket
 ORDER BY bucket;

SELECT SUM(stock_quantity) AS website_stock_quantity_sum,
       COUNT(*) AS product_rows
  FROM products;

SELECT COUNT(*) AS unit_config_rows
  FROM product_unit_config_versions;

SELECT COUNT(*) AS unit_conversion_rows
  FROM product_unit_conversions;

SELECT COUNT(*) AS historical_movement_rows
  FROM inventory_stock_movements;

SELECT COUNT(*) AS physical_count_rows
  FROM inventory_physical_counts;

SELECT COUNT(*) AS transfer_rows
  FROM inventory_transfers;

SELECT prerequisite, status, detail
  FROM (
    SELECT 'session_is_read_only' AS prerequisite,
           CASE WHEN @@session.tx_read_only = 1 THEN 'PASS' ELSE 'FAIL' END AS status,
           CAST(@@session.tx_read_only AS CHAR) AS detail
    UNION ALL
    SELECT 'posting_identity_varchar160_nullable',
           CASE WHEN EXISTS (
             SELECT 1 FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = DATABASE()
                AND TABLE_NAME = 'inventory_stock_movements'
                AND COLUMN_NAME = 'posting_identity'
                AND COLUMN_TYPE = 'varchar(160)'
                AND IS_NULLABLE = 'YES'
           ) THEN 'PASS' ELSE 'FAIL' END,
           'inventory_stock_movements.posting_identity'
    UNION ALL
    SELECT 'posting_identity_unique',
           CASE WHEN (
             SELECT COUNT(*) FROM information_schema.STATISTICS
              WHERE TABLE_SCHEMA = DATABASE()
                AND TABLE_NAME = 'inventory_stock_movements'
                AND INDEX_NAME = 'uq_inventory_stock_movement_posting_identity'
                AND NON_UNIQUE = 0
                AND COLUMN_NAME = 'posting_identity'
           ) = 1 THEN 'PASS' ELSE 'FAIL' END,
           'uq_inventory_stock_movement_posting_identity'
    UNION ALL
    SELECT 'main_store_preserved',
           CASE WHEN EXISTS (
             SELECT 1 FROM inventory_locations
              WHERE id = 1
                AND code = 'MAIN_STORE'
                AND name = 'Main Store'
                AND normalized_name = 'mainstore'
                AND stock_bucket = 'shop'
                AND website_eligible = 1
                AND status = 'Active'
           ) THEN 'PASS' ELSE 'FAIL' END,
           'id=1 MAIN_STORE shop Active website_eligible=1'
    UNION ALL
    SELECT 'active_shop_location_unique',
           CASE WHEN (SELECT COUNT(*) FROM inventory_locations WHERE stock_bucket = 'shop' AND status = 'Active') = 1 THEN 'PASS' ELSE 'FAIL' END,
           'exactly one Active shop location'
    UNION ALL
    SELECT 'active_warehouse_location_unique',
           CASE WHEN (
             SELECT COUNT(*) FROM inventory_locations
              WHERE stock_bucket = 'warehouse'
                AND status = 'Active'
                AND code = 'WAREHOUSE'
                AND name = 'Warehouse'
                AND normalized_name = 'warehouse'
                AND website_eligible = 0
           ) = 1
           AND (SELECT COUNT(*) FROM inventory_locations WHERE stock_bucket = 'warehouse' AND status = 'Active') = 1
           THEN 'PASS' ELSE 'FAIL' END,
           'exactly one Active Warehouse location'
    UNION ALL
    SELECT 'warehouse_id_not_hardcoded_check',
           CASE WHEN EXISTS (
             SELECT 1 FROM inventory_locations
              WHERE code = 'WAREHOUSE' AND id <> 1
           ) THEN 'PASS' ELSE 'FAIL' END,
           'Warehouse location uses generated id'
    UNION ALL
    SELECT 'no_godown_location',
           CASE WHEN NOT EXISTS (
             SELECT 1 FROM inventory_locations
              WHERE LOWER(code) = 'godown'
                 OR LOWER(name) = 'godown'
                 OR LOWER(normalized_name) = 'godown'
                 OR LOWER(stock_bucket) = 'godown'
           ) THEN 'PASS' ELSE 'FAIL' END,
           'Godown location absent'
    UNION ALL
    SELECT 'inventory_order_movements_absent',
           CASE WHEN NOT EXISTS (
             SELECT 1 FROM information_schema.TABLES
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_order_movements'
           ) THEN 'PASS' ELSE 'FAIL' END,
           'second ledger remains absent'
    UNION ALL
    SELECT 'inventory_verified_uom_conversions_absent',
           CASE WHEN NOT EXISTS (
             SELECT 1 FROM information_schema.TABLES
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_verified_uom_conversions'
           ) THEN 'PASS' ELSE 'FAIL' END,
           'isolated conversion table remains absent'
    UNION ALL
    SELECT 'historical_posting_identity_null',
           CASE WHEN (SELECT COUNT(*) FROM inventory_stock_movements WHERE posting_identity IS NOT NULL) = 0 THEN 'PASS' ELSE 'FAIL' END,
           'historical rows keep posting_identity NULL until authorized posting'
  ) checks
 ORDER BY prerequisite;

ROLLBACK;
