# STEP49-D production migration package (not executed)

This package prepares additive inventory schema work. It does not authorize production access, migration, posting, or website synchronization.

## Reused durable ledger

Posting continues to write the existing physical balances. Durable history reuses:

- `product_stock_audit_logs` for physical audit
- `inventory_order_movements` for transaction ledger lines
- `inventory_sheet_sync_history` for posting identity and replay protection
- `inventory_website_sync_batches` / `lines` / `audit` for website synchronization history

No parallel authoritative stock balance is created. Historical `inventory_stock_movements` is read-only until its production column shape is verified. Existing historical rows are preserved. Opening balances are not converted into fabricated historical transactions.

## Genuinely required additive objects

Create only if the owner-approved preflight finds them missing:

1. `inventory_order_movements`
2. `inventory_verified_uom_conversions` plus `variant_id` and `approval_status` when those columns are absent
3. `inventory_verified_uom_conversion_history`
4. Existing website-sync policy/history tables if absent

Do not replace `product_unit_conversions`. Historical conversions remain the preferred verified source when that table shape is present and verified.

## Files

- Read-only preflight: `backend/scripts/step49d-production-readonly-preflight.sql`
- Additive SQL: `backend/scripts/step49d-inventory-migration.sql`
- Isolated runner: `backend/scripts/step49d-inventory-migration-runner.js`

The runner refuses `goldencreation_db` and `goldencreation_local`.

## Backup and checksum

1. Take a full logical dump immediately before any later approved migration.
2. Record SHA-256 of the dump and of `step49d-inventory-migration.sql`.
3. Copy `product_stock_counts`, `inventory_variant_stock_counts`, `product_stock_audit_logs`, `inventory_order_movements`, `inventory_item_map`, `inventory_sheet_sync_history`, and website sellable totals.
4. Store the backup off the application host.

## Isolated restore verification

1. Restore the backup onto isolated MySQL and MariaDB.
2. Confirm historical tables were not replaced.
3. Confirm physical and website quantities match the backup.
4. Apply the additive package twice on the restore and confirm idempotency.
5. Keep production posting and website writes disabled.

## Recovery

If a later approved migration fails, restore the verified backup. Do not roll back onto a pre-STEP48 security candidate unless that recovery path is separately approved. Android and STEP48 security deployment remain on hold.

## Production posting feature gate

`productionPostingEnabled` remains false. Isolated posting still requires `GC_ISOLATED_TEST=true` and an `*_itest` database. Owner approval is required before any production gate change.
