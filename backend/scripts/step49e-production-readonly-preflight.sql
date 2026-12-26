-- STEP49-E consolidated read-only production inventory preflight.
-- No INSERT, UPDATE, DELETE, ALTER, CREATE, DROP, GRANT, or LOCK.
-- Do not run against production until the owner separately authorizes a read-only session.
-- Do not print credentials, customer rows, payment identifiers, or operational secrets.
-- Stop if required physical-stock, ledger, UOM, or persistence tables are missing or incompatible,
-- if duplicate movement keys exist, or if historical inventory tables would be replaced.

SELECT VERSION() AS version, DATABASE() AS database_name, @@sql_mode AS sql_mode;

SELECT TABLE_NAME, ENGINE, TABLE_COLLATION, TABLE_ROWS
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME IN (
     'products',
     'product_variants',
     'product_stock_counts',
     'inventory_variant_stock_counts',
     'product_stock_audit_logs',
     'inventory_item_map',
     'inventory_sheet_sync_history',
     'inventory_sheet_configs',
     'inventory_order_movements',
     'inventory_website_sync_policies',
     'inventory_website_sync_batches',
     'inventory_website_sync_lines',
     'inventory_website_sync_audit',
     'product_unit_conversions',
     'product_unit_config_versions',
     'inventory_unit_master',
     'inventory_unit_aliases',
     'inventory_verified_uom_conversions',
     'inventory_verified_uom_conversion_history',
     'inventory_stock_movements',
     'inventory_movement_batches',
     'inventory_movement_lines',
     'inventory_btc_resolutions',
     'busy_stock_snapshots',
     'busy_stock_snapshot_lines'
   )
 ORDER BY TABLE_NAME;

SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_KEY, EXTRA
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND (
     (TABLE_NAME = 'product_stock_counts' AND COLUMN_NAME IN ('product_id', 'bucket', 'stock_on_hand', 'reserved_stock', 'reorder_level'))
     OR (TABLE_NAME = 'inventory_variant_stock_counts' AND COLUMN_NAME IN ('product_id', 'variant_id', 'bucket', 'stock_on_hand', 'inventory_uom', 'verified'))
     OR (TABLE_NAME = 'product_stock_audit_logs' AND COLUMN_NAME IN ('product_id', 'bucket', 'previous_stock', 'new_stock', 'adjustment_type', 'quantity_delta', 'reason', 'actor'))
     OR (TABLE_NAME = 'inventory_item_map' AND COLUMN_NAME IN ('item_code', 'product_id', 'variant_id', 'inventory_uom', 'mapping_status'))
     OR (TABLE_NAME = 'inventory_sheet_sync_history' AND COLUMN_NAME IN ('id', 'sync_ref', 'spreadsheet_id', 'worksheet_key', 'status', 'preview_only', 'error_json'))
     OR (TABLE_NAME = 'inventory_order_movements' AND COLUMN_NAME IN ('id', 'movement_key', 'order_id', 'order_number', 'item_code', 'product_id', 'variant_id', 'location', 'quantity', 'previous_balance', 'new_balance', 'movement_kind', 'application_status', 'actor', 'notes', 'created_at'))
     OR (TABLE_NAME = 'products' AND COLUMN_NAME IN ('id', 'sku', 'stock_quantity'))
     OR (TABLE_NAME = 'product_unit_conversions' AND COLUMN_NAME IN ('id', 'config_version_id', 'unit_id', 'factor_to_base', 'product_id', 'from_uom', 'to_uom'))
     OR (TABLE_NAME = 'inventory_verified_uom_conversions' AND COLUMN_NAME IN ('id', 'product_id', 'variant_id', 'from_uom', 'to_uom', 'factor_to_base', 'verified', 'approval_status'))
     OR (TABLE_NAME = 'inventory_verified_uom_conversion_history' AND COLUMN_NAME IN ('id', 'product_id', 'variant_id', 'from_uom', 'to_uom', 'factor_to_base', 'approval_status', 'source', 'posting_identity'))
     OR (TABLE_NAME = 'inventory_stock_movements' AND COLUMN_NAME IN ('id', 'product_id', 'variant_id', 'quantity', 'movement_type', 'created_at'))
   )
 ORDER BY TABLE_NAME, COLUMN_NAME;

SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME, SEQ_IN_INDEX, INDEX_TYPE
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME IN (
     'product_stock_counts',
     'inventory_variant_stock_counts',
     'inventory_sheet_sync_history',
     'inventory_item_map',
     'inventory_order_movements',
     'inventory_verified_uom_conversions',
     'product_unit_conversions'
   )
 ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX;

