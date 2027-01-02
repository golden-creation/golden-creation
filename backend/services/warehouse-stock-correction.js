import ExcelJS from "exceljs";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { applyPopulatedAutoFilter, quantityKind, staffStatusLabel } from "./inventory-xlsx.js";

function inboundOutValue(row, blankKey, valueKey) {
  if (row[blankKey]) return "blank";
  if (row[valueKey] === null || row[valueKey] === undefined || row[valueKey] === "") return "blank";
  return row[valueKey];
}

function recordedBalance(row) {
  if (row.balanceMissing || row.balance === null || row.balance === undefined || row.balance === "") return "missing";
  if (row.quantityKind === "unverified_zero" || Number(row.balance) === 0) return "unverified zero";
  return row.balance;
}

function proposedCorrection(row) {
  const errors = row.errors || [];
  if (row.balanceMissing) return "Supply the missing warehouse recorded balance; do not treat missing as zero";
  if (errors.includes("Godown SKU is absent from BUSY")) return "Review warehouse SKU absent from BUSY; do not invent a BUSY match";
  if (row.websiteMatchStatus === "unmatched") return "Map this warehouse SKU to the website catalog; do not select a product automatically";
  if (row.websiteMatchStatus === "ambiguous") return "Review ambiguous website SKU matches; do not select a product automatically";
  if (errors.includes("Duplicate Variant SKU")) return "Review duplicate warehouse rows; do not merge automatically";
  if (errors.includes("QTY + IN - OUT does not agree with balance")) return "Reconcile QTY, IN, OUT and recorded balance; blank IN/OUT stay blank";
  if (!row.uom) return "Confirm inventory UOM from verified evidence; do not invent a conversion factor";
  return "Verify the recorded warehouse balance; do not apply warehouse stock";
}

export function warehouseCorrectionNeeded(row) {
  return Boolean(
    (row.errors || []).length
    || row.balanceMissing
    || row.inboundBlank
    || row.outboundBlank
    || row.websiteMatchStatus !== "mapped"
    || row.busyMatchStatus !== "matched"
    || row.staffReviewStatus === "staff_review_required"
  );
}

export function warehouseCorrectionRecords(preview) {
  return (preview?.rows || []).filter(warehouseCorrectionNeeded).map((row) => ({
    source_row: row.rowNumber,
    item_code: preserveItemCode(row.variantSku),
    product_description: row.productDescription || row.title || "",
    recorded_quantity: row.qtyMissing || row.qty === null || row.qty === undefined ? "missing" : row.qty,
    inbound: inboundOutValue(row, "inboundBlank", "inbound"),
    outbound: inboundOutValue(row, "outboundBlank", "outbound"),
    recorded_balance: recordedBalance(row),
    quantity_kind: quantityKind(row.balance, { missing: row.balanceMissing, verified: false }),
    uom: row.uom || "",
    uom_evidence: row.uomEvidence || "UOM not mapped; conversion was not invented",
    busy_matching_status: row.busyMatchStatus || "unverified",
    website_matching_status: row.websiteMatchStatus || "unverified",
    physical_count_date: row.countDate || "",
    verification_status: staffStatusLabel(row.verificationStatus || "unverified_recorded_balance"),
    proposed_correction: proposedCorrection(row),
    staff_remarks: "",
  }));
}

export function warehouseCorrectionSummary(preview) {
  const rows = preview?.rows || [];
  return {
    totalRows: rows.length,
    missingBalance: rows.filter((row) => row.balanceMissing).length,
    blankMovement: rows.filter((row) => row.inboundBlank && row.outboundBlank).length,
    balanceDisagreement: rows.filter((row) => (row.errors || []).includes("QTY + IN - OUT does not agree with balance")).length,
    absentFromBusy: rows.filter((row) => (row.errors || []).includes("Godown SKU is absent from BUSY")).length,
    unmatchedWebsite: rows.filter((row) => row.websiteMatchStatus !== "mapped").length,
    unverifiedZero: rows.filter((row) => row.quantityKind === "unverified_zero").length,
    exceptions: warehouseCorrectionRecords(preview).length,
  };
}

function addSheet(workbook, name, columns, rows) {
  const sheet = workbook.addWorksheet(name);
  sheet.columns = columns;
  for (const row of rows) {
    const added = sheet.addRow(row);
    if (row.item_code !== undefined) {
      added.getCell("item_code").numFmt = "@";
      added.getCell("item_code").value = preserveItemCode(row.item_code);
    }
  }
  applyPopulatedAutoFilter(sheet);
  return sheet;
}

