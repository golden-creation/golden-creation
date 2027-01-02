import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import mysql from "mysql2/promise";
import { readInventoryWorkbook, worksheetMatrix } from "../services/inventory-spreadsheet-reader.js";
import { detectStockStatusHeader, mapWorksheetRows, headerCells } from "../services/inventory-spreadsheet-mapping.js";
import { preserveItemCode } from "../services/inventory-reconciliation.js";
import { populationIdentitiesFromCatalog } from "../services/catalog-identity-conflicts.js";
import { readCorrectionWorkbook, reviewStaffCorrections } from "../services/busy-staff-correction-review.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const inputDir = path.resolve(here, "../../inputs/busy-original");
const outDir = path.resolve(here, "../../outputs/step43r6i-staff-correction");
fs.mkdirSync(outDir, { recursive: true });

const envPath = "D:/golden-creation-integration/backend/.env";
const parsed = dotenv.parse(fs.readFileSync(envPath));
if (String(parsed.DB_NAME || "").trim() !== "goldencreation_local") {
  throw new Error("Refusing staff correction review: configured database is not goldencreation_local");
}
if (!["127.0.0.1", "localhost"].includes(String(parsed.DB_HOST || "").trim()) || Number(parsed.DB_PORT) !== 3306) {
  throw new Error("Refusing staff correction review: configured endpoint is not local MySQL 3306");
}

const reviewed = await readCorrectionWorkbook(path.join(inputDir, "busy-stock-correction-staff-reviewed.xlsx"));
const originalCorrection = await readCorrectionWorkbook(path.join(inputDir, "busy-stock-correction-original.xlsx"));
const stockBuffer = fs.readFileSync(path.join(inputDir, "GOLDEN CRE_StockStatus.xlsx"));
const stockWorkbook = await readInventoryWorkbook(stockBuffer, "GOLDEN CRE_StockStatus.xlsx");
const stockSheet = worksheetMatrix(stockWorkbook, "Sheet1");
const detected = detectStockStatusHeader(stockSheet);
const mappedStock = mapWorksheetRows(stockSheet, { headerRow: detected.headerRow, mapping: detected.mapping });
const headers = headerCells(stockSheet, detected.headerRow);
const mrpIndex = headers.findIndex((header) => String(header.header || "").trim().toUpperCase() === "MRP");
const busyRows = mappedStock.rows.map((row) => ({
  rowNumber: row.rowNumber,
  itemCode: preserveItemCode(row.itemCode).trim(),
  itemName: row.itemName || "",
  openingQty: row.openingQty,
  closingQty: row.closingQty,
  uom: row.uom || "",
  mrp: mrpIndex >= 0 ? String(stockSheet.rows[row.rowNumber - 1]?.[mrpIndex]?.text || "").trim() : "",
}));

const connection = await mysql.createConnection({ allowPublicKeyRetrieval: true,
  host: parsed.DB_HOST,
  port: Number(parsed.DB_PORT) || 3306,
  user: parsed.DB_USER,
  password: parsed.DB_PASSWORD,
  database: "goldencreation_local",
});

let products;
let variants;
try {
  const [[identity]] = await connection.query("SELECT DATABASE() AS db_name, @@port AS port");
  if (identity.db_name !== "goldencreation_local" || Number(identity.port) !== 3306) {
    throw new Error("Connected database is not goldencreation_local on port 3306");
  }
  [products] = await connection.query("SELECT id, sku, name, deleted_at FROM products");
  [variants] = await connection.query("SELECT id, product_id, sku FROM product_variants");
} finally {
  await connection.end();
}

const liveProducts = products.filter((row) => !row.deleted_at);
const populationIdentities = populationIdentitiesFromCatalog({ products: liveProducts, variants });
const review = reviewStaffCorrections({
  reviewed,
  originalCorrection,
  busyRows,
  catalog: { products: liveProducts, variants },
  populationIdentities,
});

