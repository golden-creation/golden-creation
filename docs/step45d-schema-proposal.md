# STEP45-D schema proposal (not executed)

STEP45-D stores transfer, adjustment and BTC resolution evidence on the existing tables:

- `inventory_sheet_configs`
- `inventory_sheet_sync_history`
- `inventory_sheet_row_versions`
- `inventory_sheet_count_staging`

No production migration is required for this phase. STEP 43 transfer, adjustment and BTC tables stay unused on the historical production schema.

If a later approved phase needs dedicated ledgers, the smallest proposal is:

1. `inventory_movement_batches` for durable transfer or adjustment identity, status and audit.
2. `inventory_movement_lines` for catalog identity, verified UOM quantity, source, destination and receipt discrepancy.
3. `inventory_btc_resolutions` for allocation, later voucher matching and posting-confirmation evidence.

These tables must not replace website stock, BUSY snapshots, or the current Google Sheets persistence tables. They must not be created until a separately approved migration step.
