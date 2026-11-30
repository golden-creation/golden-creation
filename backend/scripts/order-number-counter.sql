-- Proposal only. Do not run this against the production database until the owner
-- approves the migration. deploy/deploy.sh and server.js do not execute this file.
--
-- Compatible with MySQL 8 and MariaDB 10.11.
-- Existing order numbers are not rewritten. New numbers are allocated in the
-- application transaction from this counter, raised to one past the larger of
-- MAX(orders.id) and the largest existing numeric order_number.
-- If that high-water mark is already the largest BIGINT UNSIGNED, adding one
-- fails closed in strict SQL mode instead of wrapping.

CREATE TABLE IF NOT EXISTS order_number_counters (
  counter_name VARCHAR(32) NOT NULL,
  next_value BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (counter_name)
) ENGINE=InnoDB;

INSERT INTO order_number_counters (counter_name, next_value)
SELECT 'customer_order',
       GREATEST(
         COALESCE((SELECT MAX(id) FROM orders), 0),
         COALESCE((
           SELECT MAX(CAST(order_number AS UNSIGNED))
             FROM orders
            WHERE order_number REGEXP '^[0-9]+$'
         ), 0)
       ) + 1
WHERE NOT EXISTS (
  SELECT 1 FROM order_number_counters WHERE counter_name = 'customer_order'
);
