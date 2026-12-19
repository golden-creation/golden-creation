import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const root = path.dirname(fileURLToPath(import.meta.url));

export const PRODUCT_CATEGORIES_MIGRATION_SQL = fs.readFileSync(
  path.join(root, "product-categories-b8-migration.sql"),
  "utf8"
);

async function query(connection, sql, values = []) {
  const result = connection.query(sql, values);
  if (result && typeof result.then === "function") {
    const [rows] = await result;
    return rows;
  }
  return new Promise((resolve, reject) => {
    connection.query(sql, values, (error, results) => {
      if (error) reject(error);
      else resolve(results);
    });
  });
}

export async function readInvalidPrimaryCategoryReferences(connection, {
  productsTable = "products",
  categoriesTable = "categories",
} = {}) {
  return query(
    connection,
    `SELECT p.id AS product_id, p.sku, p.name, p.category_id
       FROM ${productsTable} p
       LEFT JOIN ${categoriesTable} c ON c.id = p.category_id
      WHERE p.category_id IS NOT NULL
        AND c.id IS NULL
      ORDER BY p.id`
  );
}

export async function applyProductCategoriesMigration(connection, {
  productsTable = "products",
  categoriesTable = "categories",
  membershipTable = "product_categories",
  withForeignKeys = true,
  temporary = false,
} = {}) {
  await query(
    connection,
    `CREATE ${temporary ? "TEMPORARY " : ""}TABLE IF NOT EXISTS ${membershipTable} (
      product_id INT NOT NULL,
      category_id INT NOT NULL,
      is_primary TINYINT(1) NOT NULL DEFAULT 0,
      sort_order INT NOT NULL DEFAULT 0,
      created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (product_id, category_id),
      KEY idx_product_categories_category (category_id),
      KEY idx_product_categories_primary (product_id, is_primary)
      ${
        withForeignKeys
          ? `,
      CONSTRAINT fk_${membershipTable}_product
        FOREIGN KEY (product_id) REFERENCES ${productsTable} (id),
      CONSTRAINT fk_${membershipTable}_category
        FOREIGN KEY (category_id) REFERENCES ${categoriesTable} (id)`
          : ""
      }
    ) ENGINE=InnoDB`
  );

  const invalid = await readInvalidPrimaryCategoryReferences(connection, {
    productsTable,
    categoriesTable,
  });

  await query(
    connection,
    `INSERT INTO ${membershipTable} (product_id, category_id, is_primary, sort_order)
     SELECT p.id, p.category_id, 1, 0
       FROM ${productsTable} p
       INNER JOIN ${categoriesTable} c ON c.id = p.category_id
      WHERE p.category_id IS NOT NULL
     ON DUPLICATE KEY UPDATE
       is_primary = 1,
       sort_order = 0`
  );

  const [{ memberships }] = await query(
    connection,
    `SELECT COUNT(*) AS memberships FROM ${membershipTable}`
  );
  const [{ primaries }] = await query(
    connection,
    `SELECT COUNT(*) AS primaries FROM ${membershipTable} WHERE is_primary = 1`
  );

  return {
    invalidReferences: invalid,
    memberships: Number(memberships || 0),
    primaries: Number(primaries || 0),
  };
}
