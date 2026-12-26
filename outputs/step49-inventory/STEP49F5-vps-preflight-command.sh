# STEP49-F5 read-only production preflight. Owner-authorized execution only.
# No migration, posting, commit, push, or deployment.
# Old STEP49-D migration is superseded and must not be executed.
# Proposed F4 migration checksum: fbedb793b7ba83a3bc6a890fc5398f1e58dd30044af400ea2aef03131fdc8871
set +x
set -euo pipefail
umask 077
WORKDIR=$(mktemp -d /tmp/step49f5-preflight.XXXXXX)
cleanup() { rm -rf "$WORKDIR"; }
trap cleanup EXIT
SQL_FILE="$WORKDIR/step49f5-production-readonly-preflight.sql"
cat > "$SQL_FILE" <<'STEP49F5_SQL'
-- STEP49-F5 consolidated read-only production inventory preflight.
-- No INSERT, UPDATE, DELETE, ALTER, CREATE, DROP, GRANT, REPLACE, TRUNCATE, or LOCK.
-- Execute only after owner authorization of a read-only production session.
-- Returns schema metadata and non-sensitive aggregates only.
-- Does not print credentials, customer rows, payment identifiers, or source references.

SET SESSION TRANSACTION READ ONLY;
START TRANSACTION READ ONLY;

SELECT VERSION() AS version,
       DATABASE() AS database_name,
       @@sql_mode AS sql_mode,
       @@session.tx_read_only AS tx_read_only;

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

SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_DEFAULT, COLUMN_KEY, EXTRA, CHARACTER_MAXIMUM_LENGTH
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
     OR (TABLE_NAME = 'accounting_voucher_lines' AND COLUMN_NAME IN ('id', 'voucher_id', 'line_no', 'product_id', 'location_id'))
     OR (TABLE_NAME = 'product_unit_conversions' AND COLUMN_NAME IN ('id', 'config_version_id', 'unit_id', 'factor_to_base'))
     OR (TABLE_NAME = 'product_unit_config_versions' AND COLUMN_NAME IN ('id', 'product_id', 'version_no', 'main_unit_id', 'base_unit_id', 'website_unit_id', 'is_active'))
     OR (TABLE_NAME = 'inventory_unit_master' AND COLUMN_NAME IN ('id', 'code', 'normalized_code', 'status'))
     OR (TABLE_NAME = 'inventory_unit_aliases' AND COLUMN_NAME IN ('id', 'unit_id', 'alias', 'normalized_alias', 'source_system'))
     OR (TABLE_NAME = 'inventory_sheet_sync_history' AND COLUMN_NAME IN ('id', 'sync_ref', 'spreadsheet_id', 'worksheet_key', 'status', 'preview_only', 'error_json'))
     OR (TABLE_NAME = 'inventory_order_movements' AND COLUMN_NAME IN ('id', 'movement_key', 'order_id', 'product_id', 'quantity', 'previous_balance', 'new_balance'))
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
     'inventory_unit_aliases',
     'product_unit_conversions',
     'inventory_locations',
     'accounting_voucher_lines'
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
     'inventory_unit_aliases',
     'inventory_sheet_sync_history',
     'accounting_voucher_lines'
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
     'product_unit_conversions',
     'inventory_unit_aliases',
     'accounting_voucher_lines'
   )
 ORDER BY TABLE_NAME, CONSTRAINT_NAME, COLUMN_NAME;

