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
import {
  acquireD1CatalogFixtureLock,
  closeD1CatalogFixtureConnection,
  deleteD1FixtureProducts,
  ensureD1CatalogSchema,
} from "./d1-catalog-fixture.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const FIXTURE_PREFIX = String(process.env.STEP41_B8E_FIXTURE_PREFIX || "STEP41-B8E-");

function isolatedDatabase(database) {
  const name = String(database || "").trim();
  if (!name || name === "goldencreation_db" || name === "goldencreation_local") {
    throw new Error("Refusing production or catalog database");
  }
  if (name === "gc_ci" || name.endsWith("_itest")) return name;
  throw new Error(`Refusing atomic save test database ${name}`);
}

async function addColumnIfMissing(connection, table, column, definition) {
  const [rows] = await connection.query(
    `SELECT COLUMN_NAME
       FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
        AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (!rows.length) {
    try {
      await connection.query(`ALTER TABLE \`${table}\` ADD COLUMN ${definition}`);
    } catch (error) {
      if (error?.code !== "ER_DUP_FIELDNAME" && error?.errno !== 1060) throw error;
    }
  }
}

async function ensureAtomicSaveFixtureSchema(connection) {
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
      slug VARCHAR(180) NULL,
      meta_title VARCHAR(255) NULL,
      meta_description TEXT NULL,
      seo_description TEXT NULL,
      focus_keyword VARCHAR(255) NULL,
      search_keywords TEXT NULL,
      canonical_url VARCHAR(255) NULL,
      robots_directive VARCHAR(80) NULL,
      og_image VARCHAR(255) NULL,
      schema_override_json TEXT NULL,
      description TEXT NULL,
      price DECIMAL(10, 2) NOT NULL DEFAULT 0,
      image VARCHAR(255) NULL,
      category_id INT NULL,
      brand_id INT NULL,
      sku VARCHAR(80) NULL,
      stock_quantity DECIMAL(20,6) NOT NULL DEFAULT 0,
      reorder_level INT NOT NULL DEFAULT 0,
      status VARCHAR(40) NOT NULL DEFAULT 'Active',
      barcode VARCHAR(120) NULL,
      weight DECIMAL(10, 3) NULL,
      weight_unit VARCHAR(20) NULL,
      dimensions JSON NULL,
      specifications JSON NULL,
      gst_inclusive TINYINT(1) NOT NULL DEFAULT 1
    ) ENGINE=InnoDB
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS product_images (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      image_url VARCHAR(255) NOT NULL,
      alt_text VARCHAR(255) NULL,
      title_text VARCHAR(255) NULL,
      caption VARCHAR(255) NULL,
      description TEXT NULL,
      seo_filename VARCHAR(255) NULL,
      sort_order INT NOT NULL DEFAULT 1,
      storage_key VARCHAR(255) NULL
    ) ENGINE=InnoDB
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS product_variants (
      id INT AUTO_INCREMENT PRIMARY KEY,
      product_id INT NOT NULL,
      sku VARCHAR(120) NOT NULL UNIQUE,
      barcode VARCHAR(120) NULL,
      price DECIMAL(10, 2) NOT NULL DEFAULT 0,
      compare_price DECIMAL(10, 2) NULL,
      cost_price DECIMAL(10, 2) NULL,
      stock INT NOT NULL DEFAULT 0,
      weight DECIMAL(10, 3) NULL,
      weight_unit VARCHAR(20) NULL,
      dimensions JSON NULL,
      specifications JSON NULL,
      image LONGTEXT NULL,
      status VARCHAR(40) NOT NULL DEFAULT 'Active',
      visibility VARCHAR(40) NOT NULL DEFAULT 'Visible',
      is_default TINYINT(1) NOT NULL DEFAULT 0
    ) ENGINE=InnoDB
  `);
  await addColumnIfMissing(connection, "products", "slug", "slug VARCHAR(180) NULL");
  await addColumnIfMissing(connection, "products", "meta_title", "meta_title VARCHAR(190) NULL");
  await addColumnIfMissing(connection, "products", "meta_description", "meta_description TEXT NULL");
  await addColumnIfMissing(connection, "products", "seo_description", "seo_description TEXT NULL");
  await addColumnIfMissing(connection, "products", "focus_keyword", "focus_keyword VARCHAR(255) NULL");
  await addColumnIfMissing(connection, "products", "search_keywords", "search_keywords TEXT NULL");
  await addColumnIfMissing(connection, "products", "canonical_url", "canonical_url VARCHAR(255) NULL");
  await addColumnIfMissing(connection, "products", "robots_directive", "robots_directive VARCHAR(80) NULL");
  await addColumnIfMissing(connection, "products", "og_image", "og_image VARCHAR(255) NULL");
  await addColumnIfMissing(connection, "products", "schema_override_json", "schema_override_json TEXT NULL");
  await addColumnIfMissing(connection, "products", "sku", "sku VARCHAR(80) NULL");
  await addColumnIfMissing(connection, "products", "stock_quantity", "stock_quantity DECIMAL(20,6) NOT NULL DEFAULT 0");
  await addColumnIfMissing(connection, "products", "reorder_level", "reorder_level INT NOT NULL DEFAULT 0");
  await addColumnIfMissing(connection, "products", "status", "status VARCHAR(40) NOT NULL DEFAULT 'Active'");
  await addColumnIfMissing(connection, "products", "deleted_at", "deleted_at DATETIME NULL");
  await addColumnIfMissing(connection, "products", "category_id", "category_id INT NULL");
  await addColumnIfMissing(connection, "products", "brand_id", "brand_id INT NULL");
  await addColumnIfMissing(connection, "products", "image", "image VARCHAR(255) NULL");
  await addColumnIfMissing(connection, "products", "barcode", "barcode VARCHAR(120) NULL");
  await addColumnIfMissing(connection, "products", "weight", "weight DECIMAL(10, 3) NULL");
  await addColumnIfMissing(connection, "products", "weight_unit", "weight_unit VARCHAR(20) NULL");
  await addColumnIfMissing(connection, "products", "dimensions", "dimensions JSON NULL");
  await addColumnIfMissing(connection, "products", "specifications", "specifications JSON NULL");
  await addColumnIfMissing(connection, "products", "gst_inclusive", "gst_inclusive TINYINT(1) NOT NULL DEFAULT 1");
  await addColumnIfMissing(connection, "product_variants", "weight", "weight DECIMAL(10, 3) NULL");
  await addColumnIfMissing(connection, "product_variants", "weight_unit", "weight_unit VARCHAR(20) NULL AFTER weight");
  await addColumnIfMissing(connection, "product_variants", "dimensions", "dimensions JSON NULL");
  await addColumnIfMissing(
    connection,
    "product_variants",
    "specifications",
    "specifications JSON NULL AFTER dimensions"
  );
  await addColumnIfMissing(connection, "product_variants", "image", "image LONGTEXT NULL");
  await connection.query(`
    CREATE TABLE IF NOT EXISTS variant_options (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(120) NOT NULL
    ) ENGINE=InnoDB
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS variant_option_values (
      id INT AUTO_INCREMENT PRIMARY KEY,
      option_id INT NOT NULL,
      value VARCHAR(120) NOT NULL
    ) ENGINE=InnoDB
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS variant_attribute_map (
      variant_id INT NOT NULL,
      option_id INT NOT NULL,
      value_id INT NOT NULL,
      PRIMARY KEY (variant_id, option_id)
    ) ENGINE=InnoDB
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS tags (
      id INT AUTO_INCREMENT PRIMARY KEY,
      name VARCHAR(160) NOT NULL,
      slug VARCHAR(180) NOT NULL UNIQUE
    ) ENGINE=InnoDB
  `);
  await connection.query(`
    CREATE TABLE IF NOT EXISTS product_tags (
      product_id INT NOT NULL,
      tag_id INT NOT NULL,
      PRIMARY KEY (product_id, tag_id)
    ) ENGINE=InnoDB
  `);

  const [categoryRows] = await connection.query(
    "SELECT id FROM categories WHERE COALESCE(status, 'Active') = 'Active' ORDER BY id LIMIT 2"
  );
  if (categoryRows.length < 2) {
    await connection.query(
      `INSERT INTO categories (name, slug, status)
       VALUES ('STEP41-B8E Fixture A', 'step41-b8e-fixture-a', 'Active'),
              ('STEP41-B8E Fixture B', 'step41-b8e-fixture-b', 'Active')
       ON DUPLICATE KEY UPDATE status = 'Active'`
    );
  }
}

async function localConnection() {
  const database = isolatedDatabase(process.env.DB_NAME);
  const connection = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
  });
  try {
    await acquireD1CatalogFixtureLock(connection);
    await ensureD1CatalogSchema(connection, [
      "STEP41-B8E Fixture A",
      "step41-b8e-fixture-a",
      "STEP41-B8E Fixture B",
      "step41-b8e-fixture-b",
    ]);
    await ensureAtomicSaveFixtureSchema(connection);
    await applyProductCategoriesMigration(connection);
    const [lockRows] = await connection.query("SELECT GET_LOCK(?, 60) AS locked", [
      `step41_atomic_save_${database}`,
    ]);
    if (Number(lockRows[0]?.locked) !== 1) {
      throw new Error("Atomic save test lock was not acquired");
    }
    setProductCategoryMembershipReady(true);
    return connection;
  } catch (error) {
    await releaseAtomicSaveLock(connection, database);
    await closeD1CatalogFixtureConnection(connection);
    throw error;
  }
}

async function releaseAtomicSaveLock(connection, database) {
  try {
    await connection.query("SELECT RELEASE_LOCK(?)", [`step41_atomic_save_${database}`]);
  } catch {
    // Ending the same session also releases GET_LOCK.
  }
}

async function closeAtomicSaveConnection(connection) {
  const database = isolatedDatabase(process.env.DB_NAME);
  try {
    await releaseAtomicSaveLock(connection, database);
  } finally {
    await closeD1CatalogFixtureConnection(connection);
  }
}

async function cleanupFixtures(connection) {
  const [rows] = await connection.query("SELECT id FROM products WHERE sku LIKE ?", [`${FIXTURE_PREFIX}%`]);
  const ids = rows.map((row) => Number(row.id)).filter(Boolean);
  if (!ids.length) return;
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
  await deleteD1FixtureProducts(connection, ids);
}

async function categoryPair(connection) {
  const [rows] = await connection.query(
    "SELECT id FROM categories WHERE COALESCE(status, 'Active') = 'Active' ORDER BY id LIMIT 2"
  );
  assert.equal(rows.length, 2);
  return rows.map((row) => Number(row.id));
}

test("STEP 41-B8E forced failure after insert rolls back the product", { timeout: 180000 }, async () => {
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
    try {
      await cleanupFixtures(connection);
    } finally {
      await closeAtomicSaveConnection(connection);
    }
  }
});

test("STEP 41-B8E forced membership failure rolls back create and update", { timeout: 180000 }, async () => {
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
    try {
      await cleanupFixtures(connection);
    } finally {
      await closeAtomicSaveConnection(connection);
    }
  }
});

test("STEP 41-B8E invalid additional category does not leave a partial product", { timeout: 180000 }, async () => {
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
    try {
      await cleanupFixtures(connection);
    } finally {
      await closeAtomicSaveConnection(connection);
    }
  }
});

test("STEP 41-B8E purchase cost zero persists and omitted cost is preserved", { timeout: 180000 }, async () => {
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
    try {
      await cleanupFixtures(connection);
    } finally {
      await closeAtomicSaveConnection(connection);
    }
  }
});
