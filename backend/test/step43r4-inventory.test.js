import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { quantityKind, applyPopulatedAutoFilter, columnLetter } from "../services/inventory-xlsx.js";
import {
  buildWarehouseCorrectionWorkbook,
  warehouseCorrectionRecords,
  warehouseCorrectionSummary,
} from "../services/warehouse-stock-correction.js";
import {
  buildRegisterCorrectionWorkbook,
  registerCorrectionFilename,
  registerCorrectionRecords,
} from "../services/busy-register-correction.js";
import {
  classifySheetTone,
  createFakeSheetsTransport,
  createServiceAccountSheetsTransport,
  proposedSheetStructure,
  SHEET_WORKSHEETS,
  validateGoogleSheetsServerConfig,
} from "../services/google-sheets-adapter.js";
import { previewGodownWarehouseImport } from "../services/godown-warehouse-preview.js";
import { confirmGodownWarehouseImport } from "../services/godown-warehouse-preview.js";

async function warehouseBuffer() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Products");
  sheet.addRow(["Handle", "Title", "Brand", "Variant SKU", "QTY", "IN", "OUT", "balance", "Variant Price", "Variant Barcode"]);
  sheet.addRow(["syn-a", "Synthetic A", "Brand", "001242", 4, "", "", 4, 10, "111"]);
  sheet.addRow(["syn-b", "Synthetic B", "Brand", "16906", 0, "", "", 0, 10, "222"]);
  sheet.addRow(["syn-c", "Synthetic C", "Brand", "40448", 5, "", "", "", 10, "333"]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test("quantity kinds distinguish missing, unverified zero, and confirmed zero", () => {
  assert.equal(quantityKind(null), "missing");
  assert.equal(quantityKind(""), "missing");
  assert.equal(quantityKind(0, { verified: false }), "unverified_zero");
  assert.equal(quantityKind(0, { verified: true }), "confirmed_zero");
  assert.equal(quantityKind(4, { verified: true }), "verified_positive");
  assert.equal(quantityKind(4, { verified: false }), "unverified");
  assert.equal(columnLetter(17), "Q");
});

test("warehouse preview never derives shop stock from BUSY minus warehouse", async () => {
  const preview = await previewGodownWarehouseImport(null, {
    buffer: await warehouseBuffer(),
    fileName: "SYNTHETIC_Warehouse.xlsx",
    busyIdentityRows: [{ itemCode: "001242", uom: "PCS" }],
  });
  assert.deepEqual(preview.physicalBuckets, ["shop", "warehouse"]);
  assert.equal(preview.busyMainStoreIsCombinedBookStock, true);
  assert.equal(preview.shopPhysicalFromBusyMinusWarehouse, false);
  assert.equal(preview.duplicateWarehouseCountingPrevented, true);
  assert.equal(preview.warehouseQuantitiesApplied, false);
  assert.equal(preview.countDate, null);
  assert.equal(preview.countDateInvented, false);
  assert.equal(preview.rows[0].inboundBlank, true);
  assert.equal(preview.rows[1].quantityKind, "unverified_zero");
  assert.equal(preview.rows[2].balanceMissing, true);
  assert.equal(preview.rows[2].quantityKind, "missing");
  await assert.rejects(() => confirmGodownWarehouseImport(), /Warehouse recorded balances/);
});

test("warehouse correction workbook preserves blank IN/OUT and does not invent count dates", async () => {
  const preview = await previewGodownWarehouseImport(null, {
    buffer: await warehouseBuffer(),
    fileName: "SYNTHETIC_Warehouse.xlsx",
    busyIdentityRows: [{ itemCode: "001242", uom: "PCS" }],
  });
  const summary = warehouseCorrectionSummary(preview);
  assert.equal(summary.blankMovement, 3);
  assert.equal(summary.missingBalance, 1);
  assert.equal(summary.unverifiedZero, 1);
  const records = warehouseCorrectionRecords(preview);
  assert.equal(records.every((row) => row.physical_count_date === ""), true);
  assert.equal(records.find((row) => row.item_code === "001242").inbound, "blank");
  assert.equal(records.find((row) => row.item_code === "16906").recorded_balance, "unverified zero");
  assert.equal(records.find((row) => row.item_code === "40448").recorded_balance, "missing");
  const workbook = await buildWarehouseCorrectionWorkbook(preview);
  const buffer = await workbook.xlsx.writeBuffer();
  const opened = new ExcelJS.Workbook();
  await opened.xlsx.load(buffer);
  assert.ok(opened.getWorksheet("Summary"));
  const exceptions = opened.getWorksheet("Exceptions");
  const physical = opened.getWorksheet("Physical Verification");
  assert.ok(exceptions);
  assert.ok(physical);
  assert.equal(exceptions.getRow(1).getCell(1).value, "Source row");
  assert.equal(exceptions.getRow(1).getCell(2).value, "Item code / SKU");
  assert.equal(String(exceptions.autoFilter).startsWith("A1:"), true);
  assert.notEqual(String(exceptions.autoFilter), "A1:P1");
  assert.equal(physical.rowCount, preview.rows.length + 1);
});

test("purchase and sales correction workbooks use distinct filenames and sales identity columns", async () => {
  assert.equal(registerCorrectionFilename("purchase"), "purchase-register-correction.xlsx");
  assert.equal(registerCorrectionFilename("sales"), "sales-register-correction.xlsx");
  const purchase = await buildRegisterCorrectionWorkbook({
    importType: "purchase",
    itemCount: 1,
    unmatchedReviewCount: 1,
    lines: [{
      date: "2026-12-16",
      billNo: "P-1",
      rowNumber: 4,
      itemCode: "001242",
      itemDetails: "Pen",
      qty: 2,
      unit: "PCS",
      matchStatus: "unmatched",
      errors: ["Unmatched item code"],
      warnings: [],
      reviewStatus: "manual_review_required",
    }],
  });
  const sales = await buildRegisterCorrectionWorkbook({
    importType: "sales",
    itemCount: 1,
    unmatchedReviewCount: 1,
    lines: [{
      date: "2026-12-17",
      billNo: "S-1",
      rowNumber: 5,
      itemCode: "16906",
      itemDetails: "Notebook",
      qty: 1,
      unit: "PCS",
      matchStatus: "mapped",
      errors: ["Website order identity cannot be established; manual review required"],
      warnings: [],
      reviewStatus: "manual_review_required",
      websiteIdentityEstablished: false,
      movementPreviewQty: 0,
    }],
  });
  const purchaseOpened = new ExcelJS.Workbook();
  await purchaseOpened.xlsx.load(await purchase.xlsx.writeBuffer());
  const salesOpened = new ExcelJS.Workbook();
  await salesOpened.xlsx.load(await sales.xlsx.writeBuffer());
  const purchaseSheet = purchaseOpened.getWorksheet("Purchase");
  const salesSheet = salesOpened.getWorksheet("Sales");
  assert.equal(purchaseSheet.getRow(1).getCell(1).value, "Transaction date");
  assert.equal(salesSheet.getRow(1).getCell(14).value, "Sale source");
  assert.equal(salesSheet.getRow(2).getCell(19).value, "Blocked · 0");
  assert.equal(registerCorrectionRecords({ importType: "sales", lines: [{ reviewStatus: "manual_review_required", matchStatus: "mapped", movementPreviewQty: 0 }] })[0].proposed_stock_effect, "Blocked · 0");
  assert.equal(String(purchaseSheet.autoFilter).startsWith("A1:"), true);
});

test("Google Sheets adapter stays gated and rejects live transport", async () => {
  const structure = proposedSheetStructure();
  assert.equal(structure.length, 10);
  assert.deepEqual(SHEET_WORKSHEETS.map((sheet) => sheet.title), [
    "Item Master",
    "BUSY Book Stock",
    "Shop Physical Stock",
    "Warehouse Physical Stock",
    "BTC Reconciliation",
    "Purchase Register",
    "Sales Register",
    "Stock Transfers",
    "Inventory Summary",
    "Sync History",
  ]);
  const missing = validateGoogleSheetsServerConfig({});
  assert.equal(missing.configured, false);
  assert.equal(missing.liveExecution, false);
  assert.equal(missing.schedulerEnabled, false);
  assert.equal(missing.credentialsExposed, false);
  const live = createServiceAccountSheetsTransport({
    GOOGLE_SHEETS_CLIENT_EMAIL: "inventory@example.test",
    GOOGLE_SHEETS_PRIVATE_KEY: "not-a-real-key",
    GOOGLE_SHEETS_SPREADSHEET_ID: "spreadsheet",
    GOOGLE_SHEETS_LIVE: "true",
  });
  assert.equal(live.live, false);
  await assert.rejects(() => live.readWorksheet(), /disabled|stay disabled/);
  await assert.rejects(() => live.writeWorksheet(), /disabled/);
  const fake = createFakeSheetsTransport();
  fake.seed("fake-gc-inventory", "shop_physical", { headers: ["Item Code"], rows: [] });
  const sheet = await fake.readWorksheet({ spreadsheetId: "fake-gc-inventory", worksheetId: "shop_physical" });
  assert.deepEqual(sheet.headers, ["Item Code"]);
  await assert.rejects(() => fake.writeWorksheet(), /disabled/);
  assert.equal(classifySheetTone({ matched: true }), "green");
  assert.equal(classifySheetTone({ discrepancy: true }), "orange");
  assert.equal(classifySheetTone({ missing: true }), "red");
  const dummy = { columns: [{}, {}], rowCount: 4, getRow: () => ({ font: {} }) };
  applyPopulatedAutoFilter(dummy);
  assert.equal(dummy.autoFilter, "A1:B4");
});
