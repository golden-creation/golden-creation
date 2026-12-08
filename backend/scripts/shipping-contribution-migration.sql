-- Additive shipping contribution settings. Does not change orders, payments, or credentials.

-- MySQL 8.0.46 rejects ADD COLUMN IF NOT EXISTS. Apply each column only when absent.
-- shipping_contribution_enabled TINYINT(1) NOT NULL DEFAULT 1
-- shipping_contribution_minimum DECIMAL(12,2) NOT NULL DEFAULT 1000.00
-- shipping_contribution_maximum DECIMAL(12,2) NOT NULL DEFAULT 99.00
-- shipping_surface_enabled TINYINT(1) NOT NULL DEFAULT 1
-- shipping_express_enabled TINYINT(1) NOT NULL DEFAULT 1
