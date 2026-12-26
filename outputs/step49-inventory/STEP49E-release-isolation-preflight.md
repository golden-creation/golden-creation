# STEP49-E — Inventory-Only Release Isolation and Final Preflight Preparation

Date: 25 December 2026  
Project: Golden Creation  
Original workspace: `D:\golden-creation-packaging-candidate`  
Inventory-only candidate: `D:\gc-step49e-inventory-candidate`  
Branch: `release/delhivery-packaging-admin-b46`  
Last known production SHA: `64e952215b0b6c1812e83e3d602892a54c0a4055`  
Deployment: not deployed  
Production release readiness: **NO-GO**

This step continued from completed STEP49-D. STEP49-A/B/C/D implementation was not repeated. Production database access, production migration, production gate activation, commit, push, and deployment were not performed. The original dirty worktree was not reset, stashed, cleaned, or overwritten.

The last known production SHA is the current original `HEAD` and the candidate worktree base. It was not independently confirmed against the live VPS in this step.

## Target configuration prepared, not activated

- Manual physical stock posting after explicit production approval
- Durable inventory transaction ledger
- Verified UOM conversion
- Controlled manual website stock synchronization
- BUSY API automation OFF
- Google Sheets automatic synchronization OFF
- Android development and STEP48 security deployment remain HOLD

## Release baseline and dependencies

Required STEP49 inventory work depends on the production-compatible contracts already present at `64e9522`:

- Bearer admin login through `/api/admin/login`
- Existing `/inventory` permission mapping
- STEP43 physical-stock, audit, item-map, and sheet-persistence tables
- Existing `inventory_order_movements` unique `movement_key`
- Existing website-order movement writers

The inventory candidate does not require unfinished STEP48 MFA, CSRF, password-upgrade, or `customer-safe-error` code. Those helpers are absent from the baseline and were therefore removed from the candidate controllers. Production login and permission checks were left unchanged.

## Mixed-file isolation results

| File | Original dirty worktree | Inventory-only candidate |
| --- | --- | --- |
| `backend/routes/admin.routes.js` | Mixed STEP48 MFA/auth, STEP49 inventory routes, and Delhivery wallet upload | Baseline auth plus STEP49 inventory imports and routes only |
| `saas-panel/src/lib/api.js` | STEP48 CSRF, session migrate, and password-upgrade changes | Unchanged production Bearer token client |
| `saas-panel/src/lib/adminApi.js` | STEP48 CSRF headers, Delhivery wallet XLSX helper, and STEP49 inventory helpers | Baseline helpers plus STEP49 inventory helpers only |
| `saas-panel/src/App.jsx` | STEP48 session display change | Unchanged production file |
| `backend/app.js` / `backend/server.js` | STEP48 security middleware and production schema gate | Unchanged production files |
| Inventory controllers | Dirty STEP49 files imported STEP48 `customer-safe-error` | Production-style error responses; validation and confirmation payloads preserved |
| `backend/config/runtime-safety.js` | Dirty STEP48 production secret checks plus isolated `*_itest` allowance | Local isolated `*_itest` startup allowance only; production secret checks were not copied |

No STEP49 feature required unfinished STEP48 security code.

## Original dirty worktree preservation evidence

Original `HEAD` remained `64e952215b0b6c1812e83e3d602892a54c0a4055`. Original porcelain status remained 634 lines. Mixed-file hashes after isolation:

