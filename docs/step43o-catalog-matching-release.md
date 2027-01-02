# STEP 43-O Actual catalog matching and final release preparation

Local preparation only. Production deployment is not authorized.

## Local catalog identity

- Workspace `backend/.env` is absent.
- Current process environment points at isolated synthetic `gc_ci` on port 3308 and was not used as the business catalog.
- Existing authorized local configuration is `D:\golden-creation-integration\backend\.env`.
- Verified identity: `goldencreation_local` on `127.0.0.1:3306`, MySQL 8.0.46.
- Local catalog snapshot: products `updated_at` 2026-12-17 17:14:08 UTC; variants `updated_at` 2026-12-01 06:33:21 UTC.
- These results are a local catalog snapshot. They are not current production data.

## Matching rules

Exact item code / SKU identity only. Product name is never used. No products were created, updated, or deleted. BUSY and website quantities are not assumed to be equal.

## Migration runner

Prepared, not executed: `backend/scripts/inventory-production-migration-runner.js`.

Covered schemas, in order:

1. BUSY / `inventory-busy-schema.js`
2. Count / `inventory-count-schema.js`
3. Register / `inventory-register-schema.js`
4. BTC / `inventory-btc-schema.js`
5. HIJ / `inventory-hij-schema.js`
6. KLM / `inventory-klm-schema.js`

The runner requires:

- `GC_EXECUTE_INVENTORY_MIGRATION=yes`
- `GC_OWNER_APPROVAL=STEP43-O-INVENTORY-MIGRATION-APPROVED`
- verified `GC_TARGET_DB` and matching `DB_NAME`
- backup file and SHA-256 checksum
- `GET_LOCK('inventory_production_migration')`
- idempotent re-apply of each schema
- progress logging and failure stop

Isolated helpers still refuse `goldencreation_db` and `goldencreation_local`. Startup schema init still does not apply STEP 43 inventory schemas.

## Phase 1 release contents

Safe preview and review only:

- Inventory dashboard
- BUSY workbook preview
- Godown recorded balance preview
- Staff physical count entry and staging
- Purchase and sales preview
- BTC review
- Inventory reports
- Correction workbook exports

Operational stock application and external integration gates stay OFF. Missing shop counts remain Not Counted. Godown balances remain unverified until staff confirmation.

## Release allowlist

Include reviewed STEP 43 inventory source, tests, and documentation from STEP 43-B through STEP 43-O.

Shared files that also contain STEP 38 G2/G3 work must keep those hunks:

- `backend/routes/admin.routes.js`
- `saas-panel/src/lib/adminApi.js`
- `backend/controllers/delhivery-admin.controller.js`
- `backend/services/delhivery-wallet-reconciliation.js`
- `saas-panel/src/lib/delhiveryAdminUi.js`
- `saas-panel/src/pages/DelhiveryManagement.jsx`

Exclude:

- STEP 38 G2/G3 uncommitted finance files unless separately approved
- `inputs/busy-original/` and original business workbooks
- `.env` files and credentials
- production dumps
- generated `outputs/` unless an owner explicitly requests them
- `gc_ci` synthetic fixtures presented as business inventory

## Disabled gates

- Genuine BUSY confirm
- Godown warehouse apply
- Register operational posting
- BUSY API posting
- Website stock synchronization production activation
- Physical-count operational application outside isolated synthetic databases
- Live Google Sheets execution
- Transfer execution outside isolated tests

## Remaining blockers

- Owner approval for any production migration
- Verified production backup and checksum
- Fresh verified shop counts
- Staff confirmation of Godown balances
- Duplicate and missing BUSY codes
- Ambiguous catalog SKU matches
- Barcode mismatches
- Missing catalog inventory UOM
- Negative BUSY book quantities
- Unknown same-day 19 December 2026 snapshot cut-off
- Full backend suite, MariaDB isolated suite, and GitHub CI not re-run in this step
- Production readiness is not claimed
