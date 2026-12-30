# Automatic forward pickup release closure

Date: 30 December 2026  
Workspace: `D:\gc-step49e-inventory-candidate`  
Branch: `release/step49-inventory-g1`  
Production SHA at closure: `d88c5bce7e5eefa2e8a35ffc30a700656c160c24`

No production pickup, production migration, or deployment was performed. Pickup runtime stays OFF. Cancellation runtime stays ON. Reverse pickup runtime stays ON. All eight inventory gates stay ON. Order 108 and pickup request `PU-1797419946890-1` remain on HOLD. Order 106 remains blocked.

## Completed or verified

1. Facility + IST pickup-date uniqueness is implemented. Pickup time is stored and sent, not keyed. Production still has legacy `uq_delhivery_pickup_active_location` and no `active_facility_date_key`. Application claims fail closed until the reviewed migration is applied.
2. Automatic pickup scheduling reuses the guarded admin pickup flow for eligible booked, packed, manifested shipments. Orders 106 and 108 and held AWBs are excluded. Occupied facility/date claims skip to the next open IST date within 7 days.
3. Durable pre-provider claims, same-day duplicate protection, and ambiguous-response `reconciliation_required` handling remain. Duplicate provider bodies with `pickup_id` are not treated as newly created pickups. Retry stays false.
4. Independent runtime gate: source prepared, `DELHIVERY_PICKUP_RUNTIME_ENABLED` default OFF, kill-switch `DELHIVERY_PICKUP_GATE_CLOSED`. Request bodies cannot open the gate.
5. Admin status shows pickup execution, source, runtime, kill-switch, automatic pickup, later-date verification, claim uniqueness, and pickup request history.
6. Focused migration and regression tests passed, including isolated MariaDB and MySQL dual-apply of the claim-scope migration.

## Provider confirmation

Authenticated sandbox evidence reused from 30 December 2026:

- Success: `pickup_id` 161363 for `2026-12-30`
- Duplicate: error 669, `pr_exist: true`, same facility and date with a different time rejected
- Next-date request succeeded with `pickup_id` 161364

Official pickup-creation text allows a second request for a warehouse on a given day only after the existing request is closed. FAQ text still says another pickup cannot be raised for a location until the previous PUR is completed.

Production account confirmation that a future-date pickup is accepted while historical request `PU-1797419946890-1` remains held is **pending**. A live production pickup was not executed. This remains a blocker for later runtime activation.

## Production read-only check

- Live release: `/opt/goldencreation/releases/20261230T093122Z`
- Health: `{"status":"ok"}`
- Pickup request 1: `PU-1797419946890-1`, `2026-12-17`, `reconciliation_required`, provider reference empty
- Pickup uniqueness: `uq_delhivery_pickup_active_location`
- Claim-scope column/index: absent
- `DELHIVERY_PICKUP_RUNTIME_ENABLED`: unset
- Cancellation runtime: ON
- Reverse runtime: ON
- Eight inventory gates: ON
- Order 106 Processing, order 108 Dispatched

## Remaining activation prerequisites

- Separate owner approval to apply `backend/scripts/delhivery-pickup-claim-scope-migration.sql`
- Separate owner approval to deploy this SHA
- Separate owner approval to set `DELHIVERY_PICKUP_RUNTIME_ENABLED=true`
- Production-account confirmation for a later-date pickup while request 1 remains held
