# Reverse pickup code deployment

30 December 2026. Owner-approved SHA-direct deploy of `bac7b31ddc6eea0577b603f8869f81e1074c85d1`. PR #8 remains draft and unmerged. Reverse booking migration and pickup claim-scope migration were not applied.

## Identity

- Deployed SHA: `bac7b31ddc6eea0577b603f8869f81e1074c85d1`
- Live release: `/opt/goldencreation/releases/20261230T073010Z`
- Rollback release: `/opt/goldencreation/releases/20261230T061040Z`
- Rollback SHA: `1ee2efa222c621bcb9e1ebf34a2a1368d06ef2d9`
- GitHub CI: run `52699155238` SUCCESS on the deployed SHA
- Installed `/opt/goldencreation/deploy.sh` LF SHA-256: `229b1b9c1d0482a7ce239beeaa3070b651cff3a698fe0d54fba15a8625924cd7`
- Deployed `delhivery-reverse-booking.js` git blob: `0b4628909219e659f192b21948f818fcbb94e856`

## Backups

- Pre-deploy: `/opt/goldencreation/backups/db/goldencreation_db-20261230T071627Z-pre-bac7b31.sql`
- Pre-deploy SHA-256: `34d8491d89320a747d403e1b75880913fe738bbfb65e81334735777048635120`
- Deploy backup: `/opt/goldencreation/backups/db/goldencreation_db-20261230T073010Z.sql`
- Deploy backup SHA-256: `b170ada5bd132edf2e69be200b0f66b88905d3e473c88fee48ff4f6f63dc21e5`
- Code rollback restores the previous release and does not restore the database.

## Verification

- Website, admin login, and API health: PASS
- Isolated deploy tests: 1493 tests, 1438 pass, 0 fail, 55 skipped
- Reverse booking service present on live release
- Admin reverse preview and book routes present; unauthenticated POST returns 401
- Admin bundle contains Reverse booking preview and book actions
- Reverse execution: `DELHIVERY_REVERSE_EXECUTION_ENABLED = false`; env unset
- Refund and stock restoration writes: OFF
- Tracking events: 99; last event `2026-12-26 10:10:30`
- Forward AWBs unchanged: 108/`48351010003194`/`UD`; 118/`48351010003205`/`DL`; 119/`48351010003216`/`DL`; 121/`48351010003220`/`DL`
- Reverse requests: 0; reverse shipments: 0; return requests: 1 existing
- Reverse booking columns `return_request_id` / `active_return_key` and table `delhivery_reverse_attempts`: absent
- Pickup uniqueness: `uq_delhivery_pickup_active_location`
- Eight inventory gates: ON
- Authenticated Delhivery Management click-through: not completed; `/delhivery` redirected to admin login

## Holds

- Order 108 HOLD, pickup `PU-1797419946890-1` remains `reconciliation_required`
- Order 106 blocked
- Notifications, measurements, live checkout shipping, Android: HOLD
- Pickup, cancellation, NDR, reverse execution, finance persist, refunds, accounts posting: OFF
- Reverse booking migration: not applied
- Pickup claim-scope migration: not applied
