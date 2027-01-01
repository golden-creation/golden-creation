/**
 * Read-only staff measurement audit workbook.
 * Uses stored catalog values only. Staff correction cells stay blank.
 * Does not invent measurements or write catalog rows.
 *
 * Usage:
 *   node scripts/export-measurement-audit-workbook.mjs [catalog.json] [output.xlsx]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
import { auditCatalogMeasurements } from "../services/catalog-measurement-audit.js";
import {
  MEASUREMENT_AUDIT_HEADERS,
  buildMeasurementAuditWorkbookRows,
} from "../services/packaging-measurement-workbook.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const catalogPath = process.argv[2] ? path.resolve(process.argv[2]) : "";
const outputPath = path.resolve(
  process.argv[3] || path.join(here, "../../outputs/delhivery-shipping/staff-measurement-audit.xlsx")
);

function addSheet(workbook, name, rows) {
  const sheet = workbook.addWorksheet(name);
  sheet.addRow([...MEASUREMENT_AUDIT_HEADERS]);
  sheet.getRow(1).font = { bold: true };
  for (const row of rows) {
    sheet.addRow(MEASUREMENT_AUDIT_HEADERS.map((header) => row[header] ?? ""));
  }
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  return sheet;
}

function loadCatalog() {
  if (!catalogPath) {
    throw new Error("A read-only catalog JSON dump is required. Production catalog writes are not performed.");
  }
  return JSON.parse(fs.readFileSync(catalogPath, "utf8"));
}

async function main() {
  const catalog = loadCatalog();
  const products = Array.isArray(catalog.products) ? catalog.products : [];
  const variants = Array.isArray(catalog.variants) ? catalog.variants : [];
  const rows = buildMeasurementAuditWorkbookRows({ products, variants });
  const productAudit = auditCatalogMeasurements(products);
  const highPriority = rows.filter((row) => row.Priority === "high");
  const missingOrInvalid = rows.filter((row) =>
    ["missing", "zero", "invalid"].includes(row["Weight Status"]) || String(row["Missing Fields"]).includes("dimensions")
  );
  const suspicious = rows.filter((row) =>
    String(row.Issue).includes("suspicious_") || row.Priority === "high"
  );
  const lightReview = rows.filter((row) => row["Light Weight Review"] === "yes" && row["Assumed Incorrect"] === "no");

  const workbook = new ExcelJS.Workbook();
  const instructions = workbook.addWorksheet("Instructions");
  instructions.addRow(["Golden Creation staff measurement audit"]);
  instructions.addRow(["Catalog writes: no. Staff correction cells stay blank until measured."]);
  instructions.addRow(["Do not assume every product weighing 10 g or less is incorrect."]);
  instructions.addRow(["Fill Staff Weight, Staff Weight Unit, Staff Length, Staff Breadth, Staff Height and Staff Dimension Unit only after measuring."]);
  instructions.addRow(["Import uses the existing Packaging Master preview, validation, duplicate check and explicit confirmation."]);
  instructions.addRow(["Product 4815 / SKU 21143 is high priority."]);
  instructions.addRow([`Products: ${products.length}. Variants: ${variants.length}.`]);

  addSheet(workbook, "High priority", highPriority);
  addSheet(workbook, "Missing zero invalid", missingOrInvalid);
  addSheet(workbook, "Suspicious review", suspicious);
  addSheet(workbook, "Light weight review", lightReview);
  addSheet(workbook, "All products and variants", rows);

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  await workbook.xlsx.writeFile(outputPath);
  console.log(JSON.stringify({
    outputPath,
    products: products.length,
    variants: variants.length,
    highPriority: highPriority.length,
    missingOrInvalid: missingOrInvalid.length,
    suspicious: suspicious.length,
    lightWeightReviewNotAssumedIncorrect: lightReview.length,
    checkoutReadyProducts: productAudit.checkoutReady,
    blockedProducts: productAudit.blocked,
    inventedMeasurements: false,
    writesCatalog: false,
  }));
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exitCode = 1;
});
