# STEP49-B isolated posting schema proposal (not executed on production)

Isolated posting writes the existing physical-stock tables:

- `product_stock_counts`
- `inventory_variant_stock_counts`
- `product_stock_audit_logs`

Posting identity and replay protection reuse `inventory_sheet_sync_history`. No parallel inventory ledger is created.

## Isolated additive table

Same-UOM posting does not need a new table. Differing UOMs need a verified conversion and never assume factor 1.

For isolated synthetic databases only, STEP49-B can create:

```sql
CREATE TABLE IF NOT EXISTS inventory_verified_uom_conversions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  product_id INT NOT NULL,
  from_uom VARCHAR(40) NOT NULL,
  to_uom VARCHAR(40) NOT NULL,
  factor_to_base DECIMAL(28,10) NOT NULL,
  verified TINYINT(1) NOT NULL DEFAULT 1,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_step49b_verified_uom (product_id, from_uom, to_uom)
);
```

This table is not a stock ledger. If it is absent and the entered UOM differs from the verified inventory UOM, posting is refused.

## Rollback / recovery

Isolated rollback:

```sql
DROP TABLE IF EXISTS inventory_verified_uom_conversions;
```

Physical quantities recover from `product_stock_audit_logs` and the posting identity payload stored in `inventory_sheet_sync_history`. Authorized reversal restores the pre-posting quantity.

## Production compatibility

Do not apply this table, STEP45 movement ledgers, or production posting gates from application startup.

Production posting still depends on:

1. Owner-approved production posting gate.
2. STEP45-FINAL durable ledgers if the owner wants production movement history beyond the existing audit log.
3. Verified UOM conversion source for any non-matching UOM.
4. Website sellable-stock policy remaining pending owner approval.
5. Backup and rollback verification.

Production database: not accessed. Production migration: not executed.
