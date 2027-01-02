-- Available on Request. Isolated databases only until production approval.
-- Default OFF. Does not change stock, orders, payments, or reservations.

SET @column_exists := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'products'
    AND COLUMN_NAME = 'available_on_request'
);

SET @sql := IF(
  @column_exists = 0,
  'ALTER TABLE products ADD COLUMN available_on_request TINYINT(1) NOT NULL DEFAULT 0 AFTER status',
  'SELECT 1'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

CREATE TABLE IF NOT EXISTS product_requests (
  id INT AUTO_INCREMENT PRIMARY KEY,
  product_id INT NOT NULL,
  variant_id INT NULL,
  product_name VARCHAR(255) NOT NULL,
  sku VARCHAR(80) NOT NULL,
  variant_label VARCHAR(255) NULL,
  customer_name VARCHAR(160) NOT NULL,
  mobile VARCHAR(20) NOT NULL,
  email VARCHAR(190) NOT NULL,
  quantity INT NOT NULL,
  remarks TEXT NULL,
  status VARCHAR(40) NOT NULL DEFAULT 'New',
  admin_notes TEXT NULL,
  request_ip VARCHAR(64) NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_product_requests_status_created (status, created_at),
  INDEX idx_product_requests_product (product_id, variant_id),
  INDEX idx_product_requests_email (email),
  INDEX idx_product_requests_mobile (mobile)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
