# STEP 43-R4 sellable-stock policy for owner approval

Website synchronization is not activated. Current website sellable stock stays unchanged until the owner approves a policy and a later release enables synchronization.

## Separate quantities

Keep these quantities separate:

- BUSY Main Store book stock, which is combined shop and warehouse book stock, not a physical location
- Shop physical stock
- Warehouse physical stock
- Damaged or non-sellable quantity
- Outstanding commitments
- Website sellable stock

Shop physical stock is never calculated as BUSY minus warehouse. Missing quantities are never assumed to be zero.

## Physical evidence labels

| Evidence | Staff label |
|---|---|
| No count recorded | Not Counted |
| Count exists but is not verified | Unverified |
| Recorded or seeded zero without verification | Unverified zero |
| Verified count of zero | Verified zero |
| Verified count greater than zero | Verified quantity |

Seeded or unverified zero is not confirmed physical stock.

## Proposed policy choices

The current stored policy remains `pending_owner_approval`.

1. **Keep website stock**  
   Website sellable stock stays at the current website quantity. Physical and BUSY evidence remain visible for review.

2. **Physical minus outstanding commitments**  
   Proposed website quantity is verified shop plus verified warehouse physical stock, minus damaged or non-sellable quantity, minus outstanding commitments not yet reflected in physical stock. Any missing or unverified physical count blocks the proposal.

Either policy requires explicit owner approval. Negative website quantity is prevented.

## Website orders and BUSY Sales Register

A website order that already deducted website stock must not be deducted again when the same sale later appears in the BUSY Sales Register.

Sales lines stay blocked when:

- website or shop sale identity is unverified
- the website order was already deducted
- the transaction date is on or before the BUSY snapshot cutoff
- the same-day snapshot cutoff is unknown

Unresolved sales keep proposed stock effect `Blocked · 0`.

## Replay protection

BUSY snapshot cutoff is respected. Purchase and sales transactions already included in the snapshot must not be replayed. Same-day transactions with unknown cutoff stay in manual review.

## Activation gate

Do not activate website synchronization in this candidate. Preview may run and must report that website stock was not changed.
