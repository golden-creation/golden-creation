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
  approveBusyCorrectionItems,
  bulkApproveEligibleCorrections,
  loadApprovedBusyCodeMappings,
  previewBusyCorrectionReview,
  rejectBusyCorrectionItems,
  stageBusyCorrectionReview,
} from "../services/busy-correction-approval.service.js";
import {
  approveVerifiedBusySnapshot,
  previewVerifiedBusySnapshot,
  stageVerifiedBusySnapshot,
} from "../services/busy-verified-snapshot.service.js";
import {
  approveCountSession,
  reviewCountSession,
  submitCountSession,
} from "../services/physical-count.service.js";
import {
  buildCountReconciliation,
  prepareBtcCasesFromReconciliation,
  previewSheetCountImport,
  stageSheetCountImport,
} from "../services/physical-count-workflow.service.js";

const STEP45_DB = "gc_45b_itest";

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

async function approveCounts(query, admin, identity, shopQty, warehouseQty, countDate) {
  for (const [worksheetKey, qty, batch] of [
    ["shop_physical", shopQty, `BAT-45B-SHOP-${countDate}`],
    ["warehouse_physical", warehouseQty, `BAT-45B-WH-${countDate}`],
  ]) {
    const preview = await previewSheetCountImport(query, {
      worksheetKey,
      batchIdentity: batch,
      rows: [{
        "Item Code": "45B-SAFE",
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

test("STEP45-B correction approval, verified snapshot and reconciliation stay evidence-only", { timeout: 180000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const connection = await prepareDatabase();
  const query = queryFrom(connection);
  try {
    await ensureHistoricalCatalogFixture(connection, STEP45_DB);
    await connection.query("INSERT INTO admins (name, email, password, role) VALUES ('STEP45B Admin', 'step45b@goldencreation.test', 'x', 'Super Admin')");
    const [adminRows] = await connection.query("SELECT id FROM admins LIMIT 1");
    const admin = { id: adminRows[0].id, role: "Super Admin" };
    const staff = { id: adminRows[0].id, role: "Staff", permissions: [] };
    await connection.query(
      `INSERT INTO products (sku, name, image, stock_quantity, inventory_imported)
       VALUES ('45B-SAFE', 'Safe item', '', 9.000000, 0),
              ('9627', 'Duplicate A', '', 1.000000, 0),
              ('9627', 'Duplicate B', '', 1.000000, 0)`
    );
    const [products] = await connection.query("SELECT id, sku, stock_quantity FROM products ORDER BY id");
    const safe = products.find((row) => row.sku === "45B-SAFE");
    await ensureHistoricalInventoryFixtureSchema(connection, STEP45_DB);
    await seedHistoricalInventoryFixture(connection, { productId: safe.id, adminId: admin.id, sku: "45B-SAFE" });
    const detection = await detectInventorySchema(query);
    assert.equal(detection.kind, SCHEMA_KIND.HISTORICAL, detection.issues?.join("; "));
    await ensureInventorySheetPersistenceSchema(connection);
    await connection.query(
      `INSERT INTO inventory_sheet_row_versions
        (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
       VALUES ('authorized', 'quarantine_exclusion', 'p2:v0:9627', 1, ?, ?)`,
      ["b".repeat(64), JSON.stringify({ itemCode: "9627", approvedMapping: false, operationalEligible: false })]
    );

    const correctionBuffer = await correctionWorkbook();
    const preview = await previewBusyCorrectionReview(query, { buffer: correctionBuffer }, admin);
    assert.equal(preview.autoApproved, false);
    assert.equal(preview.approvedMappings, 0);
    assert.equal(preview.productsCreated, false);
    assert.equal(preview.items.find((item) => item.itemCode === "45B-SAFE").bulkEligible, true);
    assert.equal(preview.items.find((item) => item.itemCode === "9627").quarantined, true);
    assert.equal(preview.items.find((item) => item.itemCode === "40528").bulkEligible, false);
    const concurrentStage = await Promise.allSettled([
      stageBusyCorrectionReview(query, { buffer: correctionBuffer }, admin),
      stageBusyCorrectionReview(query, { buffer: correctionBuffer }, admin),
    ]);
    assert.equal(concurrentStage.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(concurrentStage.filter((result) => result.status === "rejected").length, 1);
    const stagedReview = concurrentStage.find((result) => result.status === "fulfilled").value;
    await assert.rejects(() => stageBusyCorrectionReview(query, { buffer: correctionBuffer }, admin), /already staged/);
    await assert.rejects(() => bulkApproveEligibleCorrections(query, staff), /permission/);
    await assert.rejects(() => approveBusyCorrectionItems(query, admin, { sourceRows: ["200"] }), /Ambiguous|Quarantined/);
    await assert.rejects(() => approveBusyCorrectionItems(query, admin, { sourceRows: ["300"] }), /Missing website products|unique|Ambiguous/);
    const bulk = await bulkApproveEligibleCorrections(query, admin);
    assert.equal(bulk.summary.approved, 1);
    await assert.rejects(() => rejectBusyCorrectionItems(query, admin, { sourceRows: ["300"], reason: "" }), /reason is required/);
    const rejected = await rejectBusyCorrectionItems(query, admin, { sourceRows: ["300"], reason: "Product is not on the website" });
    assert.equal(rejected.items.find((item) => item.sourceRow === "300").status, "rejected");
    assert.equal(rejected.operationalStockChanged, false);

    const snapshotBuffer = await busyWorkbook({
      rows: [["45B-SAFE", "Safe item", "BOX", 0, 1]],
    });
    const snapshotPreview = await previewVerifiedBusySnapshot(query, {
      buffer: snapshotBuffer,
      fileName: "SYNTHETIC_BUSY_Stock_Status_45B.xlsx",
      snapshotDate: "2026-12-19",
    }, admin);
    assert.equal(snapshotPreview.assumedFactorOne, false);
    assert.equal(snapshotPreview.historicalSnapshotsTreatedAsCurrent, false);
    assert.equal(Number(snapshotPreview.rows[0].inventoryQuantity), 50);
    assert.equal(snapshotPreview.rows[0].conversion.factorToBase, "10.0000000000");
    const concurrentSnapshotStage = await Promise.allSettled([
      stageVerifiedBusySnapshot(query, {
        buffer: snapshotBuffer,
        fileName: "SYNTHETIC_BUSY_Stock_Status_45B.xlsx",
        snapshotDate: "2026-12-19",
      }, admin),
      stageVerifiedBusySnapshot(query, {
        buffer: snapshotBuffer,
        fileName: "SYNTHETIC_BUSY_Stock_Status_45B.xlsx",
        snapshotDate: "2026-12-19",
      }, admin),
    ]);
    assert.equal(concurrentSnapshotStage.filter((result) => result.status === "fulfilled").length, 1);
    const stagedSnapshot = concurrentSnapshotStage.find((result) => result.status === "fulfilled").value;
    await assert.rejects(() => stageVerifiedBusySnapshot(query, {
      buffer: snapshotBuffer,
      fileName: "SYNTHETIC_BUSY_Stock_Status_45B.xlsx",
      snapshotDate: "2026-12-19",
    }, admin), /already imported/);
    await assert.rejects(() => approveVerifiedBusySnapshot(query, staff, stagedSnapshot.snapshot.id), /permission/);
    const concurrentApprove = await Promise.allSettled([
      approveVerifiedBusySnapshot(query, admin, stagedSnapshot.snapshot.id),
      approveVerifiedBusySnapshot(query, admin, stagedSnapshot.snapshot.id),
    ]);
    assert.equal(concurrentApprove.filter((result) => result.status === "fulfilled").length, 1);
    const approvedSnapshot = concurrentApprove.find((result) => result.status === "fulfilled").value;
    assert.equal(approvedSnapshot.snapshot.approved, true);
    await assert.rejects(() => approveVerifiedBusySnapshot(query, admin, stagedSnapshot.snapshot.id), /Only a staged|changed during approval/);
    const [historical] = await connection.query("SELECT status FROM busy_stock_snapshots ORDER BY id");
    assert.equal(historical.some((row) => row.status === "Posted"), true);
    const [stockBefore] = await connection.query("SELECT stock_quantity FROM products WHERE sku = '45B-SAFE'");

    const identity = `p${safe.id}:v0:45B-SAFE`;
    await approveCounts(query, admin, identity, 20, 20, "2026-12-20");
    const incompatible = await buildCountReconciliation(query);
    assert.equal(incompatible.fullyVerified, false);
    const blockedCutoff = await prepareBtcCasesFromReconciliation(query, admin);
    assert.equal(blockedCutoff.blocked, true);

    await connection.query("DELETE FROM inventory_sheet_count_staging");
    await connection.query("DELETE FROM inventory_sheet_sync_history WHERE worksheet_key IN ('shop_physical', 'warehouse_physical')");
    await connection.query("DELETE FROM inventory_sheet_row_versions WHERE worksheet_key IN ('shop_physical', 'warehouse_physical')");
    await approveCounts(query, admin, identity, 20, 20, "2026-12-19");
    const recon = await buildCountReconciliation(query);
    assert.equal(recon.historicalBusyTreatedAsCurrent, false);
    assert.equal(recon.purchaseSalesAddedAgain, false);
    assert.equal(recon.currentBusyStockReadable, true);
    assert.equal(Number(recon.rows[0].busyQty), 50);
    assert.equal(recon.rows[0].physicalTotal, 40);
    assert.equal(recon.rows[0].category, "shortage");
    assert.equal(recon.snapshotCoverage, "full");
    assert.equal(recon.fullyVerified, true);

    await connection.query(
      `INSERT INTO accounting_vouchers
        (company_scope, financial_year, transaction_type, series, voucher_number, source_id, voucher_date, amount_total)
       VALUES ('GC', '2026-27', 'purchase', 'PUR', '45B-1', 'later-purchase', '2026-12-20', 10)`
    );
    const later = await buildCountReconciliation(query);
    assert.equal(later.laterMovements.length > 0, true);
    assert.equal(later.fullyVerified, false);
    assert.equal(later.purchaseSalesAddedAgain, false);
    const blockedLater = await prepareBtcCasesFromReconciliation(query, admin);
    assert.equal(blockedLater.blocked, true);
    await connection.query("DELETE FROM accounting_vouchers WHERE source_id = 'later-purchase'");

    const prepared = await prepareBtcCasesFromReconciliation(query, admin);
    assert.equal(prepared.blocked, false);
    assert.equal(prepared.prepared, 1);
    assert.equal(prepared.postingEnabled, false);
    const [stockAfter] = await connection.query("SELECT stock_quantity FROM products WHERE sku = '45B-SAFE'");
    assert.equal(Number(stockAfter[0].stock_quantity), Number(stockBefore[0].stock_quantity));

    const negative = await previewVerifiedBusySnapshot(query, {
      buffer: await busyWorkbook({ rows: [["45B-SAFE", "Safe item", "Pcs.", 0, -2]] }),
      fileName: "SYNTHETIC_BUSY_Stock_Status_45B_NEG.xlsx",
      snapshotDate: "2026-12-19",
    }, admin);
    assert.equal(negative.blocking.negatives, 1);
    assert.equal(negative.approvalBlocked, true);

    const partialBuffer = await busyWorkbook({
      rows: [["45B-SAFE", "Safe item", "Pcs.", 0, 10]],
      toDate: "21-12-2026",
    });
    await connection.query(
      `INSERT INTO products (sku, name, image, stock_quantity, inventory_imported)
       VALUES ('45B-OTHER', 'Other item', '', 3.000000, 0)`
    );
    const partial = await previewVerifiedBusySnapshot(query, {
      buffer: partialBuffer,
      fileName: "SYNTHETIC_BUSY_Stock_Status_45B_PARTIAL.xlsx",
      snapshotDate: "2026-12-21",
    }, admin);
    assert.equal(partial.coverage, "partial");

    const mappingBuffer = await correctionWorkbook({
      extraRows: [["Rejected", "410", "45B-SAFE", "45B-OLD", "Safe item", "10", "Pcs.", "unmatched", "item code corrected", "pending_staff_review"]],
    });
    const mappingPreview = await previewBusyCorrectionReview(query, { buffer: mappingBuffer }, admin);
    const mappedItem = mappingPreview.items.find((item) => item.sourceRow === "410");
    assert.equal(mappedItem.originalItemCode, "45B-OLD");
    assert.equal(mappedItem.bulkEligible, false);
    await stageBusyCorrectionReview(query, { buffer: mappingBuffer }, admin);
    await approveBusyCorrectionItems(query, admin, { sourceRows: ["410"], resolved: true, reason: "Verified original BUSY code" });
    const mappings = await loadApprovedBusyCodeMappings(query);
    assert.equal(mappings.get("45B-OLD")?.catalogIdentity, identity);
    const [skuRows] = await connection.query("SELECT sku FROM products WHERE id = ?", [safe.id]);
    assert.equal(skuRows[0].sku, "45B-SAFE");
    const originalCodePreview = await previewVerifiedBusySnapshot(query, {
      buffer: await busyWorkbook({ rows: [["45B-OLD", "Safe item", "Pcs.", 0, 10]] }),
      fileName: "SYNTHETIC_BUSY_Stock_Status_45B_ORIGINAL.xlsx",
      snapshotDate: "2026-12-19",
    }, admin);
    assert.equal(originalCodePreview.rows[0].matchStatus, "mapped");
    assert.equal(originalCodePreview.rows[0].catalogIdentity, identity);
    assert.equal(originalCodePreview.rows[0].accepted, true);

    const staleOlder = await stageVerifiedBusySnapshot(query, {
      buffer: await busyWorkbook({ rows: [["45B-SAFE", "Safe item", "Pcs.", 0, 11]] }),
      fileName: "SYNTHETIC_BUSY_Stock_Status_45B_STALE.xlsx",
      snapshotDate: "2026-12-19",
    }, admin);
    const staleNewer = await stageVerifiedBusySnapshot(query, {
      buffer: await busyWorkbook({ rows: [["45B-SAFE", "Safe item", "Pcs.", 0, 12]] }),
      fileName: "SYNTHETIC_BUSY_Stock_Status_45B_NEWER.xlsx",
      snapshotDate: "2026-12-19",
    }, admin);
    await assert.rejects(() => approveVerifiedBusySnapshot(query, admin, staleOlder.snapshot.id), /stale/);
    const newerApproved = await approveVerifiedBusySnapshot(query, admin, staleNewer.snapshot.id);
    assert.equal(newerApproved.snapshot.approved, true);
    const [stockFinal] = await connection.query("SELECT stock_quantity FROM products WHERE sku = '45B-SAFE'");
    assert.equal(Number(stockFinal[0].stock_quantity), Number(stockBefore[0].stock_quantity));
  } finally {
    await connection.end();
  }
});
