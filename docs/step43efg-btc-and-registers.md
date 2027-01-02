# STEP 43-E/F/G BTC reconciliation and register staging

Isolated additive tables only. Apply on `gc_ci` or `*_itest`. Do not apply to `goldencreation_local` or production.

## STEP 43-E BTC

Cases compare the latest confirmed BUSY snapshot with verified shop and warehouse counts. Difference = BUSY minus physical total. Positive, negative, and zero differences are stored with exact snapshot and count-session references. Reason allocations are quantity-wise. Approval does not change BUSY or website stock. A non-zero case cannot be resolved until independent posting is confirmed.

## STEP 43-F/G registers

Preview reuses the genuine-format parser. Confirm writes synthetic fixtures into isolated staging batches, bills, and lines. Operational stock posting stays disabled. Sales website orders already deducted keep movement preview 0. Unmatched website identity requires manual review. SKU match does not invent an inventory UOM from the register unit. `Main Store` stays unresolved. Delivery Challan stock impact stays pending.
