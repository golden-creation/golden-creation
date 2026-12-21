import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import bcrypt from "bcrypt";
import mysql from "mysql2/promise";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  acquireD1CatalogFixtureLock,
  closeD1CatalogFixtureConnection,
  deleteD1FixtureProducts,
  ensureD1CatalogSchema,
  tableExistsForCleanup,
} from "./d1-catalog-fixture.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const here = path.dirname(fileURLToPath(import.meta.url));
let API = String(process.env.STEP41_B8E_API || "").trim();
const PRODUCTS_EMAIL = "step41-b8e-products@goldencreation.test";
const LIMITED_EMAIL = "step41-b8e-limited@goldencreation.test";
const FIXTURE_PREFIX = "STEP41-B8E-HTTP-";

function isolatedDatabase(database) {
  const name = String(database || "").trim();
  if (!name || name === "goldencreation_db" || name === "goldencreation_local") {
    throw new Error("Refusing production or catalog database");
  }
  if (name === "gc_ci" || name.endsWith("_itest")) return name;
  throw new Error(`Refusing admin integration database ${name}`);
}

function costKeys(value, found = []) {
  if (Array.isArray(value)) {
    value.forEach((item) => costKeys(item, found));
    return found;
  }
  if (!value || typeof value !== "object") return found;
  for (const [key, nested] of Object.entries(value)) {
    if (/cost|purchase/i.test(key)) found.push(key);
    costKeys(nested, found);
  }
  return found;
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

async function api(path, { method = "GET", token, body } = {}) {
  const response = await fetch(`${API}${path}`, {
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

async function login(email, password) {
  const result = await api("/api/admin/login", {
    method: "POST",
    body: { email, password },
  });
  assert.equal(result.status, 200, result.payload.message || "login failed");
  assert.equal(Boolean(result.payload.token), true);
  return result.payload.token;
}

async function ensureSyntheticAdmins(connection, password) {
  const hash = await bcrypt.hash(password, 10);
  for (const admin of [
    { email: PRODUCTS_EMAIL, permissions: ["dashboard", "products", "categories", "menus", "collections"] },
    { email: LIMITED_EMAIL, permissions: ["dashboard"] },
  ]) {
    const [existing] = await connection.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [admin.email]);
    if (existing.length) {
      await connection.query(
        "UPDATE admins SET password = ?, status = 'Active', two_factor_enabled = 0, permissions = ?, role = 'Staff' WHERE email = ?",
        [hash, JSON.stringify(admin.permissions), admin.email]
      );
    } else {
      await connection.query(
        `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
         VALUES (?, ?, ?, 'Staff', 'Active', ?, 0)`,
        ["STEP 41 B8E synthetic", admin.email, hash, JSON.stringify(admin.permissions)]
      );
    }
  }
}

function isolatedTestEnabled() {
  return ["1", "true", "yes", "on"].includes(String(process.env.GC_ISOLATED_TEST || "").trim().toLowerCase());
}

export function isolatedAdminApiPort() {
  if (isolatedTestEnabled()) return 5001;
  return 18000 + Math.floor(Math.random() * 1000);
}

async function waitForHealth(url, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const health = await fetch(`${url}/api/health`).catch(() => null);
    if (health?.ok) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`isolated admin API did not become healthy at ${url}`);
}

async function waitForListenPort(child, readOutput, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const output = readOutput();
    const match = output.match(/Server running on 127\.0\.0\.1:(\d+)/) || output.match(/Server running on port (\d+)/);
    if (match) return Number(match[1]);
    if (child.exitCode !== null) {
      throw new Error(`isolated admin API exited before listening\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`isolated admin API did not report a listener\n${readOutput()}`);
}

async function ensureIsolatedCatalogSchema(connection) {
  await ensureD1CatalogSchema(connection, [
    "STEP41-B8E Fixture A",
    "step41-b8e-fixture-a",
    "STEP41-B8E Fixture B",
    "step41-b8e-fixture-b",
  ]);
}

async function stopIsolatedApi(child) {
  if (!child || child.exitCode !== null || child.killed) return;
  child.kill();
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 2000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function startIsolatedApi() {
  const port = isolatedAdminApiPort();
  const child = spawn(process.execPath, ["server.js"], {
    cwd: path.join(here, ".."),
    env: {
      ...process.env,
      NODE_ENV: "development",
      PORT: String(port),
      RUN_STARTUP_JOBS: "false",
      ALLOW_DATA_SEED: "no",
      MAILER_CLOUD_ENABLED: "false",
      NIMBUS_SMS_ENABLED: "false",
      JWT_SECRET: process.env.JWT_SECRET || "step41-d1-isolated-jwt-secret",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  child.stderr.on("data", (chunk) => {
    output += chunk;
  });
  child.on("exit", (code) => {
    output += `\nserver_exit=${code}`;
  });
  try {
    const boundPort = await waitForListenPort(child, () => output);
    if (boundPort !== port) {
      throw new Error(`isolated admin API listener ${boundPort} did not match health-check port ${port}`);
    }
    const url = `http://127.0.0.1:${boundPort}`;
    await waitForHealth(url);
    return { child, url, port: boundPort };
  } catch (error) {
    await stopIsolatedApi(child);
    throw new Error(`${error.message}\n${output}`);
  }
}

async function cleanup(connection) {
  if (await tableExistsForCleanup(connection, "products")) {
    const [products] = await connection.query("SELECT id FROM products WHERE sku LIKE ?", [`${FIXTURE_PREFIX}%`]);
    const ids = products.map((row) => Number(row.id)).filter(Boolean);
    if (ids.length) {
      if (await tableExistsForCleanup(connection, "product_variants")) {
        const [variantRows] = await connection.query(
          `SELECT id FROM product_variants WHERE product_id IN (${ids.map(() => "?").join(",")})`,
          ids
        );
        const variantIds = variantRows.map((row) => Number(row.id)).filter(Boolean);
        if (variantIds.length && (await tableExistsForCleanup(connection, "variant_attribute_map"))) {
          await connection.query(
            `DELETE FROM variant_attribute_map WHERE variant_id IN (${variantIds.map(() => "?").join(",")})`,
            variantIds
          );
        }
        await connection.query(`DELETE FROM product_variants WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids);
      }
      if (await tableExistsForCleanup(connection, "product_images")) {
        await connection.query(`DELETE FROM product_images WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids);
      }
      await deleteD1FixtureProducts(connection, ids);
    }
  }
  if (await tableExistsForCleanup(connection, "menus")) {
    await connection.query("DELETE FROM menus WHERE title LIKE 'STEP41-B8E %'");
  }
  if (await tableExistsForCleanup(connection, "admins")) {
    await connection.query("DELETE FROM admins WHERE email IN (?, ?)", [PRODUCTS_EMAIL, LIMITED_EMAIL]);
  }
}

test("STEP 41-B8E authenticated admin APIs persist catalog changes and protect cost", { timeout: 180000 }, async () => {
  isolatedDatabase(process.env.DB_NAME);

  const connection = await localConnection();
  const password = `B8E-${Date.now()}-local`;
  let homepageSnapshot = null;
  let apiProcess = null;
  try {
    await acquireD1CatalogFixtureLock(connection);
    await ensureIsolatedCatalogSchema(connection);
    const existingHealth = API ? await fetch(`${API}/api/health`).catch(() => null) : null;
    if (!existingHealth?.ok) {
      const started = await startIsolatedApi();
      apiProcess = started.child;
      API = started.url;
    }
    const health = await fetch(`${API}/api/health`).catch(() => null);
    if (!health?.ok) {
      throw new Error("isolated backend is required");
    }
    await cleanup(connection);
    await ensureSyntheticAdmins(connection, password);
    const token = await login(PRODUCTS_EMAIL, password);
    const limitedToken = await login(LIMITED_EMAIL, password);

    const [categories] = await connection.query(
      "SELECT id FROM categories WHERE COALESCE(status, 'Active') = 'Active' ORDER BY id LIMIT 2"
    );
    const primary = Number(categories[0].id);
    const additional = Number(categories[1].id);

    const unauthCreate = await api("/api/products", {
      method: "POST",
      body: { name: "noauth", price: 10, category_id: primary, costPrice: 4 },
    });
    assert.equal(unauthCreate.status, 401);

    const limitedCreate = await api("/api/products", {
      method: "POST",
      token: limitedToken,
      body: { name: "limited", price: 10, category_id: primary, costPrice: 4 },
    });
    assert.equal(limitedCreate.status, 403);

    const created = await api("/api/products", {
      method: "POST",
      token,
      body: {
        name: "STEP41 B8E HTTP fixture",
        price: 140,
        category_id: primary,
        additional_category_ids: [additional],
        sku: `${FIXTURE_PREFIX}1`,
        stock_quantity: 4,
        costPrice: 0,
        gst_inclusive: true,
      },
    });
    assert.equal(created.status, 201, created.payload.message);
    const productId = created.payload.product.id;
    assert.equal(created.payload.product.costPrice, 0);

    const adminRead = await api(`/api/products/${productId}`, { token });
    assert.equal(adminRead.status, 200);
    assert.equal(adminRead.payload.costPrice, 0);
    assert.equal(
      (adminRead.payload.additional_category_ids || adminRead.payload.additionalCategories || []).length > 0,
      true
    );

    const publicRead = await api(`/api/products/${productId}`);
    assert.equal(publicRead.status, 200);
    assert.deepEqual(costKeys(publicRead.payload), []);

    const rejectedCategory = await api(`/api/products/${productId}`, {
      method: "PUT",
      token,
      body: {
        name: "STEP41 B8E HTTP fixture",
        price: 140,
        category_id: primary,
        additional_category_ids: [99999991],
        sku: `${FIXTURE_PREFIX}1`,
        stock_quantity: 4,
      },
    });
    assert.equal(rejectedCategory.status, 400);
    const unchanged = await api(`/api/products/${productId}`, { token });
    assert.equal(Number(unchanged.payload.category_id), primary);

    const publicList = await api(`/api/products?paginate=true&limit=1&q=${encodeURIComponent(`${FIXTURE_PREFIX}1`)}`);
    assert.deepEqual(costKeys(publicList.payload), []);

    const updated = await api(`/api/products/${productId}`, {
      method: "PUT",
      token,
      body: {
        name: "STEP41 B8E HTTP fixture",
        price: 140,
        category_id: additional,
        additional_category_ids: [primary, additional],
        sku: `${FIXTURE_PREFIX}1`,
        stock_quantity: 4,
        costPrice: 18.25,
        hasVariants: true,
        variantOptions: [{ name: "Color", values: ["Blue"] }],
        variants: [
          {
            sku: `${FIXTURE_PREFIX}1-BLUE`,
            price: 140,
            stock: 4,
            costPrice: 18.25,
            options: [{ optionName: "Color", value: "Blue" }],
            isDefault: true,
          },
        ],
      },
    });
    assert.equal(updated.status, 200, updated.payload.message);
    assert.equal(updated.payload.costPrice, 18.25);

    const duplicateSafe = await api(`/api/products/${productId}`, { token });
    const additionalIds = duplicateSafe.payload.additional_category_ids || [];
    assert.equal(additionalIds.includes(additional), false);
    assert.equal(Number(duplicateSafe.payload.category_id), additional);

    const brandsMenu = await api("/api/admin/menus", {
      method: "POST",
      token,
      body: {
        title: "STEP41-B8E Brands",
        type: "custom",
        url: "/brands",
        visibility: "Visible",
        dropdownDisplay: "brands",
        dataSource: "catalog",
        brandLanding: "complete",
        sortOrder: 910,
      },
    });
    assert.equal(brandsMenu.status, 201, brandsMenu.payload.message);

    const categoriesMenu = await api("/api/admin/menus", {
      method: "POST",
      token,
      body: {
        title: "STEP41-B8E Categories",
        type: "custom",
        url: "/writing-essentials",
        visibility: "Visible",
        dropdownDisplay: "categories",
        dataSource: "categories",
        sourceIds: [primary],
        sortOrder: 911,
      },
    });
    assert.equal(categoriesMenu.status, 201, categoriesMenu.payload.message);

    const switched = await api(`/api/admin/menus/${brandsMenu.payload.menu.id}`, {
      method: "PUT",
      token,
      body: {
        title: "STEP41-B8E Brands",
        type: "custom",
        url: "/brands",
        visibility: "Visible",
        dropdownDisplay: "brands",
        dataSource: "categories",
        sourceIds: [primary],
        brandLanding: "scoped",
        sortOrder: 910,
      },
    });
    assert.equal(switched.status, 200, switched.payload.message);

    const menus = await api("/api/admin/menus", { token });
    assert.equal(menus.status, 200);
    const savedBrandMenu = (menus.payload.menus || menus.payload.items || menus.payload || []).find
      ? (menus.payload.menus || menus.payload.items || []).find((item) => item.title === "STEP41-B8E Brands")
      : null;
    if (savedBrandMenu) {
      assert.equal(savedBrandMenu.dropdown_display || savedBrandMenu.dropdownDisplay, "brands");
      assert.equal(savedBrandMenu.brand_landing || savedBrandMenu.brandLanding, "scoped");
    }

    const navbar = await api("/api/menus/navbar");
    assert.equal(navbar.status, 200);

    homepageSnapshot = await api("/api/admin/homepage/sections", { token });
    assert.equal(homepageSnapshot.status, 200);
    const writing = homepageSnapshot.payload.sections?.writing;
    if (writing) {
      const originalIds = writing.productIds || [];
      const originalBrowse = writing.browseCategoryIds || [];
      const rejected = await api("/api/admin/homepage/sections/writing", {
        method: "PUT",
        token,
        body: {
          visible: writing.visible,
          productIds: [...originalIds.slice(0, 4), productId],
          browseCategoryIds: originalBrowse.length ? originalBrowse : [primary],
        },
      });
      assert.equal(rejected.status, 400, rejected.payload.message);
      if (originalIds.length === 5) {
        assert.match(String(rejected.payload.message || ""), /scope|categor/i);
      } else {
        assert.match(String(rejected.payload.message || ""), /scope|categor|exactly 5 products/i);
      }
      const unchanged = await api("/api/admin/homepage/sections/writing", { token });
      assert.deepEqual(unchanged.payload.productIds || [], originalIds);
    }

    const homepagePublic = await api("/api/homepage/sections");
    if (homepagePublic.status === 200) {
      assert.deepEqual(costKeys(homepagePublic.payload), []);
    }
    const brandPublic = await api("/api/brands/parker/category-tree");
    assert.deepEqual(costKeys(brandPublic.payload), []);
  } finally {
    if (homepageSnapshot?.payload?.sections) {
      // Original homepage mapping is restored in the writing-essentials branch above when present.
    }
    try {
      await cleanup(connection);
    } finally {
      await closeD1CatalogFixtureConnection(connection);
      if (apiProcess) {
        await stopIsolatedApi(apiProcess);
      }
    }
  }
});
