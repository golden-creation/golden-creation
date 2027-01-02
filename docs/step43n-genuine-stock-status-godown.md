# STEP 43-N Genuine BUSY Stock Status and Godown workbook integration

Local development only. Production deployment is not authorized.

## Genuine workbook compatibility

BUSY Stock Status:

- File: `inputs/busy-original/GOLDEN CRE_StockStatus.xlsx` (gitignored, not for commit)
- Worksheet: `Sheet1`
- Independently verified header row: 7. The claimed header row 8 is the first item row.
- Report period: 01-04-2026 to 19-12-2026
- Snapshot date: 2026-12-19
- Material Centre: Main Store, treated as combined BUSY book stock
- Closing quantity column: `Cl. Qty`
- Item detail rows: 5522
- Missing item codes: 2 (Excel rows 9 and 1483)
- Duplicate item-code groups: 4 (`40448`, `40465`, `31015`, `11587`)
- Negative closing quantities: 109, preserved and flagged
- Item codes are text. Surrounding whitespace is trimmed. Leading zeros are preserved. This workbook contains 0 leading-zero codes.
- Totals row is excluded.

Godown Excel:

- File: `inputs/busy-original/GODOWN EXCEL.xlsx` (gitignored, not for commit)
- Worksheet: `Products`
- Header row: 1
- Product rows: 277
- Identity: exact `Variant SKU`
- Recorded warehouse quantity: cached `balance`, including shared-formula results
- Blank IN/OUT may mean no recorded movement
- Missing or unresolved balance stays missing and is not converted to zero
- Shared-formula balances are read from cached workbook results. SKUs `12570`, `9175`, `9171`, and `9305` have cached balance `0`, which agrees with QTY + IN - OUT. They are recorded zeros, not missing balances.
- Count date is unknown
- Verification status: unverified recorded balance
- UOM is mapped only from an unambiguous BUSY item identity: 246 mapped, 31 unmapped because the SKU is absent from BUSY
- 31 Godown SKUs are absent from BUSY
- Warehouse quantities are staged only and are not applied to operational stock

## Combined Main Store and stock separation

Main Store is combined shop and warehouse BUSY book stock. Purchases and sales are not assigned to shop or warehouse automatically. Physical movement location requires separate evidence or authorized staff selection. Shop physical stock is never calculated as BUSY stock minus warehouse stock. Missing shop counts remain Not Counted. BTC stays pending until compatible verified physical counts exist.

## Website sales and snapshot overlap

Website sales are present in the BUSY Sales Register. Matching uses website order number and sequential order number against the BUSY bill reference. Already deducted website sales keep movement preview 0. Physical stock already deducted at dispatch is not deducted again. Ambiguous identity requires manual review. Register dates are classified as pre-snapshot, same-day cut-off unknown, or post-snapshot against the verified snapshot end date 2026-12-19. Pre-snapshot transactions are not replayed. Same-day inclusion is not assumed.

## Catalog matching

Read-only workbook-to-catalog matching requires an authorized local catalog. This workspace has no `backend/.env` catalog credentials. Isolated `gc_ci` is synthetic and was not used as the business catalog. Production and `goldencreation_local` were not accessed. Product-name matching is not used.

## Migration runner review

`backend/scripts/ensure-admin-modules-schema.js` does not apply STEP 43 inventory schemas at startup. STEP 43-N adds no new tables. Godown staging reuses `inventory_import_previews`. Schema helpers continue to refuse `goldencreation_db` and `goldencreation_local`. Do not run inventory migrations against local catalog or production databases.

## Release allowlist

Include only reviewed STEP 43-N source, tests, and documentation. Exclude:

- `inputs/busy-original/`
- original BUSY and Godown workbooks
- `.env` files and credentials
- production dumps
- uncommitted STEP 38 G2/G3 finance files unless separately approved
- generated outputs unless an owner explicitly requests them

## Disabled production gates

- Genuine BUSY Stock Status confirm stays preview-only
- Godown warehouse apply stays disabled
- Register operational posting stays disabled
- BUSY API posting stays disabled
- Website stock synchronization production activation stays disabled
- Physical-count operational application stays disabled outside isolated synthetic databases
- Google Sheets live execution stays disabled

## Rollback plan

No production migration or stock write is part of this step. If a later approved release must be reversed:

1. Keep production gates closed.
2. Restore the previous application build.
3. Do not replay BUSY snapshots, Godown balances, or register lines.
4. Restore database state only from a verified backup if a later approved migration was applied.
5. Re-run isolated inventory checks before any further release.

## Remaining blockers

- Authorized local catalog matching is unavailable
- Fresh verified shop counts are unavailable
- Godown count date and verification status remain unknown
- Duplicate BUSY codes and missing BUSY codes need staff correction
- 31 Godown SKUs are absent from BUSY
- Negative BUSY book quantities need reconciliation
- Same-day 19 December 2026 transaction inclusion is unknown
- Production readiness is not claimed
