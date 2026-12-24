import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import {
  classifySnapshotBoundary,
  detectStockStatusHeader,
  extractStockStatusPeriod,
  mapGodownWorksheetRows,
  mapWorksheetRows,
  parseItemCode,
  suggestGodownColumnMapping,
  headerCells,
} from "../services/inventory-spreadsheet-mapping.js";
import { readInventoryWorkbook, worksheetMatrix } from "../services/inventory-spreadsheet-reader.js";
import { classifyReconciliationStatus, calculateBtcDifference } from "../services/inventory-reconciliation.js";
import { previewBusyRegisterImport } from "../services/busy-register-preview.js";
import { previewGodownWarehouseImport, confirmGodownWarehouseImport } from "../services/godown-warehouse-preview.js";
import { inspectBusyWorkbook } from "../services/busy-stock-import.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const registerFixtureDir = path.resolve(here, "../../outputs/step43e-synthetic-fixtures");

async function workbookBuffer(sheetName, rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  rows.forEach((row) => sheet.addRow(row));
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test("genuine Stock Status headers, period, whitespace, totals, missing and duplicate codes", async () => {
  const buffer = await workbookBuffer("Sheet1", [
    ["GOLDEN CREATION"],
    ["Stock Status"],
    ["From 1-4-2026 to 19-12-2026"],
    ["Material Centre : Main Store"],
    ["Group : Z MAIN DATA"],
    ["Title spacer"],
    ["ITEM CODE", "Item Details", "ITEM GROUP", "BARCODE", "Unit", "Op.Qty", "Cl. Qty"],
    [" 16906 ", "Pen", "PENS", "111", "Pcs.", 1, 4],
    ["", "Missing code row", "PENS", "", "Pcs.", 0, 1],
    ["40448", "Dup A", "PENS", "", "Pcs.", 0, 2],
    ["40448", "Dup B", "PENS", "", "Pcs.", 0, 3],
    ["001242", "Leading zero", "PENS", "", "Pcs.", 0, -2],
    ["", "", "", "", "", "", ""],
    ["", "Total", "", "", "", 1, 8],
  ]);
  const workbook = await readInventoryWorkbook(buffer, "SYNTHETIC_BUSY_Stock_Status_GenuineFormat.xlsx");
  const sheet = worksheetMatrix(workbook, "Sheet1");
  const detected = detectStockStatusHeader(sheet);
  const period = extractStockStatusPeriod(sheet);
  assert.equal(detected.headerRow, 7);
  assert.equal(detected.genuineFormat, true);
  assert.equal(period.snapshotDate, "2026-12-19");
  assert.equal(period.materialCentre, "Main Store");
  assert.equal(parseItemCode({ text: " 16906 ", raw: " 16906 ", type: "text" }).value, "16906");
  assert.equal(parseItemCode({ text: "001242", raw: "001242", type: "text" }).value, "001242");
  const mapped = mapWorksheetRows(sheet, { headerRow: detected.headerRow, mapping: detected.mapping });
  assert.equal(mapped.rows.length, 5);
  assert.equal(mapped.rows[0].itemCode, "16906");
  assert.equal(mapped.rows[1].itemCodeOk, false);
  assert.equal(mapped.rows.filter((row) => row.itemCode === "40448").length, 2);
  assert.equal(mapped.rows[4].itemCode, "001242");
  assert.equal(mapped.rows[4].closingQty, -2);
  assert.equal(mapped.rows[4].negativeBusyStock, true);
  const inspect = await inspectBusyWorkbook(buffer, "SYNTHETIC_BUSY_Stock_Status_GenuineFormat.xlsx");
  assert.equal(inspect.worksheets[0].detectedHeaderRow, 7);
  assert.equal(inspect.worksheets[0].reportPeriod.snapshotDate, "2026-12-19");
});

test("Godown mapping preserves QTY IN OUT balance and does not invent missing balance or count date", async () => {
  const buffer = await workbookBuffer("Products", [
    ["Handle", "Title", "Brand", "Variant SKU", "QTY", "IN", "OUT", "balance", "Variant Price", "Variant Barcode"],
    ["pen-a", "Pen A", "Brand", "12570", 5, "", "", "", 10, "111"],
    ["pen-b", "Pen B", "Brand", "16906", 4, 1, 2, 3, 10, "222"],
    ["pen-c", "Pen C", "Brand", "001242", 2, "", "", 2, 10, "333"],
  ]);
  const workbook = await readInventoryWorkbook(buffer, "SYNTHETIC_GODOWN.xlsx");
  const sheet = worksheetMatrix(workbook, "Products");
  const mapping = suggestGodownColumnMapping(headerCells(sheet, 1));
  assert.equal(mapping.variantSku, "Variant SKU");
  assert.equal(mapping.balance, "balance");
  const mapped = mapGodownWorksheetRows(sheet, { headerRow: 1, mapping });
  assert.equal(mapped.rows.length, 3);
  assert.equal(mapped.rows[0].balanceMissing, true);
  assert.equal(mapped.rows[0].balance, null);
  assert.equal(mapped.rows[0].countDate, null);
  assert.equal(mapped.rows[0].uom, null);
  assert.equal(mapped.rows[1].balanceAgrees, true);
  assert.equal(mapped.rows[2].inboundBlank, true);
  assert.equal(mapped.rows[2].qty, 2);
  assert.equal(mapped.rows[2].balance, 2);
  const preview = await previewGodownWarehouseImport(null, {
    buffer,
    fileName: "SYNTHETIC_GODOWN.xlsx",
    busyIdentityRows: [{ itemCode: "16906", uom: "Pcs." }],
  });
  assert.equal(preview.countDate, null);
  assert.equal(preview.operationalApplication, "not_applied");
  assert.equal(preview.rows[1].uom, "Pcs.");
  assert.equal(preview.rows[0].uom, null);
  await assert.rejects(() => confirmGodownWarehouseImport(), /staging-only/);
});

test("missing shop counts stay Not Counted and shop stock is not derived from BUSY minus warehouse", () => {
  const classified = classifyReconciliationStatus({
    itemCode: "16906",
    mapped: true,
    inventoryUom: "Pcs.",
    busyUom: "Pcs.",
    busyBookStock: 10,
    shopRecorded: false,
    warehouseRecorded: true,
    warehouseStock: 3,
    warehouseVerified: true,
  });
  assert.equal(classified.shop.quantity, null);
  assert.equal(classified.countVerification, "Not Counted");
  assert.equal(classified.btcDifference, null);
  assert.equal(calculateBtcDifference({
    busyBookStock: 10,
    shopCount: null,
    warehouseCount: 3,
    countsVerified: false,
    skuMapped: true,
    uomCompatible: true,
  }), null);
});

test("negative BUSY book stock is preserved and flagged without treating physical negatives as valid", () => {
  const classified = classifyReconciliationStatus({
    itemCode: "16906",
    mapped: true,
    inventoryUom: "Pcs.",
    busyUom: "Pcs.",
    busyBookStock: -2,
    shopRecorded: true,
    shopStock: 1,
    shopVerified: true,
    warehouseRecorded: true,
    warehouseStock: 1,
    warehouseVerified: true,
  });
  assert.equal(classified.busyBookStock, -2);
  assert.equal(classified.blockers.includes("negative_busy_book"), true);
  assert.equal(classified.btcDifference, null);
  const physical = classifyReconciliationStatus({
    itemCode: "16906",
    mapped: true,
    inventoryUom: "Pcs.",
    busyUom: "Pcs.",
    busyBookStock: 4,
    shopRecorded: true,
    shopStock: -1,
    shopVerified: true,
    warehouseRecorded: true,
    warehouseStock: 1,
    warehouseVerified: true,
  });
  assert.equal(physical.blockers.includes("invalid_quantities"), true);
});

test("snapshot boundaries and website duplicate protection keep movement preview at zero", async () => {
  assert.equal(classifySnapshotBoundary("2026-12-18", "2026-12-19"), "pre_snapshot");
  assert.equal(classifySnapshotBoundary("2026-12-19", "2026-12-19"), "same_day_cutoff_unknown");
  assert.equal(classifySnapshotBoundary("2026-12-20", "2026-12-19"), "post_snapshot");
  const buffer = fs.readFileSync(path.join(registerFixtureDir, "SYNTHETIC_BUSY_Sales_Register_GenuineFormat.xlsx"));
  const preview = await previewBusyRegisterImport(null, {
    buffer,
    fileName: "SYNTHETIC_BUSY_Sales_Register_GenuineFormat.xlsx",
    worksheetName: "Sales Register",
    headerRow: 1,
    importType: "sales",
    snapshotEndDate: "2026-12-19",
  });
  assert.equal(preview.combinedBusyBookStockCentres.includes("Main Store"), true);
  assert.equal(preview.unresolvedMaterialCentres.length, 0);
  assert.equal(preview.lines.every((line) => line.physicalLocationAssignment === "requires_separate_evidence"), true);
  const replayed = preview.lines.filter((line) => line.replayBlocked);
  assert.equal(replayed.length > 0, true);
  assert.equal(replayed.every((line) => line.movementPreviewQty === 0), true);
});
