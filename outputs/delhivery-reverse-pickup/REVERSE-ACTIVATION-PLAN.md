# Controlled reverse pickup activation plan

30 December 2026. Prepared on top of production SHA `bac7b31ddc6eea0577b603f8869f81e1074c85d1`. Reverse booking migration is already applied. This plan does not deploy, migrate, set the production runtime flag, or call Delhivery.

## Current effective gate

Reverse booking is live only when all three are true:

1. Source `DELHIVERY_REVERSE_EXECUTION_ENABLED` is `true` in `backend/services/delhivery-reverse-execution-gate.js`.
2. Runtime `DELHIVERY_REVERSE_RUNTIME_ENABLED` is `true`/`1`/`yes`/`on` in the production process environment.
3. Kill-switch `DELHIVERY_REVERSE_GATE_CLOSED` is unset or not true.

This release prepares the source gate as `true`. The runtime flag stays unset, so production execution stays OFF even after a later code deploy of this SHA. Request bodies cannot open the gate. `createReverseShipment` and authorized reverse booking both require the effective runtime gate. Isolated fake reverse is test-only.

## What stays required

- Shipping-authorized admin
- Explicit confirmation and reason
- Genuine `Return` request in `Approved` or `Return Scheduled`
- Delivered order and a booked forward AWB
- Quantities within remaining delivered quantity
- Duplicate open-return and reverse AWB protection
- Ambiguous or timed-out responses stay in reconciliation and are not retried
- Refunds, stock restoration, and physical receipt remain separate and OFF
- Return request 8 stays unbooked: Replacement / Requested
- Order 108 HOLD, order 106 block, eight inventory gates, notifications, measurements, checkout shipping, and Android stay unchanged

## Admin UI

Delhivery Management shows the effective gate:

- Reverse pickup: ON only when source, runtime, and kill-switch all allow booking
- Reverse runtime: ON/OFF from `DELHIVERY_REVERSE_RUNTIME_ENABLED`
- Reverse kill-switch: CLOSED or clear

The Book reverse pickup button stays disabled while the effective gate is OFF.

## Commit and CI

This release is approved for commit, push, and GitHub CI. Do not merge PR #8. Do not deploy. Do not set `DELHIVERY_REVERSE_RUNTIME_ENABLED` on production.

## Later activation, only after separate approval

1. Deploy the committed SHA with source prepared and runtime still unset.
2. Confirm health, reverse preview, effective execution OFF, forward shipments, inventory gates, order 108, and order 106.
3. Set `DELHIVERY_REVERSE_RUNTIME_ENABLED=true` in shared production env and restart the API only after a separate owner approval.
4. Book only one separately approved genuine return. Do not use return request 8.
5. After the attempt, close immediately with `DELHIVERY_REVERSE_GATE_CLOSED=true` and an API restart, whether the result is booked, duplicate, ambiguous, or failed.

## Emergency close

Set `DELHIVERY_REVERSE_GATE_CLOSED=true` and restart Node workers. Durable close is setting the source constant back to `false`, then commit, push, and redeploy.
