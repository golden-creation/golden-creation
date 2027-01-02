import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import {
  buildBusyStockCorrectionWorkbook,
  busyStockCorrectionRecords,
  busyStockCorrectionSummary,
} from "../services/busy-stock-correction.js";

const preview = {
  rows: [
    {
      rowNumber: 8,
      itemCode: "",
      itemCodeOk: false,
      itemName: "Missing code item",
      openingQty: 0,
      closingQty: 0,
      uom: "Pcs.",
      matchStatus: "invalid",
      errors: ["Item code is required"],
      warnings: [],
    },
    {
      rowNumber: 26,
      itemCode: "19107",
      itemCodeOk: true,
      itemName: "Negative item",
      openingQty: 3,
      closingQty: -1,
      uom: "Pcs.",
      matchStatus: "mapped",
      negativeBusyStock: true,
      errors: [],
      warnings: ["Negative BUSY book quantity requires reconciliation"],
    },
    {
      rowNumber: 40,
      itemCode: "16906",
      itemCodeOk: true,
      itemName: "Mapped conversion",
      openingQty: 1,
      closingQty: 2,
      uom: "SET",
      inventoryUom: "",
      matchStatus: "mapped",
      conversionBlocked: true,
      errors: [],
      warnings: ["Unit conversion is blocked for this catalog identity"],
    },
    {
      rowNumber: 343,
      itemCode: "40448",
      itemCodeOk: true,
      itemName: "Duplicate A",
      openingQty: 0,
      closingQty: 1,
      uom: "SET",
      matchStatus: "duplicate",
      productId: null,
      duplicateRowNumbers: [343, 774],
      errors: ["Duplicate item code"],
      warnings: [],
    },
    {
      rowNumber: 10,
      itemCode: "30032",
      itemCodeOk: true,
      itemName: "Ambiguous item",
      openingQty: 0,
      closingQty: 0,
      uom: "SET",
      matchStatus: "ambiguous",
      productId: null,
      matchCandidates: [
        { sku: "30032", productId: 11, variantId: null, source: "product_sku" },
        { sku: "30032", productId: 12, variantId: null, source: "product_sku" },
      ],
      errors: ["Ambiguous SKU match"],
      warnings: [],
    },
    {
      rowNumber: 11,
      itemCode: "99999",
      itemCodeOk: true,
      itemName: "Accepted unique",
      openingQty: 1,
      closingQty: 1,
      uom: "Pcs.",
      matchStatus: "mapped",
      errors: [],
      warnings: [],
    },
  ],
};

test("BUSY correction workbook keeps rejected, duplicate, ambiguous, negative, and conversion rows", async () => {
  const records = busyStockCorrectionRecords(preview);
  const summary = busyStockCorrectionSummary(preview);
  assert.equal(records.length, 5);
  assert.equal(summary.accepted, 1);
  assert.equal(summary.rejected, 3);
  assert.equal(summary.warningOnly, 2);
  assert.equal(records.filter((row) => row.classification === "Rejected").length, 3);
  assert.equal(records.filter((row) => row.classification === "Warning-only").length, 2);
  assert.equal(records.some((row) => row.item_code === "99999"), false);
  assert.equal(records.find((row) => row.row === 8).proposed_correction, "Supply the missing BUSY item code");
  assert.match(records.find((row) => row.row === 343).duplicate_rows, /343, 774/);
  assert.match(records.find((row) => row.row === 343).proposed_correction, /do not merge automatically/);
  const ambiguous = records.find((row) => row.row === 10);
  assert.match(ambiguous.ambiguous_candidates, /product 11/);
  assert.match(ambiguous.ambiguous_candidates, /product 12/);
  assert.match(ambiguous.proposed_correction, /do not select a product automatically/);
  assert.equal(records.find((row) => row.row === 26).closing_qty, -1);
  assert.match(records.find((row) => row.row === 26).warnings, /Negative BUSY book quantity/);
  assert.match(records.find((row) => row.row === 40).warnings, /Unit conversion is blocked/);
  assert.equal(records.every((row) => row.staff_remarks === ""), true);
  assert.equal(records.every((row) => row.verification_status === "pending_staff_review"), true);

  const workbook = await buildBusyStockCorrectionWorkbook(preview);
  const buffer = await workbook.xlsx.writeBuffer();
  const opened = new ExcelJS.Workbook();
  await opened.xlsx.load(buffer);
  const sheet = opened.getWorksheet("Correction");
  assert.ok(sheet);
  assert.equal(sheet.getRow(1).getCell(1).value, "Classification");
  assert.equal(sheet.getRow(1).getCell(3).value, "Item Code");
  assert.equal(sheet.getRow(1).getCell(15).value, "Proposed correction");
  assert.equal(sheet.getRow(1).getCell(16).value, "Staff remarks");
  assert.equal(sheet.rowCount, 6);
  assert.ok(sheet.autoFilter);
  assert.equal(String(sheet.autoFilter), "A1:Q6");
  const summarySheet = opened.getWorksheet("Summary");
  assert.equal(summarySheet.getRow(4).getCell(1).value, "Rejected");
  assert.equal(summarySheet.getRow(4).getCell(2).value, 3);
  assert.equal(summarySheet.getRow(5).getCell(1).value, "Warning-only");
  assert.equal(summarySheet.getRow(5).getCell(2).value, 2);
});
