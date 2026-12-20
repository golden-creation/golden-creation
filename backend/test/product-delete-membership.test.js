import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import mysql from "mysql2/promise";

import { Product } from "../models/product.model.js";
import { applyProductCategoriesMigration } from "../scripts/product-categories-b8-schema.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const FIXTURE_PREFIX = "STEP41-D1-DEL-";

function isolatedDatabase(database) {
  const name = String(database || "").trim();
  if (!name || name === "goldencreation_db" || name === "goldencreation_local") {
    throw new Error("Refusing production or catalog database");
  }
  if (name === "gc_ci" || name.endsWith("_itest")) return name;
  throw new Error(`Refusing product delete test database ${name}`);
}

function deleteProduct(id) {
  return new Promise((resolve, reject) => {
    Product.delete(id, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    });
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

async function ensureFixtureSchema(connection) {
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
      status VARCHAR(40) NOT NULL DEFAULT 'Active'
    ) ENGINE=InnoDB
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS orders (
      id INT AUTO_INCREMENT PRIMARY KEY,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    ) ENGINE=InnoDB
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS order_items (
      id INT AUTO_INCREMENT PRIMARY KEY,
      order_id INT NOT NULL,
      product_id INT NULL,
      product_name VARCHAR(255) NOT NULL,
      quantity INT NOT NULL DEFAULT 1,
      price DECIMAL(10, 2) NOT NULL DEFAULT 0,
      line_total DECIMAL(10, 2) NOT NULL DEFAULT 0
    ) ENGINE=InnoDB
  `);
  await applyProductCategoriesMigration(connection);
  const [categories] = await connection.query(
    "SELECT id FROM categories WHERE COALESCE(status, 'Active') = 'Active' ORDER BY id LIMIT 2"
  );
  if (categories.length < 2) {
    await connection.query(
      `INSERT INTO categories (name, slug, status)
       VALUES ('STEP41-D1 Delete A', 'step41-d1-delete-a', 'Active'),
              ('STEP41-D1 Delete B', 'step41-d1-delete-b', 'Active')
       ON DUPLICATE KEY UPDATE status = 'Active'`
    );
  }
}

async function categoryPair(connection) {
  const [rows] = await connection.query(
    "SELECT id FROM categories WHERE COALESCE(status, 'Active') = 'Active' ORDER BY id LIMIT 2"
  );
  assert.equal(rows.length, 2);
  return rows.map((row) => Number(row.id));
}

async function insertProduct(connection, { sku, primary, additional }) {
  const [result] = await connection.query(
    "INSERT INTO products (name, price, category_id, sku, status) VALUES (?, 10, ?, ?, 'Active')",
    [`Delete fixture ${sku}`, primary, sku]
  );
  const productId = result.insertId;
  await connection.query(
    "INSERT INTO product_categories (product_id, category_id, is_primary, sort_order) VALUES (?, ?, 1, 0), (?, ?, 0, 1)",
    [productId, primary, productId, additional]
  );
  return productId;
}

async function cleanup(connection) {
  const [products] = await connection.query("SELECT id FROM products WHERE sku LIKE ?", [`${FIXTURE_PREFIX}%`]);
  const ids = products.map((row) => Number(row.id)).filter(Boolean);
  if (!ids.length) return;
  await connection.query(`DELETE FROM order_items WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids);
  await connection.query(`DELETE FROM product_categories WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids);
  await connection.query("DROP TABLE IF EXISTS d1_product_delete_guard");
  await connection.query(`DELETE FROM products WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
}

test("STEP 41-D1 Product.delete removes memberships with the product", async () => {
  const connection = await localConnection();
  try {
    await ensureFixtureSchema(connection);
    await cleanup(connection);
    const [primary, additional] = await categoryPair(connection);
    const productId = await insertProduct(connection, {
      sku: `${FIXTURE_PREFIX}OK`,
      primary,
      additional,
    });
    const result = await deleteProduct(productId);
    assert.equal(Number(result.affectedRows), 1);
    const [products] = await connection.query("SELECT id FROM products WHERE id = ?", [productId]);
    const [memberships] = await connection.query(
      "SELECT category_id FROM product_categories WHERE product_id = ?",
      [productId]
    );
    assert.equal(products.length, 0);
    assert.equal(memberships.length, 0);
  } finally {
    await cleanup(connection);
    await connection.end();
  }
});

test("STEP 41-D1 Product.delete rolls back memberships when orders protect the product", async () => {
  const connection = await localConnection();
  try {
    await ensureFixtureSchema(connection);
    await cleanup(connection);
    const [primary, additional] = await categoryPair(connection);
    const productId = await insertProduct(connection, {
      sku: `${FIXTURE_PREFIX}ORDER`,
      primary,
      additional,
    });
    const [orderColumns] = await connection.query(
      `SELECT COLUMN_NAME, IS_NULLABLE, COLUMN_DEFAULT, EXTRA
         FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'orders'`
    );
    const required = orderColumns.filter(
      (column) =>
        column.IS_NULLABLE === "NO" &&
        column.COLUMN_DEFAULT == null &&
        !String(column.EXTRA || "").includes("auto_increment")
    );
    const orderFields = [];
    const orderValues = [];
    for (const column of required) {
      orderFields.push(`\`${column.COLUMN_NAME}\``);
      if (/number|code|ref/i.test(column.COLUMN_NAME)) orderValues.push(`D1-${Date.now()}`);
      else if (/status/i.test(column.COLUMN_NAME)) orderValues.push("Pending");
      else orderValues.push(0);
    }
    const [order] = orderFields.length
      ? await connection.query(
          `INSERT INTO orders (${orderFields.join(",")}) VALUES (${orderFields.map(() => "?").join(",")})`,
          orderValues
        )
      : await connection.query("INSERT INTO orders () VALUES ()");
    await connection.query(
      "INSERT INTO order_items (order_id, product_id, product_name, quantity, price, line_total) VALUES (?, ?, 'protected', 1, 10, 10)",
      [order.insertId, productId]
    );
    await assert.rejects(() => deleteProduct(productId), /existing orders/);
    const [products] = await connection.query("SELECT id FROM products WHERE id = ?", [productId]);
    const [memberships] = await connection.query(
      "SELECT category_id FROM product_categories WHERE product_id = ? ORDER BY category_id",
      [productId]
    );
    assert.equal(products.length, 1);
    assert.deepEqual(
      memberships.map((row) => Number(row.category_id)).sort((left, right) => left - right),
      [primary, additional].sort((left, right) => left - right)
    );
    await connection.query("DELETE FROM order_items WHERE product_id = ?", [productId]);
    await connection.query("DELETE FROM orders WHERE id = ?", [order.insertId]);
  } finally {
    await cleanup(connection);
    await connection.end();
  }
});

test("STEP 41-D1 Product.delete rolls back memberships when another dependency blocks deletion", async () => {
  const connection = await localConnection();
  try {
    await ensureFixtureSchema(connection);
    await cleanup(connection);
    const [primary, additional] = await categoryPair(connection);
    const productId = await insertProduct(connection, {
      sku: `${FIXTURE_PREFIX}FK`,
      primary,
      additional,
    });
    await connection.query(`
      CREATE TABLE IF NOT EXISTS d1_product_delete_guard (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        CONSTRAINT fk_d1_product_delete_guard
          FOREIGN KEY (product_id) REFERENCES products (id)
      ) ENGINE=InnoDB
    `);
    await connection.query("INSERT INTO d1_product_delete_guard (product_id) VALUES (?)", [productId]);
    await assert.rejects(() => deleteProduct(productId), /existing records/);
    const [products] = await connection.query("SELECT id FROM products WHERE id = ?", [productId]);
    const [memberships] = await connection.query(
      "SELECT COUNT(*) AS n FROM product_categories WHERE product_id = ?",
      [productId]
    );
    assert.equal(products.length, 1);
    assert.equal(Number(memberships[0].n), 2);
    await connection.query("DELETE FROM d1_product_delete_guard WHERE product_id = ?", [productId]);
    await connection.query("DROP TABLE IF EXISTS d1_product_delete_guard");
  } finally {
    await cleanup(connection);
    await connection.end();
  }
});
