# STEP 43-C BUSY stock import schema

These tables are additive and isolated. Apply them only after verifying the database is `gc_ci` or a name ending in `_itest`. Do not apply them to `goldencreation_local` or production. They are not created by normal server startup.

Synthetic workbooks used for this step are development fixtures, not verified official BUSY export formats.

## `inventory_mapping_profiles`

Reusable worksheet, header-row, and column mapping.

- `id` INT AUTO_INCREMENT PRIMARY KEY
- `profile_name` VARCHAR(120) NOT NULL
- `import_kind` VARCHAR(40) NOT NULL
- `worksheet_name` VARCHAR(120) NULL
- `header_row` INT NOT NULL DEFAULT 1
- `mapping_json` JSON NOT NULL
- `created_by` INT NULL
- UNIQUE (`profile_name`, `import_kind`)

## `inventory_item_map`

Exact BUSY item code to website product or variant. Matching never uses product name.

- `item_code` VARCHAR(120) NOT NULL UNIQUE
- `product_id` INT NOT NULL
- `variant_id` INT NULL
- `inventory_uom` VARCHAR(40) NOT NULL
- `mapping_status` VARCHAR(40) NOT NULL DEFAULT 'mapped'

## `busy_stock_snapshots`

- `file_sha256` CHAR(64) UNIQUE
- `semantic_sha256` CHAR(64) UNIQUE
- `snapshot_date` DATE NOT NULL
- `imported_by`, `imported_at`
- `synthetic_fixture` TINYINT(1)
- `status` confirmed

A later confirmed snapshot cannot be replaced by an older snapshot date. Duplicate file hashes and equivalent semantic snapshots are rejected.

## `busy_stock_snapshot_lines`

- original `item_code` text
- `opening_qty` / `closing_qty` DECIMAL(20,6) NULL
- `uom`
- mapped `product_id` / `variant_id`
- `source_row`
- `match_status`

Missing quantities stay NULL. They are never stored as zero.

## `inventory_import_errors` and `inventory_import_previews`

Preview tokens expire. Confirmation re-uploads the workbook and rejects a changed file hash or stale preview.

Confirming a snapshot writes BUSY book stock only. It must not change `products.stock_quantity`, `product_variants.stock`, or `product_stock_counts`.