| File | SHA-256 |
| --- | --- |
| `backend/routes/admin.routes.js` | `9B2DA92046968D6BE5EB82EEE18B8138B98236750F2E967A3335F8DBD51E5C13` |
| `saas-panel/src/lib/api.js` | `E2492AC2F49BC8A13AB4E7ADB415215457F3F3DA17682E06FA1FE02A241F827A` |
| `saas-panel/src/lib/adminApi.js` | `0ABAF37093A11D08456D46E6386B01FA6393114F1865B67415B8665ED2134CC0` |
| `saas-panel/src/App.jsx` | `DDF20FC29DCF08E8821CD2786438F45B3429AA0C60FAD554917392050A63F2A8` |
| `backend/app.js` | `7EF614F3CBC38C76718EF9E0E3080AC9109A0608C7BA72CBBF45FD6D2CEADEB7` |
| `backend/server.js` | `53C24B73E982F6629DCD45554A0373F327A44BE8EE4A34BEC169B0E7A5CECFF0` |
| `backend/controllers/admin.controller.js` | `796E6FCC929718C94EEE546FEC560B8B3E6B9E3441E87E6604FEBD1B18152292` |
| `CHANGELOG.md` | `03A8E6641D159CE9DE7B74973FB008260E92A3F73B5D16287551BC6D87A95D55` |

The original mixed `admin.routes.js` still imports `admin-mfa.controller.js`. No `git reset`, stash, clean, checkout-overwrite, or `git add` was used on the original worktree.

## Durable ledger verification

`inventory_order_movements` remains the durable ledger. No second authoritative stock balance was created.

- Website-order writers use keys such as `website_deduct:<orderId>`, `website_restore:<orderId>`, `payment_capture:<orderId>`, `dispatch:<orderId>`, and `return_inspect:<orderId>`.
- Manual posting writes `led:` keys with identity, kind, bucket, product, variant, and sequence.
- Isolated MySQL after candidate tests: 36 ledger rows, all `led:`, all `order_id` NULL, 0 website-order collisions.
- Duplicate `movement_key` is rejected. Posting identities are unique `sync_ref` values of length 40, matching the existing `VARCHAR(40)` column.
- Stock, audit, and ledger writes remain in the same posting transaction. Ledger mismatch rolls the posting back.
- Isolated seed no longer deletes posting history or ledger rows. Repeated tests used unique synthetic voucher identities.
- Opening balances remain currently recorded quantities. Historical transactions were not invented.
- Historical `inventory_stock_movements` remains unwritten until production column shape is verified.

Website synchronization still treats a newer `inventory_order_movements` row as a concurrent movement. That is conservative and does not rewrite website-order semantics.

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
- `backend/scripts/step49d-inventory-migration.sql`
- `backend/scripts/step49d-inventory-migration-runner.js`
- `backend/scripts/step49e-production-readonly-preflight.sql`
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

Local-only and not part of a production release:

- `backend/config/runtime-safety.js` isolated `*_itest` startup allowance
- `backend/test/isolated-admin-api-runtime.js`
- `saas-panel/vite.step49e.config.js`
- `outputs/step49e-isolated-mysql.env`
- candidate `saas-panel/dist` rebuild artifacts

Exclude unfinished STEP48 security changes, Delhivery wallet changes, Android changes, secrets, operational spreadsheets, and synthetic fixtures.

## Production migration package

Additive SQL remains `backend/scripts/step49d-inventory-migration.sql`.

Checksum: `66d91235e5adae80461fcba72d4ee7e02eabce12941c5cba184cf4164348bbdc`

The isolated runner applied the package twice. Production executed: no.

Consolidated read-only preflight: `backend/scripts/step49e-production-readonly-preflight.sql`  
Checksum: `a11e89ce687841fecf3d69522d97f223bb5283e6970845d1759b6fcb676878ec`

The isolated MySQL preflight completed. `product_unit_conversions` is absent on the isolated STEP43 synthetic database. Optional conversion counts are therefore separate follow-up statements if the production table listing shows those tables.

## Exact read-only VPS preflight commands

Do not run these until the owner separately authorizes a read-only production session. Full host checks are in `docs/step49e-vps-readonly-preflight.md`.

```bash
# STEP49-E read-only VPS preflight. No writes.
set +x
readlink -f /opt/goldencreation/current || true
ls -ld /opt/goldencreation/current /opt/goldencreation/releases 2>/dev/null || true
for f in /opt/goldencreation/current/COMMIT /opt/goldencreation/current/.commit /opt/goldencreation/shared/DEPLOY_SHA; do
  if [ -f "$f" ]; then echo "sha_file=$f"; tr -d '\n' < "$f"; echo; fi
done
```

