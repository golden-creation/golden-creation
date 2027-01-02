# STEP49-F4 — Final Production Schema Compatibility

Date: 25 December 2026  
Project: Golden Creation  
Inventory-only candidate: `D:\gc-step49e-inventory-candidate`  
Original dirty worktree: `D:\golden-creation-packaging-candidate`  
Confirmed production SHA: `64e952215b0b6c1812e83e3d602892a54c0a4055`  
Production MariaDB: 10.11.16  
Deployment: not deployed  
Production release readiness: **NO-GO**

This step continued from completed STEP49-E. Local compatibility resolution only. Production access, production migration, production stock posting, commit, push, and deployment were not performed. The original dirty worktree was not reset, stashed, cleaned, or overwritten. Website stock synchronization, BUSY automation, Google Sheets automation, Android development, and STEP48 security remain on HOLD.

Unchanged UI tests and the full inventory implementation were not repeated.

## Exact schema compatibility findings

Verified production schema supplied by the owner was compared with the STEP49-E candidate and the STEP49-D migration package.

| Object | Production | STEP49-E candidate assumption | F4 finding |
| --- | --- | --- | --- |
| `product_stock_counts` | Exists. `product_id INT`, `bucket VARCHAR(30)`, `stock_on_hand/reserved_stock/reorder_level DECIMAL(20,6)`, unique product+bucket, no `variant_id` | STEP43 integer-compatible product stock and variant table | Compatible as the only physical balance if posting preserves decimals and blocks variants |
| `inventory_stock_movements` | Exists with product, location, signed decimal quantity, balance after, source identity, nullable `source_line_id`, UOM factor, unit config, reversal, actor, reason | Left unwritten pending column verification | Safe to reuse as the only durable physical ledger after additive `posting_identity` |
| `inventory_order_movements` | Does not exist | Required durable ledger for STEP49 posting | Must not be created. Creating it would add a second authoritative ledger |
| `inventory_verified_uom_conversions` | Does not exist | Isolated conversion table | Not required. Historical `product_unit_conversions` is the verified source |
| `product_stock_audit_logs` | Exists with decimal quantities, before/after, adjustment type, delta, reason, actor | Integer audit columns in local expansion schema | Compatible if posting writes decimals and does not rewrite history |
| `inventory_physical_counts` | Exists and references `inventory_stock_movements` | Not integrated with STEP49 posting | Preserve existing rows. Count posting writes a new `inventory_stock_movements` row and does not rewrite historical count rows |
| `inventory_transfers` / `inventory_transfer_lines` | Exist | STEP49 transfer posting wrote stock + `inventory_order_movements` | Preserve historical transfer rows. Isolated transfer posting writes two stock-movement rows and conserves combined physical stock |
| `product_unit_config_versions`, `product_unit_conversions`, `inventory_unit_master` | Exist | Historical conversion source when schema kind is historical | Compatible verified UOM source. Factor 1 is never assumed |
| Four inventory sheet persistence tables | Exist | Posting identity stored in `inventory_sheet_sync_history.sync_ref` | Compatible workflow identity store. Not a physical ledger |
| `inventory_variant_stock_counts` | Not present in the verified production listing | Required by STEP49-E posting | Variant-level posting is blocked |
| STEP49-D migration | Would create `inventory_order_movements` and `inventory_verified_uom_conversions` | Previous additive package | Superseded. Do not apply the D package to production |

Supporting objects required for ledger reuse, but not fully listed in the owner verification, remain preflight items: `inventory_locations`, `inventory_unit_aliases`, `accounting_voucher_lines`, BUSY snapshot tables, and the exact production columns of `inventory_physical_counts` and `inventory_transfers`. Isolated replicas included the previously verified historical shapes for those supporting objects. Production GO remains blocked until the read-only preflight confirms them.

### Nullable `source_line_id` uniqueness