SELECT required_table,
       CASE WHEN present_count = 1 THEN 'present' ELSE 'absent' END AS table_state
  FROM (
    SELECT 'product_stock_counts' AS required_table, SUM(TABLE_NAME = 'product_stock_counts') AS present_count FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'product_stock_audit_logs', SUM(TABLE_NAME = 'product_stock_audit_logs') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'inventory_stock_movements', SUM(TABLE_NAME = 'inventory_stock_movements') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'inventory_physical_counts', SUM(TABLE_NAME = 'inventory_physical_counts') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'inventory_transfers', SUM(TABLE_NAME = 'inventory_transfers') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'inventory_transfer_lines', SUM(TABLE_NAME = 'inventory_transfer_lines') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'product_unit_config_versions', SUM(TABLE_NAME = 'product_unit_config_versions') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'product_unit_conversions', SUM(TABLE_NAME = 'product_unit_conversions') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'inventory_unit_master', SUM(TABLE_NAME = 'inventory_unit_master') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'inventory_unit_aliases', SUM(TABLE_NAME = 'inventory_unit_aliases') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'inventory_locations', SUM(TABLE_NAME = 'inventory_locations') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'accounting_voucher_lines', SUM(TABLE_NAME = 'accounting_voucher_lines') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'inventory_sheet_configs', SUM(TABLE_NAME = 'inventory_sheet_configs') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'inventory_sheet_sync_history', SUM(TABLE_NAME = 'inventory_sheet_sync_history') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'inventory_sheet_row_versions', SUM(TABLE_NAME = 'inventory_sheet_row_versions') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'inventory_sheet_count_staging', SUM(TABLE_NAME = 'inventory_sheet_count_staging') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'inventory_order_movements', SUM(TABLE_NAME = 'inventory_order_movements') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'inventory_verified_uom_conversions', SUM(TABLE_NAME = 'inventory_verified_uom_conversions') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
    UNION ALL SELECT 'inventory_variant_stock_counts', SUM(TABLE_NAME = 'inventory_variant_stock_counts') FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()
  ) presence
 ORDER BY required_table;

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

SELECT COUNT(*) AS website_catalog_rows,
       SUM(stock_quantity) AS website_sellable_total,
       SUM(stock_quantity < 0) AS negative_website_rows
  FROM products;

SELECT COUNT(*) AS historical_movement_rows,
       SUM(source_line_id IS NULL) AS nullable_source_line_rows,
       SUM(factor_to_base IS NULL OR factor_to_base <= 0) AS invalid_factor_rows
  FROM inventory_stock_movements;

SELECT COUNT(*) AS duplicate_null_source_groups
  FROM (
    SELECT source_type, source_reference, product_id, location_id, COUNT(*) AS n
      FROM inventory_stock_movements
     WHERE source_line_id IS NULL
     GROUP BY source_type, source_reference, product_id, location_id
    HAVING COUNT(*) > 1
  ) duplicate_null_sources;

SELECT COUNT(*) AS physical_count_rows
  FROM inventory_physical_counts;

SELECT COUNT(*) AS transfer_header_rows
  FROM inventory_transfers;

SELECT COUNT(*) AS transfer_line_rows
  FROM inventory_transfer_lines;

SELECT COUNT(*) AS conversion_rows,
       SUM(factor_to_base IS NULL OR factor_to_base <= 0) AS invalid_factor_rows
  FROM product_unit_conversions;

SELECT COUNT(*) AS unit_alias_rows,
       COUNT(DISTINCT normalized_alias) AS distinct_normalized_aliases
  FROM inventory_unit_aliases;

SELECT COUNT(*) AS duplicate_normalized_alias_groups
  FROM (
    SELECT normalized_alias, COUNT(*) AS n
      FROM inventory_unit_aliases
     GROUP BY normalized_alias
    HAVING COUNT(*) > 1
  ) duplicate_aliases;

SELECT COUNT(*) AS orphan_unit_alias_rows
  FROM inventory_unit_aliases a
  LEFT JOIN inventory_unit_master u ON u.id = a.unit_id
 WHERE u.id IS NULL;

SELECT stock_bucket, status, COUNT(*) AS location_rows
  FROM inventory_locations
 GROUP BY stock_bucket, status
 ORDER BY stock_bucket, status;

SELECT COUNT(*) AS voucher_line_rows
  FROM accounting_voucher_lines;

SELECT COUNT(*) AS posting_history_rows
  FROM inventory_sheet_sync_history
 WHERE spreadsheet_id = 'inventory-posting'
    OR worksheet_key IN ('inventory_posting', 'inventory_posting_wf');

