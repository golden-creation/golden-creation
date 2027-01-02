# STEP 43-H/I/J Stock transfer, order lifecycle and Google Sheets foundation

Isolated additive tables only. Apply on `gc_ci` or `*_itest`. Do not apply to `goldencreation_local` or production.

## STEP 43-H

Shop and warehouse transfers use `product_stock_counts` and `inventory_variant_stock_counts`. Completion deducts source and adds destination in one transaction. Total physical stock is conserved. Website and BUSY quantities stay unchanged. Operational execution is enabled only for isolated tests.

## STEP 43-I

Existing checkout, payment capture, cancellation, dispatch, AWB, delivery, COD collection, and return inspection rules are inspected and left unchanged in production. Isolated synthetic events record durable movement identities. Manual order stock policy stays `pending_owner_approval`.

## STEP 43-J

Google Sheets is a controlled staff input and reporting interface. The backend remains authoritative. Live execution, scheduling, and credentials stay disabled. Isolated preview uses a fake transport.

Stock Movement History lists authorized count, BTC, register staging, transfer, website order, cancellation, return inspection, and pending adjustment records. Applied rows are separated from proposed, staged, and pending rows.
