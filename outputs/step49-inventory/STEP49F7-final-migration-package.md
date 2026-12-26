# STEP49-F7 — Final Warehouse Location and Migration Package

Date: 25 December 2026  
Project: Golden Creation  
Inventory-only candidate: `D:\gc-step49e-inventory-candidate`  
Original dirty worktree: `D:\golden-creation-packaging-candidate`  
Confirmed production SHA: `64e952215b0b6c1812e83e3d602892a54c0a4055`  
Production MariaDB: 10.11.16  
Deployment: not deployed  
Production migration readiness: **package prepared; production execution remains NO-GO until owner approval**

This step continued from STEP49-F6. Local preparation only. Production access, production migration, feature activation, commit, push, and deployment were not performed. The original dirty worktree was not reset, stashed, cleaned, or overwritten. Android, BUSY automation, Google Sheets automation, website stock synchronization, and STEP48 security remain on HOLD.

## F6 production evidence used

Owner-supplied production preflight: **32/33 PASS**.  
Only failed prerequisite: `active_warehouse_location_unique`.

Existing `inventory_locations` row:

| Field | Value |
| --- | --- |
| id | 1 |
| code | MAIN_STORE |
| name | Main Store |
| normalized_name | mainstore |
| stock_bucket | shop |
| website_eligible | 1 |
| status | Active |

No Warehouse location row exists.

Recorded physical stock, not treated as verified physical counts:

| Bucket | Records | Positive | Zero |
| --- | --- | --- | --- |
| Shop | 5789 | 2199 | 3590 |
| Warehouse | 5789 | 273 | 5516 |

Shop posting can already resolve MAIN_STORE because `stock_bucket = shop`. Warehouse posting currently cannot resolve a location. `resolveLocationId` selects exactly one Active `inventory_locations` row by `stock_bucket` and `status`. It does not read `website_eligible`.

## Final authorized migration package

**Filename:** `backend/scripts/step49f7-inventory-migration.sql`  
**SHA-256:** `0e0ccad8d72a43125bed0b3b2ffa8a90a7680f0681551017519afb4be5e8e016`

This is the only migration package authorized for a later owner-approved production execution.

The package:

1. Adds nullable `posting_identity VARCHAR(160)` on `inventory_stock_movements` when absent.
2. Adds unique index `uq_inventory_stock_movement_posting_identity` when absent.
3. Verifies MAIN_STORE remains exactly the F6 row.
4. Inserts one Warehouse location only when no Warehouse row exists:
   - code: `WAREHOUSE`
   - name: `Warehouse`
   - normalized_name: `warehouse`
   - stock_bucket: `warehouse`
   - website_eligible: `0`
   - status: `Active`
5. Leaves the Warehouse `id` to MariaDB auto-increment.
6. Rejects conflicting names, codes, normalized names, buckets, duplicate Active Warehouse rows, extra Active Shop rows, and any Godown location.
7. Stops on an incompatible existing `posting_identity` column or unique index.
8. Leaves stock quantities, reservations, website stock, UOM configurations, and historical rows unchanged.
9. Uses explicit conflict checks. It does not use `INSERT IGNORE`.

MariaDB `ALTER TABLE` and `CREATE PROCEDURE` implicit-commit. A failed later step can leave a partial additive state. Recovery is: detect the partial state, then re-run this same package after the conflict is cleared. The package completes only the missing additive pieces.

## Superseded packages prohibited for production execution

| Package | Status |
| --- | --- |
| `backend/scripts/step49d-inventory-migration.sql` | **PROHIBITED**. Creates `inventory_order_movements` and `inventory_verified_uom_conversions`. |
| `backend/scripts/step49d-inventory-migration-runner.js` | **PROHIBITED**. |
| `backend/scripts/step49f4-inventory-migration.sql` | **PROHIBITED**. Adds `posting_identity` only and does not initialize Warehouse. |
| `backend/scripts/step49f4-apply-isolated-migration.js` | **PROHIBITED** for production. Isolated F4 helper only. |

## Isolated MariaDB verification

Isolated engine: MariaDB 10.11.14 on `127.0.0.1:3312`.  
Catalog MySQL `127.0.0.1:3306` was not used. Production was not accessed.

Replica shape: production MAIN_STORE-only locations, `normalized_name` present, Warehouse stock rows present, Warehouse location absent, `posting_identity` absent.

