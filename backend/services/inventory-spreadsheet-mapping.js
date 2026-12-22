const FIELD_ALIASES = {
  itemCode: ["item code", "itemcode", "sku", "code", "synthetic item code"],
  itemName: ["item name", "item details", "name", "product", "synthetic item name"],
  openingQty: ["opening quantity", "opening", "op qty", "op.qty", "synthetic op qty"],
  closingQty: ["closing quantity", "closing", "cl qty", "cl. qty", "qty", "synthetic cl qty"],
  uom: ["unit", "uom", "inventory uom", "synthetic unit"],
  snapshotDate: ["snapshot date", "as of", "date", "synthetic snapshot date"],
};

const COUNT_FIELD_ALIASES = {
  itemCode: ["item code", "itemcode", "sku", "code", "synthetic item code"],
  countQty: ["synthetic qty", "qty", "quantity", "count quantity", "physical count", "counted qty"],
  uom: ["unit", "uom", "inventory uom", "synthetic unit"],
  countDate: ["synthetic count date", "count date", "counted at", "date"],
};

function normalizeHeader(value) {
  return String(value || "").trim().toLowerCase().replace(/[_./]+/g, " ").replace(/\s+/g, " ").trim();
}

export function headerCells(sheet, headerRow = 1) {
  const row = sheet.rows[Math.max(0, Number(headerRow) - 1)] || [];
  return row.map((cell, index) => ({
    index,
    header: String(cell?.text || "").trim(),
  })).filter((cell) => cell.header);
}

export function suggestColumnMapping(headers = []) {
  const mapping = {};
  for (const [field, aliases] of Object.entries(FIELD_ALIASES)) {
    const match = headers.find((header) => aliases.includes(normalizeHeader(header.header)));
    if (match) mapping[field] = match.header;
  }
  return mapping;
}

export function validateRequiredMapping(mapping = {}) {
  const missing = [];
  if (!mapping.itemCode) missing.push("itemCode");
  if (!mapping.closingQty) missing.push("closingQty");
  if (!mapping.uom) missing.push("uom");
  return missing;
}

export function suggestCountColumnMapping(headers = []) {
  const mapping = {};
  for (const [field, aliases] of Object.entries(COUNT_FIELD_ALIASES)) {
    const match = headers.find((header) => aliases.includes(normalizeHeader(header.header)));
    if (match) mapping[field] = match.header;
  }
  return mapping;
}

export function validateRequiredCountMapping(mapping = {}) {
  const missing = [];
  if (!mapping.itemCode) missing.push("itemCode");
  if (!mapping.countQty) missing.push("countQty");
  if (!mapping.uom) missing.push("uom");
  return missing;
}

export function integerCompatibleQuantity(value) {
  if (value === null || value === undefined || value === "") return false;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) return false;
  return Math.abs(parsed - Math.round(parsed)) < 1e-9;
}

function columnIndex(headers, headerName) {
  const wanted = normalizeHeader(headerName);
  const match = headers.find((header) => normalizeHeader(header.header) === wanted);
  return match ? match.index : -1;
}

export function parseQuantity(cell) {
  if (!cell || cell.text === "" || cell.raw === null || cell.raw === undefined) {
    return { ok: true, missing: true, value: null };
  }
  const raw = typeof cell.raw === "number" ? cell.raw : String(cell.text).trim().replace(/,/g, "");
  if (raw === "") return { ok: true, missing: true, value: null };
  const parsed = Number(raw);
  if (!Number.isFinite(parsed)) return { ok: false, missing: false, value: null, message: "Invalid quantity" };
  return { ok: true, missing: false, value: parsed };
}

