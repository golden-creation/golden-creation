-- STEP49-D read-only production inventory preflight.
-- No INSERT, UPDATE, DELETE, ALTER, CREATE, or DROP.
-- Do not run against production until the owner separately authorizes a read-only session.
-- Stop if required physical-stock, ledger, UOM, or persistence tables are missing or incompatible,
-- or if historical inventory tables would be replaced.

SELECT VERSION() AS version, DATABASE() AS database_name, @@sql_mode AS sql_mode;

SELECT TABLE_NAME
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME IN (
     'products',
     'product_stock_counts',
     'inventory_variant_stock_counts',
     'product_stock_audit_logs',
     'inventory_item_map',
     'inventory_sheet_sync_history',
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
     'inventory_btc_resolutions'
   )
 ORDER BY TABLE_NAME;

SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND (
     (TABLE_NAME = 'product_stock_counts' AND COLUMN_NAME IN ('product_id', 'bucket', 'stock_on_hand', 'reserved_stock'))
     OR (TABLE_NAME = 'inventory_variant_stock_counts' AND COLUMN_NAME IN ('product_id', 'variant_id', 'bucket', 'stock_on_hand', 'inventory_uom'))
     OR (TABLE_NAME = 'product_stock_audit_logs' AND COLUMN_NAME IN ('product_id', 'bucket', 'previous_stock', 'new_stock', 'adjustment_type', 'quantity_delta'))
     OR (TABLE_NAME = 'inventory_item_map' AND COLUMN_NAME IN ('item_code', 'product_id', 'variant_id', 'inventory_uom', 'mapping_status'))
     OR (TABLE_NAME = 'inventory_sheet_sync_history' AND COLUMN_NAME IN ('sync_ref', 'worksheet_key', 'status', 'error_json'))
     OR (TABLE_NAME = 'inventory_order_movements' AND COLUMN_NAME IN ('movement_key', 'product_id', 'variant_id', 'location', 'quantity', 'previous_balance', 'new_balance', 'movement_kind', 'application_status'))
     OR (TABLE_NAME = 'products' AND COLUMN_NAME IN ('id', 'sku', 'stock_quantity'))
     OR (TABLE_NAME = 'product_unit_conversions' AND COLUMN_NAME IN ('id', 'config_version_id', 'unit_id', 'factor_to_base', 'product_id', 'from_uom', 'to_uom'))
     OR (TABLE_NAME = 'inventory_verified_uom_conversions' AND COLUMN_NAME IN ('product_id', 'variant_id', 'from_uom', 'to_uom', 'factor_to_base', 'verified', 'approval_status'))
   )
 ORDER BY TABLE_NAME, COLUMN_NAME;

SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME, SEQ_IN_INDEX
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME IN (
     'product_stock_counts',
     'inventory_variant_stock_counts',
     'inventory_sheet_sync_history',
     'inventory_item_map',
     'inventory_order_movements',
     'inventory_verified_uom_conversions'
   )
 ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX;

SELECT TABLE_NAME, COUNT(*) AS duplicate_table_hits
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME IN (
     'inventory_order_movements',
     'inventory_verified_uom_conversions',
     'inventory_verified_uom_conversion_history',
     'inventory_website_sync_batches'
   )
 GROUP BY TABLE_NAME
HAVING COUNT(*) > 1;

SELECT INDEX_NAME, COUNT(*) AS duplicate_index_hits
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'inventory_order_movements'
   AND INDEX_NAME = 'uq_inventory_order_movement_key'
 GROUP BY INDEX_NAME;

SELECT bucket, COUNT(*) AS recorded_rows, SUM(stock_on_hand IS NULL) AS not_counted_rows, SUM(reserved_stock) AS reserved_total
  FROM product_stock_counts
 GROUP BY bucket
 ORDER BY bucket;

SELECT COUNT(*) AS website_catalog_rows, SUM(stock_quantity) AS website_sellable_total
  FROM products;

SELECT COUNT(*) AS mapped_items, SUM(inventory_uom IS NULL OR inventory_uom = '') AS missing_verified_uom
  FROM inventory_item_map
 WHERE mapping_status = 'mapped';

SELECT COUNT(*) AS durable_ledger_rows
  FROM inventory_order_movements;
