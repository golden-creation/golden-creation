function normalizeCell(value) {
  if (value === null || value === undefined) return "";

  if (typeof value === "object") {
    if (value.hyperlink) return value.hyperlink;
    if (value.text) return value.text;
    if (value.result !== undefined) return normalizeCell(value.result);
    if (Array.isArray(value.richText)) {
      return value.richText.map((item) => item.text || "").join("");
    }
  }

  return String(value).trim();
}

function rowsFromMatrix(matrix) {
  const [headerRow = [], ...dataRows] = matrix;
  const headers = headerRow.map((header) => normalizeCell(header));

  return dataRows
    .filter((row) => row.some((value) => normalizeCell(value) !== ""))
    .map((row) =>
      Object.fromEntries(
        headers
          .map((header, index) => [header, normalizeCell(row[index])])
          .filter(([header]) => header)
      )
    );
}

function parseCsv(text) {
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    const nextCharacter = text[index + 1];

    if (character === '"' && quoted && nextCharacter === '"') {
      value += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      row.push(value);
      value = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && nextCharacter === "\n") index += 1;
      row.push(value);
      if (row.some((cell) => cell !== "")) rows.push(row);
      row = [];
      value = "";
    } else {
      value += character;
    }
  }

  row.push(value);
  if (row.some((cell) => cell !== "")) rows.push(row);
  return rowsFromMatrix(assertWorkbookShape(rows));
}

function xmlDocument(xml, fileName) {
  const document = new DOMParser().parseFromString(xml, "application/xml");
  if (document.getElementsByTagName("parsererror").length) {
    throw new Error(`Unable to read ${fileName} from XLSX workbook`);
  }
  return document;
}

function xmlElements(document, localName) {
  return Array.from(document.getElementsByTagNameNS("*", localName));
}

function resolveZipPath(basePath, target) {
  if (target.startsWith("/")) return target.replace(/^\/+/, "");
  const segments = `${basePath}/${target}`.split("/");
  const resolved = [];

  segments.forEach((segment) => {
    if (!segment || segment === ".") return;
    if (segment === "..") resolved.pop();
    else resolved.push(segment);
  });

  return resolved.join("/");
}

async function unzipText(zip, fileName) {
  const file = zip.file(fileName);
  return file ? file.async("string") : "";
}

function sharedStringValues(document) {
  return xmlElements(document, "si").map((entry) =>
    xmlElements(entry, "t")
      .map((node) => node.textContent || "")
      .join("")
  );
}

async function parseNamespacedXlsx(buffer) {
  const { default: JSZip } = await import("jszip");
  const zip = await JSZip.loadAsync(buffer);
  const workbookXml = await unzipText(zip, "xl/workbook.xml");
  const workbookRelsXml = await unzipText(zip, "xl/_rels/workbook.xml.rels");

  if (!workbookXml || !workbookRelsXml) {
    throw new Error("XLSX workbook metadata is missing");
  }

  const workbook = xmlDocument(workbookXml, "workbook.xml");
  const workbookRels = xmlDocument(workbookRelsXml, "workbook relationships");
  const firstSheet = xmlElements(workbook, "sheet")[0];
  const relationshipId = firstSheet?.getAttributeNS(
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "id"
  ) || firstSheet?.getAttribute("r:id");
  const relationship = xmlElements(workbookRels, "Relationship").find(
    (item) => item.getAttribute("Id") === relationshipId
  );
  const sheetPath = resolveZipPath("xl", relationship?.getAttribute("Target") || "");
  const sheetXml = await unzipText(zip, sheetPath);

  if (!sheetXml) {
    throw new Error("The first XLSX worksheet could not be found");
  }

  const sharedStringsXml = await unzipText(zip, "xl/sharedStrings.xml");
  const sharedStrings = sharedStringsXml
    ? sharedStringValues(xmlDocument(sharedStringsXml, "sharedStrings.xml"))
    : [];
  const sheet = xmlDocument(sheetXml, "worksheet");
  const matrix = xmlElements(sheet, "row").map((row) => {
    const cells = [];

    xmlElements(row, "c").forEach((cell) => {
      const reference = cell.getAttribute("r") || "";
      const letters = reference.match(/[A-Z]+/i)?.[0]?.toUpperCase() || "A";
      const column = [...letters].reduce(
        (total, letter) => total * 26 + letter.charCodeAt(0) - 64,
        0
      ) - 1;
      const type = cell.getAttribute("t");
      const rawValue = xmlElements(cell, "v")[0]?.textContent || "";
      const inlineValue = xmlElements(cell, "t")
        .map((node) => node.textContent || "")
        .join("");

      cells[column] =
        type === "s"
          ? sharedStrings[Number(rawValue)] || ""
          : type === "inlineStr"
            ? inlineValue
            : type === "b"
              ? rawValue === "1"
              : rawValue;
    });

    return cells;
  });

  return rowsFromMatrix(assertWorkbookShape(matrix));
}