The existing unique key is `source_type + source_reference + product_id + location_id + source_line_id`. `source_line_id` is nullable and references `accounting_voucher_lines`. In MariaDB/MySQL, UNIQUE treats NULL as distinct, so two manual posting rows with the same source identity and NULL `source_line_id` can both insert. Isolated tests reproduced that limitation on MySQL 8.0.46 and MariaDB 10.11.14. F4 does not rely on that unique key. New posts use a separate unique `posting_identity`. Historical rows keep `posting_identity` NULL.

### Existing stock writers

These writers can change physical stock or stock-movement history and must not run concurrently with STEP49 posting:

- `backend/services/order-cancellation.js` updates `product_stock_counts`
- `backend/services/order-inventory-lifecycle.service.js` updates `product_stock_counts` on dispatch and writes `inventory_order_movements` only when that table exists
- `backend/services/physical-count.service.js` can apply isolated operational counts to `product_stock_counts`; historical count writes stay refused
- `backend/services/stock-transfer.service.js` and admin stock editors can write `product_stock_counts`
- STEP49 isolated posting writes `product_stock_counts`, `product_stock_audit_logs`, and now `inventory_stock_movements` in one transaction

Production posting remains off, so this step did not activate a second writer. Duplicate posting identities are rejected. Concurrent stock change is rejected when `expectedBefore` does not match.

## Final ledger architecture

One authoritative physical balance: `product_stock_counts` at product + bucket, DECIMAL(20,6).

One authoritative durable movement ledger: existing `inventory_stock_movements`.

- Historical rows remain unchanged, including NULL `posting_identity`
- Isolated STEP49 posts insert new rows with `source_type = inventory_posting`, `source_line_id = NULL`, verified `factor_to_base`, `unit_config_version_id`, original quantity/unit, signed base quantity, and `balance_after`
- Unique `posting_identity` provides idempotency without relying on nullable `source_line_id`
- `product_stock_audit_logs` remains the before/after audit trail
- `inventory_sheet_sync_history` remains the workflow/idempotency record for posting batches
- Opening balances remain currently recorded quantities. Historical transactions are not invented

`inventory_order_movements` is not required for production STEP49 posting. If a later website-order lifecycle needs a dedicated idempotency table, that table would record order-event keys only. It would not store a second physical balance and would not replace `inventory_stock_movements`. Current production website-order idempotency continues to use order flags such as `physical_stock_deducted_at` together with `product_stock_counts`. This package does not create `inventory_order_movements`.

Physical-count history stays in `inventory_physical_counts` and continues to reference `inventory_stock_movements`. Transfer history stays in `inventory_transfers` / `inventory_transfer_lines`. STEP49 posting does not rewrite those historical rows.

## Required migration changes

Supersede `backend/scripts/step49d-inventory-migration.sql`. Do not create `inventory_order_movements` or `inventory_verified_uom_conversions`.

Minimum additive package: `backend/scripts/step49f4-inventory-migration.sql`

```sql
ALTER TABLE inventory_stock_movements
  ADD COLUMN posting_identity VARCHAR(160) NULL AFTER reason;

ALTER TABLE inventory_stock_movements
  ADD UNIQUE KEY uq_inventory_stock_movement_posting_identity (posting_identity);
```

Checksum: `fbedb793b7ba83a3bc6a890fc5398f1e58dd30044af400ea2aef03131fdc8871`

The isolated runner applied the package twice on `gc_49f4_itest`. Production executed: no.

## Remaining production preflight commands

Do not run these until the owner separately authorizes a read-only production session. Do not print credentials, customer rows, or payment identifiers.

Consolidated SQL: `backend/scripts/step49f4-production-readonly-preflight.sql`  
Checksum: `bb1c887fd96f0143c407974465be2b82037e9b4cca6cb99b1871fb2ccc9f9319`

```bash
# STEP49-F4 read-only VPS preflight. No writes.
set +x
readlink -f /opt/goldencreation/current || true
ls -ld /opt/goldencreation/current /opt/goldencreation/releases 2>/dev/null || true
for f in /opt/goldencreation/current/COMMIT /opt/goldencreation/current/.commit /opt/goldencreation/shared/DEPLOY_SHA; do
  if [ -f "$f" ]; then echo "sha_file=$f"; tr -d '\n' < "$f"; echo; fi
done
```

