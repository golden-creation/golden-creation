import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import mysql from "mysql2/promise";

import { Product } from "../models/product.model.js";
import { applyProductCategoriesMigration } from "../scripts/product-categories-b8-schema.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const FIXTURE_PREFIX = "STEP41-D1-CAT-";

function isolatedDatabase(database) {
  const name = String(database || "").trim();
  if (!name || name === "goldencreation_db" || name === "goldencreation_local") {
    throw new Error("Refusing production or catalog database");
  }
  if (name === "gc_ci" || name.endsWith("_itest")) return name;
  throw new Error(`Refusing inactive category test database ${name}`);
}

function listByCategory(categoryId, adminRequest = false) {
  return new Promise((resolve, reject) => {
    Product.getAllByCategory(categoryId, (error, rows) => {
      if (error) reject(error);
      else resolve(rows || []);
    }, { adminRequest });
  });
}

async function localConnection() {
  const database = isolatedDatabase(process.env.DB_NAME);
  return mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
  });
}

test("STEP 41-D1 public category listing hides inactive category scopes", { timeout: 30000 }, async () => {
  isolatedDatabase(process.env.DB_NAME);
  const connection = await localConnection();
  try {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS categories (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(160) NOT NULL UNIQUE,
        parent_id INT NULL,
        slug VARCHAR(180) NULL,
        status VARCHAR(40) NOT NULL DEFAULT 'Active'
      ) ENGINE=InnoDB
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS products (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        price DECIMAL(10, 2) NOT NULL DEFAULT 0,
        category_id INT NULL,
        sku VARCHAR(80) NULL,
        status VARCHAR(40) NOT NULL DEFAULT 'Active',
        deleted_at DATETIME NULL
      ) ENGINE=InnoDB
    `);
    await applyProductCategoriesMigration(connection);
    const [existing] = await connection.query("SELECT id FROM products WHERE sku LIKE ?", [`${FIXTURE_PREFIX}%`]);
    const existingIds = existing.map((row) => Number(row.id)).filter(Boolean);
    if (existingIds.length) {
      await connection.query(
        `DELETE FROM product_categories WHERE product_id IN (${existingIds.map(() => "?").join(",")})`,
        existingIds
      );
      await connection.query(`DELETE FROM products WHERE id IN (${existingIds.map(() => "?").join(",")})`, existingIds);
    }
    await connection.query(
      `INSERT INTO categories (name, slug, status)
       VALUES ('STEP41-D1 Active Cat', 'step41-d1-active-cat', 'Active'),
              ('STEP41-D1 Inactive Cat', 'step41-d1-inactive-cat', 'Inactive')
       ON DUPLICATE KEY UPDATE status = VALUES(status)`
    );
    const [[active]] = await connection.query(
      "SELECT id FROM categories WHERE slug = 'step41-d1-active-cat' LIMIT 1"
    );
    const [[inactive]] = await connection.query(
      "SELECT id FROM categories WHERE slug = 'step41-d1-inactive-cat' LIMIT 1"
    );
    await connection.query(
      "INSERT INTO products (name, price, category_id, sku, status) VALUES ('Active scoped', 10, ?, ?, 'Active'), ('Inactive scoped', 10, ?, ?, 'Active')",
      [active.id, `${FIXTURE_PREFIX}A`, inactive.id, `${FIXTURE_PREFIX}I`]
    );
    const publicActive = await listByCategory(active.id, false);
    const publicInactive = await listByCategory(inactive.id, false);
    const adminInactive = await listByCategory(inactive.id, true);
    assert.equal(publicActive.some((row) => row.sku === `${FIXTURE_PREFIX}A`), true);
    assert.equal(publicInactive.length, 0);
    assert.equal(adminInactive.some((row) => row.sku === `${FIXTURE_PREFIX}I`), true);
  } finally {
    const [leftover] = await connection.query("SELECT id FROM products WHERE sku LIKE ?", [`${FIXTURE_PREFIX}%`]);
    const leftoverIds = leftover.map((row) => Number(row.id)).filter(Boolean);
    if (leftoverIds.length) {
      await connection.query(
        `DELETE FROM product_categories WHERE product_id IN (${leftoverIds.map(() => "?").join(",")})`,
        leftoverIds
      );
      await connection.query(`DELETE FROM products WHERE id IN (${leftoverIds.map(() => "?").join(",")})`, leftoverIds);
    }
    await connection.end();
  }
});
