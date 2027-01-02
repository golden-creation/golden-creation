import assert from "node:assert/strict";
import crypto from "node:crypto";
import test from "node:test";
import mysql from "mysql2/promise";
import { connectionQuery } from "../services/commerce.service.js";
import { expectedPreviewRow, importConflict, readImportPreview, signImportPreview, writeGuardedImportRow, lockProductImportState } from "../services/import-preview-guard.js";
import { assertDestructiveTarget } from "./destructive-target.js";

const price = { row: 2, sku: "PEN-1", productId: 11, create: false, price: 10, stock: 5, shopStock: null };

test("a concurrent price change is rejected with the row and SKU", () => {
  assert.match(importConflict(price, { productId: 11, price: 20, stock: 5, shopStock: null }), /Row 2 SKU PEN-1: price changed from 10 to 20/);
});

test("a concurrent stock change is rejected", () => {
  assert.match(importConflict(price, { productId: 11, price: 10, stock: 9, shopStock: null }), /stock changed from 5 to 9/);
});

test("a concurrent shop stock change is rejected", () => {
  assert.match(importConflict({ ...price, stock: null, shopStock: 5 }, { productId: 11, price: 10, stock: 9, shopStock: 9 }), /shop stock changed from 5 to 9/);
});

test("an unrelated field does not create a stock or price conflict", () => {
  assert.equal(importConflict({ ...price, price: null, stock: null }, { productId: 11, price: 20, stock: 9, shopStock: 1 }), "");
});

test("a SKU created after preview is rejected and a changed SKU is rejected", () => {
  assert.match(importConflict({ ...price, create: true, productId: null, price: null, stock: null }, { productId: 12, price: 10, stock: 5 }), /was created after the preview/);
  assert.match(importConflict(price, { productId: null, price: null, stock: null }), /product changed after the preview/);
});

test("a repeated save is rejected when the product revision changes", () => {
  assert.match(importConflict({ ...price, revision: "2026-12-02 10:00:00" }, { productId: 11, price: 10, stock: 5, shopStock: null, revision: "2026-12-02 10:05:00" }), /saved again after the preview/);
});

test("a preview is bound to the administrator and import type", () => {
  const token = signImportPreview([price], { adminId: 7, importType: "shop" });
  const payload = readImportPreview(token);
  assert.equal(payload.adminId, 7);
  assert.equal(payload.importType, "shop");
  assert.equal(payload.rows.length, 1);
});
test("an expired preview token is rejected", () => {
  const payload = { v: 1, exp: Date.now() - 1000, adminId: 7, importType: "catalog", rows: [price] };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", process.env.IMPORT_PREVIEW_SECRET || process.env.JWT_SECRET || "local_dev_secret_change_before_deploy").update(body).digest("base64url");
  assert.throws(() => readImportPreview(`${body}.${signature}`), /fresh preview/);
});

test("a catalog confirmation rejects a shop preview", () => {
  const token = signImportPreview([price], { adminId: 7, importType: "shop" });
  const decision = expectedPreviewRow(token, { row: 2, productId: 11, sku: "PEN-1", adminId: 7, importType: "catalog", nextPrice: null, nextStock: null, nextShopStock: null });
  assert.match(decision.error, /different import/);
});

test("a tampered preview token is rejected", () => {
  const token = signImportPreview([price], { adminId: 7, importType: "catalog" });
  assert.equal(readImportPreview(token).rows[0].sku, "PEN-1");
  assert.throws(() => readImportPreview(`${token}x`), /fresh preview/);
});

test("locked confirmation does not overwrite newer stock or price", { skip: process.env.GC_IMPORT_DB_TEST === "1" ? false : "isolated import database is required" }, async () => {
  const connection = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  });
  const [identity] = await connection.query("SELECT VERSION() AS version, DATABASE() AS databaseName, @@port AS port, @@datadir AS datadir, CURRENT_USER() AS user");
  assertDestructiveTarget({
    purpose: "import",
    identity: { version: identity[0].version, database: identity[0].databaseName, port: identity[0].port, datadir: identity[0].datadir, host: process.env.DB_HOST, user: identity[0].user },
  });
  await connection.query("DROP TABLE IF EXISTS product_stock_counts, products");
  await connection.query("CREATE TABLE products (id INT PRIMARY KEY AUTO_INCREMENT, sku VARCHAR(80), name VARCHAR(120), price DECIMAL(12,2), stock_quantity DECIMAL(12,3), description VARCHAR(255), brand_id INT NULL, deleted_at DATETIME NULL, updated_at TIMESTAMP NULL DEFAULT CURRENT_TIMESTAMP)");
  await connection.query("CREATE TABLE product_stock_counts (product_id INT, bucket VARCHAR(20), stock_on_hand DECIMAL(12,3), reserved_stock DECIMAL(12,3), reorder_level DECIMAL(12,3), PRIMARY KEY (product_id, bucket))");
  const [created] = await connection.query("INSERT INTO products (sku, name, price, stock_quantity, description, brand_id) VALUES ('PEN-1', 'Pen', 10, 5, 'old', 212)");
  const productId = created.insertId;
  await connection.query("INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level) VALUES (?, 'shop', 5, 0, 0)", [productId]);
  const expected = { row: 2, sku: "PEN-1", productId, create: false, price: 10, stock: 5, shopStock: 5, nextPrice: 10, nextStock: 5, nextShopStock: 5 };
  await connection.query("UPDATE products SET price = 20, stock_quantity = 9, description = 'newer description' WHERE id = ?", [productId]);
  await connection.query("UPDATE product_stock_counts SET stock_on_hand = 9 WHERE product_id = ?", [productId]);
  const guarded = await writeGuardedImportRow({
    expected,
    actualQuery: (locked) => lockProductImportState(locked, { productId, sku: "PEN-1" }),
    write: async () => {
      throw new Error("stale preview wrote");
    },
  });
  assert.match(guarded.message, /price changed from 10 to 20/);
  const [rows] = await connection.query("SELECT price, stock_quantity, description, brand_id FROM products WHERE id = ?", [productId]);
  assert.equal(Number(rows[0].price), 20);
  assert.equal(Number(rows[0].stock_quantity), 9);
  assert.equal(rows[0].description, "newer description");
  assert.equal(Number(rows[0].brand_id), 212);
  const fresh = { ...expected, price: 20, stock: 9, shopStock: 9, nextPrice: 12, nextStock: 0, nextShopStock: 0 };
  const applied = await writeGuardedImportRow({
    expected: fresh,
    actualQuery: (locked) => lockProductImportState(locked, { productId, sku: "PEN-1" }),
    write: async (locked) => {
      await connectionQuery(locked, "UPDATE products SET price = ?, stock_quantity = ? WHERE id = ?", [12, 0, productId]);
      return {};
    },
  });
  assert.equal(applied.ok, true);
  const repeat = await writeGuardedImportRow({
    expected: fresh,
    actualQuery: (locked) => lockProductImportState(locked, { productId, sku: "PEN-1" }),
    write: async () => {
      throw new Error("repeated confirmation wrote");
    },
  });
  assert.match(repeat.message, /fresh preview/);
  const [finalRows] = await connection.query("SELECT price, stock_quantity, description, brand_id FROM products WHERE id = ?", [productId]);
  assert.equal(Number(finalRows[0].price), 12);
  assert.equal(Number(finalRows[0].stock_quantity), 0);
  assert.equal(finalRows[0].description, "newer description");
  assert.equal(Number(finalRows[0].brand_id), 212);
  await connection.end();
});