export async function buildWarehouseCorrectionWorkbook(preview) {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "Golden Creation";
  const summary = warehouseCorrectionSummary(preview);
  const summarySheet = workbook.addWorksheet("Summary");
  summarySheet.columns = [
    { header: "Metric", key: "metric", width: 32 },
    { header: "Count", key: "count", width: 14 },
    { header: "Staff note", key: "note", width: 64 },
  ];
  summarySheet.addRow({ metric: "Total source rows", count: summary.totalRows, note: "Warehouse Excel recorded balances" });
  summarySheet.addRow({ metric: "Missing balance", count: summary.missingBalance, note: "Missing is not treated as zero" });
  summarySheet.addRow({ metric: "Blank IN/OUT", count: summary.blankMovement, note: "Blank IN/OUT values are preserved" });
  summarySheet.addRow({ metric: "Balance disagreement", count: summary.balanceDisagreement, note: "QTY + IN - OUT compared with recorded balance" });
  summarySheet.addRow({ metric: "Absent from BUSY", count: summary.absentFromBusy, note: "BUSY Main Store is combined book stock" });
  summarySheet.addRow({ metric: "Unmatched website SKU", count: summary.unmatchedWebsite, note: "Website match is not auto-selected" });
  summarySheet.addRow({ metric: "Unverified zero", count: summary.unverifiedZero, note: "Recorded zero stays unverified until physical confirmation" });
  summarySheet.addRow({ metric: "Exception rows", count: summary.exceptions, note: "Filter Exceptions for staff review" });
  summarySheet.getRow(1).font = { bold: true };

  const columns = [
    { header: "Source row", key: "source_row", width: 12 },
    { header: "Item code / SKU", key: "item_code", width: 22 },
    { header: "Product description", key: "product_description", width: 36 },
    { header: "Recorded quantity", key: "recorded_quantity", width: 18 },
    { header: "IN", key: "inbound", width: 10 },
    { header: "OUT", key: "outbound", width: 10 },
    { header: "Recorded balance", key: "recorded_balance", width: 18 },
    { header: "Quantity kind", key: "quantity_kind", width: 16 },
    { header: "UOM", key: "uom", width: 12 },
    { header: "UOM evidence", key: "uom_evidence", width: 36 },
    { header: "BUSY matching status", key: "busy_matching_status", width: 22 },
    { header: "Website matching status", key: "website_matching_status", width: 24 },
    { header: "Physical count date", key: "physical_count_date", width: 20 },
    { header: "Verification status", key: "verification_status", width: 28 },
    { header: "Proposed correction", key: "proposed_correction", width: 56 },
    { header: "Staff remarks", key: "staff_remarks", width: 28 },
  ];
  addSheet(workbook, "Exceptions", columns, warehouseCorrectionRecords(preview));
  addSheet(
    workbook,
    "Physical Verification",
    columns,
    (preview?.rows || []).map((row) => ({
      source_row: row.rowNumber,
      item_code: preserveItemCode(row.variantSku),
      product_description: row.productDescription || row.title || "",
      recorded_quantity: row.qtyMissing || row.qty === null || row.qty === undefined ? "missing" : row.qty,
      inbound: inboundOutValue(row, "inboundBlank", "inbound"),
      outbound: inboundOutValue(row, "outboundBlank", "outbound"),
      recorded_balance: recordedBalance(row),
      quantity_kind: quantityKind(row.balance, { missing: row.balanceMissing, verified: false }),
      uom: row.uom || "",
      uom_evidence: row.uomEvidence || "UOM not mapped; conversion was not invented",
      busy_matching_status: row.busyMatchStatus || "unverified",
      website_matching_status: row.websiteMatchStatus || "unverified",
      physical_count_date: "",
      verification_status: "Pending physical verification",
      proposed_correction: "Confirm warehouse physical count separately; do not copy recorded balance as a verified count",
      staff_remarks: "",
    }))
  );
  return workbook;
}

export async function writeWarehouseCorrectionWorkbook(res, preview) {
  const workbook = await buildWarehouseCorrectionWorkbook(preview);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="warehouse-correction.xlsx"');
  await workbook.xlsx.write(res);
  res.end();
}
