# Delhivery shipment cancellation operational readiness

Date: 30 December 2026  
Workspace: `D:\gc-step49e-inventory-candidate`  
Current production SHA: `2ce34ab6d0c539f8c20ce3b7a95bf68d3b27f401`  
Local work: activation-ready source prepared for release closure. Production remains undeployed and unmigrated.

No production cancellation, refund, stock restoration, return booking, or reverse-runtime change was performed. Reverse pickup remains enabled on production. Order 108 remains on HOLD. Order 106 remains blocked. Notifications, measurements, live checkout shipping, and Android remain on HOLD.

## Verdict

Cancellation is **activation-ready in source** and **effectively OFF**.

| Gate | State |
| --- | --- |
| Source `DELHIVERY_CANCELLATION_EXECUTION_ENABLED` | Prepared `true` |
| Runtime `DELHIVERY_CANCELLATION_RUNTIME_ENABLED` | Default OFF / unset |
| Kill-switch `DELHIVERY_CANCELLATION_GATE_CLOSED` | Clear unless set |
| Effective cancellation | `source AND runtime AND kill-switch clear` = **false** |
| Response / terminal contract | Unverified |
| Refunds | OFF |
| Stock restoration | OFF |
| Cancellation migration | Unapplied |

A later owner-approved runtime activation can set the runtime flag without another cancellation code release. Deployment, migration, and runtime activation each still need separate approval.

## Existing evidence reused

Authenticated sandbox evidence already recorded:

- Request: POST `/api/p/edit` with `{ "waybill": "...", "cancellation": "true" }`
- Official forward statuses: Manifested, In Transit, Pending
- Live eligibility stays **Manifested-only** because In Transit / Pending cancel becomes RT
- Acknowledgement body: `{ status: true, remark: "Shipment has been cancelled.", waybill }`
- Tracking after sandbox cancel remained **Manifested / UD**
- Acknowledgement is not terminal cancellation

Existing durable table contract reused, not applied:

- `backend/scripts/delhivery-cancellation-migration.sql`
- `backend/scripts/delhivery-cancellation-migration-production-candidate.sql`
- Unique active key `uq_delhivery_cancellation_active`

## Completed operational items

1. **Authorized admin workflow**  
   Shipping-authorized admins use `POST /admin/delhivery/shipments/:id/cancel`. Confirmation is required. Client AWB and provider URL are rejected. Order 108 and order 106 remain blocked.

2. **Manifested eligibility**  
   Cancel identity now loads the latest `delhivery_tracking_events.raw_status`. Provider `UD` is no longer treated as the raw status. Missing tracking fails closed as unresolved. In Transit and later states are rejected.

3. **Durable attempt and duplicate protection**  
   Runtime-open execution reserves `delhivery_cancellation_operations` before dispatch. Active reserved / confirmed / reconciliation_required rows block a second cancel. Missing schema fails closed.

4. **Provider acknowledgement and tracking reconciliation**  
   Sandbox acknowledgement is stored as acknowledgement / reconciliation required. `cancelled` and `confirmed` stay false. Manifested tracking remains uncancelled. Refunds and stock restoration stay OFF.

5. **Default-OFF runtime gate and kill-switch**  
   Effective execution requires source + runtime + clear kill-switch. Request bodies cannot open the gate. Immediate closure: set `DELHIVERY_CANCELLATION_GATE_CLOSED=true` or `DELHIVERY_CANCELLATION_RUNTIME_ENABLED=false` and restart workers.

6. **Admin status and audit history**  
   Status reports effective cancellation, source, runtime, and kill-switch. `GET /admin/delhivery/cancellations` lists durable attempts. Missing schema returns `CANCELLATION_SCHEMA_MISSING`. The Cancel button stays disabled while the effective gate is OFF.

7. **Focused regression tests**  
   New file: `backend/test/delhivery-cancellation-operational.test.js`.

## Holds and preserved production state

| Item | State |
| --- | --- |
| Production SHA | `2ce34ab6d0c539f8c20ce3b7a95bf68d3b27f401` |
| Reverse pickup runtime | Remains ON; source and kill-switch unchanged |
| Order 108 / AWB `48351010003194` | HOLD |
| Order 106 | Blocked |
| Eight inventory gates | Unchanged / ON |
| Notifications | HOLD |
| Measurements | HOLD |
| Live checkout shipping | HOLD |
| Android | HOLD |
| Pickup uniqueness migration | Unapplied |
| Cancellation migration | Unapplied |

## Tests run

| Suite | Result |
| --- | --- |
| Focused cancellation operational | 9/9 PASS |
| API contract, sandbox, F80, reverse activation, B75 | PASS in combined focused run 58/58 |
| Logistics and checkout | 13/13 PASS |
| B2 cancellation subset | 15/15 PASS |
| Admin helper tests | 134/134 PASS |
| Storefront tests | 54/54 PASS |
| Admin lint | 0 errors, 31 existing warnings |
| Storefront lint | 0 errors, 1 existing warning |
| Storefront production build | PASS |
| Admin production build | PASS |
| Loopback API URL in bundles | None found |

Full backend MySQL/MariaDB regression was not run locally. That remains GitHub CI after commit.

Local booking suites that expect isolated CI dispatch conditions were not used as the cancellation gate. Cancellation-specific B2 tests passed.

## Remaining risks

- Production still runs `2ce34ab`. This cancellation source is local only.
- Cancellation storage is not installed on production. History and durable cancel fail closed until a separately approved migration.
- Terminal tracking after a live production cancel remains unverified. Acknowledgement must not be treated as cancelled.
- Authenticated Delhivery Management click-through still needs an owner session.
- Runtime activation, if later approved, will make Manifested cancel live for shipping-authorized admins.

## Required later approvals

Do not perform these without separate owner approval:

1. Deploy the approved SHA with runtime still OFF.
2. Apply `delhivery-cancellation-migration-production-candidate.sql`.
3. Set `DELHIVERY_CANCELLATION_RUNTIME_ENABLED=true`.
4. Execute any production cancellation.

Until those approvals, cancellation execution stays OFF.
