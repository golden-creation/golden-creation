import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
import { buildUomMappingProposal } from "../services/uom-mapping-proposal.js";
import { sanitizeExcelRow } from "../services/inventory-excel.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const sourcePath = path.resolve(here, "../../outputs/step43o-catalog-match/STEP43O_master_staff_correction.xlsx");
const outDir = path.resolve(here, "../../outputs/step43p-uom-proposal");

function cellText(value) {
  if (value == null) return "";
  if (typeof value === "object" && value.text) return String(value.text).trim();
  if (typeof value === "object" && value.result != null) return String(value.result).trim();
  return String(value).trim();
}

function sheetRows(workbook, name) {
  const sheet = workbook.getWorksheet(name);
  if (!sheet) throw new Error(`Missing STEP 43-O sheet: ${name}`);
  const headers = [];
  sheet.getRow(1).eachCell((cell, index) => {
    headers[index] = cellText(cell.value);
  });
  const rows = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const record = {};
    headers.forEach((header, index) => {
      if (!header) return;
      record[header] = cellText(row.getCell(index).value);
    });
    rows.push(record);
  });
  return rows;
}

async function writeSheet(workbook, name, columns, rows) {
  const sheet = workbook.addWorksheet(name);
  sheet.columns = columns;
  for (const row of rows) sheet.addRow(sanitizeExcelRow(row));
}

const source = new ExcelJS.Workbook();
await source.xlsx.readFile(sourcePath);
const matchedRows = sheetRows(source, "Missing or conflicting UOM").map((row) => ({
  sku: row.SKU,
  busyUom: row["BUSY UOM"],
  identityType: "exact_catalog_match",
}));
const duplicateBusyCodes = sheetRows(source, "Duplicate BUSY item codes").map((row) => row["Item code"]);
const ambiguousSkus = sheetRows(source, "Ambiguous SKU matches").map((row) => row.SKU);
const proposal = buildUomMappingProposal({ matchedRows, duplicateBusyCodes, ambiguousSkus });

fs.mkdirSync(outDir, { recursive: true });
const workbook = new ExcelJS.Workbook();
await writeSheet(workbook, "Summary", [
  { header: "Metric", key: "metric", width: 42 },
  { header: "Value", key: "value", width: 24 },
], [
  { metric: "Source workbook", value: "STEP43O_master_staff_correction.xlsx" },
  { metric: "Matched UOM rows reused", value: matchedRows.length },
  { metric: "Proposed mappings", value: proposal.proposedCount },
  { metric: "Excluded rows", value: proposal.excludedCount },
  { metric: "Applied", value: "no" },
  { metric: "Catalog changed", value: "no" },
  { metric: "Persistence", value: "requires explicit owner approval" },
]);
await writeSheet(workbook, "Proposed UOM mappings", [
  { header: "SKU", key: "sku", width: 18 },
  { header: "BUSY UOM", key: "busyUom", width: 14 },
  { header: "Identity type", key: "identityType", width: 24 },
  { header: "Catalog UOM", key: "catalogUom", width: 16 },
  { header: "Persistence", key: "persistence", width: 36 },
], proposal.proposed);
await writeSheet(workbook, "Excluded identities", [
  { header: "SKU", key: "sku", width: 18 },
  { header: "BUSY UOM", key: "busyUom", width: 18 },
  { header: "Reason", key: "reason", width: 32 },
], proposal.excluded);

const workbookPath = path.join(outDir, "STEP43P_uom_mapping_proposal.xlsx");
await workbook.xlsx.writeFile(workbookPath);
const summary = {
  sourceWorkbook: sourcePath,
  matchedUomRows: matchedRows.length,
  duplicateBusyCodes: duplicateBusyCodes.length,
  ambiguousSkus: ambiguousSkus.length,
  proposedCount: proposal.proposedCount,
  excludedCount: proposal.excludedCount,
  excludedByReason: proposal.excluded.reduce((counts, row) => {
    counts[row.reason] = (counts[row.reason] || 0) + 1;
    return counts;
  }, {}),
  applied: false,
  catalogChanged: false,
  workbookPath,
};
fs.writeFileSync(path.join(outDir, "uom-proposal-summary.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
