import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import bcrypt from "bcrypt";
import ExcelJS from "exceljs";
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
const OWNER_EMAIL = "step45c-owner@goldencreation.test";
const STAFF_EMAIL = "step45c-staff@goldencreation.test";
const PASSWORD = `S45C-${Date.now()}`;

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
      ...(body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}),
    },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json().catch(() => ({}))
    : await response.arrayBuffer();
  return { status: response.status, payload };
}

async function upload(base, pathName, token, buffer, fileName, fields = {}) {
  const form = new FormData();
  form.append("file", new Blob([buffer]), fileName);
  for (const [key, value] of Object.entries(fields)) form.append(key, String(value));
  return api(base, pathName, { token, method: "POST", body: form });
}

async function login(base, email) {
  const response = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const payload = await response.json().catch(() => ({}));
  assert.equal(response.status, 200, payload.message || `login failed for ${email}`);
  return payload.token;
}

async function registerWorkbook({ billNo = "P-HTTP-1", voucherType = "Purchase", lineId = "1", date = "2026-12-21" } = {}) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Register");
  sheet.addRow(["Date", "Bill No", "Item code", "Qty", "Unit", "Material centre", "Voucher line", "Voucher type"]);
  sheet.addRow([date, billNo, "45C-SAFE", "10", "Pcs.", "Main Store", lineId, voucherType]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test("STEP45-C HTTP routes preview, stage, approve and keep posting off", { timeout: 180000 }, async (t) => {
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
    await ensureD1CatalogSchema(db, ["45C Category A", "45c-category-a", "45C Category B", "45c-category-b"]);
    await ensureHistoricalCatalogFixture(db, HTTP_DB);
    await ensureHistoricalInventoryFixtureSchema(db, HTTP_DB);
    await addColumnIfMissing(db, "admins", "permissions", "permissions TEXT NULL");
    await addColumnIfMissing(db, "admins", "two_factor_enabled", "two_factor_enabled TINYINT(1) NOT NULL DEFAULT 0");
    await addColumnIfMissing(db, "admins", "phone", "phone VARCHAR(30) NULL");
    await addColumnIfMissing(db, "admins", "profile_image", "profile_image VARCHAR(255) NULL");
    const hash = await bcrypt.hash(PASSWORD, 10);
    await db.query(
      `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
       VALUES ('45C Owner', ?, ?, 'Super Admin', 'Active', ?, 0),
              ('45C Staff', ?, ?, 'Staff', 'Active', ?, 0)`,
      [
        OWNER_EMAIL, hash, JSON.stringify(["dashboard", "inventory", "inventory_approve"]),
        STAFF_EMAIL, hash, JSON.stringify(["dashboard", "inventory"]),
      ]
    );
    const [adminRows] = await db.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [OWNER_EMAIL]);
    await db.query(
      "INSERT INTO products (sku, name, image, stock_quantity, inventory_imported) VALUES ('45C-SAFE', 'Safe item', '', 9.000000, 0)"
    );
    const [products] = await db.query("SELECT id FROM products WHERE sku = '45C-SAFE'");
    await seedHistoricalInventoryFixture(db, { productId: products[0].id, adminId: adminRows[0].id, sku: "45C-SAFE" });
    await ensureInventorySheetPersistenceSchema(db);
    await db.query(
      "INSERT INTO orders (order_number, sequential_order_no, order_status, payment_status, physical_stock_deducted_at) VALUES ('GC-HTTP-1', '9001', 'Paid', 'Paid', NOW())"
    );
    const [orderRows] = await db.query("SELECT id FROM orders WHERE order_number = 'GC-HTTP-1'");
    await db.query(
      "INSERT INTO order_items (order_id, product_id, product_name, quantity, price, line_total, variant_sku) VALUES (?, ?, 'Safe item', 1, 10, 10, '45C-SAFE')",
      [orderRows[0].id, products[0].id]
    );
    await db.query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES ('BVS-45CHTTP000000000000000000000000', 'busy-verified-snapshot', 'busy_verified_snapshot', 1, 1, 0, 0, 'busy_snapshot_approved', 1, ?, ?)`,
      [adminRows[0].id, JSON.stringify({ snapshotDate: "2026-12-19", coverage: "full" })]
    );

    listenPort = inventoryIsolatedListenPort();
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(listenPort),
        DB_NAME: HTTP_DB,
        JWT_SECRET: process.env.JWT_SECRET || "step45c-isolated-jwt-secret",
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

    const unauthenticated = await api(base, "/api/admin/inventory/busy-api/status");
    assert.equal(unauthenticated.status, 401);
    const unauthenticatedHistory = await api(base, "/api/admin/inventory/busy-transactions/history");
    assert.equal(unauthenticatedHistory.status, 401);
    const ownerToken = await login(base, OWNER_EMAIL);
    const staffToken = await login(base, STAFF_EMAIL);
    const status = await api(base, "/api/admin/inventory/busy-api/status", { token: ownerToken });
    assert.equal(status.status, 200, status.payload.message);
    assert.equal(status.payload.documentationPending, true);
    assert.equal(status.payload.networkEnabled, false);

    const workbook = await registerWorkbook();
    const inspect = await upload(base, "/api/admin/inventory/busy-transactions/inspect", ownerToken, workbook, "purchase-register.xlsx");
    assert.equal(inspect.status, 200, inspect.payload.message);
    const preview = await upload(base, "/api/admin/inventory/busy-transactions/preview", ownerToken, workbook, "purchase-register.xlsx", {
      importType: "purchase",
      worksheetName: "Register",
      headerRow: 1,
    });
    assert.equal(preview.status, 200, preview.payload.message);
    assert.equal(preview.payload.postingEnabled, false);
    assert.equal(preview.payload.transactions[0].status, "eligible");

    const staged = await upload(base, "/api/admin/inventory/busy-transactions/stage", ownerToken, workbook, "purchase-register.xlsx", {
      importType: "purchase",
      worksheetName: "Register",
      headerRow: 1,
    });
    assert.equal(staged.status, 200, staged.payload.message);
    const staffApprove = await api(base, `/api/admin/inventory/busy-transactions/${staged.payload.batch.id}/approve`, {
      token: staffToken,
      method: "POST",
      body: {},
    });
    assert.equal(staffApprove.status, 403);
    const approved = await api(base, `/api/admin/inventory/busy-transactions/${staged.payload.batch.id}/approve`, {
      token: ownerToken,
      method: "POST",
      body: {},
    });
    assert.equal(approved.status, 200, approved.payload.message);
    assert.equal(approved.payload.batch.status, "txn_batch_approved");
    const simulated = await api(base, `/api/admin/inventory/busy-transactions/${staged.payload.batch.id}/simulate`, {
      token: ownerToken,
      method: "POST",
      body: {},
    });
    assert.equal(simulated.status, 200, simulated.payload.message);
    assert.equal(simulated.payload.postingEnabled, false);
    const report = await api(base, `/api/admin/inventory/busy-transactions/${staged.payload.batch.id}/report`, { token: ownerToken });
    assert.equal(report.status, 200);
    const exceptions = await api(base, `/api/admin/inventory/busy-transactions/${staged.payload.batch.id}/report?exceptions=1`, { token: ownerToken });
    assert.equal(exceptions.status, 200);
    const history = await api(base, "/api/admin/inventory/busy-transactions/history?importType=purchase", { token: ownerToken });
    assert.equal(history.status, 200, history.payload.message);
    assert.equal((history.payload.history || []).length >= 1, true);
    const loaded = await api(base, `/api/admin/inventory/busy-transactions/${staged.payload.batch.id}`, { token: ownerToken });
    assert.equal(loaded.status, 200, loaded.payload.message);
    const duplicate = await upload(base, "/api/admin/inventory/busy-transactions/stage", ownerToken, workbook, "purchase-register.xlsx", {
      importType: "purchase",
      worksheetName: "Register",
      headerRow: 1,
    });
    assert.equal(duplicate.status, 409);
    const salesPreview = await upload(
      base,
      "/api/admin/inventory/busy-transactions/preview",
      ownerToken,
      await registerWorkbook({ billNo: "GC-HTTP-1", voucherType: "Sale", lineId: "1" }),
      "sales-register.xlsx",
      { importType: "sales", worksheetName: "Register", headerRow: 1 }
    );
    assert.equal(salesPreview.status, 200, salesPreview.payload.message);
    assert.equal(salesPreview.payload.transactions[0].saleSource, "website");
    assert.equal(salesPreview.payload.transactions[0].status, "already_accounted");
    const genuinePath = path.resolve(here, "../../inputs/busy-original/sale register 16 12 to 21 12.xlsx");
    const genuine = fs.readFileSync(genuinePath);
    const genuineInspect = await upload(base, "/api/admin/inventory/busy-transactions/inspect", ownerToken, genuine, "sale-register.xlsx");
    assert.equal(genuineInspect.status, 200, genuineInspect.payload.message);
    const genuineSheet = (genuineInspect.payload.worksheets || []).find((sheet) => !sheet.incompleteFinancialSheet) || genuineInspect.payload.worksheets[0];
    const genuineSuggestion = (genuineSheet.headerSuggestions || []).find((item) => item.mapping?.itemCode) || genuineSheet.headerSuggestions[0];
    const genuinePreview = await upload(base, "/api/admin/inventory/busy-transactions/preview", ownerToken, genuine, "sale-register.xlsx", {
      importType: "sales",
      worksheetName: genuineSheet.name,
      headerRow: genuineSuggestion.headerRow,
      mapping: JSON.stringify(genuineSuggestion.mapping || {}),
    });
    assert.equal(genuinePreview.status, 200, genuinePreview.payload.message);
    assert.equal(genuinePreview.payload.postingEnabled, false);
    assert.equal((genuinePreview.payload.transactions || []).every((row) => row.postingBlocked === true && row.status !== "eligible"), true);
    const fakePreview = await api(base, "/api/admin/inventory/busy-transactions/preview-api", {
      token: ownerToken,
      method: "POST",
      body: {
        source: "busy_api_fake",
        importType: "purchase",
        fakePages: {
          purchaseRegister: [{
            records: [{
              transactionType: "purchase",
              itemCode: "45C-SAFE",
              voucherNo: "P-HTTP-API",
              voucherLineId: "21",
              voucherDate: "2026-12-23",
              quantity: "5",
              uom: "Pcs.",
              materialCentre: "Main Store",
            }],
          }],
        },
      },
    });
    assert.equal(fakePreview.status, 200, fakePreview.payload.message);
    assert.equal(fakePreview.payload.source, "busy_api_fake");
    assert.equal(fakePreview.payload.transactions[0].conversion.inventoryQuantity, "5.000000");
    const fakeStage = await api(base, "/api/admin/inventory/busy-transactions/stage-api", {
      token: ownerToken,
      method: "POST",
      body: {
        source: "busy_api_fake",
        importType: "purchase",
        fakePages: {
          purchaseRegister: [{
            records: [{
              transactionType: "purchase",
              itemCode: "45C-SAFE",
              voucherNo: "P-HTTP-API-STAGE",
              voucherLineId: "22",
              voucherDate: "2026-12-24",
              quantity: "4",
              uom: "Pcs.",
              materialCentre: "Main Store",
            }],
          }],
        },
      },
    });
    assert.equal(fakeStage.status, 200, fakeStage.payload.message);
    assert.equal(fakeStage.payload.batch.status, "txn_batch_staged");
    assert.equal(fakeStage.payload.batch.postingEnabled, false);
    const latestReport = await api(base, "/api/admin/inventory/busy-transactions/report", { token: ownerToken });
    assert.equal(latestReport.status, 200);
    const staffReverse = await api(base, `/api/admin/inventory/busy-transactions/${staged.payload.batch.id}/reverse`, {
      token: staffToken,
      method: "POST",
      body: { reason: "staff cannot reverse" },
    });
    assert.equal(staffReverse.status, 403);
    const reversed = await api(base, `/api/admin/inventory/busy-transactions/${staged.payload.batch.id}/reverse`, {
      token: ownerToken,
      method: "POST",
      body: { reason: "evidence correction" },
    });
    assert.equal(reversed.status, 200, reversed.payload.message);
    assert.equal(reversed.payload.batch.status, "txn_batch_reversed");
    const [stock] = await db.query("SELECT stock_quantity FROM products WHERE sku = '45C-SAFE'");
    assert.equal(Number(stock[0].stock_quantity), 9);
  } finally {
    await stopIsolatedApi(child, listenPort).catch(() => {});
    await db.end();
  }
});
