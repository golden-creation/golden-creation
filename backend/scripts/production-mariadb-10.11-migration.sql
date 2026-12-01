-- Golden Creation production migration for MariaDB 10.11.
-- Run only while the API process is stopped. Do not run this through
-- scripts/ensure-orders-schema.js: that runner refuses goldencreation_db.
-- The script is idempotent. Run it a second time before accepting traffic.
-- It does not delete orders, payments, stock, or existing sequential numbers.

CREATE TABLE IF NOT EXISTS checkout_attempts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  idempotency_key VARCHAR(80) NOT NULL,
  payload_hash CHAR(64) NOT NULL,
  status VARCHAR(30) NOT NULL,
  order_id INT NULL,
  order_number VARCHAR(40) NULL,
  response_json LONGTEXT NULL,
  error_message VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_checkout_attempt_key (idempotency_key),
  KEY idx_checkout_attempt_order (order_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @checkout_attempt_column := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND COLUMN_NAME = 'checkout_attempt_id'
);
SET @checkout_attempt_sql := IF(
  @checkout_attempt_column = 0,
  'ALTER TABLE orders ADD COLUMN checkout_attempt_id BIGINT UNSIGNED NULL',
  'SELECT 1'
);
PREPARE checkout_attempt_stmt FROM @checkout_attempt_sql;
EXECUTE checkout_attempt_stmt;
DEALLOCATE PREPARE checkout_attempt_stmt;

SET @checkout_attempt_index := (
  SELECT COUNT(*)
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND INDEX_NAME = 'uq_orders_checkout_attempt'
);
SET @checkout_attempt_index_sql := IF(
  @checkout_attempt_index = 0,
  'ALTER TABLE orders ADD UNIQUE KEY uq_orders_checkout_attempt (checkout_attempt_id)',
  'SELECT 1'
);
PREPARE checkout_attempt_index_stmt FROM @checkout_attempt_index_sql;
EXECUTE checkout_attempt_index_stmt;
DEALLOCATE PREPARE checkout_attempt_index_stmt;

CREATE TABLE IF NOT EXISTS sequential_order_counters (
  counter_name VARCHAR(32) NOT NULL,
  next_value BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (counter_name)
) ENGINE=InnoDB;

INSERT INTO sequential_order_counters (counter_name, next_value)
VALUES ('confirmed_order', 1)
ON DUPLICATE KEY UPDATE next_value = next_value;

SET @sequential_column := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND COLUMN_NAME = 'sequential_order_no'
);
SET @sequential_column_sql := IF(
  @sequential_column = 0,
  'ALTER TABLE orders ADD COLUMN sequential_order_no BIGINT UNSIGNED NULL',
  'SELECT 1'
);
PREPARE sequential_column_stmt FROM @sequential_column_sql;
EXECUTE sequential_column_stmt;
DEALLOCATE PREPARE sequential_column_stmt;

SET @sequential_index := (
  SELECT COUNT(*)
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'orders'
    AND INDEX_NAME = 'uq_orders_sequential_order_no'
);
SET @sequential_index_sql := IF(
  @sequential_index = 0,
  'ALTER TABLE orders ADD UNIQUE KEY uq_orders_sequential_order_no (sequential_order_no)',
  'SELECT 1'
);
PREPARE sequential_index_stmt FROM @sequential_index_sql;
EXECUTE sequential_index_stmt;
DEALLOCATE PREPARE sequential_index_stmt;

-- Number confirmed payments that do not yet have a number. A cancelled order
-- is numbered only when payment history shows it was confirmed first:
-- Refunded status, payment_completed_at, or a Paid, Refunded, or Captured
-- payment_transactions row. Pending, failed, and payment-failed orders stay
-- unnumbered. Existing numbers and a higher counter are not changed.
SET @sequential_floor := (
  SELECT COALESCE(MAX(sequential_order_no), 0) FROM orders
);
UPDATE orders AS target
JOIN (
  SELECT id,
         ROW_NUMBER() OVER (ORDER BY created_at ASC, id ASC) + @sequential_floor AS assigned_no
  FROM orders
  WHERE sequential_order_no IS NULL
    AND payment_status IN ('Paid', 'Partially Paid', 'COD Due', 'Refunded')
    AND order_status NOT IN ('Failed', 'Payment Failed')
    AND (
      order_status <> 'Cancelled'
      OR payment_status = 'Refunded'
      OR payment_completed_at IS NOT NULL
      OR EXISTS (
        SELECT 1
          FROM payment_transactions AS evidence
         WHERE evidence.order_id = orders.id
           AND evidence.status IN ('Paid', 'Refunded', 'Captured')
      )
    )
) AS ranked ON ranked.id = target.id
SET target.sequential_order_no = ranked.assigned_no;

UPDATE sequential_order_counters
SET next_value = (
  SELECT next_counter FROM (
    SELECT COALESCE(MAX(sequential_order_no), 0) + 1 AS next_counter FROM orders
  ) AS calculated
)
WHERE counter_name = 'confirmed_order'
  AND next_value < (
    SELECT next_counter FROM (
      SELECT COALESCE(MAX(sequential_order_no), 0) + 1 AS next_counter FROM orders
    ) AS calculated_guard
  );