| Check | Result |
| --- | --- |
| First migration execution | PASS |
| Second execution idempotent | PASS |
| Exactly one Active Shop and one Active Warehouse | PASS |
| MAIN_STORE preserved exactly | PASS |
| Warehouse id generated, not hardcoded | PASS |
| Existing recorded balances, reservations, website stock, UOM, historical movement unchanged by migration | PASS |
| Warehouse posting resolved generated Warehouse location id | PASS |
| `website_eligible=0` did not block authorized isolated physical posting | PASS |
| Conflicting Warehouse `website_eligible`, changed MAIN_STORE, Godown row, duplicate Active Warehouse | PASS, migration stopped and recorded balances unchanged |
| Partial state after `posting_identity` column-only DDL | Detected as `partial`, recovered by re-running the same package |
| `POSTING_GATES.productionPostingEnabled` | false |
| `POSTING_GATES.websiteStockWrites` | false |
| BUSY API and Google Sheets gates | false |
| `SELLABLE_STOCK_POLICY.executionEnabled` | false |

Focused tests: `backend/test/step49f7-migration-location-compat.test.js`  
Command:

```powershell
$env:DOTENV_CONFIG_PATH = "D:\gc-step49e-inventory-candidate\outputs\step49f7-isolated-mariadb.env"
node --test --test-concurrency=1 test/step49f7-migration-location-compat.test.js
```

Result: 3/3 passed, then 3/3 passed on immediate rerun. Failed: 0. Skipped: 0. Full backend, frontend, admin, lint, and production builds were not run in this step.

## Post-migration read-only verification

**Filename:** `backend/scripts/step49f7-post-migration-readonly-verification.sql`  
**SHA-256:** `2e06099c363844d905aade7cc3bd7cf69400def37b96f91fb51d3eb4853e6643`

Do not run this on production until the owner separately authorizes the migration and a later read-only verification session.

```bash
# STEP49-F7 post-migration read-only verification. Owner-authorized session only.
# No writes, posting, website sync, commit, push, or deployment.
set +x
set -euo pipefail
SQL_FILE=/path/to/step49f7-post-migration-readonly-verification.sql
EXPECTED='2e06099c363844d905aade7cc3bd7cf69400def37b96f91fb51d3eb4853e6643'
ACTUAL=$(sha256sum "$SQL_FILE" | awk '{print $1}')
echo "verification_sha256=$ACTUAL"
if [ "$ACTUAL" != "$EXPECTED" ]; then
  echo 'FAIL checksum mismatch; aborting before SQL execution'
  exit 1
fi
IDENTITY=$(mysql --protocol=socket --database=goldencreation_db --batch --raw --skip-column-names -e "SELECT CONCAT(DATABASE(), ' ', VERSION())")
echo "identity=$IDENTITY"
case "$IDENTITY" in
  "goldencreation_db 10.11."*) ;;
  *) echo 'FAIL database identity or MariaDB version; aborting'; exit 1 ;;
esac
mysql --protocol=socket --database=goldencreation_db --batch --raw < "$SQL_FILE"
```

Required PASS rows after a successful migration and before any authorized posting:

- `posting_identity_varchar160_nullable`
- `posting_identity_unique`
- `main_store_preserved`
- `active_shop_location_unique`
- `active_warehouse_location_unique`
- `warehouse_id_not_hardcoded_check`
- `no_godown_location`
- `inventory_order_movements_absent`
- `inventory_verified_uom_conversions_absent`
- `historical_posting_identity_null`

Compare returned Shop and Warehouse aggregates with the F6 recorded baseline. Those recorded balances remain unverified physical counts. A later authorized posting will make `historical_posting_identity_null` inapplicable and must not be used as a post-posting check.

If verification shows `posting_identity` present and the unique index or Warehouse row absent, treat the apply as partial. Do not invent a rollback of committed MariaDB DDL. Re-run the same F7 package only after confirming MAIN_STORE is unchanged and no location conflict exists.

## Inventory-only release manifest

Include only these candidate files in a later inventory release, after owner approval:

