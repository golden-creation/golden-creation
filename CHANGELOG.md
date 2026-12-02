# Changelog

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
