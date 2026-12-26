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
const EMAIL = "step43r4-inventory@goldencreation.test";
const DENIED_EMAIL = "step43r4-denied@goldencreation.test";
const PASSWORD = `S43R4-${Date.now()}`;
const genuineGodown = path.resolve(here, "../../inputs/busy-original/GODOWN EXCEL.xlsx");
const genuinePurchase = path.resolve(here, "../../inputs/busy-original/purchase register 16 12 to 21 12.xlsx");
const genuineSales = path.resolve(here, "../../inputs/busy-original/sale register 16 12 to 21 12.xlsx");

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
  const contentType = response.headers.get("content-type") || "";
  if (contentType.includes("application/json") || !response.ok) {
    const payload = await response.json().catch(() => ({}));
    return { status: response.status, payload, contentType, contentDisposition: response.headers.get("content-disposition") || "", buffer: null };
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    payload: {},
    contentType,
    contentDisposition: response.headers.get("content-disposition") || "",
    buffer,
  };
}

async function upload(base, pathName, token, filePath, fields = {}) {
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(filePath)]), path.basename(filePath));
  for (const [key, value] of Object.entries(fields)) {
    form.append(key, typeof value === "object" ? JSON.stringify(value) : String(value));
  }
  return api(base, pathName, { token, method: "POST", body: form });
}

async function readWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  return workbook;
}

