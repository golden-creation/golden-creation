import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { applyProductCategoriesMigration } from "../scripts/product-categories-b8-schema.js";

const here = path.dirname(fileURLToPath(import.meta.url));

async function tableExists(connection, table) {
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS n
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?`,
    [table]
  );
  return Number(rows[0]?.n || 0) > 0;
}

async function columnExists(connection, table, column) {
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS n
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
        AND COLUMN_NAME = ?`,
    [table, column]
  );
  return Number(rows[0]?.n || 0) > 0;
}

async function addColumnIfMissing(connection, table, column, definition) {
  if (!(await tableExists(connection, table))) return;
  if (await columnExists(connection, table, column)) return;
  try {
    await connection.query(`ALTER TABLE \`${table}\` ADD COLUMN ${definition}`);
  } catch (error) {
    if (error?.code !== "ER_DUP_FIELDNAME" && error?.errno !== 1060) throw error;
  }
}

async function catalogSchemaIncomplete(connection) {
  const requiredTables = ["products", "categories", "brands", "menus", "orders", "order_items", "admins"];
  for (const table of requiredTables) {
    if (!(await tableExists(connection, table))) return true;
  }
  const requiredProductColumns = ["slug", "meta_title", "image", "stock_quantity", "deleted_at", "brand_id"];
  for (const column of requiredProductColumns) {
    if (!(await columnExists(connection, "products", column))) return true;
  }
  return false;
}

