import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import bcrypt from "bcrypt";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import {
  ensureHistoricalInventoryFixtureSchema,
  seedHistoricalInventoryFixture,
  seedHistoricalQ5SnapshotCases,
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
const Q5_HTTP_DB = "gc_ci";
const EMAIL = "step43q5-inventory@goldencreation.test";
const PASSWORD = `S43Q5-${Date.now()}`;
const genuineStock = path.resolve(here, "../../inputs/busy-original/GOLDEN CRE_StockStatus.xlsx");
const genuinePurchase = path.resolve(here, "../../inputs/busy-original/purchase register 16 12 to 21 12.xlsx");
const genuineSales = path.resolve(here, "../../inputs/busy-original/sale register 16 12 to 21 12.xlsx");
const genuineGodown = path.resolve(here, "../../inputs/busy-original/GODOWN EXCEL.xlsx");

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
      ...(body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
    },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, payload };
}

async function upload(base, pathName, token, filePath, fields = {}) {
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(filePath)]), path.basename(filePath));
  for (const [key, value] of Object.entries(fields)) form.append(key, String(value));
  return api(base, pathName, { token, method: "POST", body: form });
}

test("Q5 authenticated admin HTTP routes on isolated historical schema", { timeout: 300000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const port = Number(process.env.DB_PORT);
  const host = process.env.DB_HOST || "127.0.0.1";
  const root = await mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password: await rootPassword(port) });
  await root.query(`DROP DATABASE IF EXISTS \`${Q5_HTTP_DB}\``);
  await root.query(`CREATE DATABASE \`${Q5_HTTP_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await root.query(`GRANT ALL PRIVILEGES ON \`${Q5_HTTP_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
  await root.query(`GRANT ALL PRIVILEGES ON \`${Q5_HTTP_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
  await root.end();

  process.env.DB_NAME = Q5_HTTP_DB;
  const db = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host,
    port,
    user: process.env.DB_USER || "gc_ci_user",
    password: process.env.DB_PASSWORD || "gc-ci-local-only",
    database: refuseInventorySchemaTarget(Q5_HTTP_DB),
    multipleStatements: false,
  });

  let child;
  let listenPort;
  try {
    await ensureD1CatalogSchema(db, ["Q5 Category A", "q5-category-a", "Q5 Category B", "q5-category-b"]);
    await ensureHistoricalInventoryFixtureSchema(db, Q5_HTTP_DB);
    const hash = await bcrypt.hash(PASSWORD, 10);
    await db.query(
      `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
       VALUES ('Q5 HTTP', ?, ?, 'Staff', 'Active', ?, 0)`,
      [EMAIL, hash, JSON.stringify(["dashboard", "inventory"])]
    );
    const [adminRows] = await db.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [EMAIL]);
    await db.query(
      `INSERT INTO products (sku, name, price, image, stock_quantity, status)
       VALUES ('43Q5-HTTP', 'Q5 HTTP product', 10, '', 9.000000, 'Active')`
    );
    const [products] = await db.query("SELECT id FROM products WHERE sku = '43Q5-HTTP' LIMIT 1");
    const seeded = await seedHistoricalInventoryFixture(db, {
      productId: products[0].id,
      adminId: adminRows[0].id,
      sku: "43Q5-HTTP",
    });
    await seedHistoricalQ5SnapshotCases(db, {
      productId: products[0].id,
      sku: "43Q5-HTTP",
      configId: seeded.configId,
      adminId: adminRows[0].id,
    });

    listenPort = inventoryIsolatedListenPort();
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(listenPort),
        DB_NAME: Q5_HTTP_DB,
        JWT_SECRET: process.env.JWT_SECRET || "step43q5-isolated-jwt-secret",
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

    const login = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    const loginPayload = await login.json();
    assert.equal(login.status, 200, loginPayload.message || "login failed");
    const token = loginPayload.token;

    const dashboard = await api(base, "/api/admin/inventory/reconciliation?q=43Q5-HTTP&limit=10", { token });
    assert.equal(dashboard.status, 200, dashboard.payload.message);
    assert.equal(dashboard.payload.readOnly, true);
    assert.equal(dashboard.payload.currentBusyStockReadable, false);
    assert.equal(dashboard.payload.locationReviewRequired, true);
    const item = dashboard.payload.items.find((row) => row.itemCode === "43Q5-HTTP");
    assert.equal(Boolean(item), true);
    assert.equal(item.busyBookStock, null);
    assert.equal(item.countVerification, "Not Counted");
    assert.equal(item.reconciliationStatus, "red");

    const history = await api(base, "/api/admin/inventory/busy-stock/history", { token });
    assert.equal(history.status, 200, history.payload.message);
    assert.equal((history.payload.history || history.payload).length >= 5, true);

    const maps = await api(base, "/api/admin/inventory/busy-stock/item-maps", { token });
    assert.equal(maps.status, 200, maps.payload.message);
    const profiles = await api(base, "/api/admin/inventory/busy-stock/mapping-profiles", { token });
    assert.equal(profiles.status, 200, profiles.payload.message);
    assert.equal(Array.isArray(profiles.payload.profiles), true);

    const counts = await api(base, "/api/admin/inventory/counts/catalog?bucket=shop", { token });
    assert.equal(counts.status, 200, counts.payload.message);
    assert.equal((counts.payload.items || []).some((row) => row.recordedLabel === "Not Counted"), true);
    const warehouseCounts = await api(base, "/api/admin/inventory/counts/catalog?bucket=warehouse", { token });
    assert.equal(warehouseCounts.status, 200, warehouseCounts.payload.message);
    assert.equal((warehouseCounts.payload.items || []).some((row) => row.recordedLabel === "Not Counted"), true);

    const btc = await api(base, "/api/admin/inventory/btc/cases", { token });
    assert.equal(btc.status, 200, btc.payload.message);
    assert.equal((btc.payload.cases || []).length, 1);
    assert.equal(btc.payload.postingEnabled, false);

    const registers = await api(base, "/api/admin/inventory/busy-register/history", { token });
    assert.equal(registers.status, 200, registers.payload.message);

    const transfers = await api(base, "/api/admin/inventory/transfers", { token });
    assert.equal(transfers.status, 200, transfers.payload.message);
    assert.equal((transfers.payload.transfers || []).length, 1);

    const movements = await api(base, "/api/admin/inventory/movements", { token });
    assert.equal(movements.status, 200, movements.payload.message);
    const reports = await api(base, "/api/admin/inventory/reports?report=complete_reconciliation", { token });
    assert.equal(reports.status, 200, reports.payload.message);
    const missing = await api(base, "/api/admin/inventory/reports?report=missing_physical_count", { token });
    assert.equal(missing.status, 200, missing.payload.message);

    const website = await api(base, "/api/admin/inventory/website-sync", { token });
    assert.equal(website.status, 200, website.payload.message);
    const websitePreview = await api(base, "/api/admin/inventory/website-sync/preview", { token, method: "POST", body: {} });
    assert.equal(websitePreview.status, 200, websitePreview.payload.message);
    assert.equal(websitePreview.payload.previewOnly, true);

    const sheets = await api(base, "/api/admin/inventory/sheets", { token });
    assert.equal(sheets.status, 200, sheets.payload.message);
    assert.equal(sheets.payload.liveExecution, false);

    const adjustments = await api(base, "/api/admin/inventory/adjustments", { token });
    assert.equal(adjustments.status, 200, adjustments.payload.message);

    const gates = await api(base, "/api/admin/inventory/gates", { token });
    assert.equal(gates.status, 200);
    assert.equal(gates.payload.busyApiEnabled, false);
    assert.equal(gates.payload.registerPostingEnabled, false);
    assert.equal(gates.payload.genuineBusyConfirmEnabled, false);

    const stockInspect = await upload(base, "/api/admin/inventory/busy-stock/inspect", token, genuineStock);
    assert.equal(stockInspect.status, 200, stockInspect.payload.message);
    const stockPreview = await upload(base, "/api/admin/inventory/busy-stock/preview", token, genuineStock, {
      worksheetName: stockInspect.payload.worksheets[0].name,
      headerRow: 7,
      snapshotDate: "2026-12-19",
    });
    assert.equal(stockPreview.status, 200, stockPreview.payload.message);
    assert.equal(stockPreview.payload.previewOnly, true);
    const purchaseInspect = await upload(base, "/api/admin/inventory/busy-register/inspect", token, genuinePurchase);
    assert.equal(purchaseInspect.status, 200, purchaseInspect.payload.message);
    const purchasePreview = await upload(base, "/api/admin/inventory/busy-register/preview", token, genuinePurchase, {
      worksheetName: purchaseInspect.payload.worksheets[0].name,
      headerRow: 1,
      importType: "purchase",
    });
    assert.equal(purchasePreview.status, 200, purchasePreview.payload.message);
    assert.equal(purchasePreview.payload.previewOnly, true);
    assert.equal(purchasePreview.payload.postingEnabled, false);
    const salesInspect = await upload(base, "/api/admin/inventory/busy-register/inspect", token, genuineSales);
    assert.equal(salesInspect.status, 200, salesInspect.payload.message);
    const salesPreview = await upload(base, "/api/admin/inventory/busy-register/preview", token, genuineSales, {
      worksheetName: salesInspect.payload.worksheets[0].name,
      headerRow: 1,
      importType: "sales",
    });
    assert.equal(salesPreview.status, 200, salesPreview.payload.message);
    assert.equal(salesPreview.payload.previewOnly, true);
    assert.equal(salesPreview.payload.postingEnabled, false);
    const godownInspect = await upload(base, "/api/admin/inventory/godown/inspect", token, genuineGodown);
    assert.equal(godownInspect.status, 200, godownInspect.payload.message);
    const godownPreview = await upload(base, "/api/admin/inventory/godown/preview", token, genuineGodown, {
      worksheetName: "Products",
      headerRow: 1,
    });
    assert.equal(godownPreview.status, 200, godownPreview.payload.message);
    assert.equal(godownPreview.payload.operationalApplication, "not_applied");

    const [stock] = await db.query("SELECT stock_quantity FROM products WHERE sku = '43Q5-HTTP'");
    assert.equal(Number(stock[0].stock_quantity), 9);
  } finally {
    if (child) await stopIsolatedApi(child, listenPort);
    await db.end();
    const cleanup = await mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password: await rootPassword(port) });
    await cleanup.query(`DROP DATABASE IF EXISTS \`${Q5_HTTP_DB}\``);
    await cleanup.query(`CREATE DATABASE \`${Q5_HTTP_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await cleanup.query(`GRANT ALL PRIVILEGES ON \`${Q5_HTTP_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
    await cleanup.query(`GRANT ALL PRIVILEGES ON \`${Q5_HTTP_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
    await cleanup.end();
  }
});
