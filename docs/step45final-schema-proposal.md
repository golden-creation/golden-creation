# STEP45-FINAL schema proposal (not executed)

Original inventory evidence stays on the existing four Google Sheets persistence tables. No production migration is required for this combined code-only release.

Operational posting, website stock writes and durable movement execution still need a separately approved migration if the owner later enables those gates. The smallest proposal remains:

1. `inventory_movement_batches` and `inventory_movement_lines` for durable transfer and adjustment posting.
2. `inventory_website_sync_batches` and `inventory_website_sync_lines` for durable website synchronization apply history.
3. `inventory_btc_resolutions` for durable BTC posting confirmation.

These tables must not be created until a separately approved migration step. Evidence-only approval must not be treated as stock posting.
