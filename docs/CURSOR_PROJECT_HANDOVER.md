# Cursor project handover

## Release preparation, 08 December 2026

Final MariaDB suite: 333 passed, 0 failed, 3 skipped. Sequence retest: 8 passed. Storefront and admin builds passed. A commit does not deploy. Push only `integration/goldencreation-safe` after approval, then open a pull request. Do not include `.env`, reports, gallery images, workbooks, or `saas-panel/dist`.

## Previous release note, 08 December 2026

Delhivery checkout remains disabled. Standard checkout uses the live release shipping rule while that flag is off. The CI sequence database is `gc_ci_seq` inside the CI container only. Deployment still needs a reviewed commit, a fresh production backup, and owner approval. Do not commit `.env`, `backend/reports/`, gallery images, the sample workbook, or database dumps. Production remains `5229158c1ca1ca88c508dffdda088ed039009e2b`. Rollback remains `/opt/goldencreation/releases/20261201T164415Z`.

## MariaDB regression, 08 December 2026

Isolated MariaDB 10.11.14 on port 3312 passed the guarded database tests and the full backend suite: 332 passed, 0 failed, 3 skipped. `gc_restore_drill` remains the restore evidence. Do not use port 3306 for destructive tests. Checkout shipping stays disabled.

## Pickup correction, 08 December 2026

Local configuration now uses the registered facility name and origin PIN 122011 for courier quotes, booking, and pickup requests. Production Surface and Express volumetric divisors are 5000. Billing slabs are not confirmed. Checkout shipping stays disabled. A controlled live shipment still needs a separate approval. Do not print or commit `.env`.

## Closure note, 07 December 2026

Local Delhivery development is closed. Nothing from this working copy is committed, pushed, or deployed. Checkout shipping stays disabled. The mock label carries "TEST ONLY — NOT FOR COURIER DISPATCH".

Apply the local migrations in this order: shipment, manifest, tracking, returns, accounts, courier expense, policy, lifecycle, shipping contribution columns, order snapshot columns, then parcel expense identity. MySQL 8.0.46 rejects `ADD COLUMN IF NOT EXISTS`. Backups are in `D:\gc-handover-backups\`. The latest parcel-expense backup hash is `b69910624b02364880382b43bceaddab0d9c627053f09c040bb69bb8f3e35503`.

Pending without further investigation: OTP blocks checkout browser testing, the app user cannot create a restore database, the 154-product workbook is not imported, no staging token, production divisors are unconfirmed, Inventory V2, BUSY-BTC, Warehouse Transfer, and RN-06 stay on hold, and production deploy is not approved.

Recorded on 06 December 2026 for a switch to another authorized Cursor account on this same Windows laptop. No application code, database, branch, or commit was changed for this handover.

## Project location

- Directory: `D:\golden-creation-integration`
- Git remote: `https://github.com/golden-creation/golden-creation.git`
- Branch: `integration/goldencreation-safe`
- HEAD: `e49a6c356f3472c69a7795b14d28b36d992f6392`
- HEAD subject: Record the GitHub CI result for the approved import candidate. Author Naincy garg, 02 December 2026, 21:27 +0530.
- This HEAD is not the live production release.

## Production

The accepted live release is commit `5229158c1ca1ca88c508dffdda088ed039009e2b` at `/opt/goldencreation/releases/20261202T161536Z`. The rollback release is `/opt/goldencreation/releases/20261201T164415Z`. Live site: `www.goldencreation.in`. That release was accepted in Step 346. Work after that commit, including this whole uncommitted tree, is local only and is not deployed.

## Local database

Catalog MySQL 8.0.46 on `127.0.0.1` port `3306`, database `goldencreation_local`, user `goldencreation_local_app`, datadir `C:\ProgramData\MySQL\MySQL Server 8.0\Data\`. The password stays in `backend/.env` and is not written here. Backend port `5000`, `NODE_ENV=development`.

Last read-only catalog count on 06 December 2026: 5,623 products, 3,890 active non-deleted, 1,732 inactive non-deleted, 1 deleted. Do not write this database unless the owner approves that change.

Isolated test servers, when started, are MySQL port `3308` and MariaDB port `3312`. Destructive tests may use only `gc_pay_359`, `gc_import_359`, or `gc_359_seq` on those ports. They must refuse `gc_ci` and `goldencreation_local`.

## Startup

From `backend`: `npm start` (`node server.js`).

From `frontend`: `npm run dev`.

From `saas-panel`: `npm run dev`.

Backend tests: `npm test` inside `backend`. Do not point tests at the catalog database.

## Uncommitted work

Modified tracked files include the changelog, regression rule, admin and import code, media upload checks, schema initializer, admin routes, and admin panel source. Deleted and replaced files under `saas-panel/dist` are a local admin build. Untracked work includes the Delhivery services, tests, SQL scripts, reports, product-image checks, the shipping importer tests, and `saas-panel/src/pages/DelhiveryManagement.jsx`.

Leave this work in place. The backup listed in the resume instructions contains the same tree, excluding `node_modules`.

## Next step

Staff still have to measure 154 active products and 2 Montex variant rows. The working file is `C:\Users\nainc\Desktop\Golden_Creation_154_Products_Measurements.xlsx`. Do not import it. Staging Delhivery calls stay blocked. The Delhivery One MCP server stays off.

## Account switch

GO to open this same folder in the new Cursor account after that account reads this file, the status file, the pending-task file, the resume instructions, `CHANGELOG.md`, and the regression rules. NO-GO for commit, push, deploy, database writes, Delhivery calls, or MCP startup.
