import fs from "node:fs";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import bcrypt from "bcrypt";
import mysql from "mysql2/promise";
import { ensureBusyInventorySchema, refuseInventorySchemaTarget } from "./inventory-busy-schema.js";
import { ensureSeoSchema } from "./ensure-seo-schema.js";
import { applyStep49dIsolatedMigration } from "./step49d-inventory-migration-runner.js";
import { ensureInventoryCountSchema } from "./inventory-count-schema.js";
import { ensureInventorySheetPersistenceSchema } from "./inventory-sheet-persistence-schema.js";
import { ensureStep49bIsolatedUomSchema } from "./step49b-isolated-uom-schema.js";
import { detectInventorySchema, SCHEMA_KIND } from "../services/inventory-schema-compat.js";
import { postingSchemaReady } from "../services/inventory-posting-engine.js";

const here = path.dirname(fileURLToPath(import.meta.url));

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

async function spawnSchemaScript(scriptName, failureLabel) {
  const schema = spawn(process.execPath, [path.join(here, scriptName)], {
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
      reject(new Error(`${failureLabel} hung\n${output}`));
    }, 130000);
    schema.on("exit", (code) => {
      clearTimeout(killer);
      resolve(code);
    });
    schema.on("error", reject);
  });
  if (status !== 0) {
    throw new Error(`${failureLabel} failed\n${output}`);
  }
}

async function spawnCatalogSchemaInit() {
  await spawnSchemaScript("ensure-admin-modules-schema.js", "STEP49-B catalog schema initialization");
}

async function spawnCommerceSchemaInit() {
  await spawnSchemaScript("ensure-commerce-media-schema.js", "STEP49-B commerce schema initialization");
}

async function rootPassword(port) {
  if (Number(port) === 3312) {
    return fs.readFileSync("D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt", "utf8").trim();
  }
  return "";
}

