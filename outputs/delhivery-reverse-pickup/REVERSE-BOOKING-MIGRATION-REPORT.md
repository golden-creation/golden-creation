# Reverse booking production migration

30 December 2026. Owner-approved apply of `backend/scripts/delhivery-reverse-booking-migration.sql` only. Production SHA remained `bac7b31ddc6eea0577b603f8869f81e1074c85d1`. Pickup claim-scope migration was not applied. No redeploy.

## Identity

- Production SHA: `bac7b31ddc6eea0577b603f8869f81e1074c85d1`
- Live release: `/opt/goldencreation/releases/20261230T073010Z`
- Database: `goldencreation_db`, MariaDB 10.11.16
- Reviewed SQL LF SHA-256: `19cc7d08607bdb5ba17e039a36b21ef94ea519b88cca91ae0088d9a417a6b111`
- Isolated rehearsals: already complete; not repeated

## Backup

- Pre-migration: `/opt/goldencreation/backups/db/goldencreation_db-20261230T074650Z-pre-reverse-booking.sql`
- SHA-256: `1fbf326b9c653450da56a4361fd0674c4c9b3dd78c18fde45864d2591299b6be`
- Checksum: OK

## Apply

- Session `lock_wait_timeout=15`, `innodb_lock_wait_timeout=15`
- Existing `delhivery_reverse_requests` and `delhivery_reverse_items` were preserved (`CREATE TABLE IF NOT EXISTS`)
- Added `return_request_id`, unique `uq_delhivery_reverse_awb`, generated `active_return_key` with unique `uq_delhivery_reverse_active_return`
- Created `delhivery_reverse_attempts` with `fk_delhivery_reverse_attempt`

## Post-migration verification

- Reverse requests / items / attempts: 0 / 0 / 0
- Existing return request 8 / order 28 / Replacement / Requested: unchanged
- Orders fingerprint unchanged: 119 rows, id sum 9163, total 178197.00
- Payments unchanged: 230 rows, amount sum 151605.40
- Forward shipments unchanged: 10 rows; booked AWBs 108/`48351010003194`/`UD`, 118/`48351010003205`/`DL`, 119/`48351010003216`/`DL`, 121/`48351010003220`/`DL`
- Stock unchanged: website 173551.280000, variants 10614.000000, shop 23446.000000, warehouse 87664.000000
- Tracking events: 99
- Pickup uniqueness: `uq_delhivery_pickup_active_location`
- Preview storage queries for `return_request_id` succeeded
- Reverse preview/book routes still require admin login (401 unauthenticated)
- Reverse execution, refunds, and inventory restoration: OFF
- Eight inventory gates: ON
- Order 108 HOLD, order 106 block, notifications/measurements/checkout shipping/Android HOLD: preserved
