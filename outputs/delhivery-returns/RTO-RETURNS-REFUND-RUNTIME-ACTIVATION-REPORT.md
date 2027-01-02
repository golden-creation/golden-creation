# Return refund runtime activation

30 December 2026. Owner-approved runtime activation only on live SHA `4bd472702ea6605d79c462a30c214794f68d38a9`. No redeploy, migration, refund, stock restoration, test return, or PR merge.

## Identity

- Live SHA: `4bd472702ea6605d79c462a30c214794f68d38a9`
- Live release: `/opt/goldencreation/releases/20261230T140530Z`
- Rollback release: `/opt/goldencreation/releases/20261230T115214Z`
- API restart: `pm2 restart goldencreation-api --update-env`
- PM2 pid after restart: `55092`
- PR #8: not merged

## Schema

- `delhivery_return_inspections.active_receipt_key`: STORED GENERATED
- Unique `uq_delhivery_return_receipt_active`: present
- Unique `uq_delhivery_return_refund_active`: present
- `delhivery_return_inspection_items.variant_id`: present
- `delhivery_return_refund_operations.razorpay_component_status`: present
- `delhivery_return_refund_operations.cod_component_status`: present
- `delhivery_return_refund_operations.cod_payout_reference`: present
- `delhivery_return_stock_operations.posted_quantity`: present

## Backups

- Deploy backup verified: `/opt/goldencreation/backups/db/goldencreation_db-20261230T140530Z.sql`
- Deploy backup SHA-256: `5d3068cbe1da30d02e679098f934b375d8cc2a57f5aab4ea86b3ed396970ded8`
- Pre-safety-migration backup verified: `/opt/goldencreation/backups/db/goldencreation_db-20261230T141337Z-pre-return-ops-safety.sql`
- Pre-safety-migration SHA-256: `a0930a593ba97ad8cd3b80193c3ff1268afd7c998c1fb300c40150639e613958`
- Stock-runtime env backups verified: `shared.env-20261230T141746Z-pre-return-stock-runtime` and `current.env-20261230T141746Z-pre-return-stock-runtime`
- Shared env backup: `/opt/goldencreation/backups/env/shared.env-20261230T142045Z-pre-return-refund-runtime`
- Current env backup: `/opt/goldencreation/backups/env/current.env-20261230T142045Z-pre-return-refund-runtime`
- Both env SHA-256: `3e0b20bbe6d85469723373b19a878b03015f63b929fb59fd2b9569e82e09efac`
- Backup directory mode `700`; backup and live env files mode `600`
- Checksums verified

## Admin refund controls

- Admin routes require `requireAdminAuth`, then `requireModulePermission`
- `/returns` maps to permission `returns`
- Super Admin count: 1; admins with returns access: 2 of 4
- Live routes: `POST /returns/inspections/:id/refund`, `POST /returns/refunds/:id/reconcile`, `POST /returns/refunds/:id/cod-payout`
- Refund and COD payout require `confirm: true` and `req.admin.id`
- Live admin bundle `/assets/index-C4pRCUgj.js` contains Start refund, Reconcile refund, and Record COD payout
- Refund, reconcile, and COD payout stay disabled in the UI unless `refundExecutionEnabled` is true
- Orders 106 and 108 and return request 8 stay protected in the UI and source
- Unauthenticated refund, reconcile, COD payout, restore, operations, and status: 401
- Authenticated admin click-through was not executed; no owner session was used

## Approved refund policy

- Physical receipt and completed item-wise inspection are required before a refund
- Refund quantity uses inspected sellable quantity only
- Damaged-only returns calculate eligible amount `0` and are refused as `REFUND_NOT_ELIGIBLE`
- Mixed sellable and damaged returns refund only the sellable portion
- Missing quantities are not refunded
- Full Online, Full COD, and Partial COD are supported
- Amounts are capped against verified collected online and COD amounts and prior refunds
- Uncollected COD is not refunded
- Razorpay acknowledgement is not treated as a completed refund; Razorpay status must reconcile to processed
- COD refunds stay pending until payout evidence is recorded
- Mixed Partial COD refunds stay pending until both Razorpay and COD components succeed
- Duplicate refunds are blocked by active-operation checks and unique `uq_delhivery_return_refund_active`
- Automatic refunds remain OFF

## Change

- Added only `DELHIVERY_RETURN_REFUND_RUNTIME_ENABLED=true` to `/opt/goldencreation/shared/.env` and the live release `.env`
- `DELHIVERY_RETURN_REFUND_GATE_CLOSED` remains unset
- No other environment keys were added, removed, or changed

## Activation verification

- API health local and public: `{"status":"ok"}`
- Website and admin: HTTP 200
- Refund source: true
- Refund runtime: true
- Refund kill-switch: clear
- Effective refund: ON
- Admin refund gate status: source ON, runtime ON, kill-switch clear, effective ON
- Stock-restoration runtime: ON
- Pickup runtime: unset / OFF
- NDR runtime: unset / OFF
- Cancellation runtime: ON
- Reverse pickup runtime: ON
- Eight inventory gates: ON
- Automatic refunds: OFF
- RTO / inspection / inspection-item / refund / stock rows: 0 / 0 / 0 / 0 / 0
- Cancellation rows: 0
- Reverse requests: 0
- NDR cases: 0
- Orders fingerprint unchanged: 119 rows, id sum 9163, total 178197.00
- Payment transactions unchanged: 230 rows, id sum 38985
- Return requests unchanged: 1 row, id sum 8
- Inventory stock movements unchanged: 1
- Product stock counts unchanged: 11578 rows, stock sum 111110.000000
- Order 108: Dispatched / HOLD
- Order 106: Processing / blocked
- Forward AWBs unchanged: 108/`48351010003194`, 118/`48351010003205`, 119/`48351010003216`, 121/`48351010003220`
- Tracking events: 99; last event `2026-12-26 10:10:30`
- Return request 8: Replacement / Requested
- Pickup request 1 unchanged: `PU-1797419946890-1` / `reconciliation_required`

## Rollback readiness

If needed: set `DELHIVERY_RETURN_REFUND_GATE_CLOSED=true` or restore the env backups above, then restart `goldencreation-api`. Verification passed, so rollback was not used.
