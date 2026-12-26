import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import bcrypt from "bcrypt";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { ensureInventorySheetPersistenceSchema } from "../scripts/inventory-sheet-persistence-schema.js";
import {
  ensureHistoricalCatalogFixture,
  ensureHistoricalInventoryFixtureSchema,
  seedHistoricalInventoryFixture,
} from "../scripts/inventory-historical-fixture.js";
import { ensureD1CatalogSchema } from "./d1-catalog-fixture.js";
import {
  inventoryIsolatedListenPort,
  inventoryIsolatedServerEnv,
  stopIsolatedApi,
  waitForListenPort,
  waitForOwnedHealth,
} from "./isolated-admin-api-runtime.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const HTTP_DB = "gc_ci";
const OWNER_EMAIL = "step45final-owner@goldencreation.test";
const PASSWORD = `S45F-${Date.now()}`;

async function rootPassword(port) {
  if (Number(port) === 3312) {
    return fs.readFileSync("D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt", "utf8").trim();
  }
  return "";
}

async function addColumnIfMissing(connection, table, column, definition) {
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (Number(rows[0]?.n || 0) === 0) {
    await connection.query(`ALTER TABLE \`${table}\` ADD COLUMN ${definition}`);
  }
}

async function api(base, pathName, { token, method = "GET", body } = {}) {
  const response = await fetch(`${base}${pathName}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, payload };
}

test("STEP45-FINAL HTTP dashboard and website preview stay evidence-only", { timeout: 180000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const port = Number(process.env.DB_PORT);
  const host = process.env.DB_HOST || "127.0.0.1";
  const root = await mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password: await rootPassword(port) });
  await root.query(`DROP DATABASE IF EXISTS \`${HTTP_DB}\``);
  await root.query(`CREATE DATABASE \`${HTTP_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await root.query(`GRANT ALL PRIVILEGES ON \`${HTTP_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
  await root.query(`GRANT ALL PRIVILEGES ON \`${HTTP_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
  await root.end();

  process.env.DB_NAME = HTTP_DB;
  process.env.DB_HOST = host;
  process.env.GC_ISOLATED_TEST = "true";
  const db = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host,
    port,
    user: process.env.DB_USER || "gc_ci_user",
    password: process.env.DB_PASSWORD || "gc-ci-local-only",
    database: refuseInventorySchemaTarget(HTTP_DB),
  });

  let child;
  let listenPort;
  try {
    await ensureD1CatalogSchema(db, ["45F Category A", "45f-category-a", "45F Category B", "45f-category-b"]);
    await ensureHistoricalCatalogFixture(db, HTTP_DB);
    await ensureHistoricalInventoryFixtureSchema(db, HTTP_DB);
    await addColumnIfMissing(db, "admins", "permissions", "permissions TEXT NULL");
    await addColumnIfMissing(db, "admins", "two_factor_enabled", "two_factor_enabled TINYINT(1) NOT NULL DEFAULT 0");
    await addColumnIfMissing(db, "admins", "phone", "phone VARCHAR(30) NULL");
    await addColumnIfMissing(db, "admins", "profile_image", "profile_image VARCHAR(255) NULL");
    const hash = await bcrypt.hash(PASSWORD, 10);
    await db.query(
      `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
       VALUES ('45F Owner', ?, ?, 'Super Admin', 'Active', ?, 0)`,
      [OWNER_EMAIL, hash, JSON.stringify(["dashboard", "inventory", "inventory_approve"])]
    );
    const [adminRows] = await db.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [OWNER_EMAIL]);
    await db.query(
      "INSERT INTO products (sku, name, image, stock_quantity, inventory_imported) VALUES ('45F-HTTP', 'Safe item', '', 9.000000, 0)"
    );
    const [products] = await db.query("SELECT id FROM products WHERE sku = '45F-HTTP'");
    await seedHistoricalInventoryFixture(db, { productId: products[0].id, adminId: adminRows[0].id, sku: "45F-HTTP" });
    await ensureInventorySheetPersistenceSchema(db);

    listenPort = inventoryIsolatedListenPort();
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(listenPort),
        DB_NAME: HTTP_DB,
        JWT_SECRET: process.env.JWT_SECRET || "step45final-isolated-jwt-secret",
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

    const unauthenticated = await api(base, "/api/admin/inventory/reconciliation?q=45F-HTTP");
    assert.equal(unauthenticated.status, 401);
    const login = await api(base, "/api/admin/login", { method: "POST", body: { email: OWNER_EMAIL, password: PASSWORD } });
    assert.equal(login.status, 200, login.payload.message);
    const token = login.payload.token;

    const dashboard = await api(base, "/api/admin/inventory/reconciliation?q=45F-HTTP", { token });
    assert.equal(dashboard.status, 200, dashboard.payload.message);
    assert.equal(dashboard.payload.readOnly, true);
    assert.equal(dashboard.payload.currentBusyStockReadable, false);
    assert.equal(dashboard.payload.shopPhysicalFromBusyMinusWarehouse, false);

    const preview = await api(base, "/api/admin/inventory/website-sync/preview", { token, method: "POST", body: { q: "45F-HTTP" } });
    assert.equal(preview.status, 200, preview.payload.message);
    assert.equal(preview.payload.previewOnly, true);
    assert.equal(preview.payload.websiteStockChanged, false);
    assert.equal((preview.payload.lines || []).every((line) => line.proposedWebsiteStock == null && line.proposed_website_stock == null), true);

    const apply = await api(base, "/api/admin/inventory/website-sync/1/apply", { token, method: "POST", body: {} });
    assert.equal(apply.status >= 400, true);

    const direct = await api(base, `/api/admin/inventory/products/${products[0].id}/stock`, {
      token,
      method: "PUT",
      body: { bucket: "website", mode: "set", stockOnHand: 3, reason: "direct write" },
    });
    assert.equal(direct.status, 409);
    const [stock] = await db.query("SELECT stock_quantity FROM products WHERE sku = '45F-HTTP'");
    assert.equal(Number(stock[0].stock_quantity), 9);
  } finally {
    await stopIsolatedApi(child, listenPort).catch(() => {});
    await db.end();
  }
});
