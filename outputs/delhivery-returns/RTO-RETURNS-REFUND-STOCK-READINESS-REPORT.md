# RTO, returns, inspection, refund and stock restoration readiness

Date: 30 December 2026  
Workspace: `D:\gc-step49e-inventory-candidate`  
Branch: `release/step49-inventory-g1`  
Base / production SHA: `922901d6258bf3a2bc089196808d00a9807a07d6`

No production deploy, migration, refund, stock write, or live provider action was performed. Refund runtime stays OFF. Stock-restoration runtime stays OFF. Pickup runtime stays OFF. NDR runtime stays OFF. Cancellation runtime stays ON. Reverse pickup runtime stays ON. All eight inventory gates stay ON. Orders 106 and 108 and return request 8 were not modified.

## Completed or verified

1. RTO tracking is reconciled from stored shipment events into `delhivery_rto_records`. RTO delivered to origin requires physical receipt and inspection. RTO status does not restore stock or issue a refund.
2. Customer return and replacement approval remains on the existing request workflow. Authorized approval is Requested → Approved for a delivered order. Return request 8 stays protected.
3. Physical return receipt is recorded only after an authorized confirmation that the parcel was received. Received status now requires that receipt.
4. Item-wise inspection classifies expected, received, sellable, damaged, and missing quantities. Sellable plus damaged must equal received. Received plus missing must equal expected.
5. Authorized stock restoration writes only sellable quantity to the original Shop or Warehouse location through the existing inventory ledger. A mismatched restore location is rejected. Damaged and missing quantities are not restored. RTO or delivery status alone cannot restore stock. Runtime OFF refuses restoration before any reservation.
6. Full and partial refund eligibility is calculated from inspected sellable quantity and original line totals.
7. Full Online and the online portion of Partial COD use Razorpay refund plus later refund-status reconciliation. Razorpay acknowledgement is not treated as a completed refund.
8. Full COD and collected Partial COD balances are recorded as COD refund amounts. Uncollected COD is not refunded.
9. Duplicate receipt, inspection, refund, and stock-restoration operations are blocked by durable reservation and unique keys.
10. Admin Returns and Delhivery Management show gate status, operation history, approval, physical receipt, item-wise inspection, gated refund, gated restoration, refund reconciliation, and protected-request controls. Return routes keep the existing `returns` permission. RTO reconciliation and RTO physical receipt require shipping access.
11. Independent gates:
    - Refund source `DELHIVERY_RETURN_REFUND_EXECUTION_ENABLED=true`
    - Refund runtime `DELHIVERY_RETURN_REFUND_RUNTIME_ENABLED` default OFF
    - Refund kill-switch `DELHIVERY_RETURN_REFUND_GATE_CLOSED`
    - Stock source `DELHIVERY_RETURN_STOCK_EXECUTION_ENABLED=true`
    - Stock runtime `DELHIVERY_RETURN_STOCK_RUNTIME_ENABLED` default OFF
    - Stock kill-switch `DELHIVERY_RETURN_STOCK_GATE_CLOSED`

Automatic refund and automatic stock restoration remain false.

## Migration

`backend/scripts/delhivery-return-operations-migration.sql` is additive and was applied twice on isolated MariaDB 10.11.14 (`127.0.0.1:3312`) and MySQL 8.0.46 (`127.0.0.1:3308`). Existing RTO and inspection rows were preserved. Duplicate refund reservation was rejected. The migration was not applied to production.

## Tests

- Focused return operations: PASS
- Isolated MariaDB and MySQL dual-apply: PASS
- F80, NDR, cancellation, reverse, sandbox, logistics, returns, and order-cancellation tests: PASS
- Admin helper tests: 135/135 PASS
- Storefront tests: 54/54 PASS
- Admin lint: 0 errors, 31 existing warnings
- Storefront lint: 0 errors, 1 existing warning
- Storefront and admin production builds: PASS
- Admin bundle contains no loopback API URL
- Disabled refund and stock-restoration attempts leave no reservation

Authenticated admin click-through was not completed because no owner admin session was available locally.

## Remaining activation prerequisites

- Separate owner approval to deploy this SHA
- Separate owner approval to apply `backend/scripts/delhivery-return-operations-migration.sql`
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
