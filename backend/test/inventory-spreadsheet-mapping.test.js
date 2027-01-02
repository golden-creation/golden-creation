import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import { createRequire } from "node:module";
import {
  headerCells,
  mapWorksheetRows,
  parseItemCode,
  parseQuantity,
  integerCompatibleQuantity,
  mapCountWorksheetRows,
  suggestColumnMapping,
  suggestCountColumnMapping,
  validateRequiredCountMapping,
  validateRequiredMapping,
} from "../services/inventory-spreadsheet-mapping.js";
import { readInventoryWorkbook, worksheetMatrix } from "../services/inventory-spreadsheet-reader.js";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";

const require = createRequire(import.meta.url);

async function workbookBuffer(rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Stock Status");
  rows.forEach((row) => sheet.addRow(row));
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test("schema helper refuses production and local catalog databases", () => {
  assert.throws(() => refuseInventorySchemaTarget("goldencreation_db"));
  assert.throws(() => refuseInventorySchemaTarget("goldencreation_local"));
  assert.equal(refuseInventorySchemaTarget("gc_ci"), "gc_ci");
  assert.equal(refuseInventorySchemaTarget("gc_43c_itest"), "gc_43c_itest");
});

test("header suggestions map synthetic names without column letters", async () => {
  const buffer = await workbookBuffer([
    ["SYNTHETIC DEVELOPMENT FIXTURE — NOT AN OFFICIAL BUSY EXPORT"],
    ["SYNTHETIC ITEM CODE", "SYNTHETIC ITEM NAME", "SYNTHETIC UNIT", "SYNTHETIC OP QTY", "SYNTHETIC CL QTY", "SYNTHETIC SNAPSHOT DATE"],
    ["001242", "Paper", "REAM", 1, 2, "2026-12-21"],
  ]);
  const workbook = await readInventoryWorkbook(buffer, "SYNTHETIC_BUSY_Stock_Status.xlsx");
  const sheet = worksheetMatrix(workbook, "Stock Status");
  const headers = headerCells(sheet, 2);
  const mapping = suggestColumnMapping(headers);
  assert.equal(mapping.itemCode, "SYNTHETIC ITEM CODE");
  assert.equal(mapping.closingQty, "SYNTHETIC CL QTY");
  assert.equal(mapping.uom, "SYNTHETIC UNIT");
  assert.deepEqual(validateRequiredMapping(mapping), []);
  const mapped = mapWorksheetRows(sheet, { headerRow: 2, mapping });
  assert.equal(mapped.rows[0].itemCode, "001242");
  assert.equal(mapped.rows[0].closingQty, 2);
});

test("alternate headers can be mapped manually", async () => {
  const buffer = await workbookBuffer([
    ["SYNTHETIC DEVELOPMENT FIXTURE — NOT AN OFFICIAL BUSY EXPORT"],
    ["Code", "Name", "UOM", "Opening", "Closing", "As Of"],
    ["001242", "Paper", "REAM", 1, 2, "2026-12-21"],
  ]);
  const workbook = await readInventoryWorkbook(buffer, "alt.xlsx");
  const sheet = worksheetMatrix(workbook, "Stock Status");
  const mapped = mapWorksheetRows(sheet, {
    headerRow: 2,
    mapping: {
      itemCode: "Code",
      itemName: "Name",
      openingQty: "Opening",
      closingQty: "Closing",
      uom: "UOM",
      snapshotDate: "As Of",
    },
  });
  assert.equal(mapped.ok, true);
  assert.equal(mapped.rows[0].itemCode, "001242");
});

test("numeric item codes are rejected and leading zeros in text are preserved", () => {
  assert.equal(parseItemCode({ text: "001242", raw: "001242", type: "text" }).value, "001242");
  const numeric = parseItemCode({ text: "1242", raw: 1242, type: "number", numericIdentityUnsafe: true });
  assert.equal(numeric.ok, false);
  assert.match(numeric.message, /Numeric item code/);
});

test("missing quantities stay missing and invalid quantities are rejected", () => {
  assert.deepEqual(parseQuantity({ text: "", raw: null }), { ok: true, missing: true, value: null });
  assert.equal(parseQuantity({ text: "0", raw: 0 }).value, 0);
  assert.equal(parseQuantity({ text: "1.75", raw: 1.75 }).value, 1.75);
  assert.equal(parseQuantity({ text: "abc", raw: "abc" }).ok, false);
});

test("CSV import preserves leading zeros as text", async () => {
  const csv = Buffer.from("SYNTHETIC ITEM CODE,SYNTHETIC CL QTY,SYNTHETIC UNIT\n001242,4,REAM\n");
  const workbook = await readInventoryWorkbook(csv, "synthetic.csv");
  const sheet = worksheetMatrix(workbook);
  const mapping = suggestColumnMapping(headerCells(sheet, 1));
  const mapped = mapWorksheetRows(sheet, { headerRow: 1, mapping });
  assert.equal(mapped.rows[0].itemCode, "001242");
});

test("XLS import is supported when the spreadsheet reader is available", async (t) => {
  let xlsx;
  try {
    xlsx = require("../../saas-panel/node_modules/xlsx");
  } catch {
    t.skip("xlsx reader is not installed");
    return;
  }
  const sheet = xlsx.utils.aoa_to_sheet([
    ["SYNTHETIC ITEM CODE", "SYNTHETIC CL QTY", "SYNTHETIC UNIT"],
    ["001242", 4, "REAM"],
  ]);
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, sheet, "Stock");
  const buffer = xlsx.write(workbook, { type: "buffer", bookType: "xls" });
  const parsed = await readInventoryWorkbook(buffer, "synthetic.xls");
  assert.equal(parsed[0].rows[1][0].text, "001242");
});

test("physical count mapping keeps blank quantity distinct from explicit zero", async () => {
  const buffer = await workbookBuffer([
    ["SYNTHETIC DEVELOPMENT FIXTURE — NOT AN OFFICIAL BUSY EXPORT"],
    ["SYNTHETIC ITEM CODE", "SYNTHETIC QTY", "SYNTHETIC UNIT", "SYNTHETIC COUNT DATE"],
    ["001242", 22, "REAM", "2026-12-21"],
    ["000000", 0, "PCS", "2026-12-21"],
    ["001244", "", "PCS", "2026-12-21"],
  ]);
  const workbook = await readInventoryWorkbook(buffer, "SYNTHETIC_Shop_Stock.xlsx");
  const sheet = worksheetMatrix(workbook, "Stock Status");
  const headers = headerCells(sheet, 2);
  const mapping = suggestCountColumnMapping(headers);
  assert.equal(mapping.itemCode, "SYNTHETIC ITEM CODE");
  assert.equal(mapping.countQty, "SYNTHETIC QTY");
  assert.deepEqual(validateRequiredCountMapping(mapping), []);
  const mapped = mapCountWorksheetRows(sheet, { headerRow: 2, mapping });
  assert.equal(mapped.ok, true);
  assert.equal(mapped.rows[0].itemCode, "001242");
  assert.equal(mapped.rows[1].countQty, 0);
  assert.equal(mapped.rows[2].countMissing, true);
  assert.equal(mapped.rows[2].countQty, null);
  assert.equal(integerCompatibleQuantity(1.75), false);
  assert.equal(integerCompatibleQuantity(2), true);
});
