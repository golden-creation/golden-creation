import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import bcrypt from "bcrypt";
import mysql from "mysql2/promise";
import fs from "node:fs";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { ensureInventorySheetPersistenceSchema } from "../scripts/inventory-sheet-persistence-schema.js";
import {
  ensureHistoricalInventoryFixtureSchema,
  seedHistoricalInventoryFixture,
} from "../scripts/inventory-historical-fixture.js";
import { ensureD1CatalogSchema } from "./d1-catalog-fixture.js";
import { listCountCatalog } from "../services/physical-count.service.js";
import {
  inventoryIsolatedListenPort,
  inventoryIsolatedServerEnv,
  stopIsolatedApi,
  waitForListenPort,
  waitForOwnedHealth,
} from "./isolated-admin-api-runtime.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const HTTP_DB = "gc_ci";
const OWNER_EMAIL = "step43r6a-owner@goldencreation.test";
const STAFF_EMAIL = "step43r6a-staff@goldencreation.test";
const PASSWORD = `S43R6A-${Date.now()}`;

async function rootPassword(port) {
  if (Number(port) === 3312) {
    return fs.readFileSync("D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt", "utf8").trim();
  }
  return "";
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

test("R6-A historical catalog, sheet persistence, and population gates", { timeout: 180000 }, async (t) => {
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
    await ensureD1CatalogSchema(db, ["R6A Category A", "r6a-category-a", "R6A Category B", "r6a-category-b"]);
    await ensureHistoricalInventoryFixtureSchema(db, HTTP_DB);
    const hash = await bcrypt.hash(PASSWORD, 10);
    await db.query(
      `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
       VALUES ('R6A Owner', ?, ?, 'Super Admin', 'Active', ?, 0),
              ('R6A Staff', ?, ?, 'Staff', 'Active', ?, 0)`,
      [OWNER_EMAIL, hash, JSON.stringify(["dashboard", "inventory"]), STAFF_EMAIL, hash, JSON.stringify(["dashboard", "inventory"])]
    );
    const [adminRows] = await db.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [OWNER_EMAIL]);
    await db.query(
      `INSERT INTO products (sku, name, price, image, stock_quantity, status)
       VALUES ('43R6A-HTTP', 'R6A HTTP product', 10, '', 9.000000, 'Active')`
    );
    const [products] = await db.query("SELECT id FROM products WHERE sku = '43R6A-HTTP' LIMIT 1");
    await seedHistoricalInventoryFixture(db, {
      productId: products[0].id,
      adminId: adminRows[0].id,
      sku: "43R6A-HTTP",
    });
    await db.query(
      `INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level)
       VALUES (?, 'warehouse', 6.000000, 0, 0)
       ON DUPLICATE KEY UPDATE stock_on_hand = VALUES(stock_on_hand)`,
      [products[0].id]
    );
    const [beforeStock] = await db.query("SELECT stock_quantity FROM products WHERE sku = '43R6A-HTTP'");
    const query = async (sql, values = []) => {
      const [rows] = await db.query(sql, values);
      return rows;
    };
    const warehouseCatalog = await listCountCatalog(query, { bucket: "warehouse" });
    assert.equal(warehouseCatalog.items.some((item) => item.itemCode === "43R6A-HTTP"), true);
    assert.equal(warehouseCatalog.shopPhysicalFromBusyMinusWarehouse, false);
    const shopCatalog = await listCountCatalog(query, { bucket: "shop" });
    assert.equal(shopCatalog.items.length >= 1, true);

    const [sheetBefore] = await db.query("SHOW TABLES LIKE 'inventory_sheet_configs'");
    assert.equal(sheetBefore.length, 0);
    const applied = await ensureInventorySheetPersistenceSchema(db);
    const again = await ensureInventorySheetPersistenceSchema(db);
    assert.equal(applied.ready, true);
    assert.equal(again.ready, true);
    assert.equal(applied.duplicateLedgerCreated, false);
    const [transferTables] = await db.query("SHOW TABLES LIKE 'inventory_stock_transfers'");
    assert.equal(transferTables.length, 0);

    listenPort = inventoryIsolatedListenPort();
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(listenPort),
        DB_NAME: HTTP_DB,
        JWT_SECRET: process.env.JWT_SECRET || "step43r6a-isolated-jwt-secret",
        GOOGLE_SHEETS_CLIENT_EMAIL: "",
        GOOGLE_SHEETS_PRIVATE_KEY: "",
        GOOGLE_SHEETS_SPREADSHEET_ID: "",
        GOOGLE_SHEETS_LIVE: "false",
        GOOGLE_SHEETS_SCHEDULER: "false",
        GOOGLE_SHEETS_NETWORK: "false",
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
    listenPort = boundPort;
    await waitForOwnedHealth(child, boundPort);
    const base = `http://127.0.0.1:${boundPort}`;

    const ownerLogin = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: OWNER_EMAIL, password: PASSWORD }),
    });
    const ownerToken = (await ownerLogin.json()).token;
    const staffLogin = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: STAFF_EMAIL, password: PASSWORD }),
    });
    const staffToken = (await staffLogin.json()).token;
    const warehouseHttp = await api(base, "/api/admin/inventory/counts/catalog?bucket=warehouse", { token: ownerToken });
    assert.equal(warehouseHttp.status, 200, warehouseHttp.payload.message);
    assert.equal((warehouseHttp.payload.items || []).some((item) => item.itemCode === "43R6A-HTTP"), true);
    const staffPopulate = await api(base, "/api/admin/inventory/sheets/populate", {
      token: staffToken,
      method: "POST",
      body: { confirm: true, apply: false },
    });
    assert.equal(staffPopulate.status, 403);
    const missing = await api(base, "/api/admin/inventory/sheets/populate", {
      token: ownerToken,
      method: "POST",
      body: { confirm: true, apply: false },
    });
    assert.equal(missing.status, 422, missing.payload.message);
    const applyBlocked = await api(base, "/api/admin/inventory/sheets/populate", {
      token: ownerToken,
      method: "POST",
      body: { confirm: true, apply: true },
    });
    assert.equal([409, 422].includes(applyBlocked.status), true);
    const gates = await api(base, "/api/admin/inventory/gates", { token: ownerToken });
    assert.equal(gates.payload.googleSheetsLive, false);
    assert.equal(gates.payload.googleSheetsScheduler, false);
    assert.equal(gates.payload.websiteSyncProduction, false);
    const [afterStock] = await db.query("SELECT stock_quantity FROM products WHERE sku = '43R6A-HTTP'");
    assert.equal(Number(afterStock[0].stock_quantity), Number(beforeStock[0].stock_quantity));
  } finally {
    if (child) await stopIsolatedApi(child, listenPort);
    await db.end();
    const cleanup = await mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password: await rootPassword(port) });
    await cleanup.query(`DROP DATABASE IF EXISTS \`${HTTP_DB}\``);
    await cleanup.query(`CREATE DATABASE \`${HTTP_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await cleanup.query(`GRANT ALL PRIVILEGES ON \`${HTTP_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
    await cleanup.query(`GRANT ALL PRIVILEGES ON \`${HTTP_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
    await cleanup.end();
  }
});
