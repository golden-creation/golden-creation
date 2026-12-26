import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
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
const EMAIL = "step43r3c-inventory@goldencreation.test";
const DENIED_EMAIL = "step43r3c-denied@goldencreation.test";
const PASSWORD = `S43R3C-${Date.now()}`;
const genuineStock = path.resolve(here, "../../inputs/busy-original/GOLDEN CRE_StockStatus.xlsx");
const genuinePurchase = path.resolve(here, "../../inputs/busy-original/purchase register 16 12 to 21 12.xlsx");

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
    return { status: response.status, payload, contentType, buffer: null };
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

function sheetRows(sheet) {
  const headers = [];
  sheet.getRow(1).eachCell((cell, index) => {
    headers[index] = String(cell.value || "");
  });
  const rows = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const record = {};
    headers.forEach((header, index) => {
      if (!header) return;
      record[header] = row.getCell(index).value;
    });
    rows.push(record);
  });
  return { headers: headers.filter(Boolean), rows };
}

test("R3-C authenticated BUSY correction download on isolated historical schema", { timeout: 300000 }, async (t) => {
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
    multipleStatements: false,
  });

  let child;
  let listenPort;
  const downloadPath = path.join(os.tmpdir(), `busy-stock-correction-r3c-${port}.xlsx`);
  try {
    await ensureD1CatalogSchema(db, ["R3C Category A", "r3c-category-a", "R3C Category B", "r3c-category-b"]);
    await ensureHistoricalInventoryFixtureSchema(db, HTTP_DB);
    const hash = await bcrypt.hash(PASSWORD, 10);
    await db.query(
      `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
       VALUES ('R3C HTTP', ?, ?, 'Staff', 'Active', ?, 0),
              ('R3C Denied', ?, ?, 'Staff', 'Active', ?, 0)`,
      [EMAIL, hash, JSON.stringify(["dashboard", "inventory"]), DENIED_EMAIL, hash, JSON.stringify(["dashboard"])]
    );
    const [adminRows] = await db.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [EMAIL]);
    await db.query(
      `INSERT INTO products (sku, name, price, image, stock_quantity, status)
       VALUES ('43R3C-HTTP', 'R3C HTTP product', 10, '', 9.000000, 'Active'),
              ('16906', 'R3C conversion product', 10, '', 4.000000, 'Active'),
              ('30032', 'R3C ambiguous product A', 10, '', 3.000000, 'Active')`
    );
    const [ambiguousProducts] = await db.query("SELECT id FROM products WHERE sku = '30032' LIMIT 1");
    await db.query(
      "INSERT INTO product_variants (product_id, sku, stock) VALUES (?, '30032', 1.000000)",
      [ambiguousProducts[0].id]
    );
    const [products] = await db.query("SELECT id FROM products WHERE sku = '43R3C-HTTP' LIMIT 1");
    await seedHistoricalInventoryFixture(db, {
      productId: products[0].id,
      adminId: adminRows[0].id,
      sku: "43R3C-HTTP",
    });

    listenPort = inventoryIsolatedListenPort();
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(listenPort),
        DB_NAME: HTTP_DB,
        JWT_SECRET: process.env.JWT_SECRET || "step43r3c-isolated-jwt-secret",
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

    const unauthenticated = await api(base, "/api/admin/inventory/busy-stock/correction?previewToken=missing");
    assert.equal(unauthenticated.status, 401);
    const unauthenticatedRegister = await api(base, "/api/admin/inventory/busy-register/correction?previewToken=missing");
    assert.equal(unauthenticatedRegister.status, 401);
    const unauthenticatedCount = await api(base, "/api/admin/inventory/counts/correction?previewToken=missing");
    assert.equal(unauthenticatedCount.status, 401);

    const deniedLogin = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: DENIED_EMAIL, password: PASSWORD }),
    });
    const deniedPayload = await deniedLogin.json();
    assert.equal(deniedLogin.status, 200, deniedPayload.message || "denied login failed");
    const deniedStock = await api(base, "/api/admin/inventory/busy-stock/correction?previewToken=missing", { token: deniedPayload.token });
    assert.equal(deniedStock.status, 403);
    const deniedRegister = await api(base, "/api/admin/inventory/busy-register/correction?previewToken=missing", { token: deniedPayload.token });
    assert.equal(deniedRegister.status, 403);
    const deniedCount = await api(base, "/api/admin/inventory/counts/correction?previewToken=missing", { token: deniedPayload.token });
    assert.equal(deniedCount.status, 403);

    const login = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
    });
    const loginPayload = await login.json();
    assert.equal(login.status, 200, loginPayload.message || "login failed");
    const token = loginPayload.token;

    const stockInspect = await upload(base, "/api/admin/inventory/busy-stock/inspect", token, genuineStock);
    assert.equal(stockInspect.status, 200, stockInspect.payload.message);
    const previewFields = {
      worksheetName: stockInspect.payload.worksheets[0].name,
      headerRow: stockInspect.payload.worksheets[0].detectedHeaderRow || 7,
      snapshotDate: "2026-12-19",
    };
    const stockPreview = await upload(base, "/api/admin/inventory/busy-stock/preview", token, genuineStock, previewFields);
    assert.equal(stockPreview.status, 200, stockPreview.payload.message);
    assert.equal(stockPreview.payload.previewOnly, true);
    assert.equal(stockPreview.payload.summary.totalRows, 5522);
    assert.equal(stockPreview.payload.summary.missingItemCodes, 2);
    assert.equal(stockPreview.payload.summary.duplicate, 8);
    assert.equal(stockPreview.payload.genuineWorkbookPreviewOnly, true);

    const historicalGet = await api(
      base,
      `/api/admin/inventory/busy-stock/correction?previewToken=${encodeURIComponent(stockPreview.payload.previewToken || "")}`,
      { token }
    );
    assert.equal(historicalGet.status, 409, historicalGet.payload.message);
    assert.match(String(historicalGet.payload.message || ""), /not persisted|previewed workbook/i);

    const oversized = new FormData();
    oversized.append("file", new Blob([Buffer.alloc(8 * 1024 * 1024 + 32)]), "GOLDEN CRE_StockStatus.xlsx");
    const oversizedResult = await api(base, "/api/admin/inventory/busy-stock/correction", { token, method: "POST", body: oversized });
    assert.equal(oversizedResult.status, 413, oversizedResult.payload.message);
    const badType = new FormData();
    badType.append("file", new Blob([fs.readFileSync(genuineStock)]), "GOLDEN CRE_StockStatus.txt");
    const badTypeResult = await api(base, "/api/admin/inventory/busy-stock/correction", { token, method: "POST", body: badType });
    assert.equal(badTypeResult.status, 422, badTypeResult.payload.message);

    const missingEvidence = await upload(base, "/api/admin/inventory/busy-stock/correction", token, genuineStock, {
      ...previewFields,
      fileSha256: stockPreview.payload.fileSha256,
    });
    assert.equal(missingEvidence.status, 409, missingEvidence.payload.message);

    const correction = await upload(base, "/api/admin/inventory/busy-stock/correction", token, genuineStock, {
      ...previewFields,
      fileSha256: stockPreview.payload.fileSha256,
      semanticSha256: stockPreview.payload.semanticSha256,
      acceptedCount: stockPreview.payload.summary.accepted,
      rejectedCount: stockPreview.payload.summary.rejected,
      previewToken: stockPreview.payload.previewToken,
    });
    assert.equal(correction.status, 200, correction.payload.message);
    assert.match(correction.contentType, /spreadsheetml/);
    fs.writeFileSync(downloadPath, correction.buffer);
    const workbook = await readWorkbook(fs.readFileSync(downloadPath));
    const sheet = workbook.getWorksheet("Correction");
    assert.ok(sheet);
    const parsed = sheetRows(sheet);
    for (const header of [
      "Classification",
      "Row",
      "Item Code",
      "Item Name",
      "Closing Qty",
      "UOM",
      "Errors",
      "Warnings",
      "Proposed correction",
      "Staff remarks",
      "Verification status",
      "Duplicate Rows",
      "Ambiguous Candidates",
    ]) {
      assert.equal(parsed.headers.includes(header), true, header);
    }
    assert.ok(sheet.autoFilter);
    assert.equal(String(sheet.autoFilter), `A1:Q${sheet.rowCount}`);
    const summarySheet = workbook.getWorksheet("Summary");
    assert.ok(summarySheet);

    const expected = (stockPreview.payload.rows || []).filter((row) => (
      row.matchStatus !== "mapped"
      || (row.errors || []).length
      || (row.warnings || []).length
      || row.negativeBusyStock
    ));
    assert.equal(parsed.rows.length, expected.length);
    const rejectedRows = parsed.rows.filter((row) => String(row.Classification) === "Rejected");
    const warningRows = parsed.rows.filter((row) => String(row.Classification) === "Warning-only");
    assert.equal(rejectedRows.length, stockPreview.payload.summary.rejected);
    assert.equal(parsed.rows.some((row) => String(row.Classification) === "Accepted"), false);
    assert.equal(rejectedRows.length + warningRows.length, parsed.rows.length);
    assert.equal(Number(summarySheet.getRow(4).getCell(2).value), stockPreview.payload.summary.rejected);
    assert.equal(String(summarySheet.getRow(4).getCell(3).value), "Filter Classification = Rejected");

    const missing = parsed.rows.filter((row) => !String(row["Item Code"] || "").trim());
    assert.equal(missing.length, 2);
    const duplicates = parsed.rows.filter((row) => String(row.Status) === "duplicate");
    assert.equal(duplicates.length, 8);
    assert.equal(duplicates.every((row) => String(row["Duplicate Rows"] || "").includes(",")), true);
    assert.equal(duplicates.every((row) => /do not merge automatically/.test(String(row["Proposed correction"] || ""))), true);

    const ambiguousPreview = (stockPreview.payload.rows || []).filter((row) => row.matchStatus === "ambiguous");
    assert.equal(ambiguousPreview.length >= 1, true);
    assert.equal(ambiguousPreview.every((row) => row.productId == null && row.variantId == null), true);
    const ambiguousSheet = parsed.rows.filter((row) => String(row.Status) === "ambiguous");
    assert.equal(ambiguousSheet.length, ambiguousPreview.length);
    assert.equal(ambiguousSheet.every((row) => /product /.test(String(row["Ambiguous Candidates"] || ""))), true);
    assert.equal(ambiguousSheet.every((row) => /do not select a product automatically/.test(String(row["Proposed correction"] || ""))), true);

    const negatives = parsed.rows.filter((row) => Number(row["Closing Qty"]) < 0);
    assert.equal(negatives.length, stockPreview.payload.summary.negativeBusyStock);
    assert.equal(negatives.every((row) => /Negative BUSY book quantity/.test(String(row.Warnings || ""))), true);

    const conversionWarnings = parsed.rows.filter((row) => /Unit conversion is blocked/.test(String(row.Warnings || "")));
    assert.equal(conversionWarnings.length >= 1, true);

    const confirm = await upload(base, "/api/admin/inventory/busy-stock/confirm", token, genuineStock, {
      previewToken: stockPreview.payload.previewToken,
      fileSha256: stockPreview.payload.fileSha256,
    });
    assert.equal(confirm.status, 409);

    await db.query(
      `INSERT INTO products (sku, name, price, image, stock_quantity, status)
       VALUES ('19107', 'R3C rematch product', 10, '', 1.000000, 'Active')`
    );
    const rematch = await upload(base, "/api/admin/inventory/busy-stock/correction", token, genuineStock, {
      ...previewFields,
      fileSha256: stockPreview.payload.fileSha256,
      semanticSha256: stockPreview.payload.semanticSha256,
      acceptedCount: stockPreview.payload.summary.accepted,
      rejectedCount: stockPreview.payload.summary.rejected,
    });
    assert.equal(rematch.status, 409, rematch.payload.message);
    assert.match(String(rematch.payload.message || ""), /Catalog matching changed|Preview the workbook again/);

    const purchaseInspect = await upload(base, "/api/admin/inventory/busy-register/inspect", token, genuinePurchase);
    assert.equal(purchaseInspect.status, 200, purchaseInspect.payload.message);
    const purchasePreview = await upload(base, "/api/admin/inventory/busy-register/preview", token, genuinePurchase, {
      worksheetName: purchaseInspect.payload.worksheets[0].name,
      headerRow: 1,
      importType: "purchase",
    });
    assert.equal(purchasePreview.status, 200, purchasePreview.payload.message);
    assert.ok(purchasePreview.payload.matchingSha256);
    const missingRegisterEvidence = await upload(base, "/api/admin/inventory/busy-register/correction", token, genuinePurchase, {
      worksheetName: purchaseInspect.payload.worksheets[0].name,
      headerRow: 1,
      importType: "purchase",
      fileSha256: purchasePreview.payload.fileSha256,
      itemCount: purchasePreview.payload.itemCount,
    });
    assert.equal(missingRegisterEvidence.status, 409, missingRegisterEvidence.payload.message);
    const registerCorrection = await upload(base, "/api/admin/inventory/busy-register/correction", token, genuinePurchase, {
      worksheetName: purchaseInspect.payload.worksheets[0].name,
      headerRow: 1,
      importType: "purchase",
      fileSha256: purchasePreview.payload.fileSha256,
      itemCount: purchasePreview.payload.itemCount,
      matchingSha256: purchasePreview.payload.matchingSha256,
    });
    assert.equal(registerCorrection.status, 200, registerCorrection.payload.message);
    const registerWorkbook = await readWorkbook(registerCorrection.buffer);
    const registerSheet = registerWorkbook.getWorksheet("Purchase");
    assert.ok(registerSheet);
    assert.equal(registerSheet.getRow(1).getCell(1).value, "Transaction date");
    assert.match(String(registerCorrection.contentDisposition || ""), /purchase-register-correction\.xlsx/);
    const registerGet = await api(base, "/api/admin/inventory/busy-register/correction?previewToken=missing", { token });
    assert.equal(registerGet.status, 409, registerGet.payload.message);
    const unmatchedRegister = (purchasePreview.payload.lines || []).find((line) => line.matchStatus === "unmatched" && String(line.itemCode || "").trim());
    assert.ok(unmatchedRegister, "genuine purchase register should contain an unmatched item for rematch");
    await db.query(
      `INSERT INTO products (sku, name, price, image, stock_quantity, status)
       VALUES (?, 'R3C register rematch product', 10, '', 1.000000, 'Active')`,
      [String(unmatchedRegister.itemCode)]
    );
    const registerRematch = await upload(base, "/api/admin/inventory/busy-register/correction", token, genuinePurchase, {
      worksheetName: purchaseInspect.payload.worksheets[0].name,
      headerRow: 1,
      importType: "purchase",
      fileSha256: purchasePreview.payload.fileSha256,
      itemCount: purchasePreview.payload.itemCount,
      matchingSha256: purchasePreview.payload.matchingSha256,
    });
    assert.equal(registerRematch.status, 409, registerRematch.payload.message);
    assert.match(String(registerRematch.payload.message || ""), /Catalog matching changed|Preview the workbook again/);

    const countPreview = await upload(base, "/api/admin/inventory/counts/preview", token, genuineStock, {
      bucket: "shop",
      worksheetName: "Sheet1",
      headerRow: 1,
    });
    assert.equal(countPreview.status, 409, countPreview.payload.message);
    const countCorrection = await api(base, "/api/admin/inventory/counts/correction?previewToken=missing", { token });
    assert.equal(countCorrection.status, 409, countCorrection.payload.message);
    assert.notEqual(countCorrection.status, 503);
    assert.match(String(countCorrection.payload.message || ""), /not available|not found|read-only/i);

    const gates = await api(base, "/api/admin/inventory/gates", { token });
    assert.equal(gates.status, 200);
    assert.equal(gates.payload.busyApiEnabled, false);
    assert.equal(gates.payload.genuineBusyConfirmEnabled, false);

    const exportRoutes = [
      "/api/admin/inventory/reconciliation/export",
      "/api/admin/inventory/busy-register/export?importType=purchase",
      "/api/admin/inventory/btc/export",
      "/api/admin/inventory/transfers/export",
      "/api/admin/inventory/movements/export",
      "/api/admin/inventory/adjustments/export",
      "/api/admin/inventory/reports/export?report=complete_reconciliation",
      "/api/admin/inventory/counts/export?kind=shop_template",
      "/api/admin/inventory/website-sync/1/export",
    ];
    for (const route of exportRoutes) {
      const exported = await api(base, route, { token });
      assert.equal(exported.status, 200, `${route} ${exported.payload.message || ""}`);
      assert.match(exported.contentType, /spreadsheetml/);
    }

    const [stock] = await db.query("SELECT stock_quantity FROM products WHERE sku = '43R3C-HTTP'");
    assert.equal(Number(stock[0].stock_quantity), 9);
    const [created] = await db.query(
      `SELECT TABLE_NAME AS name FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME IN ('inventory_import_previews','inventory_count_previews','inventory_item_map')`
    );
    assert.equal(created.length, 0);
  } finally {
    if (child) await stopIsolatedApi(child, listenPort);
    await db.end();
    fs.rmSync(downloadPath, { force: true });
    const cleanup = await mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password: await rootPassword(port) });
    await cleanup.query(`DROP DATABASE IF EXISTS \`${HTTP_DB}\``);
    await cleanup.query(`CREATE DATABASE \`${HTTP_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await cleanup.query(`GRANT ALL PRIVILEGES ON \`${HTTP_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
    await cleanup.query(`GRANT ALL PRIVILEGES ON \`${HTTP_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
    await cleanup.end();
  }
});
