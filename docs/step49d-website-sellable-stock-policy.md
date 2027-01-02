# STEP49-D website sellable-stock policy

Website synchronization stays manual and approval-based. Execution remains disabled until the owner approves the final policy.

## Separation of balances

- Physical stock: `product_stock_counts` and `inventory_variant_stock_counts`
- Website sellable stock: `products.stock_quantity` and variant website stock
- BUSY book stock: snapshot evidence only

Total physical stock is not website sellable stock.

## Proposed formula, not activated

```
verified shop + verified warehouse
- reserved stock
- non-sellable / damaged / untraceable stock
- outstanding website commitments not yet reflected in physical stock
```

Then convert the result with a verified product-specific or variant-specific UOM factor. Missing, ambiguous, or unverified conversions block the proposal. Factor 1 is never assumed.

If shop or warehouse counts are missing or unverified, the proposal stays blocked. A missing count is not treated as zero.

## Current gates

- Policy default: `pending_owner_approval`
- `productionActivation`: false
- Website apply remains isolated-only and still requires owner-approved policy
- This step does not write website stock
