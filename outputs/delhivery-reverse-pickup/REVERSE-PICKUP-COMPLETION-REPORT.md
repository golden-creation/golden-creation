# Controlled reverse pickup completion

Date: 30 December 2026  
Workspace: `D:\gc-step49e-inventory-candidate`  
Branch: `release/step49-inventory-g1`  
Current deployed SHA: `1ee2efa222c621bcb9e1ebf34a2a1368d06ef2d9`  
Local HEAD: `1ee2efa222c621bcb9e1ebf34a2a1368d06ef2d9` plus uncommitted reverse-pickup work

## Outcome

The reverse pickup operational blocker is implemented in source. Preview remains available. An authorized booking path now exists and stays execution-gated OFF. Release preparation rehearsed the additive migration on isolated MariaDB and MySQL. Production deployment, production migration, and provider execution were not performed.

## What was completed

1. Reused `reverseEligibility`, `buildReverseShipmentPayload`, and `classifyReverseCreateResponse`.
2. Added authorized reverse booking for delivered orders with approved customer returns (`Approved` or `Return Scheduled`).
3. Booking and database preview read `return_requests`, `orders`, `order_items`, and the booked forward shipment from the database.
4. Return quantities are checked against delivered quantity minus already reserved reverse quantities. Duplicate reverse AWBs and open reverse requests are blocked.
5. The original forward AWB row is not updated.
6. Reverse AWB is stored on `delhivery_reverse_requests` and as a separate `delhivery_shipments` row with `shipment_type=reverse`. Attempt history is stored in `delhivery_reverse_attempts`.
7. Timeout, malformed, or ambiguous provider responses persist `reconciliation_required`. The same reverse request is not retried.
8. Tracking due rows now include `shipment_type`, so the existing reverse tracking lane can keep reverse delivered events off customer delivery. Reverse create does not call `/fm/request/new/`.
9. Admin preview and booking actions were added. Booking requires shipping access, `confirm=true`, a reason, and a browser confirmation.
10. Physical receipt and inspection remain separate. Automatic refunds and stock restoration remain OFF.

## Endpoints

- `POST /admin/delhivery/returns/preview` — existing consolidated preview
- `POST /admin/delhivery/returns/reverse/preview` — database-backed reverse preview, no provider call
- `POST /admin/delhivery/returns/reverse/book` — authorized reverse booking, execution default OFF

## Migration prepared, not applied

File: `backend/scripts/delhivery-reverse-booking-migration.sql`

Additive and replay-safe:

- Creates `delhivery_reverse_requests` and `delhivery_reverse_items` if missing
- Adds `return_request_id`
- Adds unique `reverse_awb`
- Adds generated `active_return_key` uniqueness for open reverse requests
- Creates `delhivery_reverse_attempts`

Do not apply until owner approval. Execution fails closed with `REVERSE_SCHEMA_MISSING` if the required storage is absent.

Reviewed SQL SHA-256 (LF): `19cc7d08607bdb5ba17e039a36b21ef94ea519b88cca91ae0088d9a417a6b111`. Isolated MariaDB 10.11.14 on `127.0.0.1:3312` and MySQL 8.0.46 on `127.0.0.1:3308` applied the file twice, preserved existing reverse rows, and rejected duplicate reverse AWBs and open return claims.

## Gates and protections

- `DELHIVERY_REVERSE_EXECUTION_ENABLED=false`
- `DELHIVERY_RETURNS_FINANCIAL_WRITES_ENABLED=false`
- `DELHIVERY_RETURNS_INVENTORY_WRITES_ENABLED=false`
- Order 108 / AWB `48351010003194` remains protected
- Order 106 remains blocked
- Pickup, cancellation, NDR, notifications, measurements, checkout shipping, and Android remain on HOLD or OFF
- Eight inventory gates were not changed

## Tests

| Suite | Result |
|---|---|
| Focused reverse/returns/sandbox/tracking | 52 pass, 0 fail, 0 skipped |
| Isolated MariaDB/MySQL migration, duplicate, fail-closed, concurrency | included above, 0 skipped |
| Admin helper tests | 133 pass, 0 fail, 0 skipped |
| Storefront tests | 54 pass, 0 fail, 0 skipped |
| Admin lint | 0 errors, 31 existing warnings |
| Storefront lint | 0 errors, 1 existing warning |
| Storefront and admin production builds | PASS, no loopback API URL |

Failed: none.  
Skipped: none in the focused suites.  
Untested locally: full backend MySQL/MariaDB suite (GitHub CI), authenticated admin click-through, live reverse booking, physical receipt.

## Remaining risks

- Additive migration is unapplied.
- Reverse execution remains OFF, so production cannot book a reverse pickup yet.
- Physical receipt after reverse booking is still unverified.
- Production presence of reverse tables was not rechecked in this turn.
- Authenticated Delhivery Management click-through needs an owner admin session.

## Release readiness

Not ready to deploy. After CI succeeds, production still needs a separately approved SHA-direct deploy and a separately approved additive migration. Reverse execution must stay OFF until a later explicit activation.