export function parseItemCode(cell) {
  if (!cell || (cell.text === "" && (cell.raw === null || cell.raw === undefined || cell.raw === ""))) {
    return { ok: false, value: "", message: "Item code is required" };
  }
  if (cell.numericIdentityUnsafe || cell.type === "number") {
    return {
      ok: false,
      value: String(cell.raw ?? cell.text ?? ""),
      message: "Numeric item code identity cannot be established; store item codes as text",
    };
  }
  const value = String(cell.text ?? cell.raw ?? "").trim();
  if (!value) return { ok: false, value: "", message: "Item code is required" };
  return { ok: true, value };
}

export function detectStockStatusHeader(sheet) {
  const maxRow = Math.min(15, sheet?.rows?.length || 0);
  for (let headerRow = 1; headerRow <= maxRow; headerRow += 1) {
    const headers = headerCells(sheet, headerRow);
    const mapping = suggestColumnMapping(headers);
    if (mapping.itemCode && mapping.closingQty && mapping.uom) {
      return { headerRow, headers, mapping, genuineFormat: isGenuineStockStatusHeader(headers) };
    }
  }
  return null;
}

export function isGenuineStockStatusHeader(headers = []) {
  const names = headers.map((header) => normalizeHeader(header.header || header));
  return names.includes("item code") && names.includes("item details") && names.includes("cl qty") && names.includes("unit");
}

export function extractStockStatusPeriod(sheet) {
  const blob = (sheet?.rows || []).slice(0, 10).map((row) => (row || []).map((cell) => String(cell?.text || "").trim()).join(" ")).join("\n");
  const match = blob.match(/From\s+(\d{1,2})-(\d{1,2})-(\d{4})\s+to\s+(\d{1,2})-(\d{1,2})-(\d{4})/i);
  if (!match) return { ok: false, startDate: "", endDate: "", snapshotDate: "", materialCentre: "", bookStockScope: "" };
  const startDate = `${match[3]}-${match[2].padStart(2, "0")}-${match[1].padStart(2, "0")}`;
  const endDate = `${match[6]}-${match[5].padStart(2, "0")}-${match[4].padStart(2, "0")}`;
  const materialCentre = /main store/i.test(blob) ? "Main Store" : "";
  return {
    ok: true,
    startDate,
    endDate,
    snapshotDate: endDate,
    materialCentre,
    bookStockScope: "combined_main_store",
    groupLabel: /z main data/i.test(blob) ? "Z MAIN DATA" : "",
  };
}

export function isStockStatusTotalsRow(row = []) {
  const texts = (row || []).map((cell) => String(cell?.text || "").trim());
  if (texts.every((value) => !value)) return false;
  return texts.some((value) => /^total$/i.test(value)) && !texts[0];
}

export function classifySnapshotBoundary(transactionDate, snapshotEndDate) {
  const date = String(transactionDate || "").slice(0, 10);
  const end = String(snapshotEndDate || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) return "unknown";
  if (date < end) return "pre_snapshot";
  if (date === end) return "same_day_cutoff_unknown";
  return "post_snapshot";
}

