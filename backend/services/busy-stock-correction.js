import ExcelJS from "exceljs";
import { preserveItemCode } from "./inventory-reconciliation.js";

function listText(values) {
  return (values || []).filter(Boolean).join("; ");
}

function candidateText(row) {
  return (row.matchCandidates || [])
    .map((candidate) => {
      const sku = preserveItemCode(candidate.sku || "").trim();
      const identity = candidate.variantId
        ? `variant ${candidate.variantId}`
        : `product ${candidate.productId || ""}`.trim();
      return [sku, identity, candidate.source].filter(Boolean).join(" ");
    })
    .join("; ");
}

function proposedCorrection(row) {
  const errors = row.errors || [];
  const warnings = row.warnings || [];
  if (!row.itemCodeOk || errors.includes("Item code is required")) {
    return "Supply the missing BUSY item code";
  }
  if (row.matchStatus === "duplicate" || errors.includes("Duplicate item code")) {
    return "Review duplicate BUSY rows; do not merge automatically";
  }
  if (row.matchStatus === "ambiguous" || errors.includes("Ambiguous SKU match")) {
    return "Review ambiguous SKU matches; do not select a product automatically";
  }
  if (row.matchStatus === "unmatched" || errors.includes("Unmatched item code")) {
    return "Map this BUSY item code to the correct website SKU; do not select a product automatically";
  }
  if (row.negativeBusyStock || warnings.some((item) => /negative/i.test(item))) {
    return "Reconcile the negative BUSY book quantity";
  }
  if (warnings.some((item) => /conversion|UOM/i.test(item))) {
    return "Review unit conversion; do not apply an unverified conversion";
  }
  return "Correct the rejected BUSY source row";
}

export function busyStockRowClass(row) {
  if (row.matchStatus !== "mapped" || (row.errors || []).length > 0) return "Rejected";
  if ((row.warnings || []).length > 0 || row.negativeBusyStock) return "Warning-only";
  return "Accepted";
}

export function busyStockCorrectionNeeded(row) {
  return busyStockRowClass(row) !== "Accepted";
}

export function busyStockCorrectionSummary(preview) {
  const rows = preview?.rows || [];
  return {
    totalRows: rows.length,
    accepted: rows.filter((row) => busyStockRowClass(row) === "Accepted").length,
    rejected: rows.filter((row) => busyStockRowClass(row) === "Rejected").length,
    warningOnly: rows.filter((row) => busyStockRowClass(row) === "Warning-only").length,
  };
}

export function busyStockCorrectionRecords(preview) {
  return (preview?.rows || []).filter(busyStockCorrectionNeeded).map((row) => ({
    classification: busyStockRowClass(row),
    row: row.rowNumber,
    item_code: preserveItemCode(row.itemCode),
    item_name: row.itemName || "",
    opening_qty: row.openingQty,
    closing_qty: row.closingQty,
    uom: row.uom || "",
    inventory_uom: row.inventoryUom || "",
    status: row.matchStatus || "",
    errors: listText(row.errors),
    warnings: listText(row.warnings),
    negative_qty: row.negativeBusyStock ? "yes" : "",
    duplicate_rows: (row.duplicateRowNumbers || []).join(", "),
    ambiguous_candidates: candidateText(row),
    proposed_correction: proposedCorrection(row),
    staff_remarks: "",
    verification_status: "pending_staff_review",
  }));
}

export async function buildBusyStockCorrectionWorkbook(preview) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Golden Creation";
  const summary = busyStockCorrectionSummary(preview);
  const summarySheet = workbook.addWorksheet("Summary");
  summarySheet.columns = [
    { header: "Metric", key: "metric", width: 28 },
    { header: "Count", key: "count", width: 14 },
    { header: "Staff filter", key: "filter", width: 56 },
  ];
  summarySheet.addRow({ metric: "Total source rows", count: summary.totalRows, filter: "Preview total" });
  summarySheet.addRow({ metric: "Accepted", count: summary.accepted, filter: "Mapped rows with no errors or warnings" });
  summarySheet.addRow({ metric: "Rejected", count: summary.rejected, filter: "Filter Classification = Rejected" });
  summarySheet.addRow({ metric: "Warning-only", count: summary.warningOnly, filter: "Filter Classification = Warning-only" });
  summarySheet.getRow(1).font = { bold: true };

  const sheet = workbook.addWorksheet("Correction");
  sheet.columns = [
    { header: "Classification", key: "classification", width: 16 },
    { header: "Row", key: "row", width: 10 },
    { header: "Item Code", key: "item_code", width: 22 },
    { header: "Item Name", key: "item_name", width: 36 },
    { header: "Opening Qty", key: "opening_qty", width: 14 },
    { header: "Closing Qty", key: "closing_qty", width: 14 },
    { header: "UOM", key: "uom", width: 12 },
    { header: "Inventory UOM", key: "inventory_uom", width: 16 },
    { header: "Status", key: "status", width: 16 },
    { header: "Errors", key: "errors", width: 48 },
    { header: "Warnings", key: "warnings", width: 48 },
    { header: "Negative Qty", key: "negative_qty", width: 14 },
    { header: "Duplicate Rows", key: "duplicate_rows", width: 20 },
    { header: "Ambiguous Candidates", key: "ambiguous_candidates", width: 40 },
    { header: "Proposed correction", key: "proposed_correction", width: 56 },
    { header: "Staff remarks", key: "staff_remarks", width: 28 },
    { header: "Verification status", key: "verification_status", width: 24 },
  ];
  for (const row of busyStockCorrectionRecords(preview)) {
    const added = sheet.addRow(row);
    added.getCell("item_code").numFmt = "@";
    added.getCell("item_code").value = preserveItemCode(row.item_code);
  }
  sheet.getRow(1).font = { bold: true };
  sheet.views = [{ state: "frozen", ySplit: 1 }];
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: sheet.columns.length },
  };
  return workbook;
}

export async function writeBusyStockCorrectionWorkbook(res, preview) {
  const workbook = await buildBusyStockCorrectionWorkbook(preview);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="busy-stock-correction.xlsx"');
  await workbook.xlsx.write(res);
  res.end();
}
