import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  mapRegisterWorksheetRows,
  parseItemCode,
  parseLosslessIdentity,
  parseRegisterDate,
  requireRegisterImportType,
  suggestRegisterColumnMapping,
  headerCells,
} from "../services/inventory-spreadsheet-mapping.js";
import { excelCalendarDate, readInventoryWorkbook, worksheetMatrix } from "../services/inventory-spreadsheet-reader.js";
import { inspectBusyRegisterWorkbook, previewBusyRegisterImport, confirmBusyRegisterImport } from "../services/busy-register-preview.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureDir = path.resolve(here, "../../outputs/step43e-synthetic-fixtures");

async function loadSheet(fileName, sheetName) {
  const buffer = fs.readFileSync(path.join(fixtureDir, fileName));
  const workbook = await readInventoryWorkbook(buffer, fileName);
  return { buffer, workbook, sheet: worksheetMatrix(workbook, sheetName) };
}

test("stock import still rejects numeric item codes", () => {
  const numeric = parseItemCode({ text: "1242", raw: 1242, type: "number", numericIdentityUnsafe: true });
  assert.equal(numeric.ok, false);
});

test("register identities keep text leading zeros and lossless numeric codes", () => {
  assert.equal(parseLosslessIdentity({ text: "001242", raw: "001242", type: "text" }).value, "001242");
  assert.equal(parseLosslessIdentity({ text: "40471", raw: 40471, type: "number" }).value, "40471");
  assert.equal(parseLosslessIdentity({ text: "01242", raw: 1242, type: "number" }).value, "01242");
  const unsafe = parseLosslessIdentity({ text: "9007199254740992", raw: 9007199254740992, type: "number" });
  assert.equal(unsafe.ok, false);
  assert.equal(unsafe.precisionLost, true);
  const scientific = parseLosslessIdentity({ text: "4.00E+12", raw: "4.00E+12", type: "text" }, { field: "Bar code" });
  assert.equal(scientific.ok, false);
});

test("Excel register dates keep the calendar day across time zones", () => {
  const istMidnight = new Date("2026-12-15T18:30:00.000Z");
  assert.equal(excelCalendarDate(istMidnight), "2026-12-16");
  assert.equal(parseRegisterDate({ type: "date", text: "2026-12-15", raw: istMidnight }).value, "2026-12-16");
  assert.equal(excelCalendarDate(new Date("2026-12-16T00:00:00.000Z")), "2026-12-16");
});

test("explicit import type is required and worksheet name is ignored", () => {
  assert.throws(() => requireRegisterImportType(""), /Explicit import type/);
  assert.throws(() => requireRegisterImportType("Sales Register"), /Explicit import type/);
  assert.equal(requireRegisterImportType("purchase"), "purchase");
});

test("genuine-format purchase fixture groups bills and keeps units distinct", async () => {
  const { sheet } = await loadSheet("SYNTHETIC_BUSY_Purchase_Register_GenuineFormat.xlsx", "Sales Register");
  const mapping = suggestRegisterColumnMapping(headerCells(sheet, 1));
  assert.equal(mapping.itemCode, "Item Code");
  assert.equal(mapping.qty, "Qty.");
  assert.equal(mapping.barcode, "Bar Code");
  const mapped = mapRegisterWorksheetRows(sheet, { headerRow: 1, mapping, importType: "purchase" });
  assert.equal(mapped.ok, true);
  assert.equal(mapped.billCount, 3);
  assert.equal(mapped.itemCount, 5);
  assert.equal(mapped.rows[1].billNo, "SYN-PUR-1001");
  assert.equal(mapped.rows[1].date, "2026-12-16");
  assert.equal(mapped.rows[1].itemCode, "90002");
  assert.deepEqual([...new Set(mapped.rows.map((row) => row.unit))], ["Pcs.", "SET", "BOX", "PKT", "PAD"]);
  assert.equal(mapped.bills[0].billTotal, 150);
  assert.equal(mapped.bills[0].lines[0].itemAmount, 100);
  assert.equal(mapped.rows[0].materialCentreStatus, "combined_busy_book_stock");
});