async function recreateSuiteDatabase(database) {
  const port = Number(process.env.DB_PORT);
  const host = process.env.DB_HOST || "127.0.0.1";
  const root = await mysql.createConnection({
    host,
    port,
    user: "root",
    password: await rootPassword(port),
    allowPublicKeyRetrieval: true,
  });
  await root.query(`DROP DATABASE IF EXISTS \`${database}\``);
  await root.query(`CREATE DATABASE \`${database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await root.query(`GRANT ALL PRIVILEGES ON \`${database}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
  await root.query(`GRANT ALL PRIVILEGES ON \`${database}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
  await root.end();
}

function queryFrom(connection) {
  return async (sql, values = []) => {
    const [rows] = await connection.query(sql, values);
    return rows;
  };
}

export async function prepareStep49bIsolatedPostingDatabase(database) {
  refuseInventorySchemaTarget(database);
  const port = Number(process.env.DB_PORT);
  const host = process.env.DB_HOST || "127.0.0.1";
  let connection = await mysql.createConnection({
    host,
    port,
    user: process.env.DB_USER || "gc_ci_user",
    password: process.env.DB_PASSWORD || "gc-ci-local-only",
    database,
    allowPublicKeyRetrieval: true,
  }).catch(() => null);
  let ready = false;
  if (connection) {
    const detection = await detectInventorySchema(queryFrom(connection)).catch(() => null);
    const posting = await postingSchemaReady(queryFrom(connection)).catch(() => ({ ok: false }));
    ready = Boolean(posting?.ok) && detection?.kind !== SCHEMA_KIND.HISTORICAL;
    await connection.end().catch(() => {});
  }
  if (!ready && database === "gc_ci") {
    await recreateSuiteDatabase(database);
    await spawnCatalogSchemaInit();
    await spawnCommerceSchemaInit();
    connection = await mysql.createConnection({
      host,
      port,
      user: process.env.DB_USER || "gc_ci_user",
      password: process.env.DB_PASSWORD || "gc-ci-local-only",
      database,
      allowPublicKeyRetrieval: true,
    });
    await ensureSeoSchema(connection);
    await ensureBusyInventorySchema(connection);
    await ensureInventoryCountSchema(connection);
    await ensureInventorySheetPersistenceSchema(connection);
    await applyStep49dIsolatedMigration(connection, database);
    await connection.end();
  }
}

async function ensureStep49bCatalogReady(connection) {
  const required = ["admins", "products", "product_images", "orders", "order_items", "product_variants"];
  let incomplete = false;
  for (const table of required) {
    if (!(await tableExists(connection, table))) {
      incomplete = true;
      break;
    }
  }
  if (incomplete) await spawnCatalogSchemaInit();
  if (!(await columnExists(connection, "orders", "stock_restored_at")) || !(await columnExists(connection, "orders", "amount_paid"))) {
    await spawnCommerceSchemaInit();
  }
  await ensureSeoSchema(connection);
  await ensureBusyInventorySchema(connection);
  await ensureInventoryCountSchema(connection);
  await ensureInventorySheetPersistenceSchema(connection);
  await applyStep49dIsolatedMigration(connection, process.env.DB_NAME);
}

export const STEP49B_ADMIN_EMAIL = "step49b-approver@goldencreation.test";
export const STEP49B_STAFF_EMAIL = "step49b-staff@goldencreation.test";
export const STEP49B_PASSWORD = "Step49B-isolated-pass";
export const STEP49B_SKU = "49B-LIFE";
export const STEP49B_VARIANT_SKU = "49B-VAR";
export const STEP49B_UOM_SKU = "49B-UOM";
export const STEP49B_WEBSITE_ORDER = "49B-WEB-1";

async function upsertAdmin(connection, { name, email, role, permissions, hash }) {
  const [rows] = await connection.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [email]);
  if (rows[0]) {
    await connection.query(
      "UPDATE admins SET name = ?, password = ?, role = ?, status = 'Active', permissions = ?, two_factor_enabled = 0 WHERE id = ?",
      [name, hash, role, JSON.stringify(permissions), rows[0].id]
    );
    return rows[0].id;
  }
  const [result] = await connection.query(
    `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
     VALUES (?, ?, ?, ?, 'Active', ?, 0)`,
    [name, email, hash, role, JSON.stringify(permissions)]
  );
  return result.insertId;
}

async function upsertProduct(connection, { name, sku, websiteStock }) {
  const [rows] = await connection.query("SELECT id FROM products WHERE sku = ? LIMIT 1", [sku]);
  if (rows[0]) {
    await connection.query("UPDATE products SET name = ?, stock_quantity = ?, status = 'active', deleted_at = NULL WHERE id = ?", [
      name,
      websiteStock,
      rows[0].id,
    ]);
    return rows[0].id;
  }
  const [result] = await connection.query(
    `INSERT INTO products
      (name, slug, price, gst_inclusive, image, sku, stock_quantity, reorder_level, status, featured, robots_directive)
     VALUES (?, ?, 100, 1, '', ?, ?, 0, 'active', 0, 'index,follow')`,
    [name, sku.toLowerCase(), sku, websiteStock]
  );
  return result.insertId;
}

async function upsertMap(connection, { itemCode, productId, variantId = null, uom = "Pcs." }) {
  await connection.query(
    `INSERT INTO inventory_item_map (item_code, product_id, variant_id, inventory_uom, mapping_status)
     VALUES (?, ?, ?, ?, 'mapped')
     ON DUPLICATE KEY UPDATE product_id = VALUES(product_id), variant_id = VALUES(variant_id), inventory_uom = VALUES(inventory_uom), mapping_status = 'mapped'`,
    [itemCode, productId, variantId, uom]
  );
}

async function setStock(connection, productId, bucket, quantity, reserved = 0) {
  await connection.query(
    `INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level)
     VALUES (?, ?, ?, ?, 0)
     ON DUPLICATE KEY UPDATE stock_on_hand = VALUES(stock_on_hand), reserved_stock = VALUES(reserved_stock)`,
    [productId, bucket, quantity, reserved]
  );
}

export async function seedStep49bIsolatedInventory(connection, database) {
  refuseInventorySchemaTarget(database);
  await ensureStep49bCatalogReady(connection);
  await ensureStep49bIsolatedUomSchema(connection, database);
  const hash = await bcrypt.hash(STEP49B_PASSWORD, 10);
  const approverId = await upsertAdmin(connection, {
    name: "STEP49B Approver",
    email: STEP49B_ADMIN_EMAIL,
    role: "Super Admin",
    permissions: ["dashboard", "inventory", "inventory_approve"],
    hash,
  });
  await upsertAdmin(connection, {
    name: "STEP49B Staff",
    email: STEP49B_STAFF_EMAIL,
    role: "Staff",
    permissions: ["dashboard", "inventory"],
    hash,
  });

  const productId = await upsertProduct(connection, { name: "STEP49B Lifecycle", sku: STEP49B_SKU, websiteStock: 99 });
  const variantParentId = await upsertProduct(connection, { name: "STEP49B Variant Parent", sku: "49B-PARENT", websiteStock: 40 });
  const uomProductId = await upsertProduct(connection, { name: "STEP49B UOM", sku: STEP49B_UOM_SKU, websiteStock: 12 });

  const [variantRows] = await connection.query("SELECT id FROM product_variants WHERE sku = ? LIMIT 1", [STEP49B_VARIANT_SKU]);
  let variantId = variantRows[0]?.id;
  if (!variantId) {
    const [variant] = await connection.query(
      `INSERT INTO product_variants (product_id, sku, price, stock, status, visibility, is_default)
       VALUES (?, ?, 100, 8, 'active', 'visible', 1)`,
      [variantParentId, STEP49B_VARIANT_SKU]
    );
    variantId = variant.insertId;
  }

  await upsertMap(connection, { itemCode: STEP49B_SKU, productId });
  await upsertMap(connection, { itemCode: "49B-PARENT", productId: variantParentId });
  await upsertMap(connection, { itemCode: STEP49B_VARIANT_SKU, productId: variantParentId, variantId });
  await upsertMap(connection, { itemCode: STEP49B_UOM_SKU, productId: uomProductId });

  await setStock(connection, productId, "shop", 22, 0);
  await setStock(connection, productId, "warehouse", 210, 0);
  await setStock(connection, variantParentId, "shop", 5, 0);
  await setStock(connection, variantParentId, "warehouse", 15, 0);
  await setStock(connection, uomProductId, "shop", 10, 0);
  await setStock(connection, uomProductId, "warehouse", 20, 0);

  await connection.query(
    `INSERT INTO inventory_variant_stock_counts (product_id, variant_id, bucket, stock_on_hand, inventory_uom, verified)
     VALUES (?, ?, 'shop', 4, 'Pcs.', 1), (?, ?, 'warehouse', 6, 'Pcs.', 1)
     ON DUPLICATE KEY UPDATE stock_on_hand = VALUES(stock_on_hand), inventory_uom = 'Pcs.', verified = 1`,
    [variantParentId, variantId, variantParentId, variantId]
  );
  await connection.query(
    `INSERT INTO inventory_verified_uom_conversions (product_id, from_uom, to_uom, factor_to_base, verified, approval_status)
     VALUES (?, 'Carton', 'Pcs.', 12, 1, 'approved')
     ON DUPLICATE KEY UPDATE factor_to_base = 12, verified = 1, approval_status = 'approved'`,
    [uomProductId]
  );

  const [orders] = await connection.query("SELECT id FROM orders WHERE order_number = ? LIMIT 1", [STEP49B_WEBSITE_ORDER]);
  let orderId = orders[0]?.id;
  if (!orderId) {
    const [order] = await connection.query(
      `INSERT INTO orders
        (order_number, customer_name, subtotal, shipping_fee, tax_amount, discount_amount, total_amount, order_status, amount_paid, cod_due, physical_stock_deducted_at)
       VALUES (?, 'STEP49B website', 100, 0, 0, 0, 100, 'confirmed', 100, 0, NOW())`,
      [STEP49B_WEBSITE_ORDER]
    );
    orderId = order.insertId;
  } else {
    await connection.query(
      "UPDATE orders SET physical_stock_deducted_at = COALESCE(physical_stock_deducted_at, NOW()), stock_restored_at = NULL, amount_paid = 100, cod_due = 0 WHERE id = ?",
      [orderId]
    );
  }
  const [existingItems] = await connection.query(
    "SELECT id FROM order_items WHERE order_id = ? AND product_id = ? LIMIT 1",
    [orderId, productId]
  );
  if (!existingItems[0]) {
    await connection.query(
      `INSERT INTO order_items (order_id, product_id, item_type, product_name, quantity, price, line_total, gst_inclusive, gst_rate, gst_amount)
       VALUES (?, ?, 'product', 'STEP49B Lifecycle', 1, 100, 100, 1, 0, 0)`,
      [orderId, productId]
    );
  }

  return {
    approverId,
    productId,
    variantParentId,
    variantId,
    uomProductId,
    websiteOrder: STEP49B_WEBSITE_ORDER,
  };
}
