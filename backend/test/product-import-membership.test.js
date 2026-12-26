import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import mysql from "mysql2/promise";

import { connectionQuery } from "../services/commerce.service.js";
import { writeGuardedImportRow } from "../services/import-preview-guard.js";
import {
  setImportCatalogFailurePoint,
  syncImportedProductMembership,
} from "../services/product-import-catalog.service.js";
import {
  acquireD1CatalogFixtureLock,
  closeD1CatalogFixtureConnection,
  deleteD1FixtureProducts,
  ensureD1CatalogSchema,
} from "./d1-catalog-fixture.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const FIXTURE_PREFIX = "STEP41-D1-IMP-";

function isolatedDatabase(database) {
  const name = String(database || "").trim();
  if (!name || name === "goldencreation_db" || name === "goldencreation_local") {
    throw new Error("Refusing production or catalog database");
  }
  if (name === "gc_ci" || name.endsWith("_itest")) return name;
  throw new Error(`Refusing import membership test database ${name}`);
}

async function localConnection() {
  const database = isolatedDatabase(process.env.DB_NAME);
  return mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
  });
}

async function ensureFixtureSchema(connection) {
  await ensureD1CatalogSchema(connection, [
    "STEP41-D1 Import A",
    "step41-d1-import-a",
    "STEP41-D1 Import B",
    "step41-d1-import-b",
  ]);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS product_stock_counts (
      product_id INT NOT NULL,
      bucket VARCHAR(40) NOT NULL,
      stock_on_hand DECIMAL(20,6) NOT NULL DEFAULT 0,
      reserved_stock DECIMAL(20,6) NOT NULL DEFAULT 0,
      reorder_level INT NOT NULL DEFAULT 0,
      PRIMARY KEY (product_id, bucket)
    ) ENGINE=InnoDB
  `);
}

async function categoryPair(connection) {
  const [rows] = await connection.query(
    "SELECT id FROM categories WHERE COALESCE(status, 'Active') = 'Active' ORDER BY id LIMIT 2"
  );
  return rows.map((row) => Number(row.id));
}

async function cleanup(connection) {
  const [products] = await connection.query("SELECT id FROM products WHERE sku LIKE ?", [`${FIXTURE_PREFIX}%`]);
  const ids = products.map((row) => Number(row.id)).filter(Boolean);
  if (!ids.length) return;
  await deleteD1FixtureProducts(connection, ids);
}

test("STEP 41-D1 import create rolls back when membership synchronization fails", { timeout: 180000 }, async () => {
  const connection = await localConnection();
  try {
    await acquireD1CatalogFixtureLock(connection);
    await ensureFixtureSchema(connection);
    await cleanup(connection);
    const [primary, additional] = await categoryPair(connection);
    const sku = `${FIXTURE_PREFIX}CREATE`;
    setImportCatalogFailurePoint("membership");
    await assert.rejects(
      () =>
        writeGuardedImportRow({
          expected: { create: true, sku, productId: null, price: null, stock: null, shopStock: null, revision: null },
          actualQuery: async () => ({ productId: null, price: null, stock: null, shopStock: null, revision: null }),
          write: async (tx) => {
            const inserted = await connectionQuery(
              tx,
              "INSERT INTO products (sku, name, price, category_id, stock_quantity, status) VALUES (?, ?, 20, ?, 1, 'Active')",
              [sku, "Import create rollback", primary]
            );
            await syncImportedProductMembership(tx, inserted.insertId, {
              primaryCategoryId: primary,
              additionalCategoryIds: [additional],
            });
            return { productId: inserted.insertId };
          },
        }),
      /Forced import catalog failure at membership/
    );
    const [leftover] = await connection.query("SELECT id FROM products WHERE sku = ?", [sku]);
    assert.equal(leftover.length, 0);
  } finally {
    setImportCatalogFailurePoint(null);
    try {
      await cleanup(connection);
    } finally {
      await closeD1CatalogFixtureConnection(connection);
    }
  }
});

test("STEP 41-D1 import update rolls back when membership synchronization fails", { timeout: 180000 }, async () => {
  const connection = await localConnection();
  try {
    await acquireD1CatalogFixtureLock(connection);
    await ensureFixtureSchema(connection);
    await cleanup(connection);
    const [primary, additional] = await categoryPair(connection);
    const sku = `${FIXTURE_PREFIX}UPDATE`;
    const [inserted] = await connection.query(
      "INSERT INTO products (sku, name, price, category_id, stock_quantity, status) VALUES (?, ?, 30, ?, 2, 'Active')",
      [sku, "Import update keep", primary]
    );
    const productId = inserted.insertId;
    await connection.query(
      "INSERT INTO product_categories (product_id, category_id, is_primary, sort_order) VALUES (?, ?, 1, 0), (?, ?, 0, 1)",
      [productId, primary, productId, additional]
    );
    setImportCatalogFailurePoint("membership");
    await assert.rejects(
      () =>
        writeGuardedImportRow({
          expected: {
            create: false,
            sku,
            productId,
            price: 30,
            stock: 2,
            shopStock: 0,
            revision: null,
          },
          actualQuery: async () => ({
            productId,
            price: 30,
            stock: 2,
            shopStock: 0,
            revision: null,
          }),
          write: async (tx) => {
            await connectionQuery(tx, "UPDATE products SET price = 45, category_id = ? WHERE id = ?", [additional, productId]);
            await syncImportedProductMembership(tx, productId, {
              primaryCategoryId: additional,
              additionalCategoryIds: [primary],
            });
            return { productId };
          },
        }),
      /Forced import catalog failure at membership/
    );
    const [[product]] = await connection.query("SELECT price, category_id FROM products WHERE id = ?", [productId]);
    const [memberships] = await connection.query(
      "SELECT category_id, is_primary FROM product_categories WHERE product_id = ? ORDER BY is_primary DESC, category_id",
      [productId]
    );
    assert.equal(Number(product.price), 30);
    assert.equal(Number(product.category_id), primary);
    assert.deepEqual(
      memberships.map((row) => [Number(row.category_id), Number(row.is_primary)]),
      [
        [primary, 1],
        [additional, 0],
      ]
    );
  } finally {
    setImportCatalogFailurePoint(null);
    try {
      await cleanup(connection);
    } finally {
      await closeD1CatalogFixtureConnection(connection);
    }
  }
});
