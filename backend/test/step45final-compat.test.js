import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ExcelJS from "exceljs";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { ensureInventorySheetPersistenceSchema } from "../scripts/inventory-sheet-persistence-schema.js";
import {
  ensureHistoricalCatalogFixture,
  ensureHistoricalInventoryFixtureSchema,
  seedHistoricalInventoryFixture,
} from "../scripts/inventory-historical-fixture.js";
import { detectInventorySchema, SCHEMA_KIND } from "../services/inventory-schema-compat.js";
import {
  approveCountSession,
  reviewCountSession,
  submitCountSession,
} from "../services/physical-count.service.js";
import {
  previewSheetCountImport,
  stageSheetCountImport,
} from "../services/physical-count-workflow.service.js";
import {
  approveVerifiedBusySnapshot,
  previewVerifiedBusySnapshot,
  stageVerifiedBusySnapshot,
} from "../services/busy-verified-snapshot.service.js";
import { loadInventoryReconciliation } from "../services/inventory-reconciliation-query.js";
import { loadInventoryReport } from "../services/inventory-reports.service.js";
import { previewWebsiteSync } from "../services/website-stock-sync.service.js";
import { listBtcCases } from "../services/btc-reconciliation.service.js";

const STEP45_DB = "gc_45final_itest";

function queryFrom(connection) {
  return async (sql, values = []) => {
    const [rows] = await connection.query(sql, values);
    return rows;
  };
}

async function rootPassword(port) {
  if (Number(port) === 3312) {
    return fs.readFileSync("D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt", "utf8").trim();
  }
  return "";
}

