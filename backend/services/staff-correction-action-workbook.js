import fs from "node:fs";
import path from "node:path";
import ExcelJS from "exceljs";
import { fileURLToPath } from "node:url";
import {
  LOCAL_ONLY_DUPLICATE_SKUS,
  PRODUCTION_CATALOG_CONFLICT_SKUS,
} from "./catalog-identity-conflicts.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");

export const STAFF_ACTION_HEADERS = [
  "Original Source Row",
  "BUSY Code",
  "Description",
  "Quantity",
  "UOM",
  "Proposed Website SKU",
  "Product/Variant Identity",
  "Staff Remark",
  "Required Action",
  "Approval Status",
];

export const PRESERVED_MISSING_REJECTED_ROW = {
  sourceRow: "4381",
  itemCode: "11587",
  itemName: "SH 9375 100 IONIC WITH PVD TRIMS BP 3600",
  classification: "Rejected",
  quantity: "0",
  uom: "Pcs.",
  staffRemarks: "",
  requiredAction: "Preserve as unresolved correction; remaining 11587 row 4382 stays pending",
  approvalStatus: "pending_staff_review",
};

function rowBySource(classifiedRows = []) {
  return new Map(classifiedRows.map((row) => [String(row.sourceRow), row]));
}

function proposedWebsiteSku(row = {}) {
  const mentioned = row.mentionedSkus || [];
  if (mentioned.length) return mentioned[0];
  const product = row.websiteExactMatch?.products?.[0]?.sku;
  const variant = row.websiteExactMatch?.variants?.[0]?.sku;
  return product || variant || "";
}

function productVariantIdentity(row = {}) {
  const products = (row.websiteExactMatch?.products || row.websiteProductMatches || []).map((item) => `product:${item.id}:${item.sku}`);
  const variants = (row.websiteExactMatch?.variants || row.websiteVariantMatches || []).map((item) => `variant:${item.id}:${item.sku}`);
  return [...products, ...variants].join(" | ");
}

function actionRow(row = {}, requiredAction) {
  return [
    row.sourceRow || "",
    row.reviewedItemCode || row.itemCode || row.originalItemCode || "",
    row.itemName || "",
    row.quantity ?? "",
    row.uom || "",
    proposedWebsiteSku(row),
    productVariantIdentity(row),
    row.staffRemarks || "",
    requiredAction || row.action || "Keep quarantined until owner verification",
    "pending_staff_review",
  ];
}

function addSheet(workbook, title, rows) {
  const sheet = workbook.addWorksheet(title);
  sheet.addRow(STAFF_ACTION_HEADERS);
  for (const row of rows) sheet.addRow(row);
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, rows.length + 1), column: STAFF_ACTION_HEADERS.length },
  };
  return sheet;
}

export function loadClosureReport(reportPath = path.join(repoRoot, "outputs/step43r6i-staff-correction/closure-report.json")) {
  if (!fs.existsSync(reportPath)) {
    const error = new Error("Staff correction closure report is not available on this server");
    error.status = 409;
    throw error;
  }
  return JSON.parse(fs.readFileSync(reportPath, "utf8"));
}

export function buildStaffActionWorkbookRows(report) {
  const classified = report.classifiedRows || [];
  const byRow = rowBySource(classified);
  const enrich = (item) => ({ ...(byRow.get(String(item.sourceRow)) || {}), ...item, sourceRow: item.sourceRow });
  const owner = (report.closure?.verifiedCandidates || []).map((item) => actionRow(enrich(item), "Owner verification required; remark is not an approved mapping"));
  const ambiguous = (report.closure?.ambiguousMappings || []).map((item) => actionRow(enrich(item), "Resolve ambiguous mapping; do not auto-select"));
  const missing = (report.closure?.missingProducts || []).map((item) => actionRow(enrich(item), "Product not created on website; do not create automatically"));
  const multi = [];
  for (const proposal of report.multiCodeProposals || []) {
    for (const line of proposal.preservedLines || []) {
      multi.push(actionRow({
        sourceRow: line.sourceRow,
        reviewedItemCode: line.itemCode,
        itemName: line.itemName,
        quantity: line.quantity,
        uom: line.uom,
        mentionedSkus: [proposal.websiteSku],
        staffRemarks: proposal.staffRemark,
      }, "Owner verification required for multiple BUSY codes; preserve quantity, MRP and UOM; do not sum"));
    }
  }
  const corrected = classified
    .filter((row) => row.itemCodeChanged || row.primaryClass === "corrected_busy_item_code")
    .map((row) => actionRow(row, "Corrected BUSY code is absent from original snapshot until verified; keep quarantined"));
  const missingResponses = classified
    .filter((row) => !String(row.staffRemarks || "").trim())
    .map((row) => actionRow(row, "Staff remark missing; keep quarantined"));
  missingResponses.push(actionRow({
    sourceRow: PRESERVED_MISSING_REJECTED_ROW.sourceRow,
    reviewedItemCode: PRESERVED_MISSING_REJECTED_ROW.itemCode,
    itemName: PRESERVED_MISSING_REJECTED_ROW.itemName,
    quantity: PRESERVED_MISSING_REJECTED_ROW.quantity,
    uom: PRESERVED_MISSING_REJECTED_ROW.uom,
    staffRemarks: "",
  }, PRESERVED_MISSING_REJECTED_ROW.requiredAction));
  const duplicates = [];
  for (const sku of [...PRODUCTION_CATALOG_CONFLICT_SKUS, ...LOCAL_ONLY_DUPLICATE_SKUS]) {
    duplicates.push(actionRow({
      sourceRow: "",
      reviewedItemCode: sku,
      itemName: sku.endsWith("-C") ? "Parent/variant original SKU collision" : "Genuine duplicate catalog identity",
      staffRemarks: "",
    }, sku.endsWith("-C")
      ? "Separate parent and variant catalog identities; preserve original SKU; quarantine BUSY mapping"
      : "Keep genuine duplicate quarantined until owner verification"));
  }
  duplicates.push(actionRow({
    sourceRow: "4381",
    reviewedItemCode: "11587",
    itemName: PRESERVED_MISSING_REJECTED_ROW.itemName,
    quantity: "0",
    uom: "Pcs.",
  }, PRESERVED_MISSING_REJECTED_ROW.requiredAction));
  return {
    owner,
    ambiguous,
    missing,
    multi,
    corrected,
    missingResponses,
    duplicates,
  };
}

