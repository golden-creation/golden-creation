# Delhivery NDR and automatic pickup release readiness

Date: 30 December 2026  
Workspace: `D:\gc-step49e-inventory-candidate`  
Branch: `release/step49-inventory-g1`  
Base release SHA: `7088af2d2558a02c90f65958e19646c389040935`  
Production SHA: `d88c5bce7e5eefa2e8a35ffc30a700656c160c24`

No production NDR, pickup, cancellation, refund, stock restoration, migration, or deployment was performed. Pickup runtime stays OFF. NDR runtime stays OFF. Cancellation runtime stays ON. Reverse pickup runtime stays ON. All eight inventory gates stay ON. Order 108 and pickup request `PU-1797419946890-1` remain on HOLD. Order 106 remains blocked.

## Combined release contents

This release keeps the already prepared automatic forward pickup source from `7088af2` and adds NDR operational completion. Pickup uniqueness remains facility plus IST date. The pickup claim-scope migration remains unapplied on production.

## Completed or verified

1. Authorized admin NDR actions require shipping access. Submit, UPL reconcile, and history routes are `POST /admin/delhivery/shipments/:id/ndr`, `POST /admin/delhivery/ndr/:id/reconcile`, and `GET /admin/delhivery/ndr`.
2. Documented actions remain `RE-ATTEMPT` and `PICKUP_RESCHEDULE` on POST `/api/p/update` with `{data:[{waybill, act}]}`.
3. Eligibility uses the persisted booked AWB, current tracking status, extracted `EOD-\d+` codes, and attempt count 1 or 2. Client AWB values are rejected. `RE-ATTEMPT` requires Pending and `EOD-74/15/104/43/86/11/69/6`. `PICKUP_RESCHEDULE` requires Cancelled and `EOD-777`/`EOD-21`, and rejects OTP-cancelled shipments.
4. Durable reservation writes the NDR case and action before the provider call. Open actions stay unique per AWB through `uq_delhivery_ndr_open_awb`. A second unresolved action is rejected as `NDR_DUPLICATE`.
5. Submission acknowledgement persists the UPL `request_id`. Status reconciliation uses GET `/api/cmu/get_bulk_upl/{UPL_ID}?verbose=true`.
6. Submission acknowledgement is stored as `reconciliation_required` with `final_success = 0`. Final success is recorded only after UPL status reconciliation. Sandbox Failure / `Zero waybills affected` remains a final failure, not success.
7. Independent default-OFF runtime gate: source prepared, `DELHIVERY_NDR_RUNTIME_ENABLED` default OFF, kill-switch `DELHIVERY_NDR_GATE_CLOSED`. Request bodies cannot open the gate. Effective NDR requires source AND runtime AND a clear kill-switch.
8. Admin Delhivery Management shows NDR source, runtime, kill-switch, authorized action controls, UPL reconcile, and audit history. Submit stays disabled while the effective gate is OFF.

## Sandbox evidence reused

Authenticated sandbox evidence from 30 December 2026:

- Submission acknowledgement: `{message:"Request submitted successfully!", request_id:"UPL-FIXTURE-1"}`
- Final status: `{status:"Failure", remark:"Zero waybills affected"}`

Eligible NDR success remains unverified. No live NDR action was executed in this step.

## Isolated migration rehearsal

`backend/scripts/delhivery-ndr-migration-production-candidate.sql` reuses or creates `delhivery_ndr_cases` and `delhivery_ndr_actions`, then adds shipment/AWB binding, UPL reconciliation fields, and one-open-action-per-AWB uniqueness.

The candidate was applied twice on isolated MariaDB 10.11.14 (`127.0.0.1:3312`) and MySQL 8.0.46 (`127.0.0.1:3308`). Existing shipment rows were preserved. Duplicate reservation and orders 106/108 protection passed on both engines. The migration was not applied to production.

## Local verification

- Focused NDR operational and isolated tests PASS, including MariaDB and MySQL dual-apply
- Pickup claim-scope, cancellation, reverse activation, F80, sandbox, logistics, F81, B107, API contract, F69, and release-candidate tests PASS
- Admin helper tests 135/135 PASS
- Storefront tests 27/27 PASS
- Admin lint 0 errors, 31 existing warnings
- Storefront lint 0 errors, 1 existing warning
- Storefront and admin production builds PASS
- Bundles contain no loopback API URL
- Production health `https://goldencreation.in/api/health` returned `{"status":"ok"}`

Authenticated Delhivery Management click-through was not completed because no owner admin session was available locally.

## Remaining activation prerequisites

- Separate owner approval to deploy this SHA
- Separate owner approval to apply `backend/scripts/delhivery-pickup-claim-scope-migration.sql`
- Separate owner approval to apply `backend/scripts/delhivery-ndr-migration-production-candidate.sql`
- Separate owner approval to set `DELHIVERY_PICKUP_RUNTIME_ENABLED=true`
- Separate owner approval to set `DELHIVERY_NDR_RUNTIME_ENABLED=true`
- Production-account confirmation for a later-date pickup while request 1 remains held
- Eligible NDR success remains unverified

## Holds preserved

- Pickup runtime OFF
- NDR runtime OFF
- Cancellation runtime ON
- Reverse pickup runtime ON
- Eight inventory gates ON
- Order 106 blocked
- Order 108 / AWB `48351010003194` / pickup `PU-1797419946890-1` HOLD
- Website stock sync, BUSY, Google Sheets OFF
- Notifications, measurements, live checkout shipping, Android HOLD
- PR #8 unmerged