SELECT TABLE_NAME, CONSTRAINT_NAME, CONSTRAINT_TYPE
  FROM information_schema.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME IN (
     'product_stock_counts',
     'inventory_variant_stock_counts',
     'product_stock_audit_logs',
     'inventory_item_map',
     'inventory_sheet_sync_history',
     'inventory_order_movements',
     'inventory_verified_uom_conversions',
     'product_unit_conversions'
   )
 ORDER BY TABLE_NAME, CONSTRAINT_TYPE, CONSTRAINT_NAME;

SELECT TABLE_NAME, COLUMN_NAME, CONSTRAINT_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
  FROM information_schema.KEY_COLUMN_USAGE
 WHERE TABLE_SCHEMA = DATABASE()
   AND REFERENCED_TABLE_NAME IS NOT NULL
   AND TABLE_NAME IN (
     'product_stock_counts',
     'inventory_variant_stock_counts',
     'product_stock_audit_logs',
     'inventory_item_map',
     'inventory_order_movements',
     'inventory_verified_uom_conversions',
     'product_unit_conversions'
   )
 ORDER BY TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME;

SELECT TABLE_NAME, COUNT(*) AS table_hits
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME IN (
     'inventory_order_movements',
     'inventory_verified_uom_conversions',
     'inventory_verified_uom_conversion_history',
     'inventory_website_sync_batches',
     'product_unit_conversions'
   )
 GROUP BY TABLE_NAME
HAVING COUNT(*) > 1;

SELECT TABLE_NAME, INDEX_NAME, COUNT(*) AS index_column_hits
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME IN ('inventory_order_movements', 'inventory_verified_uom_conversions', 'product_stock_counts')
 GROUP BY TABLE_NAME, INDEX_NAME, COLUMN_NAME, SEQ_IN_INDEX
HAVING COUNT(*) > 1;

SELECT movement_key, COUNT(*) AS duplicate_keys
  FROM inventory_order_movements
 GROUP BY movement_key
HAVING COUNT(*) > 1;

SELECT movement_kind, application_status, COUNT(*) AS movement_rows
  FROM inventory_order_movements
 GROUP BY movement_kind, application_status
 ORDER BY movement_kind, application_status;

SELECT COUNT(*) AS ledger_rows,
       SUM(movement_key LIKE 'led:%') AS manual_ledger_rows,
       SUM(movement_key LIKE 'website_%' OR movement_key LIKE 'payment_%' OR movement_key LIKE 'dispatch:%' OR movement_key LIKE 'late_capture:%' OR movement_key LIKE 'return_%') AS website_order_rows,
       SUM(order_id IS NULL) AS rows_without_order_id
  FROM inventory_order_movements;

SELECT COUNT(*) AS duplicate_product_bucket_rows
  FROM (
    SELECT product_id, bucket, COUNT(*) AS n
      FROM product_stock_counts
     GROUP BY product_id, bucket
    HAVING COUNT(*) > 1
  ) duplicates;

SELECT COUNT(*) AS negative_physical_rows
  FROM product_stock_counts
 WHERE stock_on_hand < 0;

SELECT COUNT(*) AS reserved_overcommit_rows
  FROM product_stock_counts
 WHERE reserved_stock > stock_on_hand;

SELECT bucket, COUNT(*) AS recorded_rows, SUM(stock_on_hand IS NULL) AS not_counted_rows, SUM(reserved_stock) AS reserved_total
  FROM product_stock_counts
 GROUP BY bucket
 ORDER BY bucket;

SELECT COUNT(*) AS website_catalog_rows, SUM(stock_quantity) AS website_sellable_total, SUM(stock_quantity < 0) AS negative_website_rows
  FROM products;

SELECT COUNT(*) AS mapped_items, SUM(inventory_uom IS NULL OR inventory_uom = '') AS missing_verified_uom
  FROM inventory_item_map
 WHERE mapping_status = 'mapped';

SELECT TABLE_NAME AS optional_conversion_table,
       CASE WHEN COUNT(*) = 1 THEN 'present' ELSE 'absent' END AS table_state
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME IN ('product_unit_conversions', 'inventory_verified_uom_conversions', 'inventory_verified_uom_conversion_history')
 GROUP BY TABLE_NAME;

SELECT COUNT(*) AS posting_history_rows
  FROM inventory_sheet_sync_history
 WHERE spreadsheet_id = 'inventory-posting'
    OR worksheet_key IN ('inventory_posting', 'inventory_posting_wf');

-- If product_unit_conversions is present, run this read-only count separately:
-- SELECT COUNT(*) AS conversion_rows, SUM(factor_to_base IS NULL OR factor_to_base <= 0) AS invalid_factor_rows FROM product_unit_conversions;
-- If inventory_verified_uom_conversions is present, run this read-only count separately:
-- SELECT COUNT(*) AS verified_conversion_rows, SUM(verified = 1) AS verified_rows, SUM(factor_to_base IS NULL OR factor_to_base <= 0) AS invalid_verified_factor_rows FROM inventory_verified_uom_conversions;