export async function writeStaffActionWorkbook(report, outputPath) {
  const rows = buildStaffActionWorkbookRows(report);
  const workbook = new ExcelJS.Workbook();
  const summary = workbook.addWorksheet("Summary");
  summary.addRow(["Metric", "Count"]);
  summary.addRow(["Reviewed correction rows", report.workbook?.reviewedRows || (report.classifiedRows || []).length]);
  summary.addRow(["Staff remarks", report.workbook?.remarks || 0]);
  summary.addRow(["Summary rejected", report.workbook?.counts?.summaryRejected || 266]);
  summary.addRow(["Correction rejected rows", report.workbook?.counts?.correctionRejected || 265]);
  summary.addRow(["Preserved missing original rejected row", "4381 / 11587"]);
  summary.addRow(["Owner verification candidates", rows.owner.length]);
  summary.addRow(["Ambiguous mappings", rows.ambiguous.length]);
  summary.addRow(["Missing website products", rows.missing.length]);
  summary.addRow(["Multiple BUSY code proposal lines", rows.multi.length]);
  summary.addRow(["Corrected BUSY codes", rows.corrected.length]);
  summary.addRow(["Missing staff responses", rows.missingResponses.length]);
  summary.addRow(["Duplicate identity corrections", rows.duplicates.length]);
  summary.addRow(["Approved mappings", 0]);
  summary.addRow(["Automatic approvals", "none"]);
  addSheet(workbook, "Owner verification candidates", rows.owner);
  addSheet(workbook, "Ambiguous mappings", rows.ambiguous);
  addSheet(workbook, "Missing website products", rows.missing);
  addSheet(workbook, "Multiple BUSY code proposals", rows.multi);
  addSheet(workbook, "Corrected BUSY codes", rows.corrected);
  addSheet(workbook, "Missing staff responses", rows.missingResponses);
  addSheet(workbook, "Duplicate identity corrections", rows.duplicates);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  await workbook.xlsx.writeFile(outputPath);
  return {
    outputPath,
    sheets: workbook.worksheets.map((sheet) => sheet.name),
    approvedMappings: 0,
    preservedMissingRejectedRow: PRESERVED_MISSING_REJECTED_ROW,
    counts: {
      owner: rows.owner.length,
      ambiguous: rows.ambiguous.length,
      missing: rows.missing.length,
      multi: rows.multi.length,
      corrected: rows.corrected.length,
      missingResponses: rows.missingResponses.length,
      duplicates: rows.duplicates.length,
    },
  };
}

export async function previewStaffCorrectionReview({ reportPath, workbookPath } = {}) {
  const report = loadClosureReport(reportPath);
  return {
    previewOnly: true,
    approvedMappings: 0,
    autoApproved: false,
    productionCatalogChanged: false,
    websiteStockModified: false,
    skuRenames: false,
    productsCreated: false,
    productsMerged: false,
    pendingStaffReview: true,
    closure: report.closure,
    counts: report.workbook?.counts || {},
    classCounts: report.classCounts || {},
    missingOriginalRows: [
      ...(report.workbook?.missingOriginalRows || []),
      PRESERVED_MISSING_REJECTED_ROW,
    ],
    workbookAvailable: Boolean(workbookPath && fs.existsSync(workbookPath)),
    staffActionWorkbook: workbookPath || "",
  };
}
