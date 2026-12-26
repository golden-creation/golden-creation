import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import mysql from "mysql2/promise";

import { applyProductCategoriesMigration } from "../scripts/product-categories-b8-schema.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

function isolatedDatabase(database) {
  const name = String(database || "").trim();
  if (!name || name === "goldencreation_db" || name === "goldencreation_local") {
    throw new Error("Refusing production or catalog database");
  }
  if (name === "gc_ci" || name.endsWith("_itest")) return name;
  throw new Error(`Refusing migration test database ${name}`);
}

test("product category migration is idempotent on isolated fixture tables", async () => {
  const database = isolatedDatabase(process.env.DB_NAME);

  const connection = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
    multipleStatements: false,
  });

  try {
    await connection.query("DROP TEMPORARY TABLE IF EXISTS b8_product_categories");
    await connection.query("DROP TEMPORARY TABLE IF EXISTS b8_products");
    await connection.query("DROP TEMPORARY TABLE IF EXISTS b8_categories");
    await connection.query(`
      CREATE TEMPORARY TABLE b8_product_categories (
        product_id INT NOT NULL,
        category_id INT NOT NULL,
        is_primary TINYINT(1) NOT NULL DEFAULT 0,
        sort_order INT NOT NULL DEFAULT 0,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (product_id, category_id)
      )
    `);
    await connection.query(`
      CREATE TEMPORARY TABLE b8_categories (
        id INT NOT NULL PRIMARY KEY,
        name VARCHAR(120) NOT NULL
      )
    `);
    await connection.query(`
      CREATE TEMPORARY TABLE b8_products (
        id INT NOT NULL PRIMARY KEY,
        sku VARCHAR(80) NULL,
        name VARCHAR(180) NOT NULL,
        category_id INT NULL
      )
    `);
    await connection.query("INSERT INTO b8_categories (id, name) VALUES (183, 'Ballpoint Pens'), (440, 'Branded Pen')");
    await connection.query(`
      INSERT INTO b8_products (id, sku, name, category_id) VALUES
        (1, 'FIX-1', 'Assigned pen', 183),
        (2, 'FIX-2', 'Uncategorized pen', NULL),
        (3, 'FIX-3', 'Broken category', 999999)
    `);

    const first = await applyProductCategoriesMigration(connection, {
      productsTable: "b8_products",
      categoriesTable: "b8_categories",
      membershipTable: "b8_product_categories",
      withForeignKeys: false,
      temporary: true,
    });
    const second = await applyProductCategoriesMigration(connection, {
      productsTable: "b8_products",
      categoriesTable: "b8_categories",
      membershipTable: "b8_product_categories",
      withForeignKeys: false,
      temporary: true,
    });

    const [rows] = await connection.query(
      "SELECT product_id, category_id, is_primary FROM b8_product_categories ORDER BY product_id"
    );
    const [products] = await connection.query(
      "SELECT id, category_id FROM b8_products ORDER BY id"
    );

    assert.equal(first.memberships, 1);
    assert.equal(second.memberships, 1);
    assert.equal(first.invalidReferences.length, 1);
    assert.equal(first.invalidReferences[0].product_id, 3);
    assert.deepEqual(rows, [{ product_id: 1, category_id: 183, is_primary: 1 }]);
    assert.deepEqual(products, [
      { id: 1, category_id: 183 },
      { id: 2, category_id: null },
      { id: 3, category_id: 999999 },
    ]);

    await connection.query(
      "INSERT INTO b8_product_categories (product_id, category_id, is_primary, sort_order) VALUES (1, 440, 0, 1)"
    );
    const [inBallpoint] = await connection.query(
      `SELECT DISTINCT p.id
         FROM b8_products p
        WHERE p.category_id IN (183)
           OR EXISTS (
             SELECT 1 FROM b8_product_categories pc
              WHERE pc.product_id = p.id AND pc.category_id IN (183)
           )`
    );
    const [inBranded] = await connection.query(
      `SELECT DISTINCT p.id
         FROM b8_products p
        WHERE p.category_id IN (440)
           OR EXISTS (
             SELECT 1 FROM b8_product_categories pc
              WHERE pc.product_id = p.id AND pc.category_id IN (440)
           )`
    );
    const [unscoped] = await connection.query("SELECT COUNT(DISTINCT id) AS total FROM b8_products");
    assert.deepEqual(inBallpoint.map((row) => row.id), [1]);
    assert.deepEqual(inBranded.map((row) => row.id), [1]);
    assert.equal(unscoped[0].total, 3);

    await connection.query("START TRANSACTION");
    await connection.query(
      "INSERT INTO b8_product_categories (product_id, category_id, is_primary, sort_order) VALUES (1, 7712, 0, 2)"
    );
    await connection.query("ROLLBACK");
    const [afterRollback] = await connection.query(
      "SELECT category_id FROM b8_product_categories WHERE product_id = 1 ORDER BY category_id"
    );
    assert.deepEqual(afterRollback.map((row) => row.category_id), [183, 440]);
  } finally {
    await connection.query("DROP TEMPORARY TABLE IF EXISTS b8_product_categories");
    await connection.query("DROP TEMPORARY TABLE IF EXISTS b8_products");
    await connection.query("DROP TEMPORARY TABLE IF EXISTS b8_categories");
    await connection.end();
  }
});
