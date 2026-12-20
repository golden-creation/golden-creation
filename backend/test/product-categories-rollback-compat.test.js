import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import mysql from "mysql2/promise";

import { Product } from "../models/product.model.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const FIXTURE_PREFIX = "STEP41-D5A-RB-";

function isolatedDatabase(database) {
  const name = String(database || "").trim();
  if (!name || name === "goldencreation_db" || name === "goldencreation_local") {
    throw new Error("Refusing production or catalog database");
  }
  if (name === "gc_ci" || name.endsWith("_itest")) return name;
  throw new Error(`Refusing rollback compatibility database ${name}`);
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

const hasDb = ["gc_ci"].includes(String(process.env.DB_NAME || "").trim())
  || String(process.env.DB_NAME || "").trim().endsWith("_itest");

test("STEP 41-D5A rollback Product.delete removes leftover memberships", { skip: !hasDb, timeout: 180000 }, async () => {
  const connection = await localConnection();
  try {
    await connection.query(`
      CREATE TABLE IF NOT EXISTS categories (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(180) NOT NULL,
        status VARCHAR(40) NOT NULL DEFAULT 'Active'
      )
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS products (
        id INT AUTO_INCREMENT PRIMARY KEY,
        name VARCHAR(255) NOT NULL,
        price DECIMAL(10,2) NOT NULL DEFAULT 0,
        category_id INT NULL,
        sku VARCHAR(120) NULL,
        status VARCHAR(40) NOT NULL DEFAULT 'Active'
      )
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS order_items (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL
      )
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS product_categories (
        product_id INT NOT NULL,
        category_id INT NOT NULL,
        is_primary TINYINT(1) NOT NULL DEFAULT 0,
        sort_order INT NOT NULL DEFAULT 0,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (product_id, category_id)
      )
    `);
    const [existingCategories] = await connection.query(
      "SELECT id FROM categories ORDER BY id LIMIT 1"
    );
    let categoryId = Number(existingCategories[0]?.id || 0);
    if (!categoryId) {
      const [created] = await connection.query(
        "INSERT INTO categories (name, status) VALUES ('D5A rollback category', 'Active')"
      );
      categoryId = Number(created.insertId);
    }
    const sku = `${FIXTURE_PREFIX}OK`;
    await connection.query("DELETE FROM products WHERE sku = ?", [sku]);
    const [inserted] = await connection.query(
      "INSERT INTO products (name, price, category_id, sku, status) VALUES (?, 10, ?, ?, 'Active')",
      [`Rollback fixture ${sku}`, categoryId, sku]
    );
    const productId = inserted.insertId;
    await connection.query(
      "INSERT INTO product_categories (product_id, category_id, is_primary, sort_order) VALUES (?, ?, 1, 0)",
      [productId, categoryId]
    );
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
    await connection.query("DELETE FROM products WHERE sku LIKE ?", [`${FIXTURE_PREFIX}%`]).catch(() => {});
    await connection.end();
  }
});
