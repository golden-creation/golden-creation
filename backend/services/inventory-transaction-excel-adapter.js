import {
  headerCells,
  mapRegisterWorksheetRows,
  requireRegisterImportType,
  suggestRegisterColumnMapping,
  worksheetLooksLikeIncompleteFinancialSheet,
} from "./inventory-spreadsheet-mapping.js";
import { readInventoryWorkbook, worksheetMatrix } from "./inventory-spreadsheet-reader.js";
import { inspectBusyRegisterWorkbook } from "./busy-register-preview.js";
import { classifyVoucherType, transactionsFromNormalizedRegister } from "./inventory-transaction-engine.js";

function extraColumn(headers, names) {
  const wanted = names.map((name) => name.toLowerCase());
  const found = headers.find((header) => wanted.includes(String(header.header || "").trim().toLowerCase()));
  return found ? found.index : -1;
}

export async function inspectTransactionWorkbook(buffer, fileName) {
  return inspectBusyRegisterWorkbook(buffer, fileName);
}

export async function transactionsFromExcelRegister({
  buffer,
  fileName,
  worksheetName,
  headerRow = 1,
  mapping = {},
  importType,
} = {}) {
  const resolvedType = requireRegisterImportType(importType);
  const workbook = await readInventoryWorkbook(buffer, fileName);
  const sheet = worksheetMatrix(workbook, worksheetName);
  const headers = headerCells(sheet, headerRow);
  if (worksheetLooksLikeIncompleteFinancialSheet(headers)) {
    const error = new Error("This worksheet has financial details without transaction identities and cannot be imported as a register");
    error.status = 422;
    throw error;
  }
  const suggested = Object.keys(mapping || {}).length ? mapping : suggestRegisterColumnMapping(headers);
  const mapped = mapRegisterWorksheetRows(sheet, { headerRow, mapping: suggested, importType: resolvedType });
  if (!mapped.ok) {
    const error = new Error(`Required mapping is incomplete: ${mapped.missing.join(", ")}`);
    error.status = 422;
    throw error;
  }
  const lineIndex = extraColumn(headers, ["voucher line", "voucher line id", "line id", "line no", "sr no", "s.no"]);
  const typeIndex = extraColumn(headers, ["voucher type", "vch type", "transaction type"]);
  const orderIndex = extraColumn(headers, ["website order", "order number", "order no", "website order ref"]);
  const originalIndex = extraColumn(headers, ["original voucher", "original bill no", "original bill"]);
  const qtyIndex = extraColumn(headers, [suggested.qty].filter(Boolean));
  const lines = mapped.rows.map((row) => {
    const source = sheet.rows[row.rowNumber - 1] || [];
    const voucherLineId = lineIndex >= 0 ? String(source[lineIndex]?.text || "").trim() : "";
    const voucherType = typeIndex >= 0 ? String(source[typeIndex]?.text || "").trim() : "";
    const websiteOrderRef = orderIndex >= 0 ? String(source[orderIndex]?.text || "").trim() : "";
    const originalVoucherIdentity = originalIndex >= 0 ? String(source[originalIndex]?.text || "").trim() : "";
    const quantityText = qtyIndex >= 0 ? String(source[qtyIndex]?.text || "").trim().replace(/,/g, "") : "";
    return {
      ...row,
      qty: quantityText || row.qty,
      quantity: quantityText || row.qty,
      voucherLineId,
      voucherType,
      transactionType: classifyVoucherType(voucherType, resolvedType === "sales" ? "sale" : "purchase"),
      websiteOrderRef,
      originalVoucherIdentity,
    };
  });
  return {
    fileName,
    importType: resolvedType,
    worksheetName: sheet.name,
    headerRow: Number(headerRow) || 1,
    mapping: suggested,
    bills: mapped.bills,
    lines,
    transactions: transactionsFromNormalizedRegister(lines, { source: "excel", importType: resolvedType }),
  };
}
