# Return operations concurrency and stock-identity safety

Date: 30 December 2026  
Workspace: `D:\gc-step49e-inventory-candidate`  
Branch: `release/step49-inventory-g1`  
Base SHA: `24a219e44c7228ef6776895264781862aafe3d79`  
Production SHA: `bdeaa78855126ffb9263be44699e31c6ee68f258`

No production deploy, migration, refund, stock write, or live provider action was performed. Refund runtime stays OFF. Stock-restoration runtime stays OFF. Pickup runtime stays OFF. NDR runtime stays OFF. Cancellation runtime stays ON. Reverse pickup runtime stays ON. All eight inventory gates stay ON. Orders 106 and 108 and return request 8 were not modified. PR #8 was not merged.

## Closed remaining gaps

1. Inspection completion, refund reservation, and stock-restoration reservation now run inside a database transaction that locks the order row and its order-item rows with `SELECT ... FOR UPDATE`. Cumulative remaining quantities are re-read only after that lock.
2. Concurrent requests against different inspections of the same order serialize on the order lock. Isolated MariaDB and MySQL tests fire two inspections, two refunds, and two restorations against the same order item and accept only one winner.
3. Stock restoration now passes the inspected `variantId` into `writePhysicalStock`. Omitting `variantId` is no longer used to post product-level stock for a variant order item.
4. Variant-level posting remains unsupported by the existing inventory write path, so restoration fails closed with `VARIANT_STOCK_POSTING_UNSUPPORTED` before any reservation. Missing or blocked unit identity fails closed with `UNIT_IDENTITY_UNSUPPORTED` unless the verified STEP43 or historical inventory ledger supports the product.

Closed refund and stock-restoration gates still refuse before reservation. Existing safety-closure behavior for COD payout evidence, independent refund caps, Partial COD pending state, unique receipts, partial stock writes, and ambiguous Razorpay responses was left in place.

## Tests

- Focused return operations: 13/13 PASS
- Isolated MariaDB and MySQL dual-apply: PASS
- Isolated concurrent same-order inspection, refund, and restoration: PASS on MariaDB 10.11.14 (`127.0.0.1:3312`) and MySQL 8.0.46 (`127.0.0.1:3308`)
- F80, NDR, cancellation, reverse, sandbox, logistics, returns, and order-cancellation tests: 66/66 PASS
- Admin helper tests: 135/135 PASS
- Storefront tests: 27/27 PASS
- Admin lint: 0 errors, 31 existing warnings
- Storefront lint: 0 errors, 1 existing warning
- Storefront and admin production builds: PASS
- Admin bundle contains no loopback API URL
- Disabled refund and stock-restoration attempts still leave no reservation

Authenticated admin click-through was not completed because no owner admin session was available locally.

## Remaining activation prerequisites

- Separate owner approval to deploy the CI-approved SHA
- Separate owner approval to apply `backend/scripts/delhivery-return-operations-safety-migration.sql`
- Separate owner approval to set `DELHIVERY_RETURN_REFUND_RUNTIME_ENABLED=true`
- Separate owner approval to set `DELHIVERY_RETURN_STOCK_RUNTIME_ENABLED=true`

## Holds preserved

- Refund runtime OFF
- Stock-restoration runtime OFF
- Pickup runtime OFF
- NDR runtime OFF
- Cancellation runtime ON
- Reverse pickup runtime ON
- Eight inventory gates ON
- Order 106 blocked
- Order 108 / AWB `48351010003194` / pickup `PU-1797419946890-1` HOLD
- Return request 8 unmodified
