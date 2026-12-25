-- STEP49-F4 consolidated read-only production inventory preflight.
-- No INSERT, UPDATE, DELETE, ALTER, CREATE, DROP, GRANT, or LOCK.
-- Do not run against production until the owner separately authorizes a read-only session.
-- Do not print credentials, customer rows, payment identifiers, or operational secrets.
-- Stop if required physical-stock, historical ledger, UOM, location, audit, or persistence objects are missing or incompatible.
-- Stop if a second authoritative ledger exists, if nullable source_line_id uniqueness would be relied on,
-- if posting_identity is missing after the approved additive migration, or if historical inventory tables would be replaced.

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
     'inventory_locations',
     'inventory_sheet_configs',
     'inventory_sheet_sync_history',
     'inventory_sheet_row_versions',
     'inventory_sheet_count_staging',
     'inventory_stock_movements',
     'inventory_physical_counts',
     'inventory_transfers',
     'inventory_transfer_lines',
     'product_unit_config_versions',
     'product_unit_conversions',
     'inventory_unit_master',
     'inventory_unit_aliases',
     'inventory_order_movements',
     'inventory_verified_uom_conversions',
     'inventory_verified_uom_conversion_history',
     'busy_stock_snapshots',
     'busy_stock_snapshot_lines',
     'accounting_voucher_lines'
   )
 ORDER BY TABLE_NAME;

SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_KEY, EXTRA
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND (
     (TABLE_NAME = 'product_stock_counts' AND COLUMN_NAME IN ('product_id', 'variant_id', 'bucket', 'stock_on_hand', 'reserved_stock', 'reorder_level'))
     OR (TABLE_NAME = 'product_stock_audit_logs' AND COLUMN_NAME IN ('product_id', 'bucket', 'previous_stock', 'new_stock', 'adjustment_type', 'quantity_delta', 'reason', 'changed_by', 'actor'))
     OR (TABLE_NAME = 'inventory_stock_movements' AND COLUMN_NAME IN (
          'id', 'product_id', 'location_id', 'signed_base_quantity', 'balance_after', 'movement_type',
          'source_type', 'source_reference', 'source_line_id', 'effective_at', 'original_quantity',
          'original_unit', 'factor_to_base', 'unit_config_version_id', 'reversal_of_id', 'actor_id',
          'reason', 'posting_identity'
        ))
     OR (TABLE_NAME = 'inventory_locations' AND COLUMN_NAME IN ('id', 'code', 'name', 'stock_bucket', 'website_eligible', 'status'))
     OR (TABLE_NAME = 'inventory_physical_counts')
     OR (TABLE_NAME = 'inventory_transfers')
     OR (TABLE_NAME = 'inventory_transfer_lines')
     OR (TABLE_NAME = 'product_unit_conversions' AND COLUMN_NAME IN ('id', 'config_version_id', 'unit_id', 'factor_to_base'))
     OR (TABLE_NAME = 'product_unit_config_versions' AND COLUMN_NAME IN ('id', 'product_id', 'version_no', 'main_unit_id', 'base_unit_id', 'is_active'))
     OR (TABLE_NAME = 'inventory_unit_master' AND COLUMN_NAME IN ('id', 'code', 'normalized_code', 'status'))
     OR (TABLE_NAME = 'inventory_unit_aliases' AND COLUMN_NAME IN ('id', 'unit_id', 'alias', 'normalized_alias', 'source_system'))
     OR (TABLE_NAME = 'inventory_sheet_sync_history' AND COLUMN_NAME IN ('id', 'sync_ref', 'spreadsheet_id', 'worksheet_key', 'status', 'preview_only', 'error_json'))
     OR (TABLE_NAME = 'inventory_order_movements' AND COLUMN_NAME IN ('id', 'movement_key', 'order_id', 'product_id', 'quantity', 'previous_balance', 'new_balance'))
     OR (TABLE_NAME = 'inventory_verified_uom_conversions' AND COLUMN_NAME IN ('id', 'product_id', 'from_uom', 'to_uom', 'factor_to_base', 'verified'))
     OR (TABLE_NAME = 'products' AND COLUMN_NAME IN ('id', 'sku', 'stock_quantity', 'active_unit_config_id'))
   )
 ORDER BY TABLE_NAME, COLUMN_NAME;

SELECT TABLE_NAME, INDEX_NAME, NON_UNIQUE, COLUMN_NAME, SEQ_IN_INDEX, INDEX_TYPE
  FROM information_schema.STATISTICS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME IN (
     'product_stock_counts',
     'inventory_stock_movements',
     'inventory_physical_counts',
     'inventory_transfers',
     'inventory_transfer_lines',
     'inventory_sheet_sync_history',
     'product_unit_conversions',
     'inventory_order_movements'
   )
 ORDER BY TABLE_NAME, INDEX_NAME, SEQ_IN_INDEX;

