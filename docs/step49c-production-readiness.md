# STEP49-C production readiness (not executed)

This document prepares production posting. It does not authorize production access, migration, or posting.

## Current posting path

Authorized posting writes the existing physical tables:

- `product_stock_counts`
- `inventory_variant_stock_counts`
- `product_stock_audit_logs`

Workflow identity, drafts, and replay protection reuse `inventory_sheet_sync_history`. Website sellable stock remains `products.stock_quantity`. BUSY book stock remains snapshot evidence. No parallel inventory ledger is created.

STEP45-FINAL tables `inventory_movement_batches`, `inventory_movement_lines`, `inventory_website_sync_batches`, `inventory_website_sync_lines`, and `inventory_btc_resolutions` remain optional owner decisions for durable production movement history. They are not required for the current isolated posting engine.

## Minimal compatible migration

Do not duplicate historical inventory tables. Do not rewrite `product_unit_conversions`.

Required existing objects, if a later owner-approved production preflight finds them missing:

1. STEP43 physical-count tables and columns listed in the preflight.
2. Google Sheets persistence tables, especially `inventory_sheet_sync_history` with unique `sync_ref`.
3. Mapped verified UOM on `inventory_item_map`.

Genuinely optional additive table, only if the owner later wants non-matching UOM posting:

```sql
CREATE TABLE IF NOT EXISTS inventory_verified_uom_conversions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  product_id INT NOT NULL,
  from_uom VARCHAR(40) NOT NULL,
  to_uom VARCHAR(40) NOT NULL,
  factor_to_base DECIMAL(28,10) NOT NULL,
  verified TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_inventory_verified_uom (product_id, from_uom, to_uom)
);
```

Same-UOM posting does not need this table. Differing UOMs never assume factor 1. If the table is absent and the entered UOM differs from the verified inventory UOM, posting is refused.

If production already has verified factors on historical `product_unit_conversions`, the owner may later approve a read-only mapping onto that preserved table. That reuse is not enabled in this step.

## Read-only preflight

Script: `backend/scripts/step49c-production-readonly-preflight.sql`

Run only after explicit owner authorization, against a read-only session. This step does not execute it.

## Migration execution plan

1. Owner approves the preflight result.
2. Take a verified backup.
3. Restore that backup onto an isolated MySQL and MariaDB copy.
4. Apply only the missing required objects on the isolated restore.
5. Re-run the preflight on the restore.
6. Keep production posting disabled.

No production migration is executed in STEP49-C.

## Backup requirements

- Full logical dump of the production database immediately before any later approved migration.
- Separate copies of `product_stock_counts`, `inventory_variant_stock_counts`, `product_stock_audit_logs`, `inventory_item_map`, and `inventory_sheet_sync_history`.
- Record website `products.stock_quantity` totals so sellable stock can be proven unchanged.
- Store the backup off the application host and verify checksums.

## Isolated restore verification

1. Restore the backup to isolated MySQL and MariaDB.
2. Confirm schema kind is compatible and historical tables were not replaced.
3. Confirm physical opening quantities match the backup.
4. Confirm website sellable totals match the backup.
5. Confirm posting remains disabled unless `GC_ISOLATED_TEST` and an `*_itest` database are both set.

## Recovery-compatible release plan

1. Keep production posting disabled.
2. Deploy application code only after CI and owner approval.
3. If a later approved posting enablement fails, restore physical quantities from the pre-change backup and audit log. Do not rewrite website sellable stock as part of physical recovery.
4. Do not automatically roll back to a pre-STEP48 security release.

## Production posting gate configuration

Keep all of the following until explicit owner approval:

- `productionPostingEnabled = false`
- `GC_ISOLATED_TEST` unset or false in production
- production `DB_NAME` is not `gc_ci` and does not end in `_itest`
- website stock writes off
- BUSY book-stock writes off
- BUSY API off
- Google Sheets automation off
- assumed UOM factor 1 off

Application startup must not enable production posting or create inventory tables.
