import ExcelJS from "exceljs";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { applyPopulatedAutoFilter } from "./inventory-xlsx.js";

async function workbookFromRows(name, columns, rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(name);
  sheet.columns = columns;
  for (const row of rows) {
    const added = sheet.addRow(row);
    if (added.getCell("item_code")) {
      added.getCell("item_code").numFmt = "@";
      added.getCell("item_code").value = preserveItemCode(row.item_code);
    }
  }
  applyPopulatedAutoFilter(sheet);
  return workbook;
}

export async function buildTransferReportWorkbook(transfers = []) {
  const rows = [];
  for (const transfer of transfers) {
    for (const line of transfer.lines || transfer.transfer?.lines || []) {
      rows.push({
        transfer_ref: transfer.transfer?.transferRef || transfer.transferRef || transfer.batchRef,
        source_bucket: transfer.transfer?.sourceBucket || transfer.sourceBucket,
        destination_bucket: transfer.transfer?.destinationBucket || transfer.destinationBucket,
        status: transfer.transfer?.status || transfer.status,
        item_code: line.itemCode || line.item_code,
        quantity: line.inventoryQuantity || line.quantity,
        received_quantity: line.receivedQuantity || "",
        discrepancy: line.discrepancyQuantity || "",
        source_after: line.sourceAfter || "",
        destination_after: line.destinationAfter || "",
      });
    }
  }
  return workbookFromRows("Stock Transfers", [
    { header: "Transfer Ref", key: "transfer_ref", width: 24 },
    { header: "Source", key: "source_bucket", width: 14 },
    { header: "Destination", key: "destination_bucket", width: 16 },
    { header: "Status", key: "status", width: 14 },
    { header: "Item Code", key: "item_code", width: 18 },
    { header: "Quantity", key: "quantity", width: 12 },
    { header: "Received", key: "received_quantity", width: 12 },
    { header: "Discrepancy", key: "discrepancy", width: 12 },
    { header: "Source after", key: "source_after", width: 14 },
    { header: "Destination after", key: "destination_after", width: 16 },
  ], rows);
}

export async function buildAdjustmentReportWorkbook(adjustments = []) {
  return workbookFromRows("Inventory Adjustments", [
    { header: "Adjustment Ref", key: "batchRef", width: 24 },
    { header: "Item Code", key: "item_code", width: 18 },
    { header: "Reason", key: "reason", width: 18 },
    { header: "Quantity", key: "quantity", width: 12 },
    { header: "Sellable", key: "sellableQuantity", width: 12 },
    { header: "Non-sellable", key: "nonSellableQuantity", width: 14 },
    { header: "Impact preview", key: "stockImpactPreview", width: 16 },
    { header: "Status", key: "status", width: 14 },
  ], adjustments.map((row) => ({ ...row, item_code: row.itemCode })));
}

export async function buildBtcResolutionReportWorkbook(cases = []) {
  return workbookFromRows("BTC Resolution", [
    { header: "Case Ref", key: "caseRef", width: 24 },
    { header: "Item Code", key: "item_code", width: 18 },
    { header: "Difference", key: "difference", width: 12 },
    { header: "Remaining", key: "remainingQuantity", width: 12 },
    { header: "Status", key: "status", width: 22 },
    { header: "BUSY stock changed", key: "busyStockChanged", width: 18 },
  ], cases.map((row) => ({ ...row, item_code: row.itemCode, busyStockChanged: "no" })));
}