export function mapWorksheetRows(sheet, { headerRow = 1, mapping = {} } = {}) {
  const headers = headerCells(sheet, headerRow);
  const missing = validateRequiredMapping(mapping);
  if (missing.length) {
    return { ok: false, missing, headers, rows: [] };
  }
  const indexes = {
    itemCode: columnIndex(headers, mapping.itemCode),
    itemName: mapping.itemName ? columnIndex(headers, mapping.itemName) : -1,
    openingQty: mapping.openingQty ? columnIndex(headers, mapping.openingQty) : -1,
    closingQty: columnIndex(headers, mapping.closingQty),
    uom: columnIndex(headers, mapping.uom),
    snapshotDate: mapping.snapshotDate ? columnIndex(headers, mapping.snapshotDate) : -1,
  };
  if (indexes.itemCode < 0 || indexes.closingQty < 0 || indexes.uom < 0) {
    return { ok: false, missing: ["mapped columns were not found in the selected header row"], headers, rows: [] };
  }

  const rows = [];
  for (let rowIndex = Number(headerRow); rowIndex < sheet.rows.length; rowIndex += 1) {
    const source = sheet.rows[rowIndex] || [];
    const empty = source.every((cell) => !cell || String(cell.text || "").trim() === "");
    if (empty) continue;
    if (isStockStatusTotalsRow(source)) continue;
    const itemCode = parseItemCode(source[indexes.itemCode]);
    const opening = indexes.openingQty >= 0 ? parseQuantity(source[indexes.openingQty]) : { ok: true, missing: true, value: null };
    const closing = parseQuantity(source[indexes.closingQty]);
    const uom = String(source[indexes.uom]?.text || "").trim();
    const itemName = indexes.itemName >= 0 ? String(source[indexes.itemName]?.text || "").trim() : "";
    const snapshotDate = indexes.snapshotDate >= 0 ? String(source[indexes.snapshotDate]?.text || "").trim() : "";
    rows.push({
      rowNumber: rowIndex + 1,
      itemCode: itemCode.value,
      itemCodeOk: itemCode.ok,
      itemName,
      openingQty: opening.value,
      openingMissing: opening.missing,
      openingOk: opening.ok,
      closingQty: closing.value,
      closingMissing: closing.missing,
      closingOk: closing.ok,
      uom,
      snapshotDate,
      negativeBusyStock: closing.ok && !closing.missing && closing.value < 0,
      errors: [
        ...(itemCode.ok ? [] : [itemCode.message]),
        ...(opening.ok ? [] : ["Invalid opening quantity"]),
        ...(closing.ok ? [] : ["Invalid closing quantity"]),
        ...(closing.missing ? ["Missing closing quantity"] : []),
        ...(uom ? [] : ["Missing unit of measurement"]),
      ],
      warnings: closing.ok && !closing.missing && closing.value < 0 ? ["Negative BUSY book quantity requires reconciliation"] : [],
    });
  }
  return { ok: true, missing: [], headers, rows };
}

export function mapCountWorksheetRows(sheet, { headerRow = 1, mapping = {} } = {}) {
  const headers = headerCells(sheet, headerRow);
  const missing = validateRequiredCountMapping(mapping);
  if (missing.length) {
    return { ok: false, missing, headers, rows: [] };
  }
  const indexes = {
    itemCode: columnIndex(headers, mapping.itemCode),
    countQty: columnIndex(headers, mapping.countQty),
    uom: columnIndex(headers, mapping.uom),
    countDate: mapping.countDate ? columnIndex(headers, mapping.countDate) : -1,
  };
  if (indexes.itemCode < 0 || indexes.countQty < 0 || indexes.uom < 0) {
    return { ok: false, missing: ["mapped columns were not found in the selected header row"], headers, rows: [] };
  }

  const rows = [];
  for (let rowIndex = Number(headerRow); rowIndex < sheet.rows.length; rowIndex += 1) {
    const source = sheet.rows[rowIndex] || [];
    const empty = source.every((cell) => !cell || String(cell.text || "").trim() === "");
    if (empty) continue;
    const itemCode = parseItemCode(source[indexes.itemCode]);
    const quantity = parseQuantity(source[indexes.countQty]);
    const uom = String(source[indexes.uom]?.text || "").trim();
    const countDate = indexes.countDate >= 0 ? String(source[indexes.countDate]?.text || "").trim() : "";
    rows.push({
      rowNumber: rowIndex + 1,
      itemCode: itemCode.value,
      itemCodeOk: itemCode.ok,
      countQty: quantity.value,
      countMissing: quantity.missing,
      countOk: quantity.ok,
      uom,
      countDate,
      errors: [
        ...(itemCode.ok ? [] : [itemCode.message]),
        ...(quantity.ok ? [] : ["Invalid quantity"]),
        ...(quantity.missing ? ["Missing quantity"] : []),
        ...(quantity.ok && !quantity.missing && quantity.value < 0 ? ["Negative physical counts are not allowed"] : []),
        ...(uom ? [] : ["Missing unit of measurement"]),
      ],
    });
  }
  return { ok: true, missing: [], headers, rows };
}

