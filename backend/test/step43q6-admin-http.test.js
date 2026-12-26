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
const Q6_HTTP_DB = "gc_ci";
const EMAIL = "step43q6-inventory@goldencreation.test";
const DENIED_EMAIL = "step43q6-denied@goldencreation.test";
const PASSWORD = `S43Q6-${Date.now()}`;
const genuineStock = path.resolve(here, "../../inputs/busy-original/GOLDEN CRE_StockStatus.xlsx");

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

test("Q6 authenticated admin HTTP gates on isolated historical schema", { timeout: 300000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const port = Number(process.env.DB_PORT);
  const host = process.env.DB_HOST || "127.0.0.1";
  const root = await mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password: await rootPassword(port) });
  await root.query(`DROP DATABASE IF EXISTS \`${Q6_HTTP_DB}\``);
  await root.query(`CREATE DATABASE \`${Q6_HTTP_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await root.query(`GRANT ALL PRIVILEGES ON \`${Q6_HTTP_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
  await root.query(`GRANT ALL PRIVILEGES ON \`${Q6_HTTP_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
  await root.end();

  process.env.DB_NAME = Q6_HTTP_DB;
  const db = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host,
    port,
    user: process.env.DB_USER || "gc_ci_user",
    password: process.env.DB_PASSWORD || "gc-ci-local-only",
    database: refuseInventorySchemaTarget(Q6_HTTP_DB),
    multipleStatements: false,
  });

  let child;
  let listenPort;
  try {
    await ensureD1CatalogSchema(db, ["Q6 Category A", "q6-category-a", "Q6 Category B", "q6-category-b"]);
    await ensureHistoricalInventoryFixtureSchema(db, Q6_HTTP_DB);
    const hash = await bcrypt.hash(PASSWORD, 10);
    await db.query(
      `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
       VALUES ('Q6 HTTP', ?, ?, 'Staff', 'Active', ?, 0),
              ('Q6 Denied', ?, ?, 'Staff', 'Active', ?, 0)`,
      [EMAIL, hash, JSON.stringify(["dashboard", "inventory"]), DENIED_EMAIL, hash, JSON.stringify(["dashboard"])]
    );
    const [adminRows] = await db.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [EMAIL]);
    await db.query(
      `INSERT INTO products (sku, name, price, image, stock_quantity, status)
       VALUES ('43Q6-HTTP', 'Q6 HTTP product', 10, '', 9.000000, 'Active')`
    );
    const [products] = await db.query("SELECT id FROM products WHERE sku = '43Q6-HTTP' LIMIT 1");
    const seeded = await seedHistoricalInventoryFixture(db, {
      productId: products[0].id,
      adminId: adminRows[0].id,
      sku: "43Q6-HTTP",
    });

    listenPort = inventoryIsolatedListenPort();
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(listenPort),
        DB_NAME: Q6_HTTP_DB,
        JWT_SECRET: process.env.JWT_SECRET || "step43q6-isolated-jwt-secret",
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
    const unauthenticatedWrite = await api(base, "/api/admin/inventory/btc/open", { method: "POST", body: {} });
    assert.equal(unauthenticatedWrite.status, 401);

    const deniedLogin = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: DENIED_EMAIL, password: PASSWORD }),
    });
    const deniedPayload = await deniedLogin.json();
    assert.equal(deniedLogin.status, 200, deniedPayload.message || "denied login failed");
    const denied = await api(base, "/api/admin/inventory/reconciliation", { token: deniedPayload.token });
    assert.equal(denied.status, 403);

    const login = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    const loginPayload = await login.json();
    assert.equal(login.status, 200, loginPayload.message || "login failed");
    const token = loginPayload.token;

    const dashboard = await api(base, "/api/admin/inventory/reconciliation?q=43Q6-HTTP&limit=10", { token });
    assert.equal(dashboard.status, 200, dashboard.payload.message);
    assert.equal(dashboard.payload.readOnly, true);
    assert.equal((dashboard.payload.missingEvidence || []).includes("recovered accounting voucher schema compatibility"), false);

    const btc = await api(base, "/api/admin/inventory/btc/cases", { token });
    assert.equal(btc.status, 200, btc.payload.message);
    assert.equal((btc.payload.cases || []).length, 1);
    const detail = await api(base, `/api/admin/inventory/btc/cases/${seeded.btcRecordId}`, { token });
    assert.equal(detail.status, 200, detail.payload.message);
    assert.equal(detail.payload.historical, true);
    assert.equal((detail.payload.audit || []).length, 2);

    const allocate = await api(base, `/api/admin/inventory/btc/cases/${seeded.btcRecordId}/allocations`, {
      token,
      method: "POST",
      body: { allocations: [] },
    });
    assert.equal(allocate.status, 409);
    const approve = await api(base, `/api/admin/inventory/btc/cases/${seeded.btcRecordId}/approve`, { token, method: "POST", body: {} });
    assert.equal([403, 409].includes(approve.status), true);
    const countDraft = await api(base, "/api/admin/inventory/counts/sessions", { token, method: "POST", body: { bucket: "shop", lines: [] } });
    assert.equal(countDraft.status, 409);
    const transfer = await api(base, "/api/admin/inventory/transfers", {
      token,
      method: "POST",
      body: { sourceBucket: "shop", destinationBucket: "warehouse", lines: [] },
    });
    assert.equal(transfer.status, 409);
    const websiteApply = await api(base, "/api/admin/inventory/website-sync/1/apply", { token, method: "POST", body: {} });
    assert.equal([403, 409].includes(websiteApply.status), true);
    const sheetsSave = await api(base, "/api/admin/inventory/sheets/config", {
      token,
      method: "POST",
      body: { spreadsheetId: "x", worksheetKey: "btc" },
    });
    assert.equal(sheetsSave.status, 409);

    const stockInspect = await upload(base, "/api/admin/inventory/busy-stock/inspect", token, genuineStock);
    assert.equal(stockInspect.status, 200, stockInspect.payload.message);
    const stockPreview = await upload(base, "/api/admin/inventory/busy-stock/preview", token, genuineStock, {
      worksheetName: stockInspect.payload.worksheets[0].name,
      headerRow: 7,
      snapshotDate: "2026-12-19",
    });
    assert.equal(stockPreview.status, 200, stockPreview.payload.message);
    assert.equal(stockPreview.payload.previewOnly, true);

    const [stock] = await db.query("SELECT stock_quantity FROM products WHERE sku = '43Q6-HTTP'");
    assert.equal(Number(stock[0].stock_quantity), 9);
    const [[btcCount]] = await db.query("SELECT COUNT(*) AS n FROM bill_to_cut_records");
    const [[historyCount]] = await db.query("SELECT COUNT(*) AS n FROM bill_to_cut_history");
    const [[voucherCount]] = await db.query("SELECT COUNT(*) AS n FROM accounting_vouchers");
    assert.equal(Number(btcCount.n), 1);
    assert.equal(Number(historyCount.n), 2);
    assert.equal(Number(voucherCount.n), 0);
    const [created] = await db.query(
      `SELECT TABLE_NAME AS name FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME IN ('inventory_item_map','inventory_reconciliation_cases','inventory_count_sessions')`
    );
    assert.equal(created.length, 0);
  } finally {
    if (child) await stopIsolatedApi(child, listenPort);
    await db.end();
    const cleanup = await mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password: await rootPassword(port) });
    await cleanup.query(`DROP DATABASE IF EXISTS \`${Q6_HTTP_DB}\``);
    await cleanup.query(`CREATE DATABASE \`${Q6_HTTP_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await cleanup.query(`GRANT ALL PRIVILEGES ON \`${Q6_HTTP_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
    await cleanup.query(`GRANT ALL PRIVILEGES ON \`${Q6_HTTP_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
    await cleanup.end();
  }
});
