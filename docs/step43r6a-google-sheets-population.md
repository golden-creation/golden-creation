# STEP 43-R6-A Google Sheets population and sheet persistence

This local candidate prepares additive persistence for Google Sheets history and a gated initial population path. It does not execute production migration, live synchronization, or scheduling.

## Migration scope

Create only these tables, using the existing HIJ definitions:

- `inventory_sheet_configs`
- `inventory_sheet_sync_history`
- `inventory_sheet_row_versions`
- `inventory_sheet_count_staging`

Do not run `ensureInventoryHijSchema` against production. That helper also creates transfer, movement, and lifecycle tables and refuses historical schemas.

The prepared runner is `backend/scripts/inventory-sheet-persistence-migration-runner.js`. It stays stopped unless `GC_EXECUTE_SHEET_PERSISTENCE_MIGRATION=yes` and `GC_OWNER_APPROVAL=STEP43-R6A-SHEET-PERSISTENCE-MIGRATION-APPROVED`. It also requires exact `goldencreation_db` identity, hostname match, checksummed backup evidence, isolated restore verification, existing-table compatibility inspection, and unchanged operational stock snapshots.

The four tables have no foreign keys. They do not replace catalog, BUSY, BTC, or physical-count ledgers.

Historical production schema evidence from earlier STEP 43 inspections: `inventory_sheet_configs`, `inventory_sheet_sync_history`, `inventory_sheet_row_versions`, and `inventory_sheet_count_staging` are absent. Count verification tables `inventory_verified_product_counts` and `inventory_variant_stock_counts` are also absent on that historical schema. Initial population therefore leaves uncounted shop and warehouse quantities blank and never writes operational stock.

## R6-J identity, partial population, and quarantine

Products with variants contribute variant SKUs only. Products without variants contribute the product SKU. Parent and variant rows keep the original SKU and use a distinct `Catalog Identity` of `p{productId}:v{variantId or 0}:{sku}`. BTC rows use `Case Ref`, not item code alone.

Genuine duplicate product identities stay excluded. Apply without `partial: true` remains blocked while those exclusions remain. Owner-approved partial population requires Super Admin confirmation, `partial: true`, the network gate, and the four persistence tables. Durable `quarantine_exclusion` records are written to `inventory_sheet_row_versions`. Existing staff counts are preserved by catalog identity, or by SKU only when that SKU is unique.

Quarantined identities cannot enter operational sheet synchronization, count staging, BUSY posting, or website stock writes. Staff remarks stay unapproved. Original, reviewed, and generated BUSY workbooks stay outside Git. Staff-correction preview fails closed if the local closure report is absent.

No additional production migration is required for this release. Historical Shop and Warehouse count save/submit use `inventory_sheet_count_staging` and `inventory_sheet_sync_history`. Count approval and operational stock apply remain blocked on the historical schema.

## Temporary VPS JSON cleanup

After persistent `GOOGLE_SHEETS_CLIENT_EMAIL`, `GOOGLE_SHEETS_PRIVATE_KEY`, and `GOOGLE_SHEETS_SPREADSHEET_ID` are confirmed present in `/opt/goldencreation/shared/.env` by presence-only checks:

1. Confirm Test Connection still succeeds with credentials exposed: no.
2. Confirm the API process does not read the temporary JSON path.
3. Delete only the temporary service-account JSON file from the VPS.
4. Do not print the private key, do not copy the JSON into Git, chat, or backups of the application tree.
5. Keep `GOOGLE_SHEETS_LIVE`, `GOOGLE_SHEETS_SCHEDULER`, and `GOOGLE_SHEETS_NETWORK` unset or `false` except during an approved network window.

## Gates

BUSY confirmation, register posting, BTC posting, website stock updates, live Sheets synchronization, and the scheduler stay OFF.