const REGISTER_FIELD_ALIASES = {
  date: ["date", "voucher date", "bill date"],
  billNo: ["bill no", "bill number", "vch bill no", "voucher no", "voucher number"],
  particulars: ["particulars", "party", "party name"],
  itemCode: ["item code", "itemcode", "sku", "code"],
  itemDetails: ["item details", "item name", "item description"],
  materialCentre: ["material centre", "material center", "godown", "location"],
  qty: ["qty", "quantity", "qty."],
  unit: ["unit", "uom"],
  alternateUnit: ["alternate unit", "alt unit", "alt qty"],
  itemAmount: ["item amount", "amount", "price"],
  billTotal: ["bill total", "total"],
  barcode: ["bar code", "barcode"],
};

const REGISTER_IMPORT_TYPES = new Set(["purchase", "sales", "delivery_challan"]);
const DISTINCT_REGISTER_UNITS = new Set(["Pcs.", "SET", "PKT", "BOX", "PAD"]);

export function cellIsBlank(cell) {
  if (!cell || cell.type === "empty") return true;
  return String(cell.text ?? "").trim() === "";
}

export function parseLosslessIdentity(cell, { field = "Identity" } = {}) {
  if (cellIsBlank(cell)) return { ok: true, missing: true, value: "", precisionLost: false };
  const formatted = String(cell.text ?? "").trim();
  if (/e[+-]?\d+/i.test(formatted)) {
    return {
      ok: false,
      missing: false,
      value: formatted,
      precisionLost: true,
      message: `${field} used scientific notation and lost identity precision`,
    };
  }
  if (cell.type === "text" || cell.type === "string" || typeof cell.raw === "string") {
    return { ok: true, missing: false, value: formatted, precisionLost: false };
  }
  if (typeof cell.raw === "number" || cell.type === "number") {
    const numeric = Number(cell.raw);
    if (!Number.isFinite(numeric)) {
      return { ok: false, missing: false, value: formatted, precisionLost: true, message: `${field} is not a finite number` };
    }
    if (!Number.isInteger(numeric) || !Number.isSafeInteger(numeric)) {
      return {
        ok: false,
        missing: false,
        value: formatted,
        precisionLost: true,
        message: `${field} numeric identity lost precision`,
      };
    }
    if (/^\d+$/.test(formatted) && Number(formatted) === numeric) {
      return { ok: true, missing: false, value: formatted, precisionLost: false };
    }
    return { ok: true, missing: false, value: String(numeric), precisionLost: false };
  }
  if (formatted) return { ok: true, missing: false, value: formatted, precisionLost: false };
  return { ok: false, missing: false, value: "", precisionLost: false, message: `${field} is required` };
}

export function parseRegisterDate(cell) {
  if (cellIsBlank(cell)) return { ok: true, missing: true, value: "" };
  if (cell.type === "date" && /^\d{4}-\d{2}-\d{2}$/.test(String(cell.text || ""))) {
    return { ok: true, missing: false, value: String(cell.text) };
  }
  if (cell.raw instanceof Date && !Number.isNaN(cell.raw.getTime())) {
    const year = cell.raw.getFullYear();
    const month = String(cell.raw.getMonth() + 1).padStart(2, "0");
    const day = String(cell.raw.getDate()).padStart(2, "0");
    return { ok: true, missing: false, value: `${year}-${month}-${day}` };
  }
  const text = String(cell.text || "").trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return { ok: true, missing: false, value: text.slice(0, 10) };
  const parsed = new Date(text);
  if (!Number.isNaN(parsed.getTime())) {
    const year = parsed.getFullYear();
    const month = String(parsed.getMonth() + 1).padStart(2, "0");
    const day = String(parsed.getDate()).padStart(2, "0");
    return { ok: true, missing: false, value: `${year}-${month}-${day}` };
  }
  return { ok: false, missing: false, value: text, message: "Invalid date" };
}

