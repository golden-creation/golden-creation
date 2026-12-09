# Project current status

## Release preparation, 08 December 2026

Isolated MariaDB backend suite: 336 tests, 333 passed, 0 failed, 3 skipped. The sequence test then passed 8 of 8 on `gc_359_seq`. Storefront and admin builds passed. Delhivery checkout stays disabled. No commit or deployment has been made.

## Isolated MariaDB regression, 08 December 2026

The backup restore in `gc_restore_drill` remains. MariaDB 10.11.14 on port 3312 passed the guarded database tests and the full backend suite with 332 passed, 0 failed, and 3 skipped. Those three skips were already run against their dedicated databases. Port 3306 was not used. Checkout shipping stays disabled. Delhivery checkout remains disabled, so standard checkout uses the live ₹99 / free-at-₹1,000 rule. A verified courier quote is required only when that checkout flag is enabled. Production deployment is still not approved.

## Registered pickup correction, 08 December 2026

The local pickup name is the registered Delhivery facility `G-38, BAANI THE ADDRESS SHOPING ARCADE,`. Courier quotes use origin PIN 122011 from `DELHIVERY_ORIGIN_PIN`. The create payload maps the order merchandise subtotal to Delhivery `total_amount`. Production Surface and Express divisors are 5000 from the Delhivery One dashboard. Billing slabs are not confirmed. Checkout shipping stays disabled. No live shipment has been created.

## Development closure, 07 December 2026

Local Delhivery work is closed for development. It is not deployed. The live release remains `5229158c1ca1ca88c508dffdda088ed039009e2b`.

Local admin booking, mock labels, cancellation, tracking, reconciliation, internal test manifests, dispatch rejection of mock AWBs, the ₹1,000 / ₹99 contribution, order snapshots, and same-day parcel expenses are in the working copy. `DELHIVERY_CHECKOUT_ENABLED` stays unset. Checkout browser testing is blocked because checkout requires email OTP and `EXPOSE_DEV_OTP` stays false.

The mock label shows "TEST ONLY — NOT FOR COURIER DISPATCH" and "MOCK AWB. This is not a Delhivery label."

Migration order on `goldencreation_local`:

1. `backend/scripts/delhivery-shipment-migration.sql`
2. `backend/scripts/delhivery-manifest-migration.sql`
3. `backend/scripts/delhivery-tracking-migration.sql`
4. `backend/scripts/delhivery-returns-migration.sql`
5. `backend/scripts/delhivery-accounts-migration.sql`
6. `backend/scripts/delhivery-courier-expense-migration.sql`
7. `backend/scripts/delhivery-policy-migration.sql`
8. `backend/scripts/delhivery-lifecycle-migration.sql`
9. `backend/scripts/shipping-contribution-migration.sql` (columns were added by the node script after `ADD COLUMN IF NOT EXISTS` failed on MySQL 8.0.46)
10. Order snapshot columns on `orders`: `shipping_mode`, `estimated_courier_charge`, `shipping_contribution`, `shipping_coupon_discount`, `shipping_threshold`, `shipping_cap`
11. `backend/scripts/delhivery-parcel-expense-migration.sql`

Latest backup: `D:\gc-handover-backups\goldencreation_local-pre-parcel-expense-20261207.sql`, 13,686,429 bytes, SHA-256 `b69910624b02364880382b43bceaddab0d9c627053f09c040bb69bb8f3e35503`. Do not restore over `goldencreation_local`.

Recorded on 06 December 2026. Local development is not the live site. The older flat ₹99 sentence below is replaced by the contribution rule above.

## Completed and protected

The live site is the Step 345 / Step 346 release `5229158c1ca1ca88c508dffdda088ed039009e2b`. Later local work is not deployed.

Protected behaviour, already implemented and covered by regression rules:

- Razorpay verification and webhook recovery.
- Full online, COD, and partial COD.
- NCR PIN eligibility, shipping, and Porter rules.
- Cart, checkout, GST, discounts, and sequential order numbers.
- Cancellation and stock restoration.
- Duplicate order and payment protection.
- Navbar and Menu Management, and the responsive layout.
- Product and shop Excel import for `.xls`, `.xlsx`, and `.csv`, with preview, confirmation, and SKU or serial matching.
- A blank stock cell creates a new product at stock 0 and leaves an existing product's stock unchanged. Explicit 0 is a real value. Negative and non-numeric stock are rejected. Shop stock import is update-only.
- Image galleries, inventory, admin auth, and audit logs.
- Rerunnable migrations.
- Website stock on a missing `products.stock_quantity` column is `DECIMAL(20,6)`. An existing integer column is not altered. Variant, warehouse, and shop quantities stay integers.
- Product-folder uploads accept JPEG, PNG, WebP, and GIF only, with a 5 MB limit. Other folders still accept documents.
- Customer standard delivery remains ₹99 below ₹1,000 and ₹0 from ₹1,000. Checkout shipping stays disabled until a later approval.
- ExcelJS stays 4.4.0 and glob stays 7.2.3 until the 4 January 2027 review.

The latest full local suites recorded after the gallery work were 320 tests, 316 passed, 0 failed, and 4 skipped on isolated MySQL and MariaDB. Do not repeat those suites unless source changes again.

`CHANGELOG.md` is the full dated record from the import fixes through Step 370.5.3-A. Do not delete earlier entries.

## Delhivery

Local foundations exist for the client, credential separation, PIN parsing, weight, quotes, admin review, booking requests, labels, an internal manifest, pickup requests, tracking, NDR actions, RTO and reverse records, COD settlement preview, lifecycle, and customer shipping policy. `DELHIVERY_ENABLED` and checkout shipping stay off.

Portal checks, supplied by the owner and not sent by this backend, covered PIN serviceability and a shipping-cost sample. Direct staging calls were not sent because `DELHIVERY_STAGING_API_TOKEN` is empty. The live token must not be used on `https://staging-express.delhivery.com`.

Booking, AWB allocation, provider labels, pickup, live tracking, NDR submission, RTO submission, reverse booking, and COD file import still need a staging credential and a separate approval. The internal multi-order manifest has no provider endpoint and was tested locally. Production Surface and Express divisors are stored as 5000. Billing slabs are not confirmed.

## Shipping measurements

The 154-row correction workbook still matches the catalog. None of those products were corrected. Two variant rows on product 3391, SKUs `8940-GOLD` and `8940-SILVER`, are also incomplete. The verified workbook is `backend/reports/step-370-5-3/Golden_Creation_Shipping_Measurement_Reconciliation.xlsx`. The staff copy is on the Desktop. Import is not approved.

## MCP

Delhivery One MCP is HOLD. The user-level Cursor config and startup guard stay as they are. `GC_D1_MCP_START` is not approved. A future start still needs Allowlist mode with an empty MCP allowlist and a reviewed read-only filter. Do not build that filter and do not start the server.

## Holds

Inventory V2 (RN-05), BUSY-BTC, Warehouse Transfer, and the RN-06 showroom 3 percent cash discount stay unimplemented. RN-06 is an approved business rule. Its calculation and accounting still need a separate approval. Delhivery remains the first priority.