test("sales fixture skips blank rows and does not import Sheet1", async () => {
  const { buffer, sheet } = await loadSheet("SYNTHETIC_BUSY_Sales_Register_GenuineFormat.xlsx", "Sales Register");
  const mapping = suggestRegisterColumnMapping(headerCells(sheet, 1));
  const mapped = mapRegisterWorksheetRows(sheet, { headerRow: 1, mapping, importType: "sales" });
  assert.equal(mapped.billCount, 4);
  assert.equal(mapped.itemCount, 5);
  assert.equal(mapped.rows[3].billNo, "1458");
  assert.equal(mapped.bills[0].billTotal, 80);
  assert.equal(mapped.bills[0].lines[0].itemAmount, 100);
  const inspect = await inspectBusyRegisterWorkbook(buffer, "SYNTHETIC_BUSY_Sales_Register_GenuineFormat.xlsx");
  assert.equal(inspect.worksheets.find((item) => item.name === "Sheet1").incompleteFinancialSheet, true);
  await assert.rejects(
    () => previewBusyRegisterImport(null, {
      buffer,
      fileName: "SYNTHETIC_BUSY_Sales_Register_GenuineFormat.xlsx",
      worksheetName: "Sheet1",
      headerRow: 1,
      importType: "sales",
    }),
    /cannot be imported/
  );
});

test("orphan continuation, malformed identities, and challan type stay separate", async () => {
  const malformed = await loadSheet("SYNTHETIC_BUSY_Register_Malformed.xlsx", "Sales Register");
  const mapping = suggestRegisterColumnMapping(headerCells(malformed.sheet, 1));
  const mapped = mapRegisterWorksheetRows(malformed.sheet, { headerRow: 1, mapping, importType: "purchase" });
  assert.match(mapped.rows[0].errors.join(" "), /Orphan continuation/);
  assert.equal(mapped.rows[1].itemCode, "001242");
  assert.match(mapped.rows[1].errors.join(" "), /scientific notation|Invalid item amount/);
  assert.equal(mapped.rows[2].itemCodePrecisionLost, true);

  const challan = await loadSheet("SYNTHETIC_BUSY_Delivery_Challan_Format.xlsx", "Sales Register");
  const challanMapped = mapRegisterWorksheetRows(challan.sheet, {
    headerRow: 1,
    mapping: suggestRegisterColumnMapping(headerCells(challan.sheet, 1)),
    importType: "delivery_challan",
  });
  assert.equal(challanMapped.itemCount, 0);
  await assert.rejects(() => confirmBusyRegisterImport(), /isolated database preview|Preview token/);
});

test("SKU match does not invent inventory UOM from the register unit", async () => {
  const { buffer } = await loadSheet("SYNTHETIC_BUSY_Purchase_Register_GenuineFormat.xlsx", "Sales Register");
  const query = async (sql) => {
    if (/inventory_import_previews/i.test(sql)) {
      const error = new Error("preview table absent");
      error.code = "ER_NO_SUCH_TABLE";
      throw error;
    }
    if (/FROM products/i.test(sql)) {
      return ["90001", "90002", "90003", "90004"].map((sku, index) => ({ id: index + 1, sku }));
    }
    if (/FROM product_variants/i.test(sql) || /FROM inventory_item_map/i.test(sql)) return [];
    return [];
  };
  const preview = await previewBusyRegisterImport(query, {
    buffer,
    fileName: "SYNTHETIC_BUSY_Purchase_Register_GenuineFormat.xlsx",
    worksheetName: "Sales Register",
    headerRow: 1,
    importType: "purchase",
  });
  assert.equal(preview.lines[0].matchStatus, "mapped");
  assert.equal(preview.lines[0].mappedUom, null);
  assert.match(preview.lines[0].errors.join(" "), /Inventory UOM is not mapped/);
});

test("older Sheet7 layout maps voucher, amount, and grouped continuation rows", async () => {
  const { sheet } = await loadSheet("SYNTHETIC_BUSY_Purchase_Register_Sheet7.xlsx", "Sheet7");
  const mapping = suggestRegisterColumnMapping(headerCells(sheet, 1));
  assert.equal(mapping.billNo, "Vch/Bill No");
  assert.equal(mapping.itemAmount, "Amount");
  const mapped = mapRegisterWorksheetRows(sheet, { headerRow: 1, mapping, importType: "purchase" });
  assert.equal(mapped.billCount, 1);
  assert.equal(mapped.itemCount, 2);
  assert.equal(mapped.rows[1].billNo, "SYN-RC-1");
  assert.equal(mapped.rows[0].itemAmount, 10);
});
