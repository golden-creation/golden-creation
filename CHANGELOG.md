# Changelog

## [Pushed] Step 342 GitHub CI

Pushed to `integration/goldencreation-safe` and not deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

The pushed commit is `5229158c1ca1ca88c508dffdda088ed039009e2b`. GitHub Actions run [46920353347](https://github.com/golden-creation/golden-creation/actions/runs/46920353347) succeeded on that SHA. Node 20 `npm ci` reported 0 vulnerabilities in every job. Backend MySQL 8.0: sequence 8 passed, suite 226 tests, 222 passed, 0 failed, 4 skipped. Backend MariaDB 10.11: sequence 8 passed, suite 226 tests, 222 passed, 0 failed, 4 skipped. The fourth CI skip on both engines is the MariaDB client replay, which CI does not configure. Frontend: 9 passed, lint, and production build. Admin: 7 passed, lint, and production build.

Local isolated MariaDB 10.11.14: suite 226 tests, 223 passed, 0 failed, 3 skipped, and the migration applied twice. Local isolated MySQL 8.0: suite 226 tests, 222 passed, 0 failed, 4 skipped. The locked import guard test passed 9, with 0 skipped, on database `gc_import_342`. Sequential allocation passed 8. The payment finalizer passed 1 on synthetic orders. Node 20.20.2 started nodemon 3.1.14. Frontend, admin, and backend audits, including backend production dependencies, reported 0 vulnerabilities. The superseded deployment wrapper was not executed.

## [Verified locally] Step 341 browser acceptance

Not pushed or deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

Playwright on isolated MariaDB `gc_ui` opened the admin and exercised Product Management, Inventory, and Shop Stock. Each screen uploaded an Excel file, showed a preview, then rejected that preview after another session changed the product. The page showed the row, SKU, and a request to generate a fresh preview. The newer price or stock stayed in the database. Each failed-row file was `Row,Reason` and contained that message. A new preview then confirmed. Confirming that same preview again, including a file whose price and stock already matched the database, was rejected and did not change the saved values. An invalid token and an expired token both showed "This preview is stale. Generate a fresh preview."

An isolated product at stock 10 was previewed, then an isolated COD order deducted 2 units through the existing stock deduction. Confirming the old preview was rejected. Stock stayed 8, the order stayed Processing with the same id and total, and no second product or order was created. No payment provider was used.

Two defects found by that browser run were fixed. Shop confirmation now keeps the failed rows after reload, so the conflict text and the error download remain on the page. A shop stock write no longer inserts a null reorder level, which strict SQL rejected even when the stock row already existed. A successful import moves `updated_at` forward by one second, so a second confirmation of the same preview is rejected even when it arrives in the same second and does not change price or stock.

Import preview guard tests: 8 passed, 0 failed, 1 skipped. The skip is the locked database test, which runs only when its database flag is set. The full MySQL, MariaDB, frontend, admin, and audit suites were not repeated.

## [Verified locally] Step 340 import preview binding

Not pushed or deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

The signed preview now includes the administrator id, the import type (`catalog` or `shop`), and the product revision. A shop token cannot confirm a product import, and another administrator cannot reuse the token. Tokens expire after 30 minutes. A tampered token is rejected. The signing secret is not returned to the browser. Confirmation locks the product row, rolls back when the revision, price, or stock differs, and advances `updated_at` after a successful write so a second confirmation of the same preview is rejected even when price and stock stay the same. Creating the same SKU takes a database lock. Product and shop imports are the only import endpoints.

Isolated MariaDB 10.11.14 backend suite: 226 tests, 223 passed, 0 failed, 3 skipped. The MariaDB migration replay passed. Isolated MySQL 8.0 backend suite: 226 tests, 222 passed, 0 failed, 4 skipped. The extra MySQL skip is the MariaDB client replay. Import guard tests, including the locked price and stock check, passed when run directly. Frontend tests 9 passed. Frontend lint has the existing Profile warning and the production build succeeded. Admin image tests 7 passed. Admin lint has 0 errors and 26 existing warnings. Admin production build succeeded. Frontend, admin, and backend audits, including backend production dependencies, report 0 vulnerabilities.

Playwright browser workflows were not repeated in this step. Production SSH returned `Permission denied (publickey)`. `deploy/candidate-2c21b2e.sh` is marked superseded and was not executed.

## [Fixed locally] Step 339 stale Excel confirmation

Not pushed or deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

Confirming an old Excel preview no longer overwrites a newer price or stock. Preview signs the database price, website stock, and shop stock on the server. Confirmation locks those rows, compares them with the signed preview, and rejects a stale row with the row number, SKU, and the changed value. The administrator is told to generate a fresh preview. A client cannot submit its own snapshot: a tampered token is rejected. Unrelated fields, including description and an inactive brand, stay as they are. Blank stock is not a watched write. Explicit zero still writes when the preview is current. The first confirmation applies; a repeated confirmation of the old preview is rejected.

Isolated MariaDB 10.11.14: import preview guard 7 passed, including the locked price 10 and stock 5 preview against a newer price 20 and stock 9. Product and shop import tests 16 passed. The Step 338 deployment wrapper was not executed.

## [Preflight] Step 338 production deployment preparation

Not deployed. Production services were not restarted. Checkout was not disabled. No production database statement was run.

The candidate remains `2c21b2e2ec41be6b245f577f71b8d92d4ecfb104`. GitHub CI run 46910766086 passed. The diff against `a3c14c44b753a0af71af83f580dc4774c7ee3d8b` changes application code, lockfiles, admin assets, and docs. It does not change a migration file. No production schema migration is required.

Isolated MariaDB 10.11.14: payment finalizer database test 1 passed. Sequential allocation 8 passed. The order-number migration applied twice and passed. Shop import tests 10 passed, including the stale-SKU rejection. A same-SKU confirm still writes the file price and stock over newer catalog values and does not create a second product. Node 20.20.2 ran `nodemon` 3.1.14 with the `minimatch` 11.0.10 override.

Production SSH to `187.127.169.81` returned `Permission denied (publickey)`. Live release, PM2, disk, checkout, and database counts were not read in this step. `deploy/candidate-2c21b2e.sh` is prepared and exits before deployment unless `STEP338_EXECUTE=yes`.

## [Fixed locally] Step 336 targeted acceptance

Not pushed or deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

Shop Stock on isolated MariaDB `gc_ui`: the sample workbook downloaded with the nine shop headers. A blank stock row previewed and confirmed with `writes: 0`, and shop `stock_on_hand` stayed 7. Explicit zero confirmed with `writes: 1` and the same row became 0. Unknown SKU `NO-SUCH-SKU` was rejected, the product count stayed 1, and the error file was `Row,Reason` / `Unknown SKU NO-SUCH-SKU`. The Step 335 result was missing because confirm called `load()`, and `load()` cleared the message. Confirm now sets the message after the reload. The browser showed `Import failed` for the blank and unknown files and `Import complete` for zero.

Edit Product saved an unrelated description while inactive brand id 212 stayed. Selecting Brand 210 and saving stored brand id 211. The page was reloaded after each save.

Shop confirm replans the submitted rows. A regression test changes the SKU after preview and checks that the old product is not written. A browser double-click sent one confirm request.

Isolated customer `fixture@goldencreation.test` logged in with the development OTP. Order history showed sequential number 16 and `GC-FIXTURE-1` before and after refresh. `other@goldencreation.test` received an empty order list.

`minimatch` 11.0.10 declares `node` `20 || >=22`, which matches production and CI Node 20. This machine only has Node 22.19.0, so `npm ci` and nodemon were not rerun on Node 20. The override stays.

Shop import tests: 10 passed. The isolated database and temporary dev servers are local only.

## [Fixed locally] Step 335 release-candidate checks

Not pushed or deployed.

Backend `minimatch` was only a development dependency of `nodemon` 3.1.14. `npm audit --omit=dev` was already clean. No patched `minimatch` 10.x exists. The backend override is now `minimatch` 11.0.10, which is outside the advisory range. `nodemon --version` still prints 3.1.14. Backend `npm audit` and `npm audit --omit=dev` both report 0 vulnerabilities. Frontend and admin audits also report 0.

Product import now rejects a negative Busy, Warehouse, Shop, or Stock value before any write. Inventory browser preview of `-3` showed `Busy Stock cannot be negative`, and stock stayed 0. Blank inventory preview followed by reload left stock at 4. Confirming explicit zero set it to 0. A duplicate SKU file was rejected. The inventory brand list contained 212 options, including Brand 210.

Add Product saved `Brand 210 Pen` with brand id 211, which is Brand 210. The existing product kept inactive brand id 212. Shop Stock browser confirmation did not show a result message in the captured page text. Shop import unit tests still pass, including update-only behavior. Edit Product, repeated confirmation, and a stale preview were not completed in the browser.

The updated storefront bundle was opened on port 5183 against the isolated API. Homepage, brands, cart, and checkout returned HTTP 200. Mobile homepage was captured. Back and forward returned to the homepage. No payment or order was created. Customer login and a populated catalog were not available in the empty isolated storefront.

MariaDB 10.11.14 backend suite: 216 tests, 214 passed, 0 failed, 2 skipped. Product and shop import tests: 15 passed. The isolated databases were dropped.

## [Fixed locally] Step 334 storefront router and browser import

Not pushed or deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

Storefront `react-router-dom` and `react-router` are now 7.18.7, matching the admin package. ESLint’s `cross-spawn` is overridden to 7.1.2. `npm ci` in `frontend` completed and `npm audit` reports 0 vulnerabilities. Admin audit reports 0. Backend audit still reports 2 moderate `minimatch` findings through `nodemon`; the suggested fix needs `npm audit fix --force` and was not run.

Playwright on isolated MariaDB `gc_ui` (212 brands, then dropped):

- Product sample workbook downloaded, 7,787 bytes. Inventory sample downloaded.
- CSV preview of a new product left the product count unchanged. Reloading without Confirm left it unchanged.
- Confirm created `NEW-334` at price/stock 2 with brand Parker (id 1).
- XLSX update matched `PEN-1` and `PRD-1`, renamed it to Renamed Pen, and left brand id 212.
- XLS explicit zero set `stock_quantity` to 0.
- Conflicting `NEW-334` plus `PRD-1` was rejected. Error report CSV: `Row 2, serial number PRD-1 belongs to product 1, not product 2`. Product count stayed 2.
- Product Management brand filter listed 212 options, including Brand 210. Add Product search selected Brand 210. That selection was not saved.
- Screenshots are in `C:\Users\nainc\AppData\Local\Temp\gc-step334`.

Not completed in the browser: Shop Stock confirm, duplicate-row file, repeated confirmation, a database change between preview and confirm, Edit Product save, Inventory brand search, and a storefront pass of the new router bundle. Port 5173 was already in use, so the new storefront dev server was not started. Frontend tests 13 passed. Frontend lint has the existing Profile warning. Frontend production build succeeded.

## [Tested] Step 333 MariaDB and admin brand browser pass

No production data was changed. BATCH and Bell were not activated. Nothing was pushed or deployed.

MariaDB 10.11.14 ran on 127.0.0.1:3312. Backend suite: 216 tests, 214 passed, 0 failed, 2 skipped. The MariaDB migration replay ran inside that suite. Sequential allocation: 8 passed. Payment finalizer: 1 passed. Product and shop import tests from the previous step remain 15 passed. The test databases were dropped and the server was shut down.

Frontend tests 13 passed. Frontend lint 0 errors, 1 existing warning. Frontend production build succeeded. Frontend `npm audit` still reports `react-router` / `react-router-dom` 7.18.3: one high and one moderate finding, fixed in 7.18.5 or newer. Admin audit reports 0 vulnerabilities. Admin lint 0 errors, 26 existing warnings.

Isolated admin database `gc_ui` had 211 brands (210 active `Brand 001` through `Brand 210`, plus inactive `Inactive Brand`). Brand Management rendered total 211, 12 per page, Next enabled, search found `Brand 210`, and the Inactive filter showed `Inactive Brand`. The authenticated brand lookup returned 210 active brands across two pages of 200 and did not include the inactive brand. Excel file upload, cancel, and confirm were not driven in the browser. Add Product, Edit Product, and Inventory filter screens were not opened. The isolated admin process was stopped with the database.

## [Verified] Step 332 production brand audit

Read-only. No production rows, checkout, PM2, or server configuration were changed. Nothing was pushed or deployed.

Host `srv1675756.hstgr.cloud`. Release `/opt/goldencreation/releases/20261201T164415Z`. Deploy log commit `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`. PM2 `goldencreation-api` is online, pid 609619. API health is `{"status":"ok"}`. An empty checkout quote returns HTTP 400 from the application.

Production `goldencreation_db` has 112 brand rows: 106 active, 3 inactive, 3 soft-deleted. The only duplicate name is Parker. Public API `limit=2000` returns 106 brands, 3M through Zoook, and does not include BATCH or Bell. That matches the website list verified in step 329.

BATCH and Bell exist in production with the same ids as local. Production status is Inactive, `deleted_at` is null, and both have 0 products. Local status for both is Active. The public query includes only `status = 'Active'` and `deleted_at IS NULL`, so they are absent because they are inactive, not because the ids differ or the rows are missing.

Also hidden, and left unchanged: inactive COMPUTER ITEMS id 7979; soft-deleted Classmate id 4, Golden Creation id 1, and Parker id 16.

## [Fixed locally] Step 330 security dependencies

Not pushed or deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

Before: admin audit reported `cross-spawn` 7.0.6, `react-router` / `react-router-dom` 7.18.3, and npm `xlsx` 0.18.5. The npm registry still ends at `xlsx` 0.18.5. GitHub advisories GHSA-4r6h-8v6p-xvw6 (CVE-2023-30533, fixed in SheetJS 0.19.3) and GHSA-5pgg-2g8v-p4x9 (CVE-2024-22363, fixed in SheetJS 0.20.2) both say no patched npm release exists.

After: `react-router-dom` and `react-router` are 7.18.7. ESLint uses `cross-spawn` 7.1.2 through the package override. `.xls` parsing uses SheetJS Community Edition 0.20.3 from `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`. The downloaded tarball SHA-256 is `8DC73FC3B00203E72D176E85B50938627C7B086E607C682E8D3C22C02BB99FE8`. Its `package.json` says version 0.20.3 and license Apache-2.0. `bookVBA` stays false. Workbooks over 8 MB, 5,000 data rows, 80 columns, or 5 worksheets are rejected. `npm audit` in `saas-panel` now reports 0 vulnerabilities. `npm audit fix --force` was not used.

`PRD-{id}` is the serial shown in Product Management. It is the product id, not the barcode. Import now matches `PRD-12` to product 12 and still matches a non-PRD serial through `products.barcode` and `product_variants.barcode`. A PRD serial that disagrees with a barcode match is rejected.

Local brands, read-only: BATCH is id 7981, Active, not deleted, 0 products. Bell is id 1620, Active, not deleted, 0 products. The public production API search for both names returns total 0, so they are not in the live public list. Production SSH returned `Permission denied (publickey)`, so production brand ids, status, and `deleted_at` were not read. No production brand was changed.

Tests after the change: product and shop import 15 passed. Frontend 13 passed. Admin production build succeeded. Backend suite on throwaway MySQL 8.0.46 port 3311: 216 tests, 213 passed, 0 failed, 3 skipped. Sequence database 8 passed. Payment database 1 passed. Those databases were dropped. MariaDB 10.11 was not tested because the portable server is not on this machine. Admin browser import and brand-selector passes were not run.

## [Tested] Step 329 regression and security pass

Local checkpoint `3e2ed0f` plus one lint-only move: `loadEveryBrandLookup` now lives in `saas-panel/src/lib/brandLookup.js` so admin lint no longer fails the component-export rule. No dependency was changed. Nothing was pushed, merged, or deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

Security, not changed: admin `npm audit` still reports 4 findings. `cross-spawn` 7.0.6 is an ESLint development dependency (critical Windows batch injection, fixed in 7.1.0 or newer). `react-router` 7.18.3 through `react-router-dom` has two high findings and one moderate XSS finding, fixed in 7.18.5 or newer. `xlsx` 0.18.5 is a direct dependency with prototype pollution and ReDoS, and the npm registry has no patched release (`fixAvailable: false`). Do not run `npm audit fix --force`. Recommended later choice: vendor SheetJS 0.20.2 or newer with `bookVBA: false`, or stop accepting binary `.xls` and keep ExcelJS `.xlsx` plus CSV.

Tests: frontend 13 passed. Frontend lint has the existing Profile hook warning and exit 0. Frontend and admin production builds succeeded. Admin lint exit 0 with 26 existing hook warnings. Backend suite on throwaway MySQL 8.0.46 port 3310, database `gc_ci`: 216 tests, 213 passed, 0 failed, 3 skipped. Sequential allocation on `gc_ci_seq`: 8 passed. Synthetic payment orders on empty `gc_pay_itest`: 1 passed. Those databases were dropped and the server was shut down. MariaDB 10.11 was not tested because the portable server binary is no longer on this machine.

Public site https://goldencreation.in/brands rendered 106 brands from 3M through Zoook on desktop, and the 390px menu Shop by Brand list also contained 106 names ending at Zoook. Local `goldencreation_local` has 112 brand rows. Names absent from that public page: active BATCH and Bell; inactive COMPUTER ITEMS; deleted Classmate and Golden Creation. The remaining local row is a previously recorded deleted Parker entry, which was not activated. Admin Brand Management and product selectors were not opened in a browser. Excel preview and confirm were not clicked in a browser; the import unit tests cover preview, confirmation, SKU, barcode-as-serial, conflicts, category and brand mapping, blank versus zero stock, and failed rows. There is no separate serial-number column.

## [Required] Regression protection applies to every task

Always-applied rule: `.cursor/rules/regression-protection.mdc`.

New work must keep previously working behavior. That includes payments, checkout, shipping, sequential order numbers, cancellation and stock restoration, navbar and menus, Excel import, galleries, inventory, admin auth, and migrations. The Excel import fix and the local brand-list fix stay in the working tree. They were not reverted.

Regression check after adding the rule: brand catalog 4 passed; brand limit, product import, and shop import 16 passed, 0 failed. Untested in this step: full backend suite on MySQL and MariaDB, frontend and admin production builds, and desktop or mobile browser passes. `xlsx@0.18.5` was added for `.xls` earlier; `npm` reported 4 audit findings in the admin package and they are still open.

Deployment status: not pushed, not deployed, not merged. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.


No earlier changelog file existed in this repository. The two reports below are reopened from the earlier brand-catalog and spreadsheet-import work. Application code was not changed in this audit.

## [Fixed locally] Excel import accepts .xls, previews before saving, and matches serial numbers

Local only. Not pushed or deployed.

- `.xls`, `.xlsx`, and `.csv` are accepted. HTML renamed as a spreadsheet is rejected. Workbooks over 8 MB are rejected. The `.xls` reader uses SheetJS with `bookVBA: false`, so spreadsheet macros are not executed.
- Product Management, Inventory, and Shop Stock download real `.xlsx` samples through ExcelJS.
- Product matching accepts product ID, SKU, variant SKU, and the product or variant barcode stored as the serial number. A serial that points at a different product is rejected. Duplicate SKUs and serials in one file are rejected.
- Category and brand names still match with trimmed, case-insensitive names. Unknown and ambiguous names stay row errors. Nothing is created or activated.
- Shop stock import remains update-only. A blank stock cell does not write. An explicit `0` sets stock to zero.
- Choosing a file runs a dry run. The screen shows row, new, update, invalid, and duplicate counts. Saving starts only after Confirm import. Failed rows download as CSV.
- Supplier, purchase-register, and sales-register imports are specified in `docs/excel-import-pending.md` and are not built.

Tests: `backend/test/product-import.test.js` and `backend/test/shop-import.test.js`, 15 passed, 0 failed. Admin lint reports the existing hook warnings and no errors in the import files. `npm run build` in `saas-panel` succeeded. The full backend suite was not pointed at a database.

Changed files: `backend/services/product-import.js`, `backend/controllers/admin-modules.controller.js`, `backend/test/product-import.test.js`, `saas-panel/src/lib/spreadsheetImport.js`, `saas-panel/src/pages/ProductManagement.jsx`, `saas-panel/src/pages/InventoryManagement.jsx`, `saas-panel/src/pages/OperationalCatalog.jsx`, `saas-panel/package.json`, `docs/excel-import-pending.md`.

## [Reopened] Excel import buttons do not cover every workbook the admin staff use

Reported again against production `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

The live admin bundle `assets/index-BGh65mI0.js` contains the same import routes and the binary `.xls` rejection as the source tree. Product import and shop import work only for `.xlsx` and `.csv`, and only on the pages that render those buttons. Supplier, purchase-register, and sales-register imports are not implemented.

## [Fixed locally] Brand lists follow every page and admin search can reach the full catalog

Local only. Not pushed or deployed. Excel import changes were left in place.

Local `goldencreation_local` read-only counts: 112 brands, 108 active, 1 inactive (`COMPUTER ITEMS`), 3 soft-deleted (`Classmate`, `Golden Creation`, `Parker`). 89 active brands have active products. 19 active brands have none. No duplicate names. No inactive brand has active products.

The public production API still returns 106 active brands, 3M through Zoook. Production database totals for inactive and soft-deleted brands remain unread because SSH was refused. Those 106 names are not assumed to be the same 108 local active names.

Admin brand lookup was capped at 20 by default and 100 at most, so a request for 200 brands stopped at 100. Brand lookup now allows 2000 rows and the product brand search loads every matching page. Brand Management keeps paged results and labels the status filter All, Active, and Inactive. The storefront still follows `pagination.total`, sorts with numeric-aware alphabetical order, and keeps the featured-brand request separate.

Tests: `frontend/src/lib/brandCatalog.test.js` 4 passed, including a 210-brand list. `backend/test/brand-list.test.js` and `backend/test/product-import.test.js` 7 passed.

## [Reopened] Brand lists look incomplete when a caller stops after the first page

Reported again against production `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

`GET /api/brands?limit=500&sort=name` returns 106 active brands, from 3M through Zoook. The same total with `limit=100` ends page 1 at Unomax and leaves V-Cube, Victorinox, Waterman, Zebion, ZEBRA, and Zoook on page 2. The live storefront bundle `assets/index-D6WiN7ft.js` requests `limit=500` and follows `pagination.total`, so those six are not missing from the current website code. The public API still defaults to 24 when a caller omits `limit`. Inactive and soft-deleted brands are excluded from the public response. Production database status counts could not be read in this pass because SSH authentication was refused.