async function prepareDatabase() {
  const port = Number(process.env.DB_PORT) || 3306;
  const host = process.env.DB_HOST || "127.0.0.1";
  const password = await rootPassword(port);
  const admin = await mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password });
  await admin.query(`DROP DATABASE IF EXISTS \`${STEP45_DB}\``);
  await admin.query(`CREATE DATABASE \`${STEP45_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await admin.query(`GRANT ALL PRIVILEGES ON \`${STEP45_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
  await admin.query(`GRANT ALL PRIVILEGES ON \`${STEP45_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
  await admin.end();
  return mysql.createConnection({ allowPublicKeyRetrieval: true,
    host,
    port,
    user: process.env.DB_USER || "gc_ci_user",
    password: process.env.DB_PASSWORD || "gc-ci-local-only",
    database: refuseInventorySchemaTarget(STEP45_DB),
  });
}

async function busyWorkbook() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Stock Status");
  sheet.addRow(["GOLDEN CREATION"]);
  sheet.addRow(["Stock Status"]);
  sheet.addRow(["From 1-4-2026 to 19-12-2026"]);
  sheet.addRow(["Material Centre : Main Store"]);
  sheet.addRow(["ITEM CODE", "Item Details", "Unit", "Op.Qty", "Cl. Qty"]);
  sheet.addRow(["45F-SAFE", "Safe item", "BOX", 0, 1]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

async function approveCounts(query, admin, identity, shopQty, warehouseQty, countDate) {
  for (const [worksheetKey, qty, batch] of [
    ["shop_physical", shopQty, `BAT-45F-SHOP-${countDate}`],
    ["warehouse_physical", warehouseQty, `BAT-45F-WH-${countDate}`],
  ]) {
    const preview = await previewSheetCountImport(query, {
      worksheetKey,
      batchIdentity: batch,
      rows: [{
        "Item Code": "45F-SAFE",
        "Catalog Identity": identity,
        "Counted Quantity": qty,
        UOM: "PCS",
        "Count Date": countDate,
      }],
    }, admin);
    const staged = await stageSheetCountImport(query, { preview }, admin);
    await submitCountSession(query, staged.sessionId, admin);
    await reviewCountSession(query, staged.sessionId, admin);
    await approveCountSession(query, staged.sessionId, admin, { notes: "evidence only" });
  }
}

test("STEP45-FINAL dashboard, reports and website preview consume verified evidence", { timeout: 180000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const connection = await prepareDatabase();
  const query = queryFrom(connection);
  try {
    await ensureHistoricalCatalogFixture(connection, STEP45_DB);
    await connection.query("INSERT INTO admins (name, email, password, role) VALUES ('STEP45F Admin', 'step45f@goldencreation.test', 'x', 'Super Admin')");
    const [adminRows] = await connection.query("SELECT id FROM admins LIMIT 1");
    const admin = { id: adminRows[0].id, role: "Super Admin" };
    await connection.query(
      `INSERT INTO products (sku, name, image, stock_quantity, inventory_imported)
       VALUES ('45F-SAFE', 'Safe item', '', 9.000000, 0)`
    );
    const [products] = await connection.query("SELECT id, sku, stock_quantity FROM products WHERE sku = '45F-SAFE'");
    const safe = products[0];
    await ensureHistoricalInventoryFixtureSchema(connection, STEP45_DB);
    await seedHistoricalInventoryFixture(connection, { productId: safe.id, adminId: admin.id, sku: "45F-SAFE" });
    const detection = await detectInventorySchema(query);
    assert.equal(detection.kind, SCHEMA_KIND.HISTORICAL, detection.issues?.join("; "));
    await ensureInventorySheetPersistenceSchema(connection);

    const before = await loadInventoryReconciliation(query, { q: "45F-SAFE", exportAll: true });
    assert.equal(before.currentBusyStockReadable, false);
    assert.equal(before.items[0].busyBookStock, null);
    assert.equal(before.items[0].shopStock, null);
    assert.equal(before.shopPhysicalFromBusyMinusWarehouse, false);

    const identity = `p${safe.id}:v0:45F-SAFE`;
    const snapshotBuffer = await busyWorkbook();
    const snapshotPreview = await previewVerifiedBusySnapshot(query, {
      buffer: snapshotBuffer,
      fileName: "SYNTHETIC_BUSY_Stock_Status_45F.xlsx",
      snapshotDate: "2026-12-19",
    }, admin);
    assert.equal(Number(snapshotPreview.rows[0].inventoryQuantity), 50);
    const stagedSnapshot = await stageVerifiedBusySnapshot(query, {
      buffer: snapshotBuffer,
      fileName: "SYNTHETIC_BUSY_Stock_Status_45F.xlsx",
      snapshotDate: "2026-12-19",
    }, admin);
    await approveVerifiedBusySnapshot(query, admin, stagedSnapshot.snapshot.id);
    await approveCounts(query, admin, identity, 20, 20, "2026-12-19");

    const dashboard = await loadInventoryReconciliation(query, { q: "45F-SAFE", exportAll: true });
    const row = dashboard.items.find((item) => item.itemCode === "45F-SAFE");
    assert.equal(dashboard.currentBusyStockReadable, true);
    assert.equal(dashboard.historicalSnapshotsTreatedAsCurrent, false);
    assert.equal(Number(row.busyBookStock), 50);
    assert.equal(Number(row.shopStock), 20);
    assert.equal(Number(row.warehouseStock), 20);
    assert.equal(Number(row.totalPhysicalStock), 40);
    assert.equal(Number(row.btcDifference), 10);
    assert.equal(row.reconciliationStatus, "orange");
    assert.equal(row.shopPhysicalFromBusyMinusWarehouse, false);

    const monthlyMismatch = await loadInventoryReconciliation(query, { q: "45F-SAFE", month: "2026-11", exportAll: true });
    assert.equal(monthlyMismatch.currentBusyStockReadable, false);
    assert.equal(monthlyMismatch.items[0].busyBookStock, null);

    const report = await loadInventoryReport(query, "monthly_stock_reconciliation", { sku: "45F-SAFE", month: "2026-12" }, admin);
    assert.equal(report.rows.length >= 1, true);
    assert.equal(Number(report.rows[0].busy_book_stock), 50);

    const website = await previewWebsiteSync(query, admin, { q: "45F-SAFE" });
    assert.equal(website.previewOnly, true);
    assert.equal(website.websiteStockChanged, false);
    const websiteRow = website.lines.find((line) => line.itemCode === "45F-SAFE");
    assert.equal(Number(websiteRow.busyBookStock), 50);
    assert.equal(Number(websiteRow.shopStock), 20);
    assert.equal(Number(websiteRow.warehouseStock), 20);
    assert.equal(websiteRow.proposedWebsiteStock, null);

    await connection.query("DELETE FROM inventory_sheet_count_staging");
    await connection.query("DELETE FROM inventory_sheet_sync_history WHERE worksheet_key IN ('shop_physical', 'warehouse_physical')");
    await connection.query("DELETE FROM inventory_sheet_row_versions WHERE worksheet_key IN ('shop_physical', 'warehouse_physical')");
    await approveCounts(query, admin, identity, 20, 20, "2026-12-18");
    const stale = await loadInventoryReconciliation(query, { q: "45F-SAFE", exportAll: true });
    assert.equal(stale.items[0].reconciliationStatus, "red");
    assert.equal(stale.items[0].btcDifference, null);

    const [stockAfter] = await connection.query("SELECT stock_quantity FROM products WHERE sku = '45F-SAFE'");
    assert.equal(Number(stockAfter[0].stock_quantity), 9);
    const cases = await listBtcCases(query);
    assert.equal(Array.isArray(cases), true);
  } finally {
    await connection.end();
  }
});
