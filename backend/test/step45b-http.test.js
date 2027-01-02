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
const OWNER_EMAIL = "step45b-owner@goldencreation.test";
const STAFF_EMAIL = "step45b-staff@goldencreation.test";
const LIMITED_EMAIL = "step45b-limited@goldencreation.test";
const PASSWORD = `S45B-${Date.now()}`;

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

async function correctionWorkbook({ extraRows = [] } = {}) {
  const workbook = new ExcelJS.Workbook();
  const summary = workbook.addWorksheet("Summary");
  summary.addRow(["Metric", "Value"]);
  summary.addRow(["Rejected", 3 + extraRows.length]);
  const sheet = workbook.addWorksheet("Correction");
  sheet.addRow(["Classification", "Row", "Item Code", "Original Item Code", "Item Name", "Closing Qty", "UOM", "Status", "Staff remarks", "Verification status"]);
  sheet.addRow(["Rejected", "104", "45B-SAFE", "45B-SAFE", "Safe item", "10", "Pcs.", "unmatched", "busy item code and website sku are same", "pending_staff_review"]);
  sheet.addRow(["Rejected", "200", "9627", "9627", "Duplicate", "1", "Pcs.", "ambiguous", "busy item code and website sku are same", "pending_staff_review"]);
  sheet.addRow(["Rejected", "300", "40528", "40528", "Missing", "1", "Pcs.", "unmatched", "item not created in website", "pending_staff_review"]);
  for (const row of extraRows) sheet.addRow(row);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function busyWorkbook({ rows, toDate = "19-12-2026" } = {}) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Stock Status");
  sheet.addRow(["GOLDEN CREATION"]);
  sheet.addRow(["Stock Status"]);
  sheet.addRow([`From 1-4-2026 to ${toDate}`]);
  sheet.addRow(["Material Centre : Main Store"]);
  sheet.addRow(["ITEM CODE", "Item Details", "Unit", "Op.Qty", "Cl. Qty"]);
  for (const row of rows) sheet.addRow(row);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function approveSheetCounts(base, token, identity, shopQty, warehouseQty, countDate) {
  for (const [worksheetKey, qty, batch] of [
    ["shop_physical", shopQty, `BAT-45B-HTTP-SHOP-${countDate}`],
    ["warehouse_physical", warehouseQty, `BAT-45B-HTTP-WH-${countDate}`],
  ]) {
    const preview = await api(base, "/api/admin/inventory/sheets/counts/preview", {
      token,
      method: "POST",
      body: {
        worksheetKey,
        batchIdentity: batch,
        rows: [{
          "Item Code": "45B-SAFE",
          "Catalog Identity": identity,
          "Counted Quantity": qty,
          UOM: "PCS",
          "Count Date": countDate,
        }],
      },
    });
    assert.equal(preview.status, 200, preview.payload.message);
    const staged = await api(base, "/api/admin/inventory/sheets/counts/stage", {
      token,
      method: "POST",
      body: { preview: preview.payload },
    });
    assert.equal(staged.status, 200, staged.payload.message);
    const submitted = await api(base, `/api/admin/inventory/counts/sessions/${staged.payload.sessionId}/submit`, {
      token,
      method: "POST",
      body: {},
    });
    assert.equal(submitted.status, 200, submitted.payload.message);
    const reviewed = await api(base, `/api/admin/inventory/counts/sessions/${staged.payload.sessionId}/review`, {
      token,
      method: "POST",
      body: {},
    });
    assert.equal(reviewed.status, 200, reviewed.payload.message);
    const approved = await api(base, `/api/admin/inventory/counts/sessions/${staged.payload.sessionId}/approve`, {
      token,
      method: "POST",
      body: { notes: "evidence only" },
    });
    assert.equal(approved.status, 200, approved.payload.message);
  }
}

test("STEP45-B isolated HTTP workflow covers new correction and snapshot routes", { timeout: 300000 }, async (t) => {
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
    await ensureD1CatalogSchema(db, ["45B Category A", "45b-category-a", "45B Category B", "45b-category-b"]);
    await ensureHistoricalCatalogFixture(db, HTTP_DB);
    await ensureHistoricalInventoryFixtureSchema(db, HTTP_DB);
    await addColumnIfMissing(db, "admins", "permissions", "permissions TEXT NULL");
    await addColumnIfMissing(db, "admins", "two_factor_enabled", "two_factor_enabled TINYINT(1) NOT NULL DEFAULT 0");
    await addColumnIfMissing(db, "admins", "phone", "phone VARCHAR(30) NULL");
    await addColumnIfMissing(db, "admins", "profile_image", "profile_image VARCHAR(255) NULL");
    const hash = await bcrypt.hash(PASSWORD, 10);
    await db.query(
      `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
       VALUES ('45B Owner', ?, ?, 'Super Admin', 'Active', ?, 0),
              ('45B Staff', ?, ?, 'Staff', 'Active', ?, 0),
              ('45B Limited', ?, ?, 'Staff', 'Active', ?, 0)`,
      [
        OWNER_EMAIL, hash, JSON.stringify(["dashboard", "inventory", "inventory_approve"]),
        STAFF_EMAIL, hash, JSON.stringify(["dashboard", "inventory"]),
        LIMITED_EMAIL, hash, JSON.stringify(["dashboard"]),
      ]
    );
    const [adminRows] = await db.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [OWNER_EMAIL]);
    await db.query(
      `INSERT INTO products (sku, name, image, stock_quantity, inventory_imported)
       VALUES ('45B-SAFE', 'Safe item', '', 9.000000, 0),
              ('9627', 'Duplicate A', '', 1.000000, 0),
              ('9627', 'Duplicate B', '', 1.000000, 0)`
    );
    const [products] = await db.query("SELECT id, sku, stock_quantity FROM products ORDER BY id");
    const safe = products.find((row) => row.sku === "45B-SAFE");
    await seedHistoricalInventoryFixture(db, { productId: safe.id, adminId: adminRows[0].id, sku: "45B-SAFE" });
    await ensureInventorySheetPersistenceSchema(db);
    await db.query(
      `INSERT INTO inventory_sheet_row_versions
        (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
       VALUES ('authorized', 'quarantine_exclusion', 'p2:v0:9627', 1, ?, ?)`,
      ["b".repeat(64), JSON.stringify({ itemCode: "9627", approvedMapping: false, operationalEligible: false })]
    );

    listenPort = inventoryIsolatedListenPort();
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(listenPort),
        DB_NAME: HTTP_DB,
        JWT_SECRET: process.env.JWT_SECRET || "step45b-isolated-jwt-secret",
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

    const unauthenticated = await api(base, "/api/admin/inventory/busy-corrections");
    assert.equal(unauthenticated.status, 401);
    const unauthenticatedSnapshot = await api(base, "/api/admin/inventory/busy-verified-snapshots/history");
    assert.equal(unauthenticatedSnapshot.status, 401);

    const limitedToken = await login(base, LIMITED_EMAIL);
    const limited = await api(base, "/api/admin/inventory/busy-corrections", { token: limitedToken });
    assert.equal(limited.status, 403);

    const staffToken = await login(base, STAFF_EMAIL);
    const ownerToken = await login(base, OWNER_EMAIL);
    const correctionBuffer = await correctionWorkbook();

    const preview = await upload(base, "/api/admin/inventory/busy-corrections/preview", staffToken, correctionBuffer, "staff-correction.xlsx");
    assert.equal(preview.status, 200, preview.payload.message);
    assert.equal(preview.payload.autoApproved, false);
    assert.equal(preview.payload.productsCreated, false);
    assert.equal(preview.payload.skuChanged, false);
    assert.equal(preview.payload.items.find((item) => item.itemCode === "45B-SAFE").bulkEligible, true);
    assert.equal(preview.payload.items.find((item) => item.itemCode === "9627").quarantined, true);

    const concurrentStage = await Promise.all([
      upload(base, "/api/admin/inventory/busy-corrections/stage", staffToken, correctionBuffer, "staff-correction.xlsx"),
      upload(base, "/api/admin/inventory/busy-corrections/stage", staffToken, correctionBuffer, "staff-correction.xlsx"),
    ]);
    const stageStatuses = concurrentStage.map((result) => result.status).sort();
    assert.deepEqual(stageStatuses, [200, 409]);
    const duplicateStage = await upload(base, "/api/admin/inventory/busy-corrections/stage", staffToken, correctionBuffer, "staff-correction.xlsx");
    assert.equal(duplicateStage.status, 409);

    const staffApprove = await api(base, "/api/admin/inventory/busy-corrections/bulk-approve", {
      token: staffToken,
      method: "POST",
      body: {},
    });
    assert.equal(staffApprove.status, 403);
    const quarantineApprove = await api(base, "/api/admin/inventory/busy-corrections/approve", {
      token: ownerToken,
      method: "POST",
      body: { sourceRows: ["200"] },
    });
    assert.equal(quarantineApprove.status, 409);
    const missingApprove = await api(base, "/api/admin/inventory/busy-corrections/approve", {
      token: ownerToken,
      method: "POST",
      body: { sourceRows: ["300"] },
    });
    assert.equal(missingApprove.status, 409);
    const bulk = await api(base, "/api/admin/inventory/busy-corrections/bulk-approve", {
      token: ownerToken,
      method: "POST",
      body: {},
    });
    assert.equal(bulk.status, 200, bulk.payload.message);
    assert.equal(bulk.payload.summary.approved, 1);
    const missingReason = await api(base, "/api/admin/inventory/busy-corrections/reject", {
      token: ownerToken,
      method: "POST",
      body: { sourceRows: ["300"], reason: "" },
    });
    assert.equal(missingReason.status, 422);
    const rejected = await api(base, "/api/admin/inventory/busy-corrections/reject", {
      token: ownerToken,
      method: "POST",
      body: { sourceRows: ["300"], reason: "Product is not on the website" },
    });
    assert.equal(rejected.status, 200, rejected.payload.message);
    assert.equal(rejected.payload.items.find((item) => item.sourceRow === "300").status, "rejected");
    assert.equal(rejected.payload.operationalStockChanged, false);
    const history = await api(base, "/api/admin/inventory/busy-corrections/history", { token: ownerToken });
    assert.equal(history.status, 200, history.payload.message);
    assert.equal(history.payload.history.length > 0, true);
    assert.equal((history.payload.history[0].audit || []).some((entry) => entry.action === "bulk_approve_eligible"), true);
    const report = await api(base, "/api/admin/inventory/busy-corrections/report", { token: ownerToken });
    assert.equal(report.status, 200);

    const mappingBuffer = await correctionWorkbook({
      extraRows: [["Rejected", "410", "45B-SAFE", "45B-OLD", "Safe item", "10", "Pcs.", "unmatched", "item code corrected", "pending_staff_review"]],
    });
    const mappingStage = await upload(base, "/api/admin/inventory/busy-corrections/stage", staffToken, mappingBuffer, "staff-correction-map.xlsx");
    assert.equal(mappingStage.status, 200, mappingStage.payload.message);
    const mappingApprove = await api(base, "/api/admin/inventory/busy-corrections/approve", {
      token: ownerToken,
      method: "POST",
      body: { sourceRows: ["410"], resolved: true, reason: "Verified original BUSY code" },
    });
    assert.equal(mappingApprove.status, 200, mappingApprove.payload.message);
    const [skuBefore] = await db.query("SELECT sku FROM products WHERE id = ?", [safe.id]);
    assert.equal(skuBefore[0].sku, "45B-SAFE");

    const snapshotBuffer = await busyWorkbook({ rows: [["45B-SAFE", "Safe item", "BOX", 0, 1]] });
    const snapshotPreview = await upload(
      base,
      "/api/admin/inventory/busy-verified-snapshots/preview",
      staffToken,
      snapshotBuffer,
      "SYNTHETIC_BUSY_Stock_Status_45B.xlsx",
      { snapshotDate: "2026-12-19" }
    );
    assert.equal(snapshotPreview.status, 200, snapshotPreview.payload.message);
    assert.equal(snapshotPreview.payload.assumedFactorOne, false);
    assert.equal(Number(snapshotPreview.payload.rows[0].inventoryQuantity), 50);
    assert.equal(snapshotPreview.payload.rows[0].conversion.factorToBase, "10.0000000000");
    assert.equal(snapshotPreview.payload.coverage, "full");

    const originalPreview = await upload(
      base,
      "/api/admin/inventory/busy-verified-snapshots/preview",
      staffToken,
      await busyWorkbook({ rows: [["45B-OLD", "Safe item", "Pcs.", 0, 10]] }),
      "SYNTHETIC_BUSY_Stock_Status_45B_ORIGINAL.xlsx",
      { snapshotDate: "2026-12-19" }
    );
    assert.equal(originalPreview.status, 200, originalPreview.payload.message);
    assert.equal(originalPreview.payload.rows[0].matchStatus, "mapped");
    assert.equal(originalPreview.payload.rows[0].catalogIdentity, `p${safe.id}:v0:45B-SAFE`);
    assert.equal(originalPreview.payload.rows[0].accepted, true);

    const quarantineSnapshot = await upload(
      base,
      "/api/admin/inventory/busy-verified-snapshots/preview",
      staffToken,
      await busyWorkbook({ rows: [["45B-SAFE", "Safe item", "Pcs.", 0, 10], ["9627", "Duplicate", "Pcs.", 0, 1]] }),
      "SYNTHETIC_BUSY_Stock_Status_45B_QUAR.xlsx",
      { snapshotDate: "2026-12-19" }
    );
    assert.equal(quarantineSnapshot.status, 200, quarantineSnapshot.payload.message);
    assert.equal(quarantineSnapshot.payload.rows.find((row) => row.itemCode === "9627").quarantined, true);
    assert.equal(quarantineSnapshot.payload.rows.find((row) => row.itemCode === "9627").accepted, false);

    const concurrentSnapshot = await Promise.all([
      upload(base, "/api/admin/inventory/busy-verified-snapshots/stage", staffToken, snapshotBuffer, "SYNTHETIC_BUSY_Stock_Status_45B.xlsx", { snapshotDate: "2026-12-19" }),
      upload(base, "/api/admin/inventory/busy-verified-snapshots/stage", staffToken, snapshotBuffer, "SYNTHETIC_BUSY_Stock_Status_45B.xlsx", { snapshotDate: "2026-12-19" }),
    ]);
    assert.deepEqual(concurrentSnapshot.map((result) => result.status).sort(), [200, 409]);
    const stagedSnapshot = concurrentSnapshot.find((result) => result.status === 200);
    const staffSnapshotApprove = await api(base, `/api/admin/inventory/busy-verified-snapshots/${stagedSnapshot.payload.snapshot.id}/approve`, {
      token: staffToken,
      method: "POST",
      body: {},
    });
    assert.equal(staffSnapshotApprove.status, 403);
    const concurrentApprove = await Promise.all([
      api(base, `/api/admin/inventory/busy-verified-snapshots/${stagedSnapshot.payload.snapshot.id}/approve`, { token: ownerToken, method: "POST", body: {} }),
      api(base, `/api/admin/inventory/busy-verified-snapshots/${stagedSnapshot.payload.snapshot.id}/approve`, { token: ownerToken, method: "POST", body: {} }),
    ]);
    assert.deepEqual(concurrentApprove.map((result) => result.status).sort(), [200, 409]);
    const snapshotHistory = await api(base, "/api/admin/inventory/busy-verified-snapshots/history", { token: ownerToken });
    assert.equal(snapshotHistory.status, 200, snapshotHistory.payload.message);
    assert.equal(snapshotHistory.payload.history[0].status, "busy_snapshot_approved");

    const [stockBefore] = await db.query("SELECT stock_quantity FROM products WHERE sku = '45B-SAFE'");
    const [countBefore] = await db.query("SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ?", [safe.id]).catch(() => [[]]);
    const identity = `p${safe.id}:v0:45B-SAFE`;
    await approveSheetCounts(base, ownerToken, identity, 20, 20, "2026-12-20");
    const incompatible = await api(base, "/api/admin/inventory/counts/reconciliation", { token: ownerToken });
    assert.equal(incompatible.status, 200, incompatible.payload.message);
    assert.equal(incompatible.payload.fullyVerified, false);
    const blockedCutoff = await api(base, "/api/admin/inventory/counts/reconciliation/btc-prepare", {
      token: ownerToken,
      method: "POST",
      body: {},
    });
    assert.equal(blockedCutoff.status, 200, blockedCutoff.payload.message);
    assert.equal(blockedCutoff.payload.blocked, true);

    await db.query("DELETE FROM inventory_sheet_count_staging");
    await db.query("DELETE FROM inventory_sheet_sync_history WHERE worksheet_key IN ('shop_physical', 'warehouse_physical')");
    await db.query("DELETE FROM inventory_sheet_row_versions WHERE worksheet_key IN ('shop_physical', 'warehouse_physical')");
    await approveSheetCounts(base, ownerToken, identity, 20, 20, "2026-12-19");
    const recon = await api(base, "/api/admin/inventory/counts/reconciliation", { token: ownerToken });
    assert.equal(recon.status, 200, recon.payload.message);
    assert.equal(recon.payload.historicalBusyTreatedAsCurrent, false);
    assert.equal(recon.payload.currentBusyStockReadable, true);
    assert.equal(Number(recon.payload.rows[0].busyQty), 50);
    assert.equal(recon.payload.rows[0].physicalTotal, 40);
    assert.equal(recon.payload.snapshotCoverage, "full");
    assert.equal(recon.payload.fullyVerified, true);

    await db.query(
      `INSERT INTO accounting_vouchers
        (company_scope, financial_year, transaction_type, series, voucher_number, source_id, voucher_date, amount_total)
       VALUES ('GC', '2026-27', 'purchase', 'PUR', '45B-HTTP-1', 'later-purchase', '2026-12-20', 10)`
    );
    const later = await api(base, "/api/admin/inventory/counts/reconciliation", { token: ownerToken });
    assert.equal(later.payload.laterMovements.length > 0, true);
    assert.equal(later.payload.fullyVerified, false);
    const blockedLater = await api(base, "/api/admin/inventory/counts/reconciliation/btc-prepare", {
      token: ownerToken,
      method: "POST",
      body: {},
    });
    assert.equal(blockedLater.payload.blocked, true);
    await db.query("DELETE FROM accounting_vouchers WHERE source_id = 'later-purchase'");

    const prepared = await api(base, "/api/admin/inventory/counts/reconciliation/btc-prepare", {
      token: ownerToken,
      method: "POST",
      body: {},
    });
    assert.equal(prepared.status, 200, prepared.payload.message);
    assert.equal(prepared.payload.blocked, false);
    assert.equal(prepared.payload.postingEnabled, false);

    await db.query(
      `INSERT INTO products (sku, name, image, stock_quantity, inventory_imported)
       VALUES ('45B-OTHER', 'Other item', '', 3.000000, 0)`
    );
    const partialPreview = await upload(
      base,
      "/api/admin/inventory/busy-verified-snapshots/preview",
      staffToken,
      await busyWorkbook({ rows: [["45B-SAFE", "Safe item", "Pcs.", 0, 10]], toDate: "21-12-2026" }),
      "SYNTHETIC_BUSY_Stock_Status_45B_PARTIAL.xlsx",
      { snapshotDate: "2026-12-21" }
    );
    assert.equal(partialPreview.status, 200, partialPreview.payload.message);
    assert.equal(partialPreview.payload.coverage, "partial");
    const partialStage = await upload(
      base,
      "/api/admin/inventory/busy-verified-snapshots/stage",
      staffToken,
      await busyWorkbook({ rows: [["45B-SAFE", "Safe item", "Pcs.", 0, 10]], toDate: "21-12-2026" }),
      "SYNTHETIC_BUSY_Stock_Status_45B_PARTIAL.xlsx",
      { snapshotDate: "2026-12-21" }
    );
    assert.equal(partialStage.status, 200, partialStage.payload.message);
    const staleOlder = await upload(
      base,
      "/api/admin/inventory/busy-verified-snapshots/stage",
      staffToken,
      await busyWorkbook({ rows: [["45B-SAFE", "Safe item", "Pcs.", 0, 11]], toDate: "21-12-2026" }),
      "SYNTHETIC_BUSY_Stock_Status_45B_STALE.xlsx",
      { snapshotDate: "2026-12-21" }
    );
    assert.equal(staleOlder.status, 200, staleOlder.payload.message);
    const staleApprove = await api(base, `/api/admin/inventory/busy-verified-snapshots/${partialStage.payload.snapshot.id}/approve`, {
      token: ownerToken,
      method: "POST",
      body: {},
    });
    assert.equal(staleApprove.status, 409);
    assert.match(String(staleApprove.payload.message || ""), /stale/);

    const [stockAfter] = await db.query("SELECT stock_quantity FROM products WHERE sku = '45B-SAFE'");
    assert.equal(Number(stockAfter[0].stock_quantity), Number(stockBefore[0].stock_quantity));
    const [skuAfter] = await db.query("SELECT sku FROM products WHERE id = ?", [safe.id]);
    assert.equal(skuAfter[0].sku, "45B-SAFE");
    const [countAfter] = await db.query("SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ?", [safe.id]).catch(() => [[]]);
    if (countBefore[0] && countAfter[0]) {
      assert.equal(Number(countAfter[0].stock_on_hand), Number(countBefore[0].stock_on_hand));
    }
    const [orders] = await db.query("SELECT COUNT(*) AS n FROM orders").catch(() => [[{ n: 0 }]]);
    assert.equal(Number(orders[0].n), 0);
  } finally {
    await stopIsolatedApi(child, listenPort).catch(() => {});
    await db.end();
  }
});