export function suggestRegisterColumnMapping(headers = []) {
  const mapping = {};
  for (const [field, aliases] of Object.entries(REGISTER_FIELD_ALIASES)) {
    for (const alias of aliases) {
      const match = headers.find((header) => normalizeHeader(header.header) === alias);
      if (match) {
        mapping[field] = match.header;
        break;
      }
    }
  }
  return mapping;
}

export function validateRequiredRegisterMapping(mapping = {}) {
  const missing = [];
  if (!mapping.date) missing.push("date");
  if (!mapping.billNo) missing.push("billNo");
  if (!mapping.itemCode) missing.push("itemCode");
  if (!mapping.qty) missing.push("qty");
  if (!mapping.unit) missing.push("unit");
  return missing;
}

export function requireRegisterImportType(importType) {
  const value = String(importType || "").trim().toLowerCase();
  if (!REGISTER_IMPORT_TYPES.has(value)) {
    const error = new Error("Explicit import type is required: purchase, sales, or delivery_challan");
    error.status = 422;
    throw error;
  }
  return value;
}

export function worksheetLooksLikeIncompleteFinancialSheet(headers = []) {
  const names = headers.map((header) => normalizeHeader(header.header || header));
  return names.includes("series") && names.includes("discount") && names.includes("price") && !names.includes("bar code");
}

function mappedIndex(headers, mapping, field) {
  return mapping[field] ? columnIndex(headers, mapping[field]) : -1;
}

function sourceCell(row, index) {
  return index >= 0 ? row[index] : null;
}

