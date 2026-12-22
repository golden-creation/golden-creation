import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import bcrypt from "bcrypt";
import mysql from "mysql2/promise";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  acquireInventoryFixtureLock,
  closeInventoryFixtureConnection,
  inventoryIsolatedServerEnv,
  releaseInventoryFixtureLock,
  stopIsolatedApi,
  waitForListenPort,
  waitForOwnedHealth,
} from "./isolated-admin-api-runtime.js";
import {
  ensureD1CatalogSchema,
} from "./d1-catalog-fixture.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const here = path.dirname(fileURLToPath(import.meta.url));
const INVENTORY_EMAIL = "step43b-inventory@goldencreation.test";
const LIMITED_EMAIL = "step43b-limited@goldencreation.test";
const FIXTURE_PREFIX = "STEP43B-";

function isolatedDatabase(database) {
  const name = String(database || "").trim();
  if (!name || name === "goldencreation_db" || name === "goldencreation_local") {
    throw new Error("Refusing production or catalog database");
  }
  if (name === "gc_ci" || name.endsWith("_itest")) return name;
  throw new Error(`Refusing inventory fixture database ${name}`);
}

function isolatedReady() {
  try {
    isolatedDatabase(process.env.DB_NAME);
    return true;
  } catch {
    return false;
  }
}

async function connection() {
  return mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: isolatedDatabase(process.env.DB_NAME),
  });
}