async function parseExcelJsXlsx(buffer) {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  const worksheet = workbook.worksheets[0];

  if (!worksheet) throw new Error("No worksheet found in XLSX file");
  if (workbook.worksheets.length > 5) throw new Error("Spreadsheet has more than 5 worksheets.");
  if (worksheet.rowCount > MAX_SPREADSHEET_ROWS + 1) {
    throw new Error(`Spreadsheet has more than ${MAX_SPREADSHEET_ROWS} data rows.`);
  }
  if (worksheet.columnCount > MAX_SPREADSHEET_COLUMNS) {
    throw new Error(`Spreadsheet has more than ${MAX_SPREADSHEET_COLUMNS} columns.`);
  }

  const headers = worksheet.getRow(1).values.slice(1).map(normalizeCell);
  const rows = [];
  worksheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const item = Object.fromEntries(
      headers
        .map((header, index) => [header, normalizeCell(row.getCell(index + 1).value)])
        .filter(([header]) => header)
    );
    if (Object.values(item).some(Boolean)) rows.push(item);
  });
  return rows;
}

export const SPREADSHEET_ACCEPT = ".xls,.xlsx,.csv,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv";
export const MAX_SPREADSHEET_BYTES = 8 * 1024 * 1024;
export const MAX_SPREADSHEET_ROWS = 5000;
export const MAX_SPREADSHEET_COLUMNS = 80;

function assertWorkbookShape(matrix) {
  if (matrix.length > MAX_SPREADSHEET_ROWS + 1) {
    throw new Error(`Spreadsheet has more than ${MAX_SPREADSHEET_ROWS} data rows.`);
  }
  const widest = matrix.reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 0);
  if (widest > MAX_SPREADSHEET_COLUMNS) {
    throw new Error(`Spreadsheet has more than ${MAX_SPREADSHEET_COLUMNS} columns.`);
  }
  return matrix;
}

function signature(buffer) {
  return Array.from(new Uint8Array(buffer.slice(0, 8)));
}

function isZip(bytes) {
  return bytes[0] === 0x50 && bytes[1] === 0x4b;
}

function isOle(bytes) {
  return bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
}

async function parseXls(buffer) {
  const { read, utils } = await import("xlsx");
  const workbook = read(buffer, {
    type: "array",
    bookVBA: false,
    cellDates: false,
    sheetRows: MAX_SPREADSHEET_ROWS + 1,
    dense: true,
  });
  if ((workbook.SheetNames || []).length > 5) {
    throw new Error("Spreadsheet has more than 5 worksheets.");
  }
  const sheetName = workbook.SheetNames[0];
  const sheet = sheetName ? workbook.Sheets[sheetName] : null;
  if (!sheet) throw new Error("No worksheet found in XLS file");
  return rowsFromMatrix(assertWorkbookShape(utils.sheet_to_json(sheet, { header: 1, raw: false, defval: "" })));
}

function assertRequiredHeaders(rows, requiredAny) {
  if (!requiredAny?.length || !rows.length) return;
  const keys = new Set(Object.keys(rows[0]).map((key) => key.toLowerCase()));
  const found = requiredAny.some((header) => keys.has(String(header).toLowerCase()));
  if (!found) {
    throw new Error(`Missing a required column. Include one of: ${requiredAny.join(", ")}`);
  }
}

export async function readSpreadsheetRows(file, { requiredAny = [] } = {}) {
  const fileName = String(file?.name || "").toLowerCase();
  const allowed = fileName.endsWith(".xlsx") || fileName.endsWith(".xls") || fileName.endsWith(".csv");
  if (!allowed) throw new Error("Import a .xls, .xlsx, or .csv file.");
  if (Number(file.size || 0) > MAX_SPREADSHEET_BYTES) {
    throw new Error("Spreadsheet is larger than 8 MB.");
  }

  if (fileName.endsWith(".csv")) {
    const text = await file.text();
    if (/^\s*<(!doctype|html|script)/i.test(text)) {
      throw new Error("This file is not a valid CSV workbook.");
    }
    const rows = parseCsv(text);
    if (!rows.length) throw new Error("No data rows found in the spreadsheet.");
    assertRequiredHeaders(rows, requiredAny);
    return rows;
  }

  const buffer = await file.arrayBuffer();
  const bytes = signature(buffer);
  const textStart = new TextDecoder().decode(buffer.slice(0, 64)).trim().toLowerCase();
  if (textStart.startsWith("<html") || textStart.startsWith("<!doctype") || textStart.startsWith("<script")) {
    throw new Error("This file is not a valid Excel workbook.");
  }

  let rows;
  if (fileName.endsWith(".xls") && !fileName.endsWith(".xlsx")) {
    if (!isOle(bytes)) throw new Error("This file is not a valid Excel 97-2003 workbook.");
    rows = await parseXls(buffer);
  } else if (!isZip(bytes)) {
    throw new Error("This file is not a valid Excel workbook.");
  } else {
    try {
      rows = await parseExcelJsXlsx(buffer);
    } catch {
      try {
        rows = await parseNamespacedXlsx(buffer);
      } catch {
        throw new Error("This Excel file is corrupted or uses an unsupported workbook feature.");
      }
    }
  }

  if (!rows.length) throw new Error("No data rows found in the spreadsheet.");
  assertRequiredHeaders(rows, requiredAny);
  return rows;
}

