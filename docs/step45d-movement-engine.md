# STEP45-D Stock transfers, inventory adjustments and BTC resolution engine

This phase completes Shop and Warehouse transfers, inventory adjustments and BTC resolution on the existing four Google Sheets persistence tables. Operational transfer execution, adjustment posting, BUSY writes, website stock writes, Google network calls and the scheduler stay OFF.

## Transfers

Shop to Warehouse and Warehouse to Shop transfers use catalog identity, verified inventory UOM and approved physical counts. Draft, Submitted, Approved, In Transit, Received, Rejected and Cancelled states are recorded. Partial receipt keeps the transferred quantity, received quantity and discrepancy. Internal transfers conserve company stock and leave BUSY Main Store combined stock unchanged. Negative source stock, overlapping pending reservations, duplicate staging and concurrent approval are blocked. Simulated reservations cover draft, submitted, approved and in-transit transfers without changing operational stock. Execution is simulated only.

## Adjustments

Damaged, missing, excess, counting corrections, supplier returns and approved write-offs require a reason, quantity, supporting evidence and authorized approval. Sellable and non-sellable quantities stay separate. Adjustments that overlap purchase, sales or return evidence are blocked. Approved history is reversed rather than deleted.

## BTC resolution

Prepared STEP45-A/B cases support partial and complete allocations for damaged, untraceable, Bill to Cut, excess and other approved reasons. Later BUSY sales vouchers match only with approved STEP45-C evidence, stable line identity, verified UOM conversion and a quantity that does not exceed the remaining verified difference. The same voucher line cannot resolve more than one BTC case. Replayed voucher matching does not reduce remaining quantity twice. Awaiting BUSY posting, posting confirmed, resolved and rejected stay distinct. BUSY stock is not treated as changed without verified confirmation.

## Persistence

Evidence is stored on:

- `inventory_sheet_configs`
- `inventory_sheet_sync_history`
- `inventory_sheet_row_versions`
- `inventory_sheet_count_staging`

No production migration is required. Dedicated movement ledgers remain an unexecuted later proposal in `docs/step45d-schema-proposal.md`.