async function api(base, pathName, { method = "GET", token } = {}) {
  const response = await fetch(`${base}${pathName}`, {
    method,
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json") ? await response.json().catch(() => ({})) : await response.arrayBuffer();
  return { status: response.status, payload, contentType };
}

async function login(base, email, password) {
  const response = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const payload = await response.json().catch(() => ({}));
  assert.equal(response.status, 200, payload.message || "login failed");
  return payload.token;
}

async function ensureAdmins(db, password) {
  const hash = await bcrypt.hash(password, 10);
  for (const admin of [
    { email: INVENTORY_EMAIL, permissions: ["dashboard", "inventory"] },
    { email: LIMITED_EMAIL, permissions: ["dashboard"] },
  ]) {
    const [existing] = await db.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [admin.email]);
    if (existing.length) {
      await db.query(
        "UPDATE admins SET password = ?, status = 'Active', two_factor_enabled = 0, permissions = ?, role = 'Staff' WHERE email = ?",
        [hash, JSON.stringify(admin.permissions), admin.email]
      );
    } else {
      await db.query(
        `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
         VALUES (?, ?, ?, 'Staff', 'Active', ?, 0)`,
        ["STEP 43-B synthetic", admin.email, hash, JSON.stringify(admin.permissions)]
      );
    }
  }
}

async function cleanup(db) {
  const [products] = await db.query("SELECT id FROM products WHERE sku LIKE ?", [`${FIXTURE_PREFIX}%`]);
  const ids = products.map((row) => Number(row.id)).filter(Boolean);
  if (ids.length) {
    await db.query(`DELETE FROM product_variants WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM product_stock_audit_logs WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM product_stock_counts WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM products WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  }
  await db.query("DELETE FROM admins WHERE email IN (?, ?)", [INVENTORY_EMAIL, LIMITED_EMAIL]);
}

test("isolated inventory reconciliation is read-only and permissioned", { timeout: 180000 }, async (t) => {
  if (!isolatedReady()) {
    t.skip("Isolated gc_ci fixture is required");
    return;
  }

  const db = await connection();
  const password = `S43B-${Date.now()}`;
  let child;
  let port;
  await acquireInventoryFixtureLock(db);
  try {
    await ensureD1CatalogSchema(db, ["STEP43B Category A", "step43b-category-a", "STEP43B Category B", "step43b-category-b"]);
    await db.query(`
      CREATE TABLE IF NOT EXISTS product_stock_counts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        bucket VARCHAR(30) NOT NULL,
        stock_on_hand INT NOT NULL DEFAULT 0,
        reserved_stock INT NOT NULL DEFAULT 0,
        reorder_level INT NOT NULL DEFAULT 0,
        UNIQUE KEY uq_product_stock_bucket (product_id, bucket)
      ) ENGINE=InnoDB
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS product_stock_audit_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        bucket VARCHAR(30) NOT NULL,
        previous_stock INT NOT NULL DEFAULT 0,
        new_stock INT NOT NULL DEFAULT 0,
        adjustment_type VARCHAR(30) NOT NULL DEFAULT 'set',
        quantity_delta INT NOT NULL DEFAULT 0,
        reason VARCHAR(255) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB
    `);
    await cleanup(db);
    await ensureAdmins(db, password);
    const [productResult] = await db.query(
      `INSERT INTO products (name, sku, price, stock_quantity, image, status)
       VALUES (?, ?, 10, 12, '', 'Active')`,
      [`${FIXTURE_PREFIX}Paper`, `${FIXTURE_PREFIX}001242`]
    );
    const productId = productResult.insertId;
    await db.query(
      `INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level)
       VALUES (?, 'shop', 0, 0, 0), (?, 'warehouse', 5, 0, 0)`,
      [productId, productId]
    );
    const [before] = await db.query(
      "SELECT stock_quantity FROM products WHERE id = ?",
      [productId]
    );
    const [beforeCounts] = await db.query(
      "SELECT bucket, stock_on_hand FROM product_stock_counts WHERE product_id = ? ORDER BY bucket",
      [productId]
    );

    port = ["1", "true", "yes", "on"].includes(String(process.env.GC_ISOLATED_TEST || "").trim().toLowerCase())
      ? 5001
      : 18000 + Math.floor(Math.random() * 1000);
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(port),
        JWT_SECRET: process.env.JWT_SECRET || "step43b-isolated-jwt-secret",
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    const boundPort = await waitForListenPort(child, () => output);
    await waitForOwnedHealth(child, boundPort);
    const base = `http://127.0.0.1:${boundPort}`;

    const unauthenticated = await api(base, "/api/admin/inventory/reconciliation");
    assert.equal(unauthenticated.status, 401);
    const limitedToken = await login(base, LIMITED_EMAIL, password);
    const forbidden = await api(base, "/api/admin/inventory/reconciliation", { token: limitedToken });
    assert.equal(forbidden.status, 403);
    const forbiddenExport = await api(base, "/api/admin/inventory/reconciliation/export", { token: limitedToken });
    assert.equal(forbiddenExport.status, 403);

    const token = await login(base, INVENTORY_EMAIL, password);
    const dashboard = await api(base, `/api/admin/inventory/reconciliation?q=${FIXTURE_PREFIX}&limit=10`, { token });
    assert.equal(dashboard.status, 200);
    assert.equal(dashboard.payload.readOnly, true);
    assert.equal(dashboard.payload.items.length >= 1, true);
    const item = dashboard.payload.items.find((row) => row.itemCode === `${FIXTURE_PREFIX}001242`);
    assert.equal(Boolean(item), true);
    assert.equal(item.busyBookStock, null);
    assert.equal(item.busyBookStockLabel, "Not Imported");
    assert.equal(item.shopStock, 0);
    assert.equal(item.countVerification, "Unverified");
    assert.equal(item.reconciliationStatus, "red");
    assert.equal(JSON.stringify(dashboard.payload).includes("cost_price"), false);

    const exported = await api(base, `/api/admin/inventory/reconciliation/export?q=${FIXTURE_PREFIX}`, { token });
    assert.equal(exported.status, 200);
    assert.match(exported.contentType, /spreadsheetml/);

    const [after] = await db.query("SELECT stock_quantity FROM products WHERE id = ?", [productId]);
    const [afterCounts] = await db.query(
      "SELECT bucket, stock_on_hand FROM product_stock_counts WHERE product_id = ? ORDER BY bucket",
      [productId]
    );
    assert.equal(Number(after[0].stock_quantity), Number(before[0].stock_quantity));
    assert.deepEqual(afterCounts, beforeCounts);
  } finally {
    if (child) await stopIsolatedApi(child, port);
    await cleanup(db).catch(() => {});
    await releaseInventoryFixtureLock(db);
    await closeInventoryFixtureConnection(db).catch(() => db.end());
  }
});
