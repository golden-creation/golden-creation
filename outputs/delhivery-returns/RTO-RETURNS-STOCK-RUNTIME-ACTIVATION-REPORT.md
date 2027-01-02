# Return stock restoration runtime activation

30 December 2026. Owner-approved runtime activation only on live SHA `4bd472702ea6605d79c462a30c214794f68d38a9`. No redeploy, migration, refund, stock restoration, test return, or PR merge.

## Identity

- Live SHA: `4bd472702ea6605d79c462a30c214794f68d38a9`
- Live release: `/opt/goldencreation/releases/20261230T140530Z`
- Rollback release: `/opt/goldencreation/releases/20261230T115214Z`
- API restart: `pm2 restart goldencreation-api --update-env`
- PM2 pid after restart: `54548`
- PR #8: not merged

## Schema

- `delhivery_return_inspections.active_receipt_key`: STORED GENERATED
- Unique `uq_delhivery_return_receipt_active`: present
- `delhivery_return_inspection_items.variant_id`: present
- `delhivery_return_refund_operations.razorpay_component_status`: present
- `delhivery_return_refund_operations.cod_component_status`: present
- `delhivery_return_refund_operations.cod_payout_reference`: present
- `delhivery_return_stock_operations.posted_quantity`: present
- Unique `uq_delhivery_return_stock_active`: present

## Backups

- Deploy backup verified: `/opt/goldencreation/backups/db/goldencreation_db-20261230T140530Z.sql`
- Deploy backup SHA-256: `5d3068cbe1da30d02e679098f934b375d8cc2a57f5aab4ea86b3ed396970ded8`
- Pre-safety-migration backup verified: `/opt/goldencreation/backups/db/goldencreation_db-20261230T141337Z-pre-return-ops-safety.sql`
- Pre-safety-migration SHA-256: `a0930a593ba97ad8cd3b80193c3ff1268afd7c998c1fb300c40150639e613958`
- Shared env backup: `/opt/goldencreation/backups/env/shared.env-20261230T141746Z-pre-return-stock-runtime`
- Current env backup: `/opt/goldencreation/backups/env/current.env-20261230T141746Z-pre-return-stock-runtime`
- Both env SHA-256: `8fd4597908eb13a1c1a5b2141b6ff25a275a182dbf7f15ec54926d5f7410d8d5`
- Backup directory mode `700`; backup and live env files mode `600`
- Checksums verified

## Admin permissions and controls

- Admin routes require `requireAdminAuth`, then `requireModulePermission`
- `/returns` maps to permission `returns`
- Super Admin count: 1; admins with returns access: 2 of 4
- Live routes: `POST /returns/inspections/:id` and `POST /returns/inspections/:id/restore`
- Inspection and restore require `confirm: true` and `req.admin.id`
- Live admin bundle `/assets/index-C4pRCUgj.js` contains Save item-wise inspection and Restore sellable stock
- Restore stays disabled in the UI unless `stockExecutionEnabled` is true
- Orders 106 and 108 and return request 8 stay protected in the UI and source
- Unauthenticated inspection, restore, refund, operations, and status: 401
- Authenticated admin click-through was not executed; no owner session was used

## Fail-closed identity

- `variantLevelStockPostingSupported()` remains false
- Variant identity returns `VARIANT_STOCK_POSTING_UNSUPPORTED`
- Missing or blocked unit identity returns `UNIT_IDENTITY_UNSUPPORTED`
- Automatic refund and stock writes remain OFF

## Change

- Added only `DELHIVERY_RETURN_STOCK_RUNTIME_ENABLED=true` to `/opt/goldencreation/shared/.env` and the live release `.env`
- `DELHIVERY_RETURN_STOCK_GATE_CLOSED` remains unset
- No other environment keys were added, removed, or changed

## Activation verification

- API health local and public: `{"status":"ok"}`
- Website and admin: HTTP 200
- Stock source: true
- Stock runtime: true
- Stock kill-switch: clear
- Effective stock restoration: ON
- Admin stock gate status: source ON, runtime ON, kill-switch clear, effective ON
- Refund runtime: unset / OFF
- Pickup runtime: unset / OFF
- NDR runtime: unset / OFF
- Cancellation runtime: ON
- Reverse pickup runtime: ON
- Eight inventory gates: ON
- RTO / inspection / inspection-item / refund / stock rows: 0 / 0 / 0 / 0 / 0
- Cancellation rows: 0
- Reverse requests / reverse shipments: 0 / 0
- NDR cases / actions: 0 / 0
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

If needed: set `DELHIVERY_RETURN_STOCK_GATE_CLOSED=true` or restore the env backups above, then restart `goldencreation-api`. Verification passed, so rollback was not used.