- `backend/controllers/inventory-manual-entry.controller.js`
- `backend/controllers/inventory-posting.controller.js`
- `backend/controllers/inventory-transaction.controller.js`
- `backend/routes/admin.routes.js` inventory hunks only
- `backend/services/inventory-ledger.service.js`
- `backend/services/inventory-manual-entry.js`
- `backend/services/inventory-manual-entry.service.js`
- `backend/services/inventory-posting-engine.js`
- `backend/services/inventory-posting-workflow.service.js`
- `backend/services/inventory-posting.service.js`
- `backend/services/inventory-sellable-stock-policy.js`
- `backend/services/inventory-uom-conversion.service.js`
- `backend/services/inventory-unit-config.js`
- `backend/services/inventory-transaction-engine.js`
- `backend/services/inventory-transaction-workflow.service.js`
- `backend/services/busy-correction-approval.service.js` manual-entry hunk only
- `backend/scripts/step49b-isolated-uom-schema.js`
- `backend/scripts/step49b-seed-isolated-inventory.js`
- `backend/scripts/step49b-prepare-isolated-db.js`
- `backend/scripts/step49b-run-seed.js`
- `backend/scripts/step49c-production-readonly-preflight.sql`
- `backend/scripts/step49d-production-readonly-preflight.sql`
- `backend/scripts/step49e-production-readonly-preflight.sql`
- `backend/scripts/step49f4-production-readonly-preflight.sql`
- `backend/scripts/step49f4-production-schema-fixture.js`
- `backend/scripts/step49f4-prepare-isolated-db.js`
- `backend/scripts/step49f4-run-isolated-preflight.js`
- `backend/scripts/step49f5-production-readonly-preflight.sql`
- `backend/scripts/step49f5-write-vps-command.js`
- `backend/scripts/step49f7-inventory-migration.sql`
- `backend/scripts/step49f7-post-migration-readonly-verification.sql`
- `backend/scripts/step49f7-apply-isolated-migration.js`
- `backend/scripts/step49f7-prepare-isolated-db.js`
- `backend/scripts/step49f7-production-schema-fixture.js`
- `backend/test/step49a-manual-bulk-inventory.test.js`
- `backend/test/step49a-manual-entry-draft.test.js`
- `backend/test/step49b-posting-unit.test.js`
- `backend/test/step49b-posting-isolated.test.js`
- `backend/test/step49c-posting-workflow-unit.test.js`
- `backend/test/step49c-posting-workflow-isolated.test.js`
- `backend/test/step49d-ledger-uom-unit.test.js`
- `backend/test/step49d-ledger-uom-isolated.test.js`
- `backend/test/step49e-production-permissions.js`
- `backend/test/step49e-release-isolation-isolated.test.js`
- `backend/test/step49f4-production-schema-compat.test.js`
- `backend/test/step49f7-migration-location-compat.test.js`
- `saas-panel/src/components/InventoryManualEntryGrid.jsx`
- `saas-panel/src/lib/inventoryManualEntryUi.js`
- `saas-panel/src/lib/inventoryManualEntryUi.test.js`
- `saas-panel/src/lib/adminApi.js` inventory helper hunks only
- `saas-panel/src/pages/PhysicalCountWorkspace.jsx`
- `saas-panel/src/pages/BusyTransactionProcessing.jsx`
- `saas-panel/src/pages/StockTransferWorkspace.jsx`
- `saas-panel/src/pages/BusyAdjustmentWorkspace.jsx`
- `saas-panel/src/pages/BtcReconciliation.jsx`
- `saas-panel/src/pages/BusyStockImport.jsx`
- `saas-panel/src/pages/BusyCorrectionReview.jsx`
- `saas-panel/src/pages/WebsiteStockSync.jsx`
- `saas-panel/src/pages/InventoryReports.jsx`
- `saas-panel/src/pages/InventoryReconciliationDashboard.jsx`
- `saas-panel/src/pages/GoogleSheetsFoundation.jsx`
- `docs/step49b-isolated-posting-schema.md`
- `docs/step49c-production-readiness.md`
- `docs/step49d-website-sellable-stock-policy.md`
- `docs/step49d-production-migration.md`
- `docs/step49e-vps-readonly-preflight.md`
- `CHANGELOG.md`

Keep in the candidate for local evidence, and exclude from a production runtime copy unless the owner asks for the reports:

