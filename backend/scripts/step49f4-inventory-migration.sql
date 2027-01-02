-- STEP49-F4 additive inventory migration package.
-- PROHIBITED for production execution. Superseded by STEP49-F7.
-- Do not execute against production from this file.
-- Reuses existing inventory_stock_movements as the only durable physical ledger.
-- Does not create inventory_order_movements or inventory_verified_uom_conversions.
-- Does not replace product_stock_counts, product_unit_conversions, physical counts, or transfers.
-- Does not rewrite historical inventory_stock_movements rows.
-- Resolves nullable source_line_id uniqueness with a separate non-null posting_identity unique key.
-- Historical rows keep posting_identity NULL. New isolated posts must supply a non-null identity.

ALTER TABLE inventory_stock_movements
  ADD COLUMN posting_identity VARCHAR(160) NULL AFTER reason;

ALTER TABLE inventory_stock_movements
  ADD UNIQUE KEY uq_inventory_stock_movement_posting_identity (posting_identity);
