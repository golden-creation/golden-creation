# STEP45-B BUSY correction approval and verified snapshot workflow

This phase adds authorized staff-correction review and verified BUSY Stock Status snapshot approval on the existing four Google Sheets persistence tables:

- `inventory_sheet_configs`
- `inventory_sheet_sync_history`
- `inventory_sheet_row_versions`
- `inventory_sheet_count_staging`

Historical `busy_stock_snapshots` stay preserved and unverified. No additional production migration is required. Extra dedicated ledgers are not created.

## Safety

- Ambiguous mappings are never approved automatically.
- Products are not created and SKUs are not changed.
- Quarantine exclusions stay in place until individually resolved and approved.
- Conversion uses verified historical unit factors and never assumes factor 1.
- Snapshot approval records current verified BUSY evidence only.
- Operational stock, website sellable stock and BUSY posting stay unchanged.
- BTC preparation requires fully verified reconciliation evidence at a compatible cutoff.
- Purchase and sales already included in the snapshot cutoff are not counted again.

## Admin

- Inventory → BUSY Correction Review
- Inventory → BUSY Stock Import → Verified BUSY snapshot approval
