CREATE TABLE IF NOT EXISTS delhivery_shipping_quotes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  quote_key VARCHAR(64) NOT NULL,
  destination_pin VARCHAR(6) NOT NULL,
  shipping_mode VARCHAR(20) NOT NULL,
  customer_charge DECIMAL(12,2) NOT NULL,
  surface_cost DECIMAL(12,2) NULL,
  express_cost DECIMAL(12,2) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_delhivery_quote_key (quote_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