```bash
# Use the production socket client. Do not echo DB_PASSWORD.
# Stop if required physical-stock, historical ledger, UOM, location, audit, or persistence objects are missing.
# Stop if inventory_order_movements exists beside inventory_stock_movements.
# Stop if product_stock_counts has variant_id or non-decimal quantities.
# Stop if source_line_id is the only uniqueness protection for manual posts.
# Stop if duplicate product/bucket rows, negative stock, reserved overcommit, or invalid conversion factors are non-zero.
mysql --protocol=socket --database=goldencreation_db --batch --raw < /path/to/step49f4-production-readonly-preflight.sql
```

After a separately approved additive migration only:

```sql
SELECT posting_identity, COUNT(*) AS duplicate_posting_identities
  FROM inventory_stock_movements
 WHERE posting_identity IS NOT NULL
 GROUP BY posting_identity
HAVING COUNT(*) > 1;
```

Do not run the additive migration on production in this step.

## Focused test results

Isolated databases reproduced the verified production schema on `gc_49f4_itest`. Local catalog MySQL `127.0.0.1:3306` was not used. Unchanged UI tests and the full backend suite were not repeated.

| Suite | Result |
| --- | --- |
| STEP49-F4 isolated MySQL 8.0.46 port 3308 | 1/1 passed |
| STEP49-F4 isolated MariaDB 10.11.14 port 3312 | 1/1 passed |
| STEP49-B posting unit | 3/3 passed |
| STEP49-D ledger/UOM unit | 5/5 passed |
| Isolated MySQL read-only preflight SQL | 23 statements completed |
| Isolated MariaDB read-only preflight SQL | 23 statements completed |

Verified on the production-schema replicas:

- `inventory_order_movements` and `inventory_verified_uom_conversions` remained absent
- posting stayed blocked until `posting_identity` existed
- nullable `source_line_id` unique key allowed duplicate NULL source rows
- decimal purchase `1.250000` was preserved
- BOX conversion used verified factor 12, not assumed factor 1
- variant-level posting was blocked
- transfer conserved combined physical stock
- historical movement, physical-count, and transfer rows remained unchanged
- website catalog stock remained unchanged
- production posting gates remained off

The first isolated MariaDB schema create was slower than later reruns. Later sequential MariaDB compatibility reruns passed.

Untested: complete backend suite, GitHub CI, frontend/admin production builds, live production preflight execution, production `inventory_locations` / `inventory_unit_aliases` / physical-count / transfer-header column dump.

## Original dirty worktree preservation

Original `HEAD` remained `64e952215b0b6c1812e83e3d602892a54c0a4055`. Original porcelain status remained 634 lines.

| File | SHA-256 |
| --- | --- |
| `backend/routes/admin.routes.js` | `9B2DA92046968D6BE5EB82EEE18B8138B98236750F2E967A3335F8DBD51E5C13` |
| `saas-panel/src/lib/api.js` | `E2492AC2F49BC8A13AB4E7ADB415215457F3F3DA17682E06FA1FE02A241F827A` |
| `CHANGELOG.md` | `03A8E6641D159CE9DE7B74973FB008260E92A3F73B5D16287551BC6D87A95D55` |

## Production GO/NO-GO decision

**NO-GO.**

Local schema compatibility is resolved for isolated posting against the verified production ledger and decimal product stock. Production remains blocked because:

1. The owner has not authorized the read-only production preflight.
2. Supporting production objects not fully listed in this step still need that preflight: locations, unit aliases, voucher-line reference, physical-count columns, and transfer-header columns.
3. The additive `posting_identity` migration has not been approved or applied.
4. Production posting, website synchronization, BUSY API, and Google Sheets automation remain off.
5. STEP48 security and Android remain on HOLD.
6. Complete backend suite and GitHub CI have not been rerun for this candidate.
7. No inventory-only commit exists yet.

Until those approvals, do not migrate, post stock, commit, push, or deploy.
