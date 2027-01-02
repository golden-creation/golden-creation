/**
 * Read-only staff measurement workbook export.
 * Writes stored catalog identifiers and current measurements only.
 * Staff measurement cells stay blank. Does not invent values or write catalog rows.
 *
 * Usage:
 *   node scripts/export-staff-measurement-workbook.mjs [output.xlsx]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
import {
  MEASUREMENT_WORKBOOK_HEADERS,
  buildMeasurementWorkbookRows,
} from "../services/packaging-measurement-workbook.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const outputPath = path.resolve(
  process.argv[2] || path.join(here, "../../outputs/delhivery-staff-measurements/staff-measurement-workbook.xlsx")
);

async function main() {
  const { dbQuery } = await import("../services/commerce.service.js");
  const rows = await buildMeasurementWorkbookRows((sql, params = []) => dbQuery(sql, params));
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Staff measurements");
  sheet.addRow([...MEASUREMENT_WORKBOOK_HEADERS]);
  for (const row of rows) {
    sheet.addRow(MEASUREMENT_WORKBOOK_HEADERS.map((header) => row[header] ?? ""));
  }
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  await workbook.xlsx.writeFile(outputPath);
  const products = rows.filter((row) => row.Scope === "product").length;
  const variants = rows.filter((row) => row.Scope === "variant").length;
  console.log(JSON.stringify({
    outputPath,
    rows: rows.length,
    products,
    variants,
    inventedMeasurements: false,
    writesCatalog: false,
  }));
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exitCode = 1;
});
