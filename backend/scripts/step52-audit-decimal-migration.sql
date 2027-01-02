-- STEP52-FINAL non-destructive audit quantity widening.
-- Isolated historical schema verification only.
-- Production execution requires separate owner approval and is not performed here.
-- Widens product_stock_audit_logs quantity columns to DECIMAL(20,6).
-- Preserves existing audit rows and stock balances.

ALTER TABLE product_stock_audit_logs
  MODIFY previous_stock DECIMAL(20,6) NOT NULL DEFAULT 0,
  MODIFY new_stock DECIMAL(20,6) NOT NULL DEFAULT 0,
  MODIFY quantity_delta DECIMAL(20,6) NOT NULL DEFAULT 0,
  MODIFY previous_reorder_level DECIMAL(20,6) NULL,
  MODIFY new_reorder_level DECIMAL(20,6) NULL;