export async function downloadSampleWorkbook(fileName, headers, exampleRows) {
  const { default: ExcelJS } = await import("exceljs");
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Import");
  sheet.addRow(headers);
  exampleRows.forEach((row) => sheet.addRow(row));
  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName.endsWith(".xlsx") ? fileName : `${fileName}.xlsx`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export const PRODUCT_REQUIRED_HEADERS = ["Title", "Name", "Variant SKU", "SKU", "ID", "Product ID", "Serial Number"];
export const SHOP_REQUIRED_HEADERS = ["SKU", "ID", "Product ID"];
export const SHOP_SAMPLE_HEADERS = ["ID", "SKU", "Name", "Category", "Brand", "Barcode", "Stock", "Reorder Level", "Status"];

export function normalizeImportError(error) {
  if (error && typeof error === "object") {
    return {
      row: error.row ?? "",
      message: error.message || "Import error",
    };
  }

  const match = String(error || "").match(/^Row\s+(\d+):\s*(.*)$/);
  if (match) return { row: Number(match[1]), message: match[2] };
  return { row: "", message: String(error || "Import error") };
}

export function mergeImportResults(totals, results = {}) {
  totals.created += Number(results.created || 0);
  totals.updated += Number(results.updated || 0);
  totals.skipped += Number(results.skipped || 0);
  const errors = Array.isArray(results.errors) ? results.errors : [];
  errors.forEach((error) => totals.errors.push(normalizeImportError(error)));
  return totals;
}

export function importResultMessage(totals, { preview = false } = {}) {
  const applied = Number(totals.created || 0) + Number(totals.updated || 0);
  const errorCount = totals.errors?.length || 0;
  const verb = preview ? "Preview" : "Import";

  if (!applied && (totals.skipped || errorCount)) {
    return `${verb} failed: 0 created, 0 updated, ${totals.skipped} skipped. ${errorCount} row error(s).`;
  }

  return `${verb} complete: ${totals.created} created, ${totals.updated} updated, ${totals.skipped} skipped${errorCount ? `, ${errorCount} error(s)` : ""}.`;
}

function csvFormulaSafe(value) {
  const text = String(value ?? "");
  if (/^[\t\r\n ]*[=+\-@]/.test(text)) return `'${text}`;
  return text;
}

export function importErrorReportCsv(errors = []) {
  const lines = ["Row,Reason"];
  errors.forEach((error) => {
    const item = normalizeImportError(error);
    const reason = csvFormulaSafe(item.message).replace(/"/g, '""');
    lines.push(`${item.row},"${reason}"`);
  });
  return lines.join("\n");
}

export const PRODUCT_IMPORT_HEADERS = [
  "Handle",
  "Title",
  "Body (HTML)",
  "Vendor",
  "Brand",
  "Product Category",
  "Parent Category",
  "Subcategory",
  "Category ID",
  "Type",
  "Tags",
  "Published",
  "Option1 Name",
  "Option1 Value",
  "Option2 Name",
  "Option2 Value",
  "Option3 Name",
  "Option3 Value",
  "Variant SKU",
  "Busy Stock",
  "Warehouse Stock",
  "Shop Stock",
  "Variant Price",
  "Variant Compare At Price",
  "Variant Barcode",
  "Image Src",
  "Image Position",
  "Image Alt Text",
  "HEIGHT (product.metafields.custom.height)",
  "LENGTH (product.metafields.custom.length)",
  "WIDTH (product.metafields.custom.width)",
  "Variant Image",
  "Variant Weight Unit",
  "Cost per item",
  "Reorder Level",
  "Status",
  "ID",
  "Gallery Images",
  "Gallery Image Alt Text",
  "Gallery Image Title",
  "Gallery Image Caption",
  "Gallery Image Description",
  "Gallery SEO Filename",
  "SEO Title",
  "Meta Description",
  "Meta Keywords",
  "Focus Keyword",
  "SEO Description",
  "SEO Slug",
  "Canonical URL",
  "Robots Directive",
  "OG Image",
  "Schema Override",
];

export function groupedImportBatches(rows, maximumRows = 100) {
  const groups = [];
  const byKey = new Map();

  rows.forEach((row, index) => {
    const key = String(
      row.ID ||
      row.id ||
      row["Product ID"] ||
      row.product_id ||
      row.Handle ||
      row.handle ||
      row["Variant SKU"] ||
      row.SKU ||
      row.sku ||
      `row-${index}`
    ).trim().toLowerCase();
    if (!byKey.has(key)) {
      const group = [];
      byKey.set(key, group);
      groups.push(group);
    }
    byKey.get(key).push(row);
  });

  const batches = [];
  let batch = [];
  groups.forEach((group) => {
    if (batch.length && batch.length + group.length > maximumRows) {
      batches.push(batch);
      batch = [];
    }
    batch.push(...group);
  });
  if (batch.length) batches.push(batch);
  return batches;
}
