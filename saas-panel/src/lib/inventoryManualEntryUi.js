export const MANUAL_ENTRY_SECTIONS = {
  "busy-import": {
    title: "BUSY book-stock entry",
    excelLabel: "Existing Excel Import remains available below.",
    contextFields: [
      { key: "snapshotDate", label: "Snapshot date", type: "date" },
      { key: "sourceReference", label: "Source reference", type: "text" },
    ],
    columns: [
      { key: "busyItemCode", label: "BUSY item code" },
      { key: "productName", label: "Product", readOnly: true },
      { key: "uom", label: "Verified UOM" },
      { key: "closingQty", label: "Closing quantity" },
    ],
  },
  "busy-correction": {
    title: "Manual mapping correction",
    excelLabel: "Existing Excel correction review remains available.",
    contextFields: [],
    columns: [
      { key: "originalItemCode", label: "Original BUSY code" },
      { key: "reviewedItemCode", label: "Reviewed code / SKU" },
      { key: "sku", label: "Website SKU" },
      { key: "remarks", label: "Remarks" },
    ],
  },
  shop: {
    title: "Shop physical count entry",
    excelLabel: "Existing Excel count import remains available.",
    contextFields: [{ key: "countDate", label: "Count date", type: "date" }],
    columns: [
      { key: "itemCode", label: "SKU" },
      { key: "productName", label: "Product", readOnly: true },
      { key: "previousCount", label: "Previous count", readOnly: true },
      { key: "newCount", label: "New count" },
      { key: "uom", label: "Verified UOM" },
    ],
  },
  warehouse: {
    title: "Warehouse physical count entry",
    excelLabel: "Existing Excel count import remains available.",
    contextFields: [{ key: "countDate", label: "Count date", type: "date" }],
    columns: [
      { key: "itemCode", label: "SKU" },
      { key: "productName", label: "Product", readOnly: true },
      { key: "previousCount", label: "Previous count", readOnly: true },
      { key: "newCount", label: "New count" },
      { key: "uom", label: "Verified UOM" },
    ],
  },
  btc: {
    title: "BTC reason allocation",
    excelLabel: "Existing BTC export remains available.",
    contextFields: [],
    columns: [
      { key: "caseId", label: "Case ID" },
      { key: "itemCode", label: "SKU" },
      { key: "reason", label: "Reason" },
      { key: "quantity", label: "Quantity" },
      { key: "uom", label: "Verified UOM" },
      { key: "remarks", label: "Remarks" },
    ],
  },
  purchase: {
    title: "Purchase voucher entry",
    excelLabel: "Existing Excel purchase import remains available.",
    contextFields: [
      { key: "voucherDate", label: "Voucher date", type: "date" },
      { key: "party", label: "Party", type: "text" },
    ],
    columns: [
      { key: "voucherNo", label: "Voucher number" },
      { key: "voucherLineId", label: "Line ID" },
      { key: "itemCode", label: "SKU / BUSY code" },
      { key: "quantity", label: "Quantity" },
      { key: "uom", label: "Verified UOM" },
      { key: "party", label: "Party" },
    ],
  },
  sales: {
    title: "Sales voucher entry",
    excelLabel: "Existing Excel sales import remains available.",
    contextFields: [
      { key: "voucherDate", label: "Voucher date", type: "date" },
      { key: "party", label: "Party", type: "text" },
    ],
    columns: [
      { key: "voucherNo", label: "Voucher number" },
      { key: "voucherLineId", label: "Line ID" },
      { key: "itemCode", label: "SKU / BUSY code" },
      { key: "quantity", label: "Quantity" },
      { key: "uom", label: "Verified UOM" },
      { key: "party", label: "Party" },
    ],
  },
  transfer: {
    title: "Stock transfer entry",
    excelLabel: "Existing transfer sheet preview remains available.",
    contextFields: [
      { key: "sourceBucket", label: "Source", type: "select", options: [["shop", "Shop"], ["warehouse", "Warehouse"]] },
      { key: "destinationBucket", label: "Destination", type: "select", options: [["warehouse", "Warehouse"], ["shop", "Shop"]] },
      { key: "transferDate", label: "Transfer date", type: "date" },
    ],
    columns: [
      { key: "itemCode", label: "SKU" },
      { key: "productName", label: "Product", readOnly: true },
      { key: "quantity", label: "Quantity" },
      { key: "uom", label: "Verified UOM" },
    ],
  },
  adjustment: {
    title: "Inventory adjustment entry",
    excelLabel: "Posted adjustments stay immutable; use reversal rather than silent edit.",
    contextFields: [
      { key: "bucket", label: "Location", type: "select", options: [["shop", "Shop"], ["warehouse", "Warehouse"]] },
      { key: "adjustmentDate", label: "Adjustment date", type: "date" },
    ],
    columns: [
      { key: "itemCode", label: "SKU" },
      { key: "reason", label: "Reason" },
      { key: "direction", label: "Direction" },
      { key: "quantity", label: "Quantity" },
      { key: "uom", label: "Verified UOM" },
      { key: "evidence", label: "Evidence" },
    ],
  },
};

export const POSTING_WORKFLOW_SECTIONS = ["shop", "warehouse", "purchase", "sales", "transfer", "adjustment", "btc"];

export function emptyManualRow(section) {
  const columns = MANUAL_ENTRY_SECTIONS[section]?.columns || [];
  return Object.fromEntries(columns.map((column) => [column.key, ""]));
}

export function applyCatalogSelection(row, item) {
  return {
    ...row,
    productId: item.productId,
    variantId: item.variantId,
    itemCode: item.itemCode || row.itemCode,
    busyItemCode: item.busyItemCode || item.itemCode || row.busyItemCode,
    productName: item.productName || row.productName,
    previousCount: item.recordedQty == null ? "Not Counted" : item.recordedQty,
    uom: item.inventoryUom || row.uom || "",
    verifiedUom: item.inventoryUom || "",
  };
}

export function pasteRowsFromClipboard(raw, section, startRow, currentRows) {
  const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n").filter((line) => line.length);
  const visibleColumns = MANUAL_ENTRY_SECTIONS[section]?.columns || [];
  const writableColumns = visibleColumns.filter((column) => !column.readOnly);
  const next = currentRows.map((row) => ({ ...row }));
  lines.forEach((line, offset) => {
    const values = line.split("\t");
    const columns = values.length > writableColumns.length ? visibleColumns : writableColumns;
    const index = startRow + offset;
    if (!next[index]) next[index] = emptyManualRow(section);
    columns.forEach((column, columnIndex) => {
      if (column.readOnly) return;
      if (values[columnIndex] !== undefined) next[index][column.key] = values[columnIndex];
    });
  });
  return next;
}

export function countLabel(value) {
  if (value === null || value === undefined || value === "") return "Not Counted";
  return String(value);
}
