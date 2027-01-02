# STEP 43-K/L/M adjustment, website synchronization, and reports

Isolated additive tables only. Apply after BUSY, count, BTC, register, and HIJ schemas. Do not apply to `goldencreation_local` or production without owner approval.

## Dependency order

1. `inventory-busy-schema.js`
2. `inventory-count-schema.js`
3. `inventory-btc-schema.js`
4. `inventory-register-schema.js`
5. `inventory-hij-schema.js`
6. `inventory-klm-schema.js`

Startup does not migrate production automatically.

## STEP 43-K

Approved BTC cases prepare BUSY adjustment proposals. Approval does not change BUSY stock. Independent posting evidence and a subsequent BUSY snapshot or equivalent verified transaction evidence are required before `posted_and_verified`. Direct BUSY API integration stays disabled. The Excel proposal is not an official BUSY-importable format.

## STEP 43-L

Website synchronization keeps BUSY, shop, warehouse, damaged, commitments, and website quantities separate. Default policy is `pending_owner_approval`. Production application stays disabled. Isolated apply requires an owner-approved policy, locking, and version checks.

## STEP 43-M

Inventory Reports are active. Purchase costs are omitted unless the user has cost permission.

## Production migration runbook (do not execute)

1. Owner approval of genuine BUSY mappings, physical-count formats, sellable-stock policy, and adjustment posting rules.
2. Full isolated MySQL and MariaDB regression, GitHub CI, backup of production database and application files.
3. Maintenance window. Apply schemas in the dependency order above with a reviewed additive script. Do not run startup migrations.
4. Keep BUSY API, Google Sheets live sync, website synchronization, transfer execution, and register posting OFF.
5. Verify read-only inventory screens, then enable modules only after owner sign-off.

## Rollback plan (do not execute)

1. Restore the pre-migration database backup and previous application build.
2. Additive STEP 43 tables can remain unused if rollback of application code is sufficient.
3. If tables must be removed, drop only the KLM tables first, then HIJ, register, BTC, count, and BUSY tables, after confirming no production writes occurred.
4. Re-verify checkout, payment, orders 106 and 108, and operational stock after rollback.
