import ExcelJS from "exceljs";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { applyPopulatedAutoFilter } from "./inventory-xlsx.js";
import { transactionReportRows } from "./inventory-transaction-workflow.service.js";

export async function buildTransactionReportWorkbook(loaded, { exceptionsOnly = false } = {}) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(exceptionsOnly ? "Exceptions" : "Transactions");
  const rows = transactionReportRows(loaded).filter((row) => (
    !exceptionsOnly || !["eligible", "already_accounted"].includes(row.status)
  ));
  sheet.columns = [
    { header: "Source", key: "source", width: 16 },
    { header: "Transaction type", key: "transaction_type", width: 20 },
    { header: "Voucher identity", key: "voucher_identity", width: 22 },
    { header: "Voucher line", key: "voucher_line_id", width: 16 },
    { header: "Date", key: "transaction_date", width: 14 },
    { header: "Material centre", key: "material_centre", width: 18 },
    { header: "Item code", key: "item_code", width: 18 },
    { header: "Quantity", key: "quantity", width: 12 },
    { header: "UOM", key: "uom", width: 10 },
    { header: "Inventory quantity", key: "inventory_quantity", width: 18 },
    { header: "Status", key: "status", width: 18 },
    { header: "Sale source", key: "sale_source", width: 16 },
    { header: "Website order", key: "website_order", width: 20 },
    { header: "Stock impact preview", key: "stock_impact_preview", width: 20 },
    { header: "Errors", key: "errors", width: 48 },
  ];
  for (const row of rows) {
    const added = sheet.addRow(row);
    added.getCell("item_code").numFmt = "@";
    added.getCell("item_code").value = preserveItemCode(row.item_code);
  }
  applyPopulatedAutoFilter(sheet);
  return workbook;
}