```bash
# Use the production socket client. Do not echo DB_PASSWORD.
# Stop if required inventory tables or columns are missing.
# Stop if duplicate movement_key rows, negative physical stock, or reserved overcommit rows are non-zero.
mysql --protocol=socket --database=goldencreation_db --batch --raw < /path/to/step49e-production-readonly-preflight.sql
```

Do not run the additive migration on production in this step.

## Test and build results

Isolated environment:

- Candidate backend `http://127.0.0.1:5002`
- Candidate admin `http://127.0.0.1:5174`
- Isolated MySQL `127.0.0.1:3308` `gc_49b_itest`
- Isolated MariaDB `127.0.0.1:3312` `gc_49b_itest`
- Existing isolated listeners `5001` and `5173` were left running
- Local catalog MySQL `127.0.0.1:3306` was left running and unused

| Suite | Result |
| --- | --- |
| Candidate STEP49-A/B/C/D unit | 24/24 passed |
| Sequential isolated MySQL STEP49-B/C/D/E | 5/5 passed |
| Sequential isolated MariaDB STEP49-B/C/D/E | 5/5 passed |
| Admin UI helpers | 4/4 passed |
| Candidate admin production build | passed |
| Isolated MySQL read-only preflight SQL | completed |

Verified on the candidate:

- production Bearer admin login and 401 without a token
- inventory permission contract for `/inventory/...` routes
- staff without `inventory_approve` cannot approve
- single and bulk posting through the existing workflow
- durable ledger consistency with retained history
- verified UOM conversion and unverified block
- duplicate voucher prevention with existing history retained
- bulk rollback
- production posting disabled by default
- website synchronization, BUSY API, and Google Sheets automation disabled

Browser verification on the candidate admin:

- login as `step49b-approver@goldencreation.test`
- Shop Stock, Warehouse Stock, and Purchase Register showed Single/Bulk entry, Review, and Submit for Approval
- Website Stock Synchronization remained pending owner approval with production activation off
- gates banner kept production posting and automation disabled

Untested: complete backend suite, GitHub CI, frontend production build, live production SHA, production schema.

## Remaining blockers

1. Live production SHA and schema were not independently confirmed.
2. Owner has not authorized the read-only production preflight.
3. Isolated posting currently requires STEP43 schema. If production is historical, posting stays blocked until an owner-approved compatibility review.
4. Production presence and shape of `inventory_order_movements`, `product_unit_conversions`, and verified conversion tables remain unknown until preflight.
5. Production posting, website synchronization, BUSY API, and Google Sheets automation remain off.
6. STEP48 security deployment and Android remain on hold.
7. Complete backend suite and GitHub CI have not been rerun for this candidate.
8. No inventory-only commit exists yet. The original dirty worktree still mixes STEP48 and STEP49 changes and must not be released whole.

## Proposed production deployment sequence

1. Owner reviews this package and the inventory-only manifest.
2. Owner authorizes a read-only production preflight and records the live SHA.
3. Stop if schema kind, ledger, UOM, or integrity checks fail.
4. Take and checksum a verified backup.
5. Restore the backup onto isolated MySQL and MariaDB.
6. Apply the additive package on the isolated restore only.
7. Re-run preflight and isolated posting tests on the restore.
8. After GitHub CI succeeds and the owner approves, commit and deploy the inventory-only candidate with production posting still off.
9. Owner separately approves production posting activation.
10. Owner separately approves the final website sellable-stock policy before any website write.

## Owner approval requirements

- Read-only production preflight
- Production backup and isolated restore
- Additive production migration
- Inventory-only commit from the isolated candidate
- Production deployment
- Production posting gate activation
- Website sellable-stock policy and website synchronization execution
- Any later BUSY API or Google Sheets automation

Until those approvals, production remains NO-GO.
