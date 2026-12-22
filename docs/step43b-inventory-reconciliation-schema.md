# STEP 43-B proposed inventory reconciliation schema

This is a planning document only. STEP 43-B does not apply these tables.

BUSY workbook column mapping waits for genuine sample files. Item codes must be stored as text so leading zeros are preserved.

## Existing operational quantities (unchanged)

- Website sellable: `products.stock_quantity`, `product_variants.stock`
- Physical counts: `product_stock_counts.stock_on_hand` for `bucket` `shop` and `warehouse`
- Physical audit: `product_stock_audit_logs`

Do not treat website sellable stock as BUSY Accounting book stock.

## Proposed tables

### `inventory_item_map`

Exact BUSY item code to website product or variant.

- `id` INT AUTO_INCREMENT PRIMARY KEY
- `item_code` VARCHAR(120) NOT NULL
- `product_id` INT NOT NULL
- `variant_id` INT NULL
- `inventory_uom` VARCHAR(40) NOT NULL
- `mapping_status` VARCHAR(40) NOT NULL DEFAULT 'mapped'
- `created_by` INT NULL
- `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP
- `updated_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
- UNIQUE KEY `uq_inventory_item_map_code` (`item_code`)
- UNIQUE KEY `uq_inventory_item_map_target` (`product_id`, `variant_id`)

### `busy_stock_snapshots`

- `id` INT AUTO_INCREMENT PRIMARY KEY
- `file_name` VARCHAR(255) NOT NULL
- `file_sha256` CHAR(64) NOT NULL
- `snapshot_kind` VARCHAR(40) NOT NULL
- `imported_by` INT NULL
- `imported_at` DATETIME NOT NULL
- `row_count` INT NOT NULL DEFAULT 0
- `status` VARCHAR(40) NOT NULL DEFAULT 'preview'
- UNIQUE KEY `uq_busy_stock_snapshots_hash` (`file_sha256`)

### `busy_stock_snapshot_lines`

- `id` INT AUTO_INCREMENT PRIMARY KEY
- `snapshot_id` INT NOT NULL
- `item_code` VARCHAR(120) NOT NULL
- `item_name` VARCHAR(255) NULL
- `uom` VARCHAR(40) NULL
- `opening_qty` DECIMAL(20,6) NULL
- `closing_qty` DECIMAL(20,6) NULL
- `row_number` INT NOT NULL
- `match_status` VARCHAR(40) NOT NULL
- `product_id` INT NULL
- `variant_id` INT NULL
- INDEX `idx_busy_snapshot_lines_code` (`item_code`)

Confirming a snapshot writes BUSY book stock only. It must not change website or physical stock.

### `inventory_variant_stock_counts`

Variant-level physical counts. Product-level `product_stock_counts` remain for products without variants.

- `id` INT AUTO_INCREMENT PRIMARY KEY
- `product_id` INT NOT NULL
- `variant_id` INT NOT NULL
- `bucket` VARCHAR(30) NOT NULL
- `stock_on_hand` INT NOT NULL
- `counted_at` DATETIME NULL
- `counted_by` INT NULL
- `verified` TINYINT(1) NOT NULL DEFAULT 0
- UNIQUE KEY `uq_inventory_variant_stock` (`variant_id`, `bucket`)

A missing row means Not Recorded. A stored `0` is a counted zero only when `verified = 1` or an audit row exists.

### `inventory_count_sessions` and `inventory_count_lines`

- Session: location (`shop`/`warehouse`), counted_at, counted_by, status
- Line: item_code, product_id, variant_id, counted_qty, present flag

### `inventory_reconciliation_cases`

- `id` INT AUTO_INCREMENT PRIMARY KEY
- `product_id` INT NOT NULL
- `variant_id` INT NULL
- `item_code` VARCHAR(120) NOT NULL
- `busy_qty` DECIMAL(20,6) NULL
- `shop_qty` DECIMAL(20,6) NULL
- `warehouse_qty` DECIMAL(20,6) NULL
- `physical_total` DECIMAL(20,6) NULL
- `btc_difference` DECIMAL(20,6) NULL
- `status` VARCHAR(20) NOT NULL
- `opened_at` DATETIME NOT NULL
- `resolved_at` DATETIME NULL

BTC difference = BUSY book stock minus verified total physical stock.

### Later phases, not STEP 43-B

- `inventory_btc_allocations`
- `inventory_purchase_batches` / `inventory_purchase_lines`
- `inventory_sales_batches` / `inventory_sales_lines`
- `inventory_transfers`
- `inventory_sync_runs`