SELECT prerequisite, status, detail
  FROM (
    SELECT 'database_is_goldencreation_db' AS prerequisite,
           CASE WHEN DATABASE() = 'goldencreation_db' THEN 'PASS' ELSE 'FAIL' END AS status,
           DATABASE() AS detail
    UNION ALL
    SELECT 'mariadb_version_10_11',
           CASE WHEN VERSION() LIKE '10.11.%' THEN 'PASS' ELSE 'FAIL' END,
           VERSION()
    UNION ALL
    SELECT 'session_is_read_only',
           CASE WHEN @@session.tx_read_only = 1 THEN 'PASS' ELSE 'FAIL' END,
           CAST(@@session.tx_read_only AS CHAR)
    UNION ALL
    SELECT 'required_product_stock_counts_present',
           CASE WHEN EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_stock_counts') THEN 'PASS' ELSE 'FAIL' END,
           'physical balance table'
    UNION ALL
    SELECT 'product_stock_counts_decimal_quantities',
           CASE WHEN (
             SELECT COUNT(*) FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_stock_counts'
                AND COLUMN_NAME IN ('stock_on_hand', 'reserved_stock', 'reorder_level')
                AND COLUMN_TYPE LIKE 'decimal(20,6)%'
           ) = 3 THEN 'PASS' ELSE 'FAIL' END,
           'stock_on_hand/reserved_stock/reorder_level'
    UNION ALL
    SELECT 'product_stock_counts_has_no_variant_id',
           CASE WHEN NOT EXISTS (
             SELECT 1 FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_stock_counts' AND COLUMN_NAME = 'variant_id'
           ) THEN 'PASS' ELSE 'FAIL' END,
           'variant posting remains blocked'
    UNION ALL
    SELECT 'product_stock_counts_unique_product_bucket',
           CASE WHEN EXISTS (
             SELECT 1 FROM information_schema.STATISTICS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_stock_counts' AND NON_UNIQUE = 0
                AND INDEX_NAME <> 'PRIMARY'
              GROUP BY INDEX_NAME
             HAVING SUM(COLUMN_NAME = 'product_id') = 1 AND SUM(COLUMN_NAME = 'bucket') = 1 AND COUNT(*) = 2
           ) THEN 'PASS' ELSE 'FAIL' END,
           'unique product_id+bucket'
    UNION ALL
    SELECT 'required_inventory_stock_movements_present',
           CASE WHEN EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_stock_movements') THEN 'PASS' ELSE 'FAIL' END,
           'authoritative historical ledger'
    UNION ALL
    SELECT 'inventory_stock_movements_required_columns',
           CASE WHEN (
             SELECT COUNT(*) FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_stock_movements'
                AND COLUMN_NAME IN (
                  'id','product_id','location_id','signed_base_quantity','balance_after','movement_type',
                  'source_type','source_reference','source_line_id','effective_at','original_quantity',
                  'original_unit','factor_to_base','unit_config_version_id','reversal_of_id','actor_id','reason'
                )
           ) = 17 THEN 'PASS' ELSE 'FAIL' END,
           '17 verified ledger columns'
    UNION ALL
    SELECT 'inventory_stock_movements_decimal_quantities',
           CASE WHEN (
             SELECT COUNT(*) FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_stock_movements'
                AND (
                  (COLUMN_NAME IN ('signed_base_quantity', 'balance_after', 'original_quantity') AND COLUMN_TYPE LIKE 'decimal(20,6)%')
                  OR (COLUMN_NAME = 'factor_to_base' AND COLUMN_TYPE LIKE 'decimal(28,10)%')
                )
           ) = 4 THEN 'PASS' ELSE 'FAIL' END,
           'decimal ledger quantities and factor'
    UNION ALL
    SELECT 'source_line_id_is_nullable',
           CASE WHEN EXISTS (
             SELECT 1 FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_stock_movements'
                AND COLUMN_NAME = 'source_line_id' AND IS_NULLABLE = 'YES'
           ) THEN 'PASS' ELSE 'FAIL' END,
           'nullable unique source_line_id cannot be relied on'
    UNION ALL
    SELECT 'existing_source_unique_key_present',
           CASE WHEN EXISTS (
             SELECT 1 FROM information_schema.STATISTICS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_stock_movements' AND NON_UNIQUE = 0
              GROUP BY INDEX_NAME
             HAVING SUM(COLUMN_NAME = 'source_type') = 1
                AND SUM(COLUMN_NAME = 'source_reference') = 1
                AND SUM(COLUMN_NAME = 'product_id') = 1
                AND SUM(COLUMN_NAME = 'location_id') = 1
                AND SUM(COLUMN_NAME = 'source_line_id') = 1
           ) THEN 'PASS' ELSE 'FAIL' END,
           'source_type+source_reference+product_id+location_id+source_line_id'
    UNION ALL
    SELECT 'posting_identity_absent_before_migration',
           CASE WHEN NOT EXISTS (
             SELECT 1 FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_stock_movements' AND COLUMN_NAME = 'posting_identity'
           ) THEN 'PASS' ELSE 'FAIL' END,
           'F4 additive column must be absent before migration'
    UNION ALL
    SELECT 'inventory_order_movements_absent',
           CASE WHEN NOT EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_order_movements') THEN 'PASS' ELSE 'FAIL' END,
           'second authoritative ledger must remain absent'
    UNION ALL
    SELECT 'inventory_verified_uom_conversions_not_required',
           CASE WHEN NOT EXISTS (SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_verified_uom_conversions') THEN 'PASS' ELSE 'FAIL' END,
           'historical product_unit_conversions remain the verified source'
    UNION ALL
    SELECT 'required_audit_uom_location_alias_tables_present',
           CASE WHEN (
             SELECT COUNT(*) FROM information_schema.TABLES
              WHERE TABLE_SCHEMA = DATABASE()
                AND TABLE_NAME IN (
                  'product_stock_audit_logs','product_unit_config_versions','product_unit_conversions',
                  'inventory_unit_master','inventory_unit_aliases','inventory_locations','accounting_voucher_lines'
                )
           ) = 7 THEN 'PASS' ELSE 'FAIL' END,
           'audit, UOM, alias, location, voucher-line'
    UNION ALL
    SELECT 'audit_quantities_are_decimal',
           CASE WHEN (
             SELECT COUNT(*) FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_stock_audit_logs'
                AND COLUMN_NAME IN ('previous_stock', 'new_stock', 'quantity_delta')
                AND COLUMN_TYPE LIKE 'decimal%'
           ) = 3 THEN 'PASS' ELSE 'FAIL' END,
           'product_stock_audit_logs decimal quantities'
    UNION ALL
    SELECT 'four_sheet_persistence_tables_present',
           CASE WHEN (
             SELECT COUNT(*) FROM information_schema.TABLES
              WHERE TABLE_SCHEMA = DATABASE()
                AND TABLE_NAME IN (
                  'inventory_sheet_configs','inventory_sheet_sync_history',
                  'inventory_sheet_row_versions','inventory_sheet_count_staging'
                )
           ) = 4 THEN 'PASS' ELSE 'FAIL' END,
           'sheet persistence'
    UNION ALL
    SELECT 'sheet_sync_ref_length_at_least_40',
           CASE WHEN EXISTS (
             SELECT 1 FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_sheet_sync_history'
                AND COLUMN_NAME = 'sync_ref' AND CHARACTER_MAXIMUM_LENGTH >= 40
           ) THEN 'PASS' ELSE 'FAIL' END,
           'inventory_sheet_sync_history.sync_ref'
    UNION ALL
    SELECT 'physical_counts_reference_stock_movements',
           CASE WHEN EXISTS (
             SELECT 1 FROM information_schema.KEY_COLUMN_USAGE
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_physical_counts'
                AND REFERENCED_TABLE_NAME = 'inventory_stock_movements'
           ) THEN 'PASS' ELSE 'FAIL' END,
           'inventory_physical_counts -> inventory_stock_movements'
    UNION ALL
    SELECT 'transfer_tables_present',
           CASE WHEN (
             SELECT COUNT(*) FROM information_schema.TABLES
              WHERE TABLE_SCHEMA = DATABASE()
                AND TABLE_NAME IN ('inventory_transfers', 'inventory_transfer_lines')
           ) = 2 THEN 'PASS' ELSE 'FAIL' END,
           'historical transfer history'
    UNION ALL
    SELECT 'transfer_lines_reference_headers_and_products',
           CASE WHEN (
             SELECT COUNT(DISTINCT REFERENCED_TABLE_NAME) FROM information_schema.KEY_COLUMN_USAGE
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_transfer_lines'
                AND REFERENCED_TABLE_NAME IN ('inventory_transfers', 'products')
           ) = 2 THEN 'PASS' ELSE 'FAIL' END,
           'inventory_transfer_lines foreign keys'
    UNION ALL
    SELECT 'source_line_id_references_voucher_lines',
           CASE WHEN EXISTS (
             SELECT 1 FROM information_schema.KEY_COLUMN_USAGE
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_stock_movements'
                AND COLUMN_NAME = 'source_line_id' AND REFERENCED_TABLE_NAME = 'accounting_voucher_lines'
           ) THEN 'PASS' ELSE 'FAIL' END,
           'inventory_stock_movements.source_line_id'
    UNION ALL
    SELECT 'active_shop_location_unique',
           CASE WHEN (SELECT COUNT(*) FROM inventory_locations WHERE stock_bucket = 'shop' AND status = 'Active') = 1 THEN 'PASS' ELSE 'FAIL' END,
           'exactly one Active shop location'
    UNION ALL
    SELECT 'active_warehouse_location_unique',
           CASE WHEN (SELECT COUNT(*) FROM inventory_locations WHERE stock_bucket = 'warehouse' AND status = 'Active') = 1 THEN 'PASS' ELSE 'FAIL' END,
           'exactly one Active warehouse location'
    UNION ALL
    SELECT 'unit_alias_normalized_unique',
           CASE WHEN NOT EXISTS (
             SELECT 1 FROM inventory_unit_aliases GROUP BY normalized_alias HAVING COUNT(*) > 1
           ) THEN 'PASS' ELSE 'FAIL' END,
           'inventory_unit_aliases.normalized_alias'
    UNION ALL
    SELECT 'unit_aliases_resolve_to_unit_master',
           CASE WHEN NOT EXISTS (
             SELECT 1 FROM inventory_unit_aliases a
             LEFT JOIN inventory_unit_master u ON u.id = a.unit_id
             WHERE u.id IS NULL
           ) THEN 'PASS' ELSE 'FAIL' END,
           'no orphan alias unit_id'
    UNION ALL
    SELECT 'conversion_factors_valid',
           CASE WHEN NOT EXISTS (
             SELECT 1 FROM product_unit_conversions WHERE factor_to_base IS NULL OR factor_to_base <= 0
           ) THEN 'PASS' ELSE 'FAIL' END,
           'product_unit_conversions.factor_to_base'
    UNION ALL
    SELECT 'historical_movement_factors_valid',
           CASE WHEN NOT EXISTS (
             SELECT 1 FROM inventory_stock_movements WHERE factor_to_base IS NULL OR factor_to_base <= 0
           ) THEN 'PASS' ELSE 'FAIL' END,
           'inventory_stock_movements.factor_to_base'
    UNION ALL
    SELECT 'no_duplicate_product_bucket_rows',
           CASE WHEN NOT EXISTS (
             SELECT 1 FROM product_stock_counts GROUP BY product_id, bucket HAVING COUNT(*) > 1
           ) THEN 'PASS' ELSE 'FAIL' END,
           'product_stock_counts identity'
    UNION ALL
    SELECT 'no_negative_physical_stock',
           CASE WHEN NOT EXISTS (SELECT 1 FROM product_stock_counts WHERE stock_on_hand < 0) THEN 'PASS' ELSE 'FAIL' END,
           'product_stock_counts.stock_on_hand'
    UNION ALL
    SELECT 'no_reserved_overcommit',
           CASE WHEN NOT EXISTS (SELECT 1 FROM product_stock_counts WHERE reserved_stock > stock_on_hand) THEN 'PASS' ELSE 'FAIL' END,
           'reserved_stock <= stock_on_hand'
    UNION ALL
    SELECT 'products_active_unit_config_present',
           CASE WHEN EXISTS (
             SELECT 1 FROM information_schema.COLUMNS
              WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'active_unit_config_id'
           ) THEN 'PASS' ELSE 'FAIL' END,
           'products.active_unit_config_id'
  ) checks
 ORDER BY prerequisite;

ROLLBACK;
STEP49F5_SQL
EXPECTED='38f01c78d8134389ff1ef64233b77608d9fced9a28483671116a65f1c5196ade'
ACTUAL=$(sha256sum "$SQL_FILE" | awk '{print $1}')
echo "preflight_sha256=$ACTUAL"
if [ "$ACTUAL" != "$EXPECTED" ]; then
  echo 'FAIL checksum mismatch; aborting before SQL execution'
  exit 1
fi
echo 'PASS checksum'
IDENTITY=$(mysql --protocol=socket --database=goldencreation_db --batch --raw --skip-column-names -e "SELECT CONCAT(DATABASE(), ' ', VERSION())")
echo "identity=$IDENTITY"
case "$IDENTITY" in
  "goldencreation_db 10.11."*) ;;
  *) echo 'FAIL database identity or MariaDB version; aborting'; exit 1 ;;
esac
mysql --protocol=socket --database=goldencreation_db --batch --raw < "$SQL_FILE"
echo 'STEP49-F5 read-only preflight completed. Review every PASS/FAIL row. Do not migrate.'
