/**
 * Isolated MySQL/MariaDB checks for Available on Request.
 * Uses disposable schemas only. Never migrates production.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import bcrypt from "bcrypt";
import mysql from "mysql2/promise";

import { applyAvailableOnRequestMigration } from "../scripts/apply-available-on-request-isolated-migration.js";
import {
  isolatedServerEnv,
  stopIsolatedApi,
  waitForListenPort,
  waitForOwnedHealth,
} from "./isolated-admin-api-runtime.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const ADMIN_EMAIL = "aor-admin@goldencreation.test";
const ADMIN_PASSWORD = "AorAdmin@123";

function isolatedEngineConfigs() {
  const githubCi = process.env.GITHUB_ACTIONS === "true"
    && String(process.env.DB_NAME || "") === "gc_ci"
    && String(process.env.DB_PORT || "") === "3306";
  if (githubCi) {
    return [
      {
        name: "CI database",
        port: 3306,
        user: process.env.DB_USER || "root",
        password: process.env.DB_PASSWORD || "",
        database: "gc_aor_ci_itest",
      },
    ];
  }
  const mariaSecretDefault = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt";
  return [
    {
      name: "MariaDB",
      port: Number(process.env.GC_MARIADB_PORT || 3312),
      user: "root",
      password: process.env.GC_MARIADB_PASSWORD
        || (fs.existsSync(process.env.GC_MARIADB_ROOT_SECRET || mariaSecretDefault)
          ? fs.readFileSync(process.env.GC_MARIADB_ROOT_SECRET || mariaSecretDefault, "utf8").trim()
          : ""),
      database: "gc_aor_maria_itest",
    },
    {
      name: "MySQL",
      port: Number(process.env.GC_MYSQL_PORT || 3308),
      user: "root",
      password: process.env.GC_MYSQL_PASSWORD || "",
      database: "gc_aor_mysql_itest",
    },
  ];
}

function refuseUnsafeDatabase(name) {
  const database = String(name || "").trim();
  if (!database.endsWith("_itest") || database === "goldencreation_db" || database === "goldencreation_local") {
    throw new Error(`Refusing Available on Request fixture database ${database}`);
  }
  return database;
}

async function connectRoot(engine) {
  return mysql.createConnection({
    host: "127.0.0.1",
    port: engine.port,
    user: engine.user || "root",
    password: engine.password || undefined,
    multipleStatements: true,
    allowPublicKeyRetrieval: true,
  });
}

function spawnLogged(command, args, options) {
  const child = spawn(command, args, options);
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  return {
    child,
    readOutput: () => output,
    wait: (timeoutMs, label) =>
      new Promise((resolve, reject) => {
        const killer = setTimeout(() => {
          child.kill();
          reject(new Error(`${label} hung\n${output}`));
        }, timeoutMs);
        child.on("exit", (code) => {
          clearTimeout(killer);
          resolve(code);
        });
      }),
  };
}

async function initSchema(engine) {
  const spawned = spawnLogged(process.execPath, [path.join(here, "../scripts/ensure-admin-modules-schema.js")], {
    cwd: path.join(here, ".."),
    env: {
      ...process.env,
      NODE_ENV: "development",
      ALLOW_DATA_SEED: "no",
      SCHEMA_INIT_TIMEOUT_MS: "180000",
      GC_ISOLATED_TEST: "false",
      DB_HOST: "127.0.0.1",
      DB_PORT: String(engine.port),
      DB_USER: engine.user || "root",
      DB_PASSWORD: engine.password || "",
      DB_NAME: engine.database,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const status = await spawned.wait(190000, `${engine.name} schema initialization`);
  if (status !== 0) {
    throw new Error(`${engine.name} schema initialization failed\n${spawned.readOutput()}`);
  }
}

async function seedFixture(connection) {
  const hash = await bcrypt.hash(ADMIN_PASSWORD, 10);
  await connection.query(
    `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
     VALUES ('AOR Admin', ?, ?, 'Super Admin', 'Active', ?, 0)`,
    [ADMIN_EMAIL, hash, JSON.stringify(["products", "contact_enquiries", "inventory", "dashboard"])]
  );
  await connection.query(
    `INSERT INTO categories (id, name, slug, status) VALUES (9001, 'AOR Category', 'aor-category', 'Active')
     ON DUPLICATE KEY UPDATE status = 'Active'`
  );
  await connection.query(
    `INSERT INTO products (name, sku, slug, price, image, category_id, stock_quantity, status)
     VALUES
       ('AOR In Stock', 'AOR-IN', 'aor-in-stock', 199, '', 9001, 5, 'Active'),
       ('AOR Zero Off', 'AOR-ZERO-OFF', 'aor-zero-off', 199, '', 9001, 0, 'Active'),
       ('AOR Zero On', 'AOR-ZERO-ON', 'aor-zero-on', 199, '', 9001, 0, 'Active'),
       ('AOR Variant', 'AOR-VAR', 'aor-variant', 199, '', 9001, 0, 'Active'),
       ('AOR Hidden In Stock', 'AOR-HIDDEN-IN', 'aor-hidden-in', 199, '', 9001, 4, 'Active'),
       ('AOR Hidden Zero Off', 'AOR-HIDDEN-ZERO-OFF', 'aor-hidden-zero-off', 199, '', 9001, 0, 'Active'),
       ('AOR Hidden Zero On', 'AOR-HIDDEN-ZERO-ON', 'aor-hidden-zero-on', 199, '', 9001, 0, 'Active'),
       ('AOR Mixed Variants', 'AOR-MIXED', 'aor-mixed', 199, '', 9001, 9, 'Active')`
  );
  const [products] = await connection.query("SELECT id, sku FROM products WHERE sku LIKE 'AOR-%'");
  const bySku = Object.fromEntries(products.map((row) => [row.sku, Number(row.id)]));
  await connection.query("UPDATE products SET available_on_request = 1 WHERE sku IN ('AOR-ZERO-ON', 'AOR-VAR', 'AOR-HIDDEN-ZERO-ON')");
  await connection.query(
    `INSERT INTO product_variants (product_id, sku, price, stock, status, visibility, is_default)
     VALUES
       (?, 'AOR-VAR-IN', 199, 3, 'Active', 'Visible', 1),
       (?, 'AOR-VAR-ZERO', 199, 0, 'Active', 'Visible', 0),
       (?, 'AOR-HIDDEN-IN-DEFAULT', 199, 4, 'Active', 'Hidden', 1),
       (?, 'AOR-HIDDEN-ZERO-OFF-DEFAULT', 199, 0, 'Active', 'Hidden', 1),
       (?, 'AOR-HIDDEN-ZERO-ON-DEFAULT', 199, 0, 'Active', 'Hidden', 1),
       (?, 'AOR-MIXED-VISIBLE', 199, 2, 'Active', 'Visible', 1),
       (?, 'AOR-MIXED-HIDDEN', 199, 8, 'Active', 'Hidden', 0)`,
    [
      bySku["AOR-VAR"],
      bySku["AOR-VAR"],
      bySku["AOR-HIDDEN-IN"],
      bySku["AOR-HIDDEN-ZERO-OFF"],
      bySku["AOR-HIDDEN-ZERO-ON"],
      bySku["AOR-MIXED"],
      bySku["AOR-MIXED"],
    ]
  );
  const [variants] = await connection.query("SELECT id, sku FROM product_variants WHERE sku LIKE 'AOR-%'");
  return {
    products: bySku,
    variants: Object.fromEntries(variants.map((row) => [row.sku, Number(row.id)])),
  };
}

async function snapshotCommerce(connection) {
  const [stock] = await connection.query("SELECT sku, stock_quantity, available_on_request FROM products WHERE sku LIKE 'AOR-%' ORDER BY sku");
  const [variantStock] = await connection.query("SELECT sku, stock FROM product_variants WHERE sku LIKE 'AOR-%' ORDER BY sku");
  const [orders] = await connection.query("SELECT COUNT(*) AS total FROM orders");
  return {
    stock,
    variantStock,
    orders: Number(orders[0].total || 0),
  };
}

async function withApi(engine, work) {
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(here, ".."),
    env: isolatedServerEnv({
      NODE_ENV: "development",
      GC_ISOLATED_TEST: "false",
      PORT: "5001",
      DB_HOST: "127.0.0.1",
      DB_PORT: String(engine.port),
      DB_USER: engine.user || "root",
      DB_PASSWORD: engine.password || "",
      DB_NAME: engine.database,
      RUN_STARTUP_JOBS: "false",
      ALLOW_DATA_SEED: "no",
      MAILER_CLOUD_ENABLED: "false",
      NIMBUS_SMS_ENABLED: "false",
      JWT_SECRET: "gc-aor-isolated-jwt",
      RECAPTCHA_SECRET_KEY: "",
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
  try {
    const boundPort = await waitForListenPort(child, () => output);
    assert.equal(boundPort, 5001);
    await waitForOwnedHealth(child, boundPort);
    await work();
  } finally {
    await stopIsolatedApi(child, 5001);
  }
}

async function api(pathname, { method = "GET", token, body } = {}) {
  const response = await fetch(`http://127.0.0.1:5001${pathname}`, {
    method,
    headers: {
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, payload };
}

async function withIsolatedEngine(t, engine, work) {
  refuseUnsafeDatabase(engine.database);
  let root;
  try {
    root = await connectRoot(engine);
  } catch {
    t.skip(`isolated ${engine.name} server is not reachable`);
    return;
  }
  await root.query(`DROP DATABASE IF EXISTS \`${engine.database}\``);
  await root.query(`CREATE DATABASE \`${engine.database}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await root.end();

  const connection = await mysql.createConnection({
    host: "127.0.0.1",
    port: engine.port,
    user: engine.user || "root",
    password: engine.password || undefined,
    database: engine.database,
    multipleStatements: true,
    allowPublicKeyRetrieval: true,
  });
  try {
    await initSchema(engine);
    await applyAvailableOnRequestMigration(connection);
    await applyAvailableOnRequestMigration(connection);
    const [defaults] = await connection.query(
      `SELECT COLUMN_DEFAULT FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'products' AND COLUMN_NAME = 'available_on_request'`
    );
    assert.equal(String(defaults[0].COLUMN_DEFAULT), "0");
    const fixture = await seedFixture(connection);
    const [created] = await connection.query("SELECT available_on_request, stock_quantity, status FROM products WHERE sku = 'AOR-IN'");
    assert.equal(Number(created[0].available_on_request), 0);
    assert.equal(Number(created[0].stock_quantity), 5);
    assert.equal(created[0].status, "Active");
    await applyAvailableOnRequestMigration(connection);
    const [rerun] = await connection.query("SELECT available_on_request, stock_quantity FROM products WHERE sku = 'AOR-IN'");
    assert.equal(Number(rerun[0].available_on_request), 0);
    assert.equal(Number(rerun[0].stock_quantity), 5);
    await work({ connection, fixture });
  } finally {
    await connection.end().catch(() => {});
    const cleanup = await connectRoot(engine);
    await cleanup.query(`DROP DATABASE IF EXISTS \`${engine.database}\``);
    await cleanup.end();
  }
}

for (const engine of isolatedEngineConfigs()) {
  test(`isolated ${engine.name} Available on Request validates stock, duplicates, and admin status`, { timeout: 240000 }, async (t) => {
    await withIsolatedEngine(t, engine, async ({ connection, fixture }) => {
      const before = await snapshotCommerce(connection);
      await withApi(engine, async () => {
        const listed = await api("/api/products?limit=50");
        const products = Array.isArray(listed.payload) ? listed.payload : listed.payload.products || [];
        const zeroOn = products.find((item) => item.sku === "AOR-ZERO-ON");
        assert.ok(zeroOn, "public catalog should include the request product");
        assert.equal(Number(zeroOn.available_on_request), 1);
        const hiddenIn = products.find((item) => item.sku === "AOR-HIDDEN-IN");
        const hiddenZeroOff = products.find((item) => item.sku === "AOR-HIDDEN-ZERO-OFF");
        const hiddenZeroOn = products.find((item) => item.sku === "AOR-HIDDEN-ZERO-ON");
        const mixed = products.find((item) => item.sku === "AOR-MIXED");
        const noVariant = products.find((item) => item.sku === "AOR-IN");
        assert.ok(hiddenIn && hiddenZeroOff && hiddenZeroOn && mixed && noVariant);
        assert.equal(Number(hiddenIn.stock_quantity), 4);
        assert.equal(Number(hiddenIn.visible_variant_count), 0);
        assert.equal(Number(hiddenIn.variant_stock), 0);
        assert.equal(Number(hiddenZeroOff.visible_variant_count), 0);
        assert.equal(Number(hiddenZeroOn.available_on_request), 1);
        assert.equal(Number(mixed.visible_variant_count), 1);
        assert.equal(Number(mixed.variant_stock), 2);
        assert.equal(Number(noVariant.visible_variant_count), 0);
        assert.equal(Number(noVariant.stock_quantity), 5);

        const hiddenDetail = await api(`/api/products/${fixture.products["AOR-HIDDEN-IN"]}`);
        assert.equal(hiddenDetail.status, 200, hiddenDetail.payload.message);
        const hiddenProduct = hiddenDetail.payload.product || hiddenDetail.payload;
        assert.equal(Boolean(hiddenProduct.hasVariants || hiddenProduct.has_variants), false);
        assert.equal(Number(hiddenProduct.stock_quantity ?? hiddenProduct.stock), 4);

        const mixedDetail = await api(`/api/products/${fixture.products["AOR-MIXED"]}`);
        assert.equal(mixedDetail.status, 200, mixedDetail.payload.message);
        const mixedProduct = mixedDetail.payload.product || mixedDetail.payload;
        assert.equal(Boolean(mixedProduct.hasVariants || mixedProduct.has_variants), true);

        const inStock = await api("/api/product-requests", {
          method: "POST",
          body: {
            productId: fixture.products["AOR-IN"],
            customerName: "Asha Rao",
            mobile: "9876543210",
            email: "asha@example.com",
            quantity: 1,
          },
        });
        assert.equal(inStock.status, 409);

        const zeroOff = await api("/api/product-requests", {
          method: "POST",
          body: {
            productId: fixture.products["AOR-ZERO-OFF"],
            customerName: "Asha Rao",
            mobile: "9876543210",
            email: "asha@example.com",
            quantity: 1,
          },
        });
        assert.equal(zeroOff.status, 409);

        const honeypot = await api("/api/product-requests", {
          method: "POST",
          body: {
            productId: fixture.products["AOR-ZERO-ON"],
            customerName: "Asha Rao",
            mobile: "9876543210",
            email: "asha@example.com",
            quantity: 1,
            companyWebsite: "https://spam.example",
          },
        });
        assert.equal(honeypot.status, 400);

        const missingVariant = await api("/api/product-requests", {
          method: "POST",
          body: {
            productId: fixture.products["AOR-VAR"],
            customerName: "Asha Rao",
            mobile: "9876543210",
            email: "asha@example.com",
            quantity: 1,
          },
        });
        assert.equal(missingVariant.status, 400);

        const inStockVariant = await api("/api/product-requests", {
          method: "POST",
          body: {
            productId: fixture.products["AOR-VAR"],
            variantId: fixture.variants["AOR-VAR-IN"],
            customerName: "Asha Rao",
            mobile: "9876543210",
            email: "asha@example.com",
            quantity: 1,
          },
        });
        assert.equal(inStockVariant.status, 409);

        const created = await api("/api/product-requests", {
          method: "POST",
          body: {
            productId: fixture.products["AOR-ZERO-ON"],
            customerName: "Asha Rao",
            mobile: "9876543210",
            email: "asha@example.com",
            quantity: 2,
            remarks: "Need two for office",
          },
        });
        assert.equal(created.status, 201, created.payload.message);
        assert.match(created.payload.message, /not a reservation or order/i);

        const duplicate = await api("/api/product-requests", {
          method: "POST",
          body: {
            productId: fixture.products["AOR-ZERO-ON"],
            customerName: "Asha Rao",
            mobile: "9876543210",
            email: "asha@example.com",
            quantity: 1,
          },
        });
        assert.equal(duplicate.status, 409);

        const variantRequest = await api("/api/product-requests", {
          method: "POST",
          body: {
            productId: fixture.products["AOR-VAR"],
            variantId: fixture.variants["AOR-VAR-ZERO"],
            customerName: "Ravi Shah",
            mobile: "9123456780",
            email: "ravi@example.com",
            quantity: 1,
          },
        });
        assert.equal(variantRequest.status, 201, variantRequest.payload.message);

        const login = await api("/api/admin/login", {
          method: "POST",
          body: { email: ADMIN_EMAIL, password: ADMIN_PASSWORD },
        });
        assert.equal(login.status, 200, login.payload.message || "admin login failed");
        const token = login.payload.token;

        const requests = await api("/api/admin/product-requests", { token });
        assert.equal(requests.status, 200, requests.payload.message);
        assert.equal(requests.payload.requests.length, 2);
        const first = requests.payload.requests.find((item) => item.sku === "AOR-ZERO-ON");
        assert.equal(first.customer_name, "Asha Rao");
        assert.equal(Number(first.quantity), 2);

        const updated = await api(`/api/admin/product-requests/${first.id}`, {
          method: "PATCH",
          token,
          body: { status: "Contacted", adminNotes: "Called customer" },
        });
        assert.equal(updated.status, 200, updated.payload.message);

        const catalog = await api("/api/admin/inventory/catalog?catalog=website&stockStatus=zero_website_stock&limit=50", { token });
        assert.equal(catalog.status, 200, catalog.payload.message);
        const catalogSkus = (catalog.payload.products || []).map((item) => item.sku);
        assert.equal(catalogSkus.includes("AOR-ZERO-ON"), true);
        assert.equal(catalogSkus.includes("AOR-ZERO-OFF"), true);
        assert.equal(catalogSkus.includes("AOR-HIDDEN-ZERO-OFF"), true);
        assert.equal(catalogSkus.includes("AOR-HIDDEN-ZERO-ON"), true);
        assert.equal(catalogSkus.includes("AOR-IN"), false);
        assert.equal(catalogSkus.includes("AOR-VAR"), false);
        assert.equal(catalogSkus.includes("AOR-HIDDEN-IN"), false);
        assert.equal(catalogSkus.includes("AOR-MIXED"), false);
        const listedCatalog = await api("/api/admin/inventory/catalog?catalog=website&limit=50", { token });
        assert.equal(listedCatalog.status, 200, listedCatalog.payload.message);
        const variantRow = (listedCatalog.payload.products || []).find((item) => item.sku === "AOR-VAR");
        const inStockRow = (listedCatalog.payload.products || []).find((item) => item.sku === "AOR-IN");
        const hiddenInRow = (listedCatalog.payload.products || []).find((item) => item.sku === "AOR-HIDDEN-IN");
        const mixedRow = (listedCatalog.payload.products || []).find((item) => item.sku === "AOR-MIXED");
        assert.equal(Number(variantRow.listingWebsiteStock ?? variantRow.listing_website_stock), 3);
        assert.equal(Number(variantRow.stock_quantity), 0);
        assert.equal(Number(inStockRow.listingWebsiteStock ?? inStockRow.listing_website_stock), 5);
        assert.equal(Number(inStockRow.stock_quantity), 5);
        assert.equal(Number(hiddenInRow.listingWebsiteStock ?? hiddenInRow.listing_website_stock), 4);
        assert.equal(Number(mixedRow.listingWebsiteStock ?? mixedRow.listing_website_stock), 2);

        const bulk = await api("/api/admin/products/available-on-request", {
          method: "POST",
          token,
          body: { ids: [fixture.products["AOR-ZERO-OFF"]], enabled: true },
        });
        assert.equal(bulk.status, 200, bulk.payload.message);
      });

      const after = await snapshotCommerce(connection);
      assert.deepEqual(
        after.stock.map((row) => [row.sku, Number(row.stock_quantity)]),
        before.stock.map((row) => [row.sku, Number(row.stock_quantity)])
      );
      assert.deepEqual(
        after.variantStock.map((row) => [row.sku, Number(row.stock)]),
        before.variantStock.map((row) => [row.sku, Number(row.stock)])
      );
      assert.equal(after.orders, before.orders);
      const [enabled] = await connection.query("SELECT available_on_request FROM products WHERE sku = 'AOR-ZERO-OFF'");
      assert.equal(Number(enabled[0].available_on_request), 1);
      const [requestRow] = await connection.query("SELECT status, admin_notes FROM product_requests WHERE sku = 'AOR-ZERO-ON'");
      assert.equal(requestRow[0].status, "Contacted");
      assert.equal(requestRow[0].admin_notes, "Called customer");
    });
  });
}
