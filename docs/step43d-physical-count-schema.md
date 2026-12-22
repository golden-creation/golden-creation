# STEP 43-D physical count schema

These tables are additive and isolated. Apply them only after verifying the database is `gc_ci` or a name ending in `_itest`. Do not apply them to `goldencreation_local` or production. They are not created by normal server startup.

`product_stock_counts.stock_on_hand` remains the canonical operational product-level physical stock source and stays integer. Decimal verified counts are retained separately when they cannot be applied to that integer column.

## `inventory_count_sessions`

Shop or warehouse count session with staff identity, status, approval metadata, optional workbook hash, and synthetic-fixture flag.

## `inventory_count_lines`

- original `item_code` text
- `previous_qty`, `proposed_qty`, `quantity_difference` DECIMAL(20,6) NULL
- blank `proposed_qty` means not counted
- explicit `0` is a counted zero
- `operational_application`: `pending`, `applied`, `blocked`, or `not_applicable`

## `inventory_variant_stock_counts`

Verified variant-level physical counts. Product-level aggregate counts are never copied onto variant rows.

## `inventory_verified_product_counts`

Latest verified product-level count, including decimal quantities that cannot be written to `product_stock_counts`.

## `inventory_count_audit_logs`

Before/after evidence for draft, submit, approve, reject, conflict, and apply actions.

## `inventory_reconciliation_refs`

STEP 43-E preparation. Each BTC reference stores the BUSY snapshot id and the shop/warehouse count session versions. This phase does not create damaged, untraceable, or Bill to Cut adjustments.

Staff count entry never overwrites operational stock. Approval is required. Production operational application stays disabled.
