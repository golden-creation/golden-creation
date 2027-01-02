# STEP45-A physical count, staging and approval workflow

This phase completes Shop and Warehouse physical count import, staging, review, approval, reconciliation and BTC preparation on the existing production-compatible persistence tables:

- `inventory_sheet_configs`
- `inventory_sheet_sync_history`
- `inventory_sheet_row_versions`
- `inventory_sheet_count_staging`

No additional production migration is required for this phase. Count sessions, approval evidence, audit history, prepared BTC cases and allocations are stored in those four tables. Historical `bill_to_cut_records` stay read-only.

## Safety

- Google network, live synchronization and scheduler stay OFF.
- Count approval records verified physical-count evidence only.
- Website sellable stock, operational stock adjustments and BUSY posting stay disabled.
- Historical BUSY snapshots are not treated as current confirmed stock.
- Shop stock is never calculated as BUSY minus warehouse.
- Blank counts stay Not Counted. Explicit zero is stored as zero.

## Remaining operational blockers

- Current BUSY book stock remains unverified, so live BTC preparation from production evidence stays blocked until a current confirmed BUSY snapshot exists.
- Google network stays OFF, so count import uses manual staff-row preview and controlled staging rather than a live worksheet read.
- Optional later migration: dedicated approved-count and BTC case tables would only be needed if JSON audit payloads in `inventory_sheet_sync_history.error_json` become operationally insufficient. That proposal is not executed.