- `outputs/step49-inventory/STEP49E-release-isolation-preflight.md`
- `outputs/step49-inventory/STEP49F4-production-schema-compatibility.md`
- `outputs/step49-inventory/STEP49F5-vps-preflight-command.sh`
- `outputs/step49-inventory/STEP49F7-final-migration-package.md`

Local-only and not part of a production release:

- `backend/config/runtime-safety.js` isolated `*_itest` startup allowance
- `backend/test/isolated-admin-api-runtime.js`
- `saas-panel/vite.step49e.config.js`
- `outputs/step49e-isolated-mysql.env`
- `outputs/step49f4-isolated-mysql.env`
- `outputs/step49f4-isolated-mariadb.env`
- `outputs/step49f7-isolated-mariadb.env`
- candidate `saas-panel/dist` rebuild artifacts
- isolated fixture and apply helpers that write to `*_itest` databases

Retain in the repository as prohibited historical packages, and do not execute them:

- `backend/scripts/step49d-inventory-migration.sql`
- `backend/scripts/step49d-inventory-migration-runner.js`
- `backend/scripts/step49f4-inventory-migration.sql`
- `backend/scripts/step49f4-apply-isolated-migration.js`

Exclude unfinished STEP48 security changes, Delhivery wallet changes, Android changes, secrets, operational spreadsheets, and synthetic production data.

## Inventory-only commit file list

No commit was created. When the owner later authorizes a commit, stage only the inventory-only manifest files above, plus the prohibited historical packages if they are not already tracked. Do not use `git add -A` or `git add .`. Do not stage original-worktree STEP48 files, Android files, `.env` secrets, or `saas-panel/dist` rebuild artifacts unless the owner separately asks.

## CI execution plan

This step did not commit or push, so GitHub CI was not run.

When the owner later authorizes a commit and push:

1. Run GitHub CI on the inventory-only commit: backend MySQL 8.0, backend MariaDB 10.11, frontend lint/tests/build, admin lint/tests/build.
2. Re-run the focused F7 MariaDB test against isolated `gc_49f7_itest`.
3. Before any release, run the full backend suite on isolated MySQL 8.0.46 port 3308 and MariaDB 10.11.14 port 3312, plus frontend and admin tests, lint, and production builds.
4. Report failed, skipped, and untested cases. Do not deploy if CI fails or the full suite is incomplete.

## Original dirty worktree preservation

Original `HEAD` remained `64e952215b0b6c1812e83e3d602892a54c0a4055`. Original porcelain status remained 634 lines. Mixed-file hashes after F7:

| File | SHA-256 |
| --- | --- |
| `backend/routes/admin.routes.js` | `9B2DA92046968D6BE5EB82EEE18B8138B98236750F2E967A3335F8DBD51E5C13` |
| `CHANGELOG.md` | `03A8E6641D159CE9DE7B74973FB008260E92A3F73B5D16287551BC6D87A95D55` |
| `saas-panel/src/lib/api.js` | `E2492AC2F49BC8A13AB4E7ADB415215457F3F3DA17682E06FA1FE02A241F827A` |

## Remaining risks

- Isolated verification used MariaDB 10.11.14. Production is MariaDB 10.11.16.
- Production `normalized_name` column type was not independently re-read in this step. The F7 package requires the column and writes `warehouse`.
- Recorded Shop and Warehouse balances remain unverified physical counts.
- Full backend, frontend, admin, lint, and production-build suites were not run in F7.
- GitHub CI has not run because no commit or push was made.
- Feature activation remains a separate later approval.

## Final migration readiness and remaining owner approvals

The F7 additive package is prepared and isolated-verified. Production migration remains **NO-GO** until the owner approves each of the following:

1. Accept `backend/scripts/step49f7-inventory-migration.sql` checksum `0e0ccad8d72a43125bed0b3b2ffa8a90a7680f0681551017519afb4be5e8e016` as the only production migration package.
2. Confirm that STEP49-D and STEP49-F4 packages will not be executed.
3. Authorize a production backup and rollback check.
4. Authorize production execution of the F7 package.
5. Authorize the later read-only post-migration verification.
6. Keep production posting, website stock synchronization, BUSY automation, Google Sheets automation, Android, and STEP48 on HOLD until separate activation approval.
7. Authorize any later inventory-only commit, push, CI, and deployment as distinct steps.

No production migration was executed in this step.
