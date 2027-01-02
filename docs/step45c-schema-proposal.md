# STEP45-C schema proposal (not executed)

STEP45-C stores purchase and sales processing evidence on the existing tables:

- `inventory_sheet_configs`
- `inventory_sheet_sync_history`
- `inventory_sheet_row_versions`
- `inventory_sheet_count_staging`

No production migration is required for this phase.

If a later approved phase needs dedicated ledgers, the smallest proposal is:

1. `inventory_transaction_batches` for durable batch identity, source, file hash, period and status.
2. `inventory_transaction_lines` for voucher identity, line identity, original item code, converted quantity and classification.
3. `inventory_transaction_corrections` for reversible evidence corrections.

These tables must not replace website stock, BUSY snapshots, or the current Google Sheets persistence tables. They must not be created until a separately approved migration step.
