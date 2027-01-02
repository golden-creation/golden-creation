import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import bcrypt from "bcrypt";
import mysql from "mysql2/promise";
import fs from "node:fs";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import {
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
const OWNER_EMAIL = "step43r5e-owner@goldencreation.test";
const STAFF_EMAIL = "step43r5e-staff@goldencreation.test";
const PASSWORD = `S43R5E-${Date.now()}`;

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

test("R5-E authenticated Google Sheets gates on isolated historical schema", { timeout: 180000 }, async (t) => {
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
    await ensureD1CatalogSchema(db, ["R5E Category A", "r5e-category-a", "R5E Category B", "r5e-category-b"]);
    await ensureHistoricalInventoryFixtureSchema(db, HTTP_DB);
    const hash = await bcrypt.hash(PASSWORD, 10);
    await db.query(
      `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
       VALUES ('R5E Owner', ?, ?, 'Super Admin', 'Active', ?, 0),
              ('R5E Staff', ?, ?, 'Staff', 'Active', ?, 0)`,
      [OWNER_EMAIL, hash, JSON.stringify(["dashboard", "inventory"]), STAFF_EMAIL, hash, JSON.stringify(["dashboard", "inventory"])]
    );
    const [adminRows] = await db.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [OWNER_EMAIL]);
    await db.query(
      `INSERT INTO products (sku, name, price, image, stock_quantity, status)
       VALUES ('43R5E-HTTP', 'R5E HTTP product', 10, '', 9.000000, 'Active')`
    );
    const [products] = await db.query("SELECT id FROM products WHERE sku = '43R5E-HTTP' LIMIT 1");
    await seedHistoricalInventoryFixture(db, {
      productId: products[0].id,
      adminId: adminRows[0].id,
      sku: "43R5E-HTTP",
    });
    const [beforeStock] = await db.query("SELECT stock_quantity FROM products WHERE sku = '43R5E-HTTP'");

    listenPort = inventoryIsolatedListenPort();
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(listenPort),
        DB_NAME: HTTP_DB,
        JWT_SECRET: process.env.JWT_SECRET || "step43r5e-isolated-jwt-secret",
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

    const unauthenticated = await api(base, "/api/admin/inventory/sheets/test-connection", { method: "POST", body: {} });
    assert.equal(unauthenticated.status, 401);

    const staffLogin = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: STAFF_EMAIL, password: PASSWORD }),
    });
    const staffToken = (await staffLogin.json()).token;
    const staffFoundation = await api(base, "/api/admin/inventory/sheets", { token: staffToken });
    assert.equal(staffFoundation.status, 200, staffFoundation.payload.message);
    assert.equal(staffFoundation.payload.ownerControls, false);
    assert.equal(staffFoundation.payload.isolatedFakeControls, true);
    assert.equal(staffFoundation.payload.liveExecution, false);
    assert.equal(staffFoundation.payload.credentialsExposed, false);
    assert.equal(JSON.stringify(staffFoundation.payload).includes("PRIVATE KEY"), false);
    const staffTest = await api(base, "/api/admin/inventory/sheets/test-connection", { token: staffToken, method: "POST", body: {} });
    assert.equal(staffTest.status, 403);

    const ownerLogin = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: OWNER_EMAIL, password: PASSWORD }),
    });
    const ownerToken = (await ownerLogin.json()).token;
    const ownerFoundation = await api(base, "/api/admin/inventory/sheets", { token: ownerToken });
    assert.equal(ownerFoundation.status, 200, ownerFoundation.payload.message);
    assert.equal(ownerFoundation.payload.ownerControls, true);
    assert.equal((ownerFoundation.payload.structure || []).length, 10);
    assert.equal(ownerFoundation.payload.schedulerEnabled, false);
    const missing = await api(base, "/api/admin/inventory/sheets/test-connection", { token: ownerToken, method: "POST", body: {} });
    assert.equal(missing.status, 422, missing.payload.message);
    const initialize = await api(base, "/api/admin/inventory/sheets/initialize", {
      token: ownerToken,
      method: "POST",
      body: { confirm: true, apply: false },
    });
    assert.equal(initialize.status, 422, initialize.payload.message);
    const fakeSeed = await api(base, "/api/admin/inventory/sheets/fake-seed", {
      token: ownerToken,
      method: "POST",
      body: {
        spreadsheetId: "fake-gc-inventory",
        worksheetId: "shop_physical",
        worksheetKey: "shop_physical",
        rows: [{ "Item Code": "43R5E-HTTP", Quantity: 2 }],
      },
    });
    assert.equal(fakeSeed.status, 200, fakeSeed.payload.message);
    const preview = await api(base, "/api/admin/inventory/sheets/preview", {
      token: ownerToken,
      method: "POST",
      body: {
        spreadsheetId: "fake-gc-inventory",
        worksheetKey: "shop_physical",
        worksheetId: "shop_physical",
        mapping: { itemCode: "Item Code", quantity: "Quantity" },
      },
    });
    assert.equal(preview.status, 409, preview.payload.message);
    const gates = await api(base, "/api/admin/inventory/gates", { token: ownerToken });
    assert.equal(gates.payload.googleSheetsLive, false);
    assert.equal(gates.payload.googleSheetsScheduler, false);
    assert.equal(gates.payload.websiteSyncProduction, false);
    assert.equal(gates.payload.registerPostingEnabled, false);
    assert.equal(gates.payload.warehouseApplyEnabled, false);
    const [afterStock] = await db.query("SELECT stock_quantity FROM products WHERE sku = '43R5E-HTTP'");
    assert.equal(Number(afterStock[0].stock_quantity), Number(beforeStock[0].stock_quantity));
    const [previewTable] = await db.query("SHOW TABLES LIKE 'inventory_import_previews'");
    assert.equal(previewTable.length, 0);
    const [sheetTable] = await db.query("SHOW TABLES LIKE 'inventory_sheet_configs'");
    assert.equal(sheetTable.length, 0);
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
