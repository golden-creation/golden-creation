# STEP 43-P Inventory Phase 1 final release preparation

Local release preparation only. Production deployment is not authorized.

## Phase 1 scope

Preview and review only:

- Inventory dashboard
- BUSY Stock Status preview
- Godown balance preview
- Physical count entry and controlled staging
- BTC reconciliation review
- Purchase and sales register preview
- Stock transfer workspace with execution disabled
- Order inventory lifecycle inspection
- Google Sheets foundation with live integration disabled
- BUSY adjustment preparation
- Website stock synchronization preview
- Movement history
- Inventory reports and Excel exports

Operational stock execution gates remain OFF.

## UOM mapping proposal

The proposal reuses the STEP 43-O staff correction workbook. Exact unique unambiguous identities with one valid BUSY unit are proposed. Duplicate BUSY codes, ambiguous catalog identities, and missing or conflicting units are excluded. No catalog records or `inventory_item_map` rows are written. Persistence requires explicit owner approval.

## Migration runner

`backend/scripts/inventory-production-migration-runner.js` is an executable guarded runner. Direct invocation without approval still stops. Production execution requires owner approval, `goldencreation_db` identity, matching port, backup SHA-256, session lock, and durable lock. Isolated verification applies the six schemas twice on `gc_ci` or `*_itest` only. Startup does not run this runner.

## Remaining blockers

- Owner approval before commit, push, production migration, or deployment
- Verified production backup and checksum
- Fresh verified shop counts
- Staff confirmation of Godown balances
- Duplicate and missing BUSY codes
- Ambiguous catalog SKU matches
- Approved UOM persistence
- GitHub CI on the exact committed SHA
- Current CI workflow push triggers do not include `release/delhivery-packaging-admin-b46`