test("R4 authenticated inventory corrections on isolated historical schema", { timeout: 300000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  if (![genuineGodown, genuinePurchase, genuineSales].every((file) => fs.existsSync(file))) {
    t.skip("Genuine BUSY workbooks are required");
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
    multipleStatements: false,
  });

  let child;
  let listenPort;
  try {
    await ensureD1CatalogSchema(db, ["R4 Category A", "r4-category-a", "R4 Category B", "r4-category-b"]);
    await ensureHistoricalInventoryFixtureSchema(db, HTTP_DB);
    const hash = await bcrypt.hash(PASSWORD, 10);
    await db.query(
      `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
       VALUES ('R4 HTTP', ?, ?, 'Staff', 'Active', ?, 0),
              ('R4 Denied', ?, ?, 'Staff', 'Active', ?, 0)`,
      [EMAIL, hash, JSON.stringify(["dashboard", "inventory"]), DENIED_EMAIL, hash, JSON.stringify(["dashboard"])]
    );
    const [adminRows] = await db.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [EMAIL]);
    await db.query(
      `INSERT INTO products (sku, name, price, image, stock_quantity, status)
       VALUES ('43R4-HTTP', 'R4 HTTP product', 10, '', 9.000000, 'Active')`
    );
    const [products] = await db.query("SELECT id FROM products WHERE sku = '43R4-HTTP' LIMIT 1");
    await seedHistoricalInventoryFixture(db, {
      productId: products[0].id,
      adminId: adminRows[0].id,
      sku: "43R4-HTTP",
    });

    listenPort = inventoryIsolatedListenPort();
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(listenPort),
        DB_NAME: HTTP_DB,
        JWT_SECRET: process.env.JWT_SECRET || "step43r4-isolated-jwt-secret",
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

    const unauthenticated = await api(base, "/api/admin/inventory/warehouse/correction", { method: "POST" });
    assert.equal(unauthenticated.status, 401);
    const deniedLogin = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: DENIED_EMAIL, password: PASSWORD }),
    });
    const deniedPayload = await deniedLogin.json();
    const denied = await api(base, "/api/admin/inventory/warehouse/correction", { token: deniedPayload.token, method: "POST" });
    assert.equal(denied.status, 403);

    const login = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    const loginPayload = await login.json();
    const token = loginPayload.token;
    assert.ok(token);

    const [beforeStock] = await db.query("SELECT stock_quantity FROM products WHERE sku = '43R4-HTTP'");
    const warehouseInspect = await upload(base, "/api/admin/inventory/warehouse/inspect", token, genuineGodown);
    assert.equal(warehouseInspect.status, 200, warehouseInspect.payload.message);
    const warehousePreview = await upload(base, "/api/admin/inventory/warehouse/preview", token, genuineGodown, {
      worksheetName: "Products",
      headerRow: 1,
    });
    assert.equal(warehousePreview.status, 200, warehousePreview.payload.message);
    assert.equal(warehousePreview.payload.operationalApplication, "not_applied");
    assert.equal(warehousePreview.payload.shopPhysicalFromBusyMinusWarehouse, false);
    assert.deepEqual(warehousePreview.payload.physicalBuckets, ["shop", "warehouse"]);
    assert.ok(warehousePreview.payload.matchingSha256);
    const missingWarehouseEvidence = await upload(base, "/api/admin/inventory/warehouse/correction", token, genuineGodown, {
      worksheetName: "Products",
      headerRow: 1,
      fileSha256: warehousePreview.payload.fileSha256,
    });
    assert.equal(missingWarehouseEvidence.status, 409, missingWarehouseEvidence.payload.message);
    const warehouseCorrection = await upload(base, "/api/admin/inventory/warehouse/correction", token, genuineGodown, {
      worksheetName: "Products",
      headerRow: 1,
      fileSha256: warehousePreview.payload.fileSha256,
      matchingSha256: warehousePreview.payload.matchingSha256,
    });
    assert.equal(warehouseCorrection.status, 200, warehouseCorrection.payload.message);
    assert.match(warehouseCorrection.contentDisposition, /warehouse-correction\.xlsx/);
    const warehouseWorkbook = await readWorkbook(warehouseCorrection.buffer);
    assert.ok(warehouseWorkbook.getWorksheet("Summary"));
    assert.ok(warehouseWorkbook.getWorksheet("Exceptions"));
    assert.ok(warehouseWorkbook.getWorksheet("Physical Verification"));
    const warehouseConfirm = await api(base, "/api/admin/inventory/warehouse/confirm", { token, method: "POST", body: {} });
    assert.equal(warehouseConfirm.status, 409, warehouseConfirm.payload.message);

    const purchaseInspect = await upload(base, "/api/admin/inventory/busy-register/inspect", token, genuinePurchase);
    const purchasePreview = await upload(base, "/api/admin/inventory/busy-register/preview", token, genuinePurchase, {
      worksheetName: purchaseInspect.payload.worksheets[0].name,
      headerRow: 1,
      importType: "purchase",
    });
    assert.equal(purchasePreview.status, 200, purchasePreview.payload.message);
    const purchaseCorrection = await upload(base, "/api/admin/inventory/busy-register/correction", token, genuinePurchase, {
      worksheetName: purchaseInspect.payload.worksheets[0].name,
      headerRow: 1,
      importType: "purchase",
      fileSha256: purchasePreview.payload.fileSha256,
      itemCount: purchasePreview.payload.itemCount,
      matchingSha256: purchasePreview.payload.matchingSha256,
    });
    assert.equal(purchaseCorrection.status, 200, purchaseCorrection.payload.message);
    assert.match(purchaseCorrection.contentDisposition, /purchase-register-correction\.xlsx/);
    const purchaseWorkbook = await readWorkbook(purchaseCorrection.buffer);
    assert.equal(purchaseWorkbook.getWorksheet("Purchase").getRow(1).getCell(2).value, "Bill number");

    const salesInspect = await upload(base, "/api/admin/inventory/busy-register/inspect", token, genuineSales);
    const salesPreview = await upload(base, "/api/admin/inventory/busy-register/preview", token, genuineSales, {
      worksheetName: salesInspect.payload.worksheets[0].name,
      headerRow: 1,
      importType: "sales",
    });
    assert.equal(salesPreview.status, 200, salesPreview.payload.message);
    assert.equal(salesPreview.payload.postingEnabled, false);
    assert.equal((salesPreview.payload.unmatchedReviewCount || 0) > 0, true);
    const salesCorrection = await upload(base, "/api/admin/inventory/busy-register/correction", token, genuineSales, {
      worksheetName: salesInspect.payload.worksheets[0].name,
      headerRow: 1,
      importType: "sales",
      fileSha256: salesPreview.payload.fileSha256,
      itemCount: salesPreview.payload.itemCount,
      matchingSha256: salesPreview.payload.matchingSha256,
    });
    assert.equal(salesCorrection.status, 200, salesCorrection.payload.message);
    assert.match(salesCorrection.contentDisposition, /sales-register-correction\.xlsx/);
    const salesWorkbook = await readWorkbook(salesCorrection.buffer);
    const salesSheet = salesWorkbook.getWorksheet("Sales");
    assert.ok(salesSheet);
    assert.equal(salesSheet.getRow(1).getCell(14).value, "Sale source");
    assert.equal(salesWorkbook.getWorksheet("Purchase"), undefined);

    const btcCases = await api(base, "/api/admin/inventory/btc/cases", { token });
    assert.equal(btcCases.status, 200, btcCases.payload.message);
    assert.equal((btcCases.payload.cases || []).length > 0, true);
    const historical = (btcCases.payload.cases || [])[0];
    assert.equal(historical.historical, true);
    assert.equal(historical.busy_qty, null);
    assert.equal(historical.physical_total, null);
    assert.ok("original_quantity" in historical);
    assert.ok("remaining_quantity" in historical);
    assert.ok("awaiting_sync_quantity" in historical);
    const btcDetail = await api(base, `/api/admin/inventory/btc/cases/${historical.id}`, { token });
    assert.equal(btcDetail.status, 200, btcDetail.payload.message);
    assert.equal(btcDetail.payload.historical, true);
    const btcOpen = await api(base, "/api/admin/inventory/btc/open", { token, method: "POST", body: {} });
    assert.equal(btcOpen.status, 409, btcOpen.payload.message);
    const btcExport = await api(base, "/api/admin/inventory/btc/export", { token });
    assert.equal(btcExport.status, 200, btcExport.payload.message);
    const btcWorkbook = await readWorkbook(btcExport.buffer);
    const btcSheet = btcWorkbook.getWorksheet("BTC Reconciliation");
    assert.equal(btcSheet.getRow(1).getCell(3).value, "Product Name");
    assert.equal(btcSheet.getRow(1).getCell(4).value, "Original BTC Quantity");

    const sheets = await api(base, "/api/admin/inventory/sheets", { token });
    assert.equal(sheets.status, 200, sheets.payload.message);
    assert.equal((sheets.payload.structure || []).length, 10);
    assert.equal(sheets.payload.liveExecution, false);
    assert.equal(sheets.payload.schedulerEnabled, false);
    assert.equal(sheets.payload.credentialsExposed, false);
    const fakeSeed = await api(base, "/api/admin/inventory/sheets/fake-seed", {
      token,
      method: "POST",
      body: { spreadsheetId: "fake-gc-inventory", worksheetId: "shop_physical", worksheetKey: "shop_physical", rows: [] },
    });
    assert.equal(fakeSeed.status, 200, fakeSeed.payload.message);

    const website = await api(base, "/api/admin/inventory/website-sync/preview", { token, method: "POST", body: {} });
    assert.equal(website.status, 200, website.payload.message);
    assert.equal(website.payload.websiteStockChanged, false);
    assert.equal(website.payload.previewOnly, true);
    const websiteApply = await api(base, "/api/admin/inventory/website-sync/1/apply", { token, method: "POST", body: {} });
    assert.equal([403, 404, 409, 503].includes(websiteApply.status), true, `website apply status ${websiteApply.status} ${websiteApply.payload.message || ""}`);
    assert.notEqual(websiteApply.status, 200);

    const gates = await api(base, "/api/admin/inventory/gates", { token });
    assert.equal(gates.status, 200);
    assert.equal(gates.payload.googleSheetsLive, false);
    assert.equal(gates.payload.websiteSyncProduction, false);
    assert.equal(gates.payload.warehouseApplyEnabled, false);
    assert.equal(gates.payload.godownApplyEnabled, false);

    const [afterStock] = await db.query("SELECT stock_quantity FROM products WHERE sku = '43R4-HTTP'");
    assert.equal(Number(afterStock[0].stock_quantity), Number(beforeStock[0].stock_quantity));
    const [previewTable] = await db.query("SHOW TABLES LIKE 'inventory_import_previews'");
    assert.equal(previewTable.length, 0);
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
