-- STEP 41-B8 additive product category membership.
-- products.category_id remains the authoritative primary category.
-- Backfill copies only existing valid category assignments.
-- Does not assign additional categories from product names.
-- Do not run against production without separate approval.

CREATE TABLE IF NOT EXISTS product_categories (
  product_id INT NOT NULL,
  category_id INT NOT NULL,
  is_primary TINYINT(1) NOT NULL DEFAULT 0,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (product_id, category_id),
  KEY idx_product_categories_category (category_id),
  KEY idx_product_categories_primary (product_id, is_primary),
  CONSTRAINT fk_product_categories_product
    FOREIGN KEY (product_id) REFERENCES products (id),
  CONSTRAINT fk_product_categories_category
    FOREIGN KEY (category_id) REFERENCES categories (id)
) ENGINE=InnoDB;

INSERT INTO product_categories (product_id, category_id, is_primary, sort_order)
SELECT p.id, p.category_id, 1, 0
  FROM products p
  INNER JOIN categories c ON c.id = p.category_id
 WHERE p.category_id IS NOT NULL
ON DUPLICATE KEY UPDATE
  is_primary = 1,
  sort_order = 0;