async function spawnSchemaInit() {
  const schema = spawn(process.execPath, [path.join(here, "../scripts/ensure-admin-modules-schema.js")], {
    cwd: path.join(here, ".."),
    env: {
      ...process.env,
      NODE_ENV: "development",
      ALLOW_DATA_SEED: "no",
      SCHEMA_INIT_TIMEOUT_MS: "120000",
      GC_ISOLATED_TEST: "false",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  schema.stdout.on("data", (chunk) => {
    output += chunk;
  });
  schema.stderr.on("data", (chunk) => {
    output += chunk;
  });
  const status = await new Promise((resolve, reject) => {
    const killer = setTimeout(() => {
      schema.kill();
      reject(new Error(`schema initialization hung\n${output}`));
    }, 130000);
    schema.on("exit", (code) => {
      clearTimeout(killer);
      resolve(code);
    });
  });
  if (status !== 0) {
    throw new Error(`schema initialization failed\n${output}`);
  }
}

export const D1_CATALOG_FIXTURE_LOCK = "step41_d1_catalog_fixture";

export async function acquireD1CatalogFixtureLock(connection, timeoutSeconds = 120) {
  const [lockRows] = await connection.query("SELECT GET_LOCK(?, ?) AS locked", [
    D1_CATALOG_FIXTURE_LOCK,
    timeoutSeconds,
  ]);
  if (Number(lockRows[0]?.locked) !== 1) {
    throw new Error("catalog fixture lock was not acquired");
  }
}

export async function releaseD1CatalogFixtureLock(connection) {
  if (!connection) return;
  try {
    await connection.query("SELECT RELEASE_LOCK(?)", [D1_CATALOG_FIXTURE_LOCK]);
  } catch {
    // Ending the same session also releases GET_LOCK.
  }
}

export async function closeD1CatalogFixtureConnection(connection) {
  if (!connection) return;
  try {
    await releaseD1CatalogFixtureLock(connection);
  } finally {
    await connection.end().catch(() => {});
  }
}

export async function deleteD1FixtureProducts(connection, ids) {
  const productIds = (ids || []).map((id) => Number(id)).filter(Boolean);
  if (!productIds.length) return;
  const placeholders = productIds.map(() => "?").join(",");
  if (await tableExists(connection, "product_categories")) {
    await connection.query(
      `DELETE FROM product_categories WHERE product_id IN (${placeholders})`,
      productIds
    );
  }
  try {
    await connection.query(`DELETE FROM products WHERE id IN (${placeholders})`, productIds);
  } catch (error) {
    if (error?.code !== "ER_ROW_IS_REFERENCED_2" && error?.errno !== 1451) throw error;
    if (await tableExists(connection, "product_categories")) {
      await connection.query(
        `DELETE FROM product_categories WHERE product_id IN (${placeholders})`,
        productIds
      );
    }
    await connection.query(`DELETE FROM products WHERE id IN (${placeholders})`, productIds);
  }
}

export async function ensureD1CatalogSchema(connection, fixtureCategories = []) {
  const [lockRows] = await connection.query("SELECT GET_LOCK(?, 120) AS locked", ["step41_d1_schema"]);
  if (Number(lockRows[0]?.locked) !== 1) {
    throw new Error("catalog schema lock was not acquired");
  }
  try {
    await addColumnIfMissing(connection, "products", "slug", "slug VARCHAR(180) NULL");
    await addColumnIfMissing(connection, "products", "image", "image VARCHAR(255) NULL");
    await addColumnIfMissing(connection, "products", "stock_quantity", "stock_quantity DECIMAL(20,6) NOT NULL DEFAULT 0");
    await addColumnIfMissing(connection, "products", "deleted_at", "deleted_at DATETIME NULL");
    await addColumnIfMissing(connection, "products", "brand_id", "brand_id INT NULL");
    if (await catalogSchemaIncomplete(connection)) {
      await spawnSchemaInit();
    }
    await addColumnIfMissing(connection, "products", "slug", "slug VARCHAR(180) NULL");
    await addColumnIfMissing(connection, "products", "meta_title", "meta_title VARCHAR(190) NULL");
    await addColumnIfMissing(connection, "products", "image", "image VARCHAR(255) NULL");
    await addColumnIfMissing(connection, "products", "stock_quantity", "stock_quantity DECIMAL(20,6) NOT NULL DEFAULT 0");
    await addColumnIfMissing(connection, "products", "deleted_at", "deleted_at DATETIME NULL");
    await addColumnIfMissing(connection, "products", "brand_id", "brand_id INT NULL");
    await applyProductCategoriesMigration(connection);
    await addColumnIfMissing(connection, "orders", "sequential_order_no", "sequential_order_no INT NULL");
    await addColumnIfMissing(connection, "orders", "payment_status", "payment_status VARCHAR(40) NULL");
    await addColumnIfMissing(connection, "orders", "amount_paid", "amount_paid DECIMAL(10,2) NOT NULL DEFAULT 0");
    await addColumnIfMissing(connection, "orders", "cod_due", "cod_due DECIMAL(10,2) NOT NULL DEFAULT 0");
    await addColumnIfMissing(connection, "orders", "delivery_method", "delivery_method VARCHAR(40) NULL");
    await addColumnIfMissing(connection, "orders", "razorpay_order_id", "razorpay_order_id VARCHAR(100) NULL");
    await addColumnIfMissing(connection, "orders", "stock_restored_at", "stock_restored_at DATETIME NULL");
    await addColumnIfMissing(connection, "orders", "physical_stock_deducted_at", "physical_stock_deducted_at DATETIME NULL");
    const [categories] = await connection.query(
      "SELECT id FROM categories WHERE COALESCE(status, 'Active') = 'Active' ORDER BY id LIMIT 2"
    );
    if (categories.length < 2 && fixtureCategories.length >= 2 && fixtureCategories.length < 4) {
      throw new Error("catalog fixture categories must include two name and slug pairs");
    }
    if (categories.length < 2 && fixtureCategories.length >= 4) {
      await connection.query(
        `INSERT INTO categories (name, slug, status)
         VALUES (?, ?, 'Active'), (?, ?, 'Active')
         ON DUPLICATE KEY UPDATE status = 'Active'`,
        fixtureCategories.slice(0, 4)
      );
    }
  } finally {
    await connection.query("SELECT RELEASE_LOCK(?)", ["step41_d1_schema"]);
  }
}

export async function tableExistsForCleanup(connection, table) {
  return tableExists(connection, table);
}