SELECT TABLE_NAME, CONSTRAINT_NAME, CONSTRAINT_TYPE
  FROM information_schema.TABLE_CONSTRAINTS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME IN (
     'product_stock_counts',
     'product_stock_audit_logs',
     'inventory_stock_movements',
     'inventory_physical_counts',
     'inventory_transfers',
     'inventory_transfer_lines',
     'product_unit_conversions',
     'inventory_sheet_sync_history'
   )
 ORDER BY TABLE_NAME, CONSTRAINT_TYPE, CONSTRAINT_NAME;

SELECT TABLE_NAME, COLUMN_NAME, CONSTRAINT_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
  FROM information_schema.KEY_COLUMN_USAGE
 WHERE TABLE_SCHEMA = DATABASE()
   AND REFERENCED_TABLE_NAME IS NOT NULL
   AND TABLE_NAME IN (
     'product_stock_counts',
     'product_stock_audit_logs',
     'inventory_stock_movements',
     'inventory_physical_counts',
     'inventory_transfer_lines',
     'product_unit_conversions'
   )
 ORDER BY TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME;

SELECT TABLE_NAME AS required_or_forbidden_table,
       CASE WHEN COUNT(*) = 1 THEN 'present' ELSE 'absent' END AS table_state
  FROM information_schema.TABLES
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME IN (
     'product_stock_counts',
     'product_stock_audit_logs',
     'inventory_stock_movements',
     'inventory_physical_counts',
     'inventory_transfers',
     'inventory_transfer_lines',
     'product_unit_config_versions',
     'product_unit_conversions',
     'inventory_unit_master',
     'inventory_unit_aliases',
     'inventory_locations',
     'inventory_sheet_configs',
     'inventory_sheet_sync_history',
     'inventory_sheet_row_versions',
     'inventory_sheet_count_staging',
     'inventory_order_movements',
     'inventory_verified_uom_conversions',
     'inventory_variant_stock_counts'
   )
 GROUP BY TABLE_NAME;

SELECT COUNT(*) AS product_stock_variant_id_columns
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'product_stock_counts'
   AND COLUMN_NAME = 'variant_id';

SELECT COUNT(*) AS source_line_id_nullable
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'inventory_stock_movements'
   AND COLUMN_NAME = 'source_line_id'
   AND IS_NULLABLE = 'YES';

SELECT COUNT(*) AS posting_identity_columns
  FROM information_schema.COLUMNS
 WHERE TABLE_SCHEMA = DATABASE()
   AND TABLE_NAME = 'inventory_stock_movements'
   AND COLUMN_NAME = 'posting_identity';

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

SELECT COUNT(*) AS historical_movement_rows,
       SUM(source_line_id IS NULL) AS nullable_source_line_rows,
       SUM(factor_to_base IS NULL OR factor_to_base <= 0) AS invalid_factor_rows
  FROM inventory_stock_movements;

SELECT source_type, source_reference, product_id, location_id, COUNT(*) AS duplicate_null_source_rows
  FROM inventory_stock_movements
 WHERE source_line_id IS NULL
 GROUP BY source_type, source_reference, product_id, location_id
HAVING COUNT(*) > 1;

SELECT COUNT(*) AS physical_count_rows
  FROM inventory_physical_counts;

SELECT COUNT(*) AS transfer_header_rows
  FROM inventory_transfers;

SELECT COUNT(*) AS transfer_line_rows
  FROM inventory_transfer_lines;

SELECT COUNT(*) AS conversion_rows,
       SUM(factor_to_base IS NULL OR factor_to_base <= 0) AS invalid_factor_rows
  FROM product_unit_conversions;

SELECT code, stock_bucket, website_eligible, status, COUNT(*) AS location_rows
  FROM inventory_locations
 GROUP BY code, stock_bucket, website_eligible, status
 ORDER BY code;

SELECT COUNT(*) AS posting_history_rows
  FROM inventory_sheet_sync_history
 WHERE spreadsheet_id = 'inventory-posting'
    OR worksheet_key IN ('inventory_posting', 'inventory_posting_wf');

-- After the approved additive migration only:
-- SELECT posting_identity, COUNT(*) AS duplicate_posting_identities
--   FROM inventory_stock_movements
--  WHERE posting_identity IS NOT NULL
--  GROUP BY posting_identity
-- HAVING COUNT(*) > 1;
