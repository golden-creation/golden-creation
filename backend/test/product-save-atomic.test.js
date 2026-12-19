import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import mysql from "mysql2/promise";

import {
  createProductAtomically,
  setProductSaveFailurePoint,
  updateProductAtomically,
} from "../services/product-save.service.js";
import { setProductCategoryMembershipReady } from "../services/category-membership.service.js";
import { applyProductCategoriesMigration } from "../scripts/product-categories-b8-schema.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const FIXTURE_PREFIX = "STEP41-B8E-";

function isolatedDatabase(database) {
  const name = String(database || "").trim();
  if (!name || name === "goldencreation_db" || name === "goldencreation_local") {
    throw new Error("Refusing production or catalog database");
  }
  if (name === "gc_ci" || name.endsWith("_itest")) return name;
  throw new Error(`Refusing atomic save test database ${name}`);
}

async function localConnection() {
  const database = isolatedDatabase(process.env.DB_NAME);
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
  });
  await applyProductCategoriesMigration(connection);
  setProductCategoryMembershipReady(true);
  return connection;
}

async function cleanupFixtures(connection) {
  const [rows] = await connection.query("SELECT id FROM products WHERE sku LIKE ?", [`${FIXTURE_PREFIX}%`]);
  const ids = rows.map((row) => Number(row.id)).filter(Boolean);
  if (!ids.length) return;
  await connection.query(`DELETE FROM product_categories WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids);
  const [variantRows] = await connection.query(
    `SELECT id FROM product_variants WHERE product_id IN (${ids.map(() => "?").join(",")})`,
    ids
  );
  const variantIds = variantRows.map((row) => Number(row.id)).filter(Boolean);
  if (variantIds.length) {
    await connection.query(
      `DELETE FROM variant_attribute_map WHERE variant_id IN (${variantIds.map(() => "?").join(",")})`,
      variantIds
    );
  }
  await connection.query(`DELETE FROM product_variants WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids);
  await connection.query(`DELETE FROM product_images WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids);
  await connection.query(`DELETE FROM product_tags WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids);
  await connection.query(`DELETE FROM products WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
}

async function categoryPair(connection) {
  const [rows] = await connection.query(
    "SELECT id FROM categories WHERE COALESCE(status, 'Active') = 'Active' ORDER BY id LIMIT 2"
  );
  assert.equal(rows.length, 2);
  return rows.map((row) => Number(row.id));
}

test("STEP 41-B8E forced failure after insert rolls back the product", async () => {
  const connection = await localConnection();
  try {
    await cleanupFixtures(connection);
    const [primary] = await categoryPair(connection);
    const sku = `${FIXTURE_PREFIX}ROLLBACK-INSERT`;
    setProductSaveFailurePoint("after_insert");
    await assert.rejects(
      () =>
        createProductAtomically({
          name: "B8E rollback insert",
          price: 120,
          category_id: primary,
          sku,
          stock_quantity: 3,
        }),
      /Forced product save failure at after_insert/
    );
    const [leftover] = await connection.query("SELECT id FROM products WHERE sku = ?", [sku]);
    assert.equal(leftover.length, 0);
  } finally {
    setProductSaveFailurePoint(null);
    await cleanupFixtures(connection);
    await connection.end();
  }
});

test("STEP 41-B8E forced membership failure rolls back create and update", async () => {
  const connection = await localConnection();
  try {
    await cleanupFixtures(connection);
    const [primary, additional] = await categoryPair(connection);
    const sku = `${FIXTURE_PREFIX}ROLLBACK-MEMBERSHIP`;
    setProductSaveFailurePoint("membership");
    await assert.rejects(
      () =>
        createProductAtomically({
          name: "B8E rollback membership",
          price: 90,
          category_id: primary,
          additional_category_ids: [additional],
          sku,
        }),
      /Forced product save failure at membership/
    );
    const [created] = await connection.query("SELECT id FROM products WHERE sku = ?", [sku]);
    assert.equal(created.length, 0);

    setProductSaveFailurePoint(null);
    const saved = await createProductAtomically({
      name: "B8E membership keep",
      price: 90,
      category_id: primary,
      additional_category_ids: [additional],
      sku,
      costPrice: 0,
    });
    setProductSaveFailurePoint("membership");
    await assert.rejects(
      () =>
        updateProductAtomically(saved.productId, {
          name: "B8E membership keep changed",
          price: 95,
          category_id: additional,
          additional_category_ids: [primary],
          costPrice: 15,
        }),
      /Forced product save failure at membership/
    );
    const [[product]] = await connection.query("SELECT name, price, category_id FROM products WHERE id = ?", [
      saved.productId,
    ]);
    assert.equal(product.name, "B8E membership keep");
    assert.equal(Number(product.price), 90);
    assert.equal(Number(product.category_id), primary);
    const [memberships] = await connection.query(
      "SELECT category_id, is_primary FROM product_categories WHERE product_id = ? ORDER BY is_primary DESC, category_id",
      [saved.productId]
    );
    assert.deepEqual(
      memberships.map((row) => [Number(row.category_id), Number(row.is_primary)]),
      [
        [primary, 1],
        [additional, 0],
      ]
    );
  } finally {
    setProductSaveFailurePoint(null);
    await cleanupFixtures(connection);
    await connection.end();
  }
});

test("STEP 41-B8E invalid additional category does not leave a partial product", async () => {
  const connection = await localConnection();
  try {
    await cleanupFixtures(connection);
    const [primary] = await categoryPair(connection);
    const sku = `${FIXTURE_PREFIX}BAD-CATEGORY`;
    await assert.rejects(
      () =>
        createProductAtomically({
          name: "B8E bad category",
          price: 50,
          category_id: primary,
          additional_category_ids: [99999991],
          sku,
        }),
      /Additional category/
    );
    const [leftover] = await connection.query("SELECT id FROM products WHERE sku = ?", [sku]);
    assert.equal(leftover.length, 0);
  } finally {
    await cleanupFixtures(connection);
    await connection.end();
  }
});

test("STEP 41-B8E purchase cost zero persists and omitted cost is preserved", async () => {
  const connection = await localConnection();
  try {
    await cleanupFixtures(connection);
    const [primary, additional] = await categoryPair(connection);
    const sku = `${FIXTURE_PREFIX}COST`;
    const saved = await createProductAtomically({
      name: "B8E cost fixture",
      price: 80,
      category_id: primary,
      additional_category_ids: [additional],
      sku,
      costPrice: 0,
    });
    const [afterCreate] = await connection.query(
      "SELECT cost_price FROM product_variants WHERE product_id = ?",
      [saved.productId]
    );
    assert.equal(afterCreate.length, 1);
    assert.equal(Number(afterCreate[0].cost_price), 0);

    await updateProductAtomically(saved.productId, {
      name: "B8E cost fixture",
      price: 80,
      category_id: primary,
      additional_category_ids: [additional],
      sku,
      hasVariants: false,
      variants: [],
    });
    const [afterPreserve] = await connection.query(
      "SELECT cost_price FROM product_variants WHERE product_id = ?",
      [saved.productId]
    );
    assert.equal(Number(afterPreserve[0].cost_price), 0);

    await updateProductAtomically(saved.productId, {
      name: "B8E cost fixture",
      price: 80,
      category_id: primary,
      additional_category_ids: [additional],
      sku,
      costPrice: 12.5,
      hasVariants: false,
      variants: [],
    });
    const [afterUpdate] = await connection.query(
      "SELECT cost_price FROM product_variants WHERE product_id = ?",
      [saved.productId]
    );
    assert.equal(Number(afterUpdate[0].cost_price), 12.5);

    await assert.rejects(
      () =>
        updateProductAtomically(saved.productId, {
          name: "B8E cost fixture",
          price: 80,
          category_id: primary,
          sku,
          costPrice: -4,
        }),
      /non-negative/
    );
  } finally {
    setProductCategoryMembershipReady(true);
    await cleanupFixtures(connection);
    await connection.end();
  }
});