export function mapRegisterWorksheetRows(sheet, { headerRow = 1, mapping = {}, importType } = {}) {
  const resolvedType = requireRegisterImportType(importType);
  const headers = headerCells(sheet, headerRow);
  if (worksheetLooksLikeIncompleteFinancialSheet(headers)) {
    return {
      ok: false,
      missing: ["incomplete financial worksheet is not a transaction register"],
      headers,
      rows: [],
      bills: [],
      importType: resolvedType,
    };
  }
  const missing = validateRequiredRegisterMapping(mapping);
  if (missing.length) return { ok: false, missing, headers, rows: [], bills: [], importType: resolvedType };

  const indexes = {
    date: mappedIndex(headers, mapping, "date"),
    billNo: mappedIndex(headers, mapping, "billNo"),
    particulars: mappedIndex(headers, mapping, "particulars"),
    itemCode: mappedIndex(headers, mapping, "itemCode"),
    itemDetails: mappedIndex(headers, mapping, "itemDetails"),
    materialCentre: mappedIndex(headers, mapping, "materialCentre"),
    qty: mappedIndex(headers, mapping, "qty"),
    unit: mappedIndex(headers, mapping, "unit"),
    alternateUnit: mappedIndex(headers, mapping, "alternateUnit"),
    itemAmount: mappedIndex(headers, mapping, "itemAmount"),
    billTotal: mappedIndex(headers, mapping, "billTotal"),
    barcode: mappedIndex(headers, mapping, "barcode"),
  };
  if (indexes.date < 0 || indexes.billNo < 0 || indexes.itemCode < 0 || indexes.qty < 0 || indexes.unit < 0) {
    return {
      ok: false,
      missing: ["mapped columns were not found in the selected header row"],
      headers,
      rows: [],
      bills: [],
      importType: resolvedType,
    };
  }

  const rows = [];
  const bills = [];
  let currentBill = null;

  const closeBill = () => {
    if (!currentBill) return;
    const totals = [...new Set(currentBill.billTotals)];
    if (totals.length > 1) currentBill.errors.push("Conflicting bill totals in the same bill group");
    currentBill.billTotal = totals.length === 1 ? totals[0] : null;
    currentBill.billTotalMissing = totals.length === 0;
    currentBill.itemCount = currentBill.lines.length;
    bills.push(currentBill);
    currentBill = null;
  };

  for (let rowIndex = Number(headerRow); rowIndex < sheet.rows.length; rowIndex += 1) {
    const source = sheet.rows[rowIndex] || [];
    if (source.every((cell) => cellIsBlank(cell))) continue;

    const dateCell = sourceCell(source, indexes.date);
    const billCell = sourceCell(source, indexes.billNo);
    const particularsCell = sourceCell(source, indexes.particulars);
    const centreCell = sourceCell(source, indexes.materialCentre);
    const itemCode = parseLosslessIdentity(sourceCell(source, indexes.itemCode), { field: "Item code" });
    const barcode = indexes.barcode >= 0
      ? parseLosslessIdentity(sourceCell(source, indexes.barcode), { field: "Bar code" })
      : { ok: true, missing: true, value: "", precisionLost: false };
    const qty = parseQuantity(sourceCell(source, indexes.qty));
    const unit = String(sourceCell(source, indexes.unit)?.text || "").trim();
    const alternateRaw = indexes.alternateUnit >= 0 ? String(sourceCell(source, indexes.alternateUnit)?.text || "").trim() : "";
    const itemAmount = indexes.itemAmount >= 0 ? parseQuantity(sourceCell(source, indexes.itemAmount)) : { ok: true, missing: true, value: null };
    const billTotal = indexes.billTotal >= 0 ? parseQuantity(sourceCell(source, indexes.billTotal)) : { ok: true, missing: true, value: null };
    const dateBlank = cellIsBlank(dateCell);
    const billBlank = cellIsBlank(billCell);
    const hasItem = !itemCode.missing || !qty.missing || Boolean(unit) || !barcode.missing;
    if (!hasItem && dateBlank && billBlank) continue;

    const billStart = !dateBlank && !billBlank;
    const continuation = dateBlank && billBlank;
    const errors = [];
    if (!itemCode.ok) errors.push(itemCode.message);
    if (itemCode.missing) errors.push("Item code is required");
    if (!barcode.ok) errors.push(barcode.message);
    if (!qty.ok) errors.push("Invalid quantity");
    if (qty.missing) errors.push("Missing quantity");
    if (!unit) errors.push("Missing unit of measurement");
    if (!itemAmount.ok) errors.push("Invalid item amount");
    if (!billTotal.ok) errors.push("Invalid bill total");

    let dateValue = "";
    let billValue = "";
    let particularsValue = "";
    let centreValue = "";
    let grouped = false;

    if (billStart) {
      closeBill();
      const parsedDate = parseRegisterDate(dateCell);
      const parsedBill = parseLosslessIdentity(billCell, { field: "Bill No" });
      if (!parsedDate.ok) errors.push(parsedDate.message);
      if (!parsedBill.ok || parsedBill.missing) errors.push(parsedBill.message || "Bill No is required");
      dateValue = parsedDate.value;
      billValue = parsedBill.value;
      particularsValue = cellIsBlank(particularsCell) ? "" : String(particularsCell.text || "").trim();
      centreValue = cellIsBlank(centreCell) ? "" : String(centreCell.text || "").trim();
      currentBill = {
        billNo: billValue,
        date: dateValue,
        particulars: particularsValue,
        materialCentre: centreValue,
        materialCentreStatus: centreValue === "Main Store" ? "combined_busy_book_stock" : (centreValue ? "unmapped" : "missing"),
        lines: [],
        billTotals: [],
        errors: [],
      };
      grouped = true;
    } else if (continuation) {
      if (!currentBill) {
        errors.push("Orphan continuation row is not inside a valid bill group");
      } else {
        dateValue = currentBill.date;
        billValue = currentBill.billNo;
        particularsValue = currentBill.particulars;
        centreValue = currentBill.materialCentre;
        grouped = true;
      }
    } else {
      errors.push("Bill identity is incomplete; Date and Bill No must start a bill group together");
    }

    if (currentBill && !billTotal.missing && billTotal.ok) currentBill.billTotals.push(billTotal.value);

    const alternateLooksLikeUnit = alternateRaw && Number.isNaN(Number(alternateRaw));
    const line = {
      rowNumber: rowIndex + 1,
      importType: resolvedType,
      grouped,
      continuation,
      date: dateValue,
      billNo: billValue,
      particulars: particularsValue,
      materialCentre: centreValue,
      materialCentreStatus: centreValue === "Main Store" ? "combined_busy_book_stock" : (centreValue ? "unmapped" : "missing"),
      itemCode: itemCode.value,
      itemCodeOk: itemCode.ok && !itemCode.missing,
      itemCodePrecisionLost: itemCode.precisionLost,
      itemDetails: indexes.itemDetails >= 0 ? String(sourceCell(source, indexes.itemDetails)?.text || "").trim() : "",
      qty: qty.value,
      qtyMissing: qty.missing,
      unit,
      unitDistinct: DISTINCT_REGISTER_UNITS.has(unit),
      alternateUnit: alternateLooksLikeUnit ? alternateRaw : "",
      alternateQty: alternateRaw && !alternateLooksLikeUnit ? Number(alternateRaw) : null,
      itemAmount: itemAmount.value,
      billTotal: billTotal.missing ? null : billTotal.value,
      barcode: barcode.value,
      barcodeOk: barcode.ok,
      barcodePrecisionLost: barcode.precisionLost,
      errors,
    };
    rows.push(line);
    if (currentBill && grouped) currentBill.lines.push(line);
  }
  closeBill();

  const occurrence = new Map();
  for (const line of rows) {
    if (!line.billNo || !line.itemCode) continue;
    const base = `${resolvedType}|${line.billNo}|${line.itemCode}|${line.qty}|${line.unit}|${line.barcode}|${line.itemAmount ?? ""}`;
    const next = (occurrence.get(base) || 0) + 1;
    occurrence.set(base, next);
    line.occurrenceIndex = next;
    line.lineIdentity = `${base}|${next}`;
    line.stableVoucherLineId = null;
  }

  return {
    ok: true,
    missing: [],
    headers,
    rows,
    bills,
    importType: resolvedType,
    itemCount: rows.length,
    billCount: bills.length,
  };
}

