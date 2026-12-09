-- Parcel identity for courier expenses. Idempotent steps are applied by
-- backend/reports/step-372-2-phase1/apply-parcel-expense.mjs because this
-- server rejects ADD COLUMN IF NOT EXISTS.
-- Historical rows keep charge_identity = record:<existing id>.
-- That value is the expense row id. It is not an AWB or shipment id.
-- New rows use shipment, AWB, parcel reference, or a manual charge fingerprint.
ALTER TABLE delhivery_courier_expenses
  ADD COLUMN shipment_id BIGINT UNSIGNED NULL,
  ADD COLUMN parcel_reference VARCHAR(80) NULL,
  ADD COLUMN awb_number VARCHAR(64) NULL,
  ADD COLUMN charge_identity VARCHAR(191) NULL;
UPDATE delhivery_courier_expenses
   SET charge_identity = CONCAT('record:', id)
 WHERE charge_identity IS NULL OR charge_identity = '';
ALTER TABLE delhivery_courier_expenses
  MODIFY charge_identity VARCHAR(191) NOT NULL;
ALTER TABLE delhivery_courier_expenses DROP INDEX uq_delhivery_expense;
ALTER TABLE delhivery_courier_expenses
  ADD UNIQUE KEY uq_delhivery_expense_charge (charge_identity),
  ADD KEY idx_delhivery_expense_order (order_number, expense_date);