const report = {
  catalog: {
    database: "goldencreation_local",
    productionClaim: false,
    productsNotDeleted: liveProducts.length,
    variants: variants.length,
    populationIdentities: populationIdentities.length,
    duplicateCatalogIdentityGroups: review.populationDuplicates.length,
    duplicateCatalogIdentityRows: review.populationDuplicates.reduce((sum, group) => sum + group.memberCount, 0),
  },
  workbook: {
    reviewedRows: reviewed.rows.length,
    originalCorrectionRows: originalCorrection.rows.length,
    remarks: review.remarkCount,
    pendingStaffReview: review.pendingStaffReview,
    counts: review.counts,
    missingOriginalRows: review.missingOriginalRows.map((row) => ({
      sourceRow: row.sourceRow,
      itemCode: row.itemCode,
      itemName: row["Item Name"],
      classification: row.Classification,
    })),
  },
  classCounts: review.classCounts,
  approvedMappings: 0,
  autoMergedProducts: false,
  skuRenames: false,
  productsCreated: false,
  websiteStockModified: false,
  multiCodeProposals: review.multiCodeProposals,
  populationDuplicates: review.populationDuplicates,
  populationCrossCheck: review.populationCrossCheck,
  closure: review.closure,
  classifiedRows: review.classifiedRows.map((row) => ({
    sourceRow: row.sourceRow,
    classification: row.classification,
    originalItemCode: row.originalItemCode,
    reviewedItemCode: row.reviewedItemCode,
    itemCodeChanged: row.itemCodeChanged,
    itemName: row.itemName,
    quantity: row.quantity,
    uom: row.uom,
    staffRemarks: row.staffRemarks,
    primaryClass: row.primaryClass,
    tags: row.tags,
    approvedMapping: false,
    quarantined: true,
    originalBusyPresent: row.originalBusyPresent,
    correctedCodeInOriginalBusyWorkbook: row.correctedCodeInOriginalBusyWorkbook,
    websiteProductMatches: row.websiteExactMatch.products.map((item) => ({ id: item.id, sku: item.sku, name: item.name })),
    websiteVariantMatches: row.websiteExactMatch.variants.map((item) => ({ id: item.id, product_id: item.product_id, sku: item.sku })),
  })),
};

fs.writeFileSync(path.join(outDir, "closure-report.json"), `${JSON.stringify(report, null, 2)}\n`);
const md = [
  "# STEP 43-R6-I staff correction closure",
  "",
  "Local read-only review. Staff remarks are not approved mappings. Original and reviewed workbooks stay outside Git.",
  "",
  `- Reviewed correction rows: ${report.workbook.reviewedRows}`,
  `- Staff remarks: ${report.workbook.remarks}`,
  `- Summary rejected: ${report.workbook.counts.summaryRejected}`,
  `- Correction rejected rows: ${report.workbook.counts.correctionRejected}`,
  `- Rejected-count discrepancy: ${report.workbook.counts.rejectedDiscrepancy}`,
  `- Local population identities: ${report.catalog.populationIdentities}`,
  `- Duplicate catalog identity groups: ${report.catalog.duplicateCatalogIdentityGroups}`,
  `- Duplicate catalog identity rows: ${report.catalog.duplicateCatalogIdentityRows}`,
  `- Approved mappings: 0`,
  "",
  "## Classification",
  ...Object.entries(report.classCounts).map(([name, count]) => `- ${name}: ${count}`),
  "",
  "## Missing original correction rows",
  ...(report.workbook.missingOriginalRows.length
    ? report.workbook.missingOriginalRows.map((row) => `- Source row ${row.sourceRow} · ${row.itemCode} · ${row.itemName}`)
    : ["- none"]),
  "",
  "## Remaining staff actions",
  `- Verified candidates pending owner verification: ${report.closure.verifiedCandidates.length}`,
  `- Ambiguous mappings: ${report.closure.ambiguousMappings.length}`,
  `- Missing products: ${report.closure.missingProducts.length}`,
  `- Remaining staff actions: ${report.closure.remainingStaffActions.length}`,
  "",
].join("\n");
fs.writeFileSync(path.join(outDir, "closure-report.md"), md);
console.log(JSON.stringify({
  outDir,
  counts: report.workbook.counts,
  classCounts: report.classCounts,
  remarks: report.workbook.remarks,
  missingOriginalRows: report.workbook.missingOriginalRows,
  duplicateCatalogIdentityGroups: report.catalog.duplicateCatalogIdentityGroups,
  duplicateCatalogIdentityRows: report.catalog.duplicateCatalogIdentityRows,
  populationCrossCheck: report.populationCrossCheck.length,
  multiCodeProposals: report.multiCodeProposals.length,
  approvedMappings: 0,
}, null, 2));