const GODOWN_FIELD_ALIASES = {
  variantSku: ["variant sku", "sku", "item code"],
  qty: ["qty", "quantity"],
  inbound: ["in"],
  outbound: ["out"],
  balance: ["balance"],
  barcode: ["variant barcode", "barcode", "bar code"],
  title: ["title", "item details"],
  brand: ["brand"],
  handle: ["handle"],
};

export function suggestGodownColumnMapping(headers = []) {
  const mapping = {};
  for (const [field, aliases] of Object.entries(GODOWN_FIELD_ALIASES)) {
    const match = headers.find((header) => aliases.includes(normalizeHeader(header.header)));
    if (match) mapping[field] = match.header;
  }
  return mapping;
}

export function mapGodownWorksheetRows(sheet, { headerRow = 1, mapping = {} } = {}) {
  const headers = headerCells(sheet, headerRow);
  const resolved = Object.keys(mapping).length ? mapping : suggestGodownColumnMapping(headers);
  const missing = [];
  if (!resolved.variantSku) missing.push("variantSku");
  if (!resolved.balance) missing.push("balance");
  if (missing.length) return { ok: false, missing, headers, rows: [] };
  const indexes = {
    variantSku: columnIndex(headers, resolved.variantSku),
    qty: resolved.qty ? columnIndex(headers, resolved.qty) : -1,
    inbound: resolved.inbound ? columnIndex(headers, resolved.inbound) : -1,
    outbound: resolved.outbound ? columnIndex(headers, resolved.outbound) : -1,
    balance: columnIndex(headers, resolved.balance),
    barcode: resolved.barcode ? columnIndex(headers, resolved.barcode) : -1,
    title: resolved.title ? columnIndex(headers, resolved.title) : -1,
    brand: resolved.brand ? columnIndex(headers, resolved.brand) : -1,
    handle: resolved.handle ? columnIndex(headers, resolved.handle) : -1,
  };
  if (indexes.variantSku < 0 || indexes.balance < 0) {
    return { ok: false, missing: ["mapped columns were not found in the selected header row"], headers, rows: [] };
  }
  const rows = [];
  for (let rowIndex = Number(headerRow); rowIndex < sheet.rows.length; rowIndex += 1) {
    const source = sheet.rows[rowIndex] || [];
    const empty = source.every((cell) => !cell || String(cell.text || "").trim() === "");
    if (empty) continue;
    const sku = parseLosslessIdentity(source[indexes.variantSku], { field: "Variant SKU" });
    const recordedQty = indexes.qty >= 0 ? parseQuantity(source[indexes.qty]) : { ok: true, missing: true, value: null };
    const inbound = indexes.inbound >= 0 ? parseQuantity(source[indexes.inbound]) : { ok: true, missing: true, value: null };
    const outbound = indexes.outbound >= 0 ? parseQuantity(source[indexes.outbound]) : { ok: true, missing: true, value: null };
    const balance = source[indexes.balance]?.type === "formula_unresolved"
      ? { ok: true, missing: true, value: null }
      : parseQuantity(source[indexes.balance]);
    const inForCheck = inbound.missing ? 0 : inbound.value;
    const outForCheck = outbound.missing ? 0 : outbound.value;
    const expected = recordedQty.missing || recordedQty.value === null || inForCheck === null || outForCheck === null
      ? null
      : recordedQty.value + inForCheck - outForCheck;
    const agrees = expected !== null && !balance.missing && balance.value !== null && Math.abs(expected - balance.value) < 1e-9;
    const errors = [];
    if (!sku.ok || sku.missing) errors.push(sku.message || "Variant SKU is required");
    if (!recordedQty.ok) errors.push("Invalid QTY");
    if (!inbound.ok) errors.push("Invalid IN");
    if (!outbound.ok) errors.push("Invalid OUT");
    if (!balance.ok) errors.push("Invalid balance");
    if (balance.missing) errors.push("Missing balance");
    if (!balance.missing && balance.value < 0) errors.push("Negative physical counts are not allowed");
    if (!balance.missing && expected !== null && !agrees) errors.push("QTY + IN - OUT does not agree with balance");
    rows.push({
      rowNumber: rowIndex + 1,
      handle: indexes.handle >= 0 ? String(source[indexes.handle]?.text || "").trim() : "",
      title: indexes.title >= 0 ? String(source[indexes.title]?.text || "").trim() : "",
      brand: indexes.brand >= 0 ? String(source[indexes.brand]?.text || "").trim() : "",
      variantSku: sku.value,
      variantSkuOk: sku.ok && !sku.missing,
      qty: recordedQty.value,
      qtyMissing: recordedQty.missing,
      inbound: inbound.missing ? null : inbound.value,
      inboundBlank: inbound.missing,
      outbound: outbound.missing ? null : outbound.value,
      outboundBlank: outbound.missing,
      balance: balance.missing ? null : balance.value,
      balanceMissing: balance.missing,
      expectedBalance: expected,
      balanceAgrees: agrees,
      barcode: indexes.barcode >= 0 ? String(source[indexes.barcode]?.text || "").trim() : "",
      countDate: null,
      verificationStatus: "unverified_recorded_balance",
      uom: null,
      operationalApplication: "not_applied",
      errors,
    });
  }
  return { ok: true, missing: [], headers, mapping: resolved, rows };
}
