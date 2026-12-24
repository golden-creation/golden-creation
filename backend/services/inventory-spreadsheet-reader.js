import { createRequire } from "node:module";
import ExcelJS from "exceljs";

const require = createRequire(import.meta.url);
const MAX_ROWS = 20000;
const MAX_COLUMNS = 80;
const MAX_SHEETS = 8;

function text(value) {
  if (value === null || value === undefined) return "";
  return String(value);
}

export function excelCalendarDate(date) {
  const utcDay = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const nextDay = utcDay + 86400000;
  const nearest = date.getTime() - utcDay <= nextDay - date.getTime() ? utcDay : nextDay;
  const calendar = new Date(nearest);
  const year = calendar.getUTCFullYear();
  const month = String(calendar.getUTCMonth() + 1).padStart(2, "0");
  const day = String(calendar.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function cellPayload(cell) {
  if (!cell) return { text: "", raw: null, type: "empty", numericIdentityUnsafe: false };
  const raw = cell.value;
  if (raw === null || raw === undefined || raw === "") {
    return { text: "", raw: null, type: "empty", numericIdentityUnsafe: false };
  }
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return { text: excelCalendarDate(raw), raw, type: "date", numericIdentityUnsafe: false };
  }
  if (typeof raw === "object") {
    if (raw.formula || raw.sharedFormula) {
      const result = raw.result !== undefined ? raw.result : cell.result;
      if (result !== undefined && result !== null && result !== "") {
        return cellPayload({ value: result, text: cell.text != null && String(cell.text).trim() !== "" ? cell.text : String(result) });
      }
      return { text: "", raw, type: "formula_unresolved", numericIdentityUnsafe: false };
    }
    if (raw.text) return { text: String(raw.text), raw, type: "text", numericIdentityUnsafe: false };
    if (raw.result !== undefined) return cellPayload({ value: raw.result, text: cell.text });
    if (Array.isArray(raw.richText)) {
      return {
        text: raw.richText.map((item) => item.text || "").join(""),
        raw,
        type: "text",
        numericIdentityUnsafe: false,
      };
    }
  }
  if (typeof raw === "number") {
    return {
      text: cell.text != null && String(cell.text).trim() !== "" ? String(cell.text) : String(raw),
      raw,
      type: "number",
      numericIdentityUnsafe: true,
    };
  }
  return { text: text(raw).trim() === "" ? text(cell.text) : text(raw), raw, type: typeof raw, numericIdentityUnsafe: false };
}

function assertShape(matrix) {
  if (matrix.length > MAX_ROWS + 5) throw new Error(`Spreadsheet has more than ${MAX_ROWS} rows.`);
  const widest = matrix.reduce((max, row) => Math.max(max, row.length), 0);
  if (widest > MAX_COLUMNS) throw new Error(`Spreadsheet has more than ${MAX_COLUMNS} columns.`);
  return matrix;
}

function parseCsv(buffer) {
  const source = Buffer.isBuffer(buffer) ? buffer.toString("utf8") : String(buffer || "");
  if (/^\s*<(!doctype|html|script)/i.test(source)) throw new Error("This file is not a valid CSV workbook.");
  const rows = [];
  let row = [];
  let value = "";
  let quoted = false;
  for (let index = 0; index < source.length; index += 1) {
    const character = source[index];
    const next = source[index + 1];
    if (character === '"' && quoted && next === '"') {
      value += '"';
      index += 1;
    } else if (character === '"') {
      quoted = !quoted;
    } else if (character === "," && !quoted) {
      row.push({ text: value, raw: value, type: "text", numericIdentityUnsafe: false });
      value = "";
    } else if ((character === "\n" || character === "\r") && !quoted) {
      if (character === "\r" && next === "\n") index += 1;
      row.push({ text: value, raw: value, type: "text", numericIdentityUnsafe: false });
      if (row.some((cell) => String(cell.text || "").trim() !== "")) rows.push(row);
      row = [];
      value = "";
    } else {
      value += character;
    }
  }
  row.push({ text: value, raw: value, type: "text", numericIdentityUnsafe: false });
  if (row.some((cell) => String(cell.text || "").trim() !== "")) rows.push(row);
  return [{ name: "CSV", rows: assertShape(rows) }];
}

async function parseXlsx(buffer) {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer);
  if (workbook.worksheets.length > MAX_SHEETS) throw new Error(`Spreadsheet has more than ${MAX_SHEETS} worksheets.`);
  return workbook.worksheets.map((sheet) => {
    const rows = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const values = [];
      row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
        values[colNumber - 1] = cellPayload(cell);
      });
      rows.push(values);
    });
    return { name: sheet.name, rows: assertShape(rows) };
  });
}

async function parseXls(buffer) {
  let xlsx;
  try {
    xlsx = require("xlsx");
  } catch {
    xlsx = require("../../saas-panel/node_modules/xlsx");
  }
  const workbook = xlsx.read(buffer, { type: "buffer", cellDates: false, raw: true, sheetRows: MAX_ROWS + 5 });
  if ((workbook.SheetNames || []).length > MAX_SHEETS) throw new Error(`Spreadsheet has more than ${MAX_SHEETS} worksheets.`);
  return workbook.SheetNames.map((name) => {
    const sheet = workbook.Sheets[name];
    const matrix = xlsx.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: "" });
    const rows = matrix.map((row) => row.map((value) => {
      if (typeof value === "number") {
        return { text: String(value), raw: value, type: "number", numericIdentityUnsafe: true };
      }
      return { text: text(value), raw: value, type: value === "" ? "empty" : "text", numericIdentityUnsafe: false };
    }));
    return { name, rows: assertShape(rows) };
  });
}

export async function readInventoryWorkbook(buffer, fileName = "") {
  const name = String(fileName || "").toLowerCase();
  if (name.endsWith(".csv")) return parseCsv(buffer);
  if (name.endsWith(".xls") && !name.endsWith(".xlsx")) return parseXls(buffer);
  if (name.endsWith(".xlsx") || !name) return parseXlsx(buffer);
  throw new Error("Import a .xls, .xlsx, or .csv file.");
}

export function worksheetMatrix(workbook, worksheetName) {
  const sheets = Array.isArray(workbook) ? workbook : [];
  if (!sheets.length) throw new Error("No worksheet found");
  if (!worksheetName) return sheets[0];
  const match = sheets.find((sheet) => sheet.name === worksheetName);
  if (!match) throw new Error(`Worksheet ${worksheetName} was not found`);
  return match;
}
