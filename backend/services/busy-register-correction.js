import ExcelJS from "exceljs";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { applyPopulatedAutoFilter, staffStatusLabel } from "./inventory-xlsx.js";

function listText(values) {
  return (values || []).filter(Boolean).join("; ");
}

export function registerCorrectionFilename(importType) {
  if (importType === "sales") return "sales-register-correction.xlsx";
  if (importType === "delivery_challan") return "delivery-challan-correction.xlsx";
  return "purchase-register-correction.xlsx";
}

export function registerCorrectionNeeded(line) {
  return Boolean((line.errors || []).length || line.reviewStatus === "manual_review_required" || line.matchStatus !== "mapped");
}

function proposedCorrection(line, importType) {
  const errors = line.errors || [];
  if (line.matchStatus === "unmatched" || errors.includes("Unmatched item code")) {
    return "Map this item code to the website SKU; do not select a product automatically";
  }
  if (line.matchStatus === "ambiguous" || errors.includes("Ambiguous SKU match")) {
    return "Review ambiguous SKU matches; do not select a product automatically";
  }
  if (importType === "sales" && !line.websiteIdentityEstablished) {
    return "Establish website or shop sale identity before any stock effect; unresolved transactions stay blocked";
  }
  if (line.websiteAlreadyDeducted) {
    return "Website order already deducted; do not deduct stock again";
  }
  if (line.replayBlocked) {
    return "Transaction is inside or on the BUSY snapshot cutoff; do not replay";
  }
  return "Review the register line; operational posting stays disabled";
}

function saleSource(line) {
  if (line.websiteAlreadyDeducted || line.websiteOrderId) return "Website";
  if (line.websiteIdentityEstablished === false) return "Unverified";
  return "Unverified";
}

export function registerCorrectionRecords(preview) {
  const importType = preview?.importType || "purchase";
  return (preview?.lines || []).filter(registerCorrectionNeeded).map((line) => {
    const record = {
      transaction_date: line.date || "",
      bill_no: line.billNo || "",
      source_row: line.rowNumber,
      item_code: preserveItemCode(line.itemCode),
      product_description: line.itemDetails || "",
      quantity: line.qty,
      uom: line.unit || "",
      matching_status: line.matchStatus || "",
      errors: listText(line.errors),
      warnings: listText(line.warnings),
      proposed_correction: proposedCorrection(line, importType),
      staff_remarks: "",
      verification_status: staffStatusLabel(line.reviewStatus || "manual_review_required"),
    };
    if (importType === "sales") {
      record.sale_source = saleSource(line);
      record.website_order_reference = line.websiteOrderNumber || line.websiteOrderId || "";
      record.website_order_item_reference = line.websiteOrderItemRef || "";
      record.btc_reference = line.btcReference || "";
      record.already_deducted_status = line.websiteAlreadyDeducted
        ? (line.physicalAlreadyDeducted ? "Website and physical stock already deducted" : "Website stock already deducted")
        : "Not deducted by website checkout";
      record.proposed_stock_effect = line.movementPreviewQty === 0 || line.reviewStatus === "manual_review_required"
        ? "Blocked · 0"
        : String(line.movementPreviewQty ?? "Blocked");
    }
    return record;
  });
}

export async function buildRegisterCorrectionWorkbook(preview) {
  const importType = preview?.importType || "purchase";
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Golden Creation";
  const records = registerCorrectionRecords(preview);
  const summary = workbook.addWorksheet("Summary");
  summary.columns = [
    { header: "Metric", key: "metric", width: 28 },
    { header: "Count", key: "count", width: 14 },
    { header: "Staff filter", key: "filter", width: 56 },
  ];
  summary.addRow({ metric: "Import type", count: importType, filter: "Purchase and sales evidence stay separate" });
  summary.addRow({ metric: "Total source rows", count: preview?.itemCount || (preview?.lines || []).length, filter: "Preview total" });
  summary.addRow({ metric: "Correction rows", count: records.length, filter: "Manual review, unmatched, and blocked lines" });
  summary.addRow({ metric: "Manual review", count: preview?.unmatchedReviewCount || 0, filter: "Unresolved transactions stay blocked" });
  summary.getRow(1).font = { bold: true };

  const sheet = workbook.addWorksheet(importType === "sales" ? "Sales" : importType === "delivery_challan" ? "Delivery Challan" : "Purchase");
  const columns = [
    { header: "Transaction date", key: "transaction_date", width: 16 },
    { header: "Bill number", key: "bill_no", width: 18 },
    { header: "Source row", key: "source_row", width: 12 },
    { header: "Item code", key: "item_code", width: 22 },
    { header: "Product description", key: "product_description", width: 36 },
    { header: "Quantity", key: "quantity", width: 12 },
    { header: "UOM", key: "uom", width: 12 },
    { header: "Matching status", key: "matching_status", width: 18 },
    { header: "Errors", key: "errors", width: 48 },
    { header: "Warnings", key: "warnings", width: 36 },
    { header: "Proposed correction", key: "proposed_correction", width: 56 },
    { header: "Staff remarks", key: "staff_remarks", width: 28 },
    { header: "Verification status", key: "verification_status", width: 24 },
  ];
  if (importType === "sales") {
    columns.push(
      { header: "Sale source", key: "sale_source", width: 16 },
      { header: "Website order reference", key: "website_order_reference", width: 24 },
      { header: "Website order item reference", key: "website_order_item_reference", width: 28 },
      { header: "BTC reference", key: "btc_reference", width: 18 },
      { header: "Already deducted status", key: "already_deducted_status", width: 36 },
      { header: "Proposed stock effect", key: "proposed_stock_effect", width: 22 }
    );
  }
  sheet.columns = columns;
  for (const row of records) {
    const added = sheet.addRow(row);
    added.getCell("item_code").numFmt = "@";
    added.getCell("item_code").value = preserveItemCode(row.item_code);
  }
  applyPopulatedAutoFilter(sheet);
  return workbook;
}

export async function writeRegisterCorrectionWorkbook(res, preview) {
  const workbook = await buildRegisterCorrectionWorkbook(preview);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${registerCorrectionFilename(preview?.importType)}"`);
  await workbook.xlsx.write(res);
  res.end();
}
