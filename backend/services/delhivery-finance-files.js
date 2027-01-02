/**
 * Bounded, in-memory readers for official Delhivery finance files.
 * Nothing is written to disk and no spreadsheet formula is evaluated.
 */
import zlib from "node:zlib";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";

export const FINANCE_FILE_MAX_BYTES = 5 * 1024 * 1024;
export const FINANCE_ZIP_MAX_EXPANDED_BYTES = 10 * 1024 * 1024;
export const FINANCE_ZIP_MAX_RATIO = 200;
export const FINANCE_CSV_MAX_ROWS = 10000;
const CSV_MAX_COLUMNS = 200;
const CSV_MAX_CELL = 4000;
const PDF_MAX_PAGES = 5;
const PDF_MAX_CONTENT_BYTES = 2 * 1024 * 1024;
const PDF_MAX_ITEMS = 5000;

export function financeFileError(code, message) {
  return Object.assign(new Error(message), { code, financeFile: true });
}

export function safeFilename(name) {
  const base = String(name ?? "").split(/[\\/]/).pop() || "";
  // eslint-disable-next-line no-control-regex
  return base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 191);
}

export function requireFinanceFile(file, extensions, label) {
  if (!file) throw financeFileError("FILE_REQUIRED", `${label} is required.`);
  const name = safeFilename(file.originalname);
  const lower = name.toLowerCase();
  const extension = extensions.find((ext) => lower.endsWith(ext));
  if (!extension) throw financeFileError("FILE_TYPE", `${label} must be a ${extensions.join(" or ")} file.`);
  const buffer = file.buffer;
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw financeFileError("FILE_EMPTY", `${label} is empty.`);
  if (buffer.length > FINANCE_FILE_MAX_BYTES) throw financeFileError("FILE_TOO_LARGE", `${label} must be 5 MB or smaller.`);
  return { name, extension, buffer };
}

/* ---------------- CSV ---------------- */

export function decodeCsvBuffer(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b) {
    throw financeFileError("CSV_CONTENT", "File content is an archive, not CSV text.");
  }
  if (buffer.subarray(0, 5).toString("latin1") === "%PDF-") {
    throw financeFileError("CSV_CONTENT", "File content is a PDF, not CSV text.");
  }
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } catch {
    throw financeFileError("CSV_ENCODING", "CSV must be UTF-8 text.");
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(text)) {
    throw financeFileError("CSV_CONTENT", "CSV contains binary or control characters.");
  }
  return text.replace(/^\uFEFF/, "");
}

/** Strict RFC 4180 reader. Returns { headers, rows: [{ line, values }] }. */
export function parseFinanceCsv(input, { maxRows = FINANCE_CSV_MAX_ROWS } = {}) {
  const text = Buffer.isBuffer(input) ? decodeCsvBuffer(input) : String(input ?? "").replace(/^\uFEFF/, "");
  const records = [];
  let record = [];
  let cell = "";
  let quoted = false;
  let closed = false;
  let started = false;

  const endCell = () => {
    if (cell.length > CSV_MAX_CELL) throw financeFileError("CSV_CELL_TOO_LONG", "A CSV cell is too long.");
    record.push(cell);
    if (record.length > CSV_MAX_COLUMNS) throw financeFileError("CSV_TOO_MANY_COLUMNS", "CSV has too many columns.");
    cell = "";
    closed = false;
    started = false;
  };
  const endRecord = () => {
    endCell();
    if (!(record.length === 1 && record[0].trim() === "")) {
      records.push(record);
      if (records.length > maxRows + 1) throw financeFileError("CSV_TOO_MANY_ROWS", `CSV has more than ${maxRows} rows.`);
    }
    record = [];
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 1; } else { quoted = false; closed = true; }
      } else {
        cell += ch;
        if (cell.length > CSV_MAX_CELL) throw financeFileError("CSV_CELL_TOO_LONG", "A CSV cell is too long.");
      }
      continue;
    }
    if (ch === ",") { endCell(); continue; }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      endRecord();
      continue;
    }
    if (closed) throw financeFileError("CSV_MALFORMED", "CSV has text after a closing quote.");
    if (ch === '"') {
      if (started) throw financeFileError("CSV_MALFORMED", "CSV has an unexpected quote.");
      quoted = true;
      started = true;
      continue;
    }
    started = true;
    cell += ch;
    if (cell.length > CSV_MAX_CELL) throw financeFileError("CSV_CELL_TOO_LONG", "A CSV cell is too long.");
  }
  if (quoted) throw financeFileError("CSV_MALFORMED", "CSV has an unterminated quoted cell.");
  if (started || record.length) endRecord();
  if (!records.length) throw financeFileError("CSV_EMPTY", "CSV has no header row.");

  const headers = records[0].map((header) => header.trim());
  const seen = new Set();
  for (const header of headers) {
    const key = header.toLowerCase();
    if (!key) throw financeFileError("CSV_HEADER", "CSV has an empty header.");
    if (seen.has(key)) throw financeFileError("CSV_HEADER", `CSV has a duplicate header: ${header.slice(0, 60)}.`);
    seen.add(key);
  }
  const rows = records.slice(1).map((cells, index) => {
    if (cells.length !== headers.length) {
      throw financeFileError("CSV_MALFORMED", `CSV data row ${index + 1} has ${cells.length} cells; expected ${headers.length}.`);
    }
    const values = Object.create(null);
    headers.forEach((header, col) => { values[header] = cells[col].trim(); });
    return { line: index + 1, values };
  });
  if (!rows.length) throw financeFileError("CSV_NO_ROWS", "CSV has no data rows.");
  return { headers, rows };
}

export function requireCsvHeaders(headers, required, label) {
  const missing = required.filter((name) => !headers.includes(name));
  if (missing.length) {
    throw financeFileError("CSV_HEADERS_MISSING", `${label} is missing required columns: ${missing.join(", ")}.`);
  }
}

/**
 * Unwraps the provider's literal text wrapper ="value" only.
 * Any other formula-like content is rejected and never evaluated.
 */
export function unwrapProviderText(raw) {
  const text = String(raw ?? "").trim();
  let value = text;
  if (text.startsWith("=")) {
    const match = /^="([^"]*)"$/.exec(text);
    if (!match) return { ok: false, code: "formula_rejected", value: "" };
    value = match[1].trim();
  }
  if (/^[=+@\t\r]/.test(value) || /^-[^\d]/.test(value) || value === "-") {
    return { ok: false, code: "formula_rejected", value: "" };
  }
  return { ok: true, value };
}

export function normalizeProviderAwb(raw) {
  const unwrapped = unwrapProviderText(raw);
  if (!unwrapped.ok) return unwrapped;
  let value = unwrapped.value;
  if (/^'\d+$/.test(value)) value = value.slice(1);
  if (!value) return { ok: false, code: "awb_required", value: "" };
  if (/^\d+(\.\d+)?e\+?\d+$/i.test(value)) return { ok: false, code: "awb_scientific_notation", value: "" };
  if (!/^\d{11,14}$/.test(value)) return { ok: false, code: "awb_invalid", value: "" };
  return { ok: true, value };
}

/* ---------------- ZIP ---------------- */

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function isUnsafeZipPath(name) {
  // eslint-disable-next-line no-control-regex
  if (!name || name.length > 191 || /[\u0000-\u001f\u007f\\:]/.test(name)) return true;
  if (name.startsWith("/") || name.startsWith("~")) return true;
  return name.split("/").some((part, index, parts) => part === ".." || part === "." || (part === "" && index < parts.length - 1));
}

/** Extracts exactly one CSV entry from a ZIP, entirely in memory. */
export function extractSingleCsvFromZip(buffer) {
  const fail = (code, message) => { throw financeFileError(code, message); };
  if (!Buffer.isBuffer(buffer) || buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) {
    fail("ZIP_INVALID", "File is not a valid ZIP archive.");
  }
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 22 - 65535); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50 && i + 22 + buffer.readUInt16LE(i + 20) === buffer.length) { eocd = i; break; }
  }
  if (eocd < 0) fail("ZIP_INVALID", "ZIP directory was not found.");
  const count = buffer.readUInt16LE(eocd + 10);
  const dirSize = buffer.readUInt32LE(eocd + 12);
  const dirOffset = buffer.readUInt32LE(eocd + 16);
  if (buffer.readUInt16LE(eocd + 4) !== 0 || buffer.readUInt16LE(eocd + 6) !== 0 || buffer.readUInt16LE(eocd + 8) !== count) {
    fail("ZIP_UNSUPPORTED", "Multi-part ZIP archives are not supported.");
  }
  if (count === 0xffff || dirSize === 0xffffffff || dirOffset === 0xffffffff) fail("ZIP_UNSUPPORTED", "ZIP64 archives are not supported.");
  if (dirOffset + dirSize > eocd) fail("ZIP_INVALID", "ZIP directory is corrupt.");
  if (count > 5) fail("ZIP_UNSUPPORTED_CONTENT", "ZIP must contain a single CSV file.");

  const entries = [];
  let pos = dirOffset;
  for (let i = 0; i < count; i += 1) {
    if (pos + 46 > eocd || buffer.readUInt32LE(pos) !== 0x02014b50) fail("ZIP_INVALID", "ZIP directory entry is corrupt.");
    const nameLen = buffer.readUInt16LE(pos + 28);
    const next = pos + 46 + nameLen + buffer.readUInt16LE(pos + 30) + buffer.readUInt16LE(pos + 32);
    if (next > eocd) fail("ZIP_INVALID", "ZIP directory entry is corrupt.");
    const nameBytes = buffer.subarray(pos + 46, pos + 46 + nameLen);
    const name = nameBytes.toString("utf8");
    if (isUnsafeZipPath(name)) fail("ZIP_UNSAFE_PATH", "ZIP contains an unsafe file path.");
    const mode = (buffer.readUInt32LE(pos + 38) >>> 16) & 0xf000;
    if (mode === 0xa000) fail("ZIP_UNSAFE_PATH", "ZIP contains a symbolic link.");
    const entry = {
      name,
      nameBytes,
      flags: buffer.readUInt16LE(pos + 8),
      method: buffer.readUInt16LE(pos + 10),
      crc: buffer.readUInt32LE(pos + 16),
      compressed: buffer.readUInt32LE(pos + 20),
      size: buffer.readUInt32LE(pos + 24),
      offset: buffer.readUInt32LE(pos + 42),
    };
    pos = next;
    if (name.endsWith("/") && entry.size === 0) continue;
    entries.push(entry);
  }
  if (entries.length !== 1) fail("ZIP_UNSUPPORTED_CONTENT", "ZIP must contain exactly one CSV file.");
  const entry = entries[0];
  if (!/\.csv$/i.test(entry.name)) fail("ZIP_UNSUPPORTED_CONTENT", "ZIP content must be a .csv file.");
  if (entry.flags & 0x41) fail("ZIP_UNSUPPORTED", "Encrypted ZIP archives are not supported.");
  if (entry.method !== 0 && entry.method !== 8) fail("ZIP_UNSUPPORTED", "ZIP compression method is not supported.");
  if (entry.size > FINANCE_ZIP_MAX_EXPANDED_BYTES) fail("ZIP_TOO_LARGE", "ZIP content is larger than 10 MB.");
  if (entry.size > 1024 * 1024 && entry.size / Math.max(1, entry.compressed) > FINANCE_ZIP_MAX_RATIO) {
    fail("ZIP_TOO_LARGE", "ZIP compression ratio is unsafe.");
  }
  const local = entry.offset;
  if (local + 30 > dirOffset || buffer.readUInt32LE(local) !== 0x04034b50) fail("ZIP_INVALID", "ZIP file header is corrupt.");
  const localNameLen = buffer.readUInt16LE(local + 26);
  const start = local + 30 + localNameLen + buffer.readUInt16LE(local + 28);
  if (start + entry.compressed > dirOffset) fail("ZIP_INVALID", "ZIP file data is truncated.");
  if (!buffer.subarray(local + 30, local + 30 + localNameLen).equals(entry.nameBytes)) fail("ZIP_INVALID", "ZIP file names do not match.");
  const data = buffer.subarray(start, start + entry.compressed);
  let content;
  if (entry.method === 0) {
    content = Buffer.from(data);
  } else {
    try {
      content = zlib.inflateRawSync(data, { maxOutputLength: Math.max(1, entry.size) });
    } catch (error) {
      if (error?.code === "ERR_BUFFER_TOO_LARGE") fail("ZIP_TOO_LARGE", "ZIP content expands beyond its declared size.");
      fail("ZIP_INVALID", "ZIP file data could not be decompressed.");
    }
  }
  if (content.length !== entry.size || crc32(content) !== entry.crc) fail("ZIP_INVALID", "ZIP file checksum does not match.");
  return { name: safeFilename(entry.name), buffer: content };
}

/* ---------------- PDF ---------------- */

function decodePdfStream(stream, budget) {
  if (!(stream instanceof PDFRawStream)) throw financeFileError("PDF_UNSUPPORTED", "PDF content stream is not supported.");
  const raw = Buffer.from(stream.getContents());
  let filter = stream.dict.lookup(PDFName.of("Filter"));
  if (filter instanceof PDFArray) {
    if (filter.size() > 1) throw financeFileError("PDF_UNSUPPORTED", "PDF compression is not supported.");
    filter = filter.size() ? filter.lookup(0) : undefined;
  }
  if (!filter) {
    if (raw.length > budget) throw financeFileError("PDF_TOO_LARGE", "PDF content is too large.");
    return raw;
  }
  if (String(filter) !== "/FlateDecode" || stream.dict.get(PDFName.of("DecodeParms"))) {
    throw financeFileError("PDF_UNSUPPORTED", "PDF compression is not supported.");
  }
  try {
    return zlib.inflateSync(raw, { maxOutputLength: Math.max(1, budget) });
  } catch (error) {
    if (error?.code === "ERR_BUFFER_TOO_LARGE") throw financeFileError("PDF_TOO_LARGE", "PDF content is too large.");
    throw financeFileError("PDF_INVALID", "PDF content could not be read.");
  }
}

const PDF_ESCAPES = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };

function tokenizePdf(src) {
  const tokens = [];
  let i = 0;
  const isSpace = (c) => c === " " || c === "\n" || c === "\r" || c === "\t" || c === "\f" || c === "\0";
  const isDelim = (c) => "()<>[]{}/%".includes(c);
  while (i < src.length) {
    const c = src[i];
    if (isSpace(c)) { i += 1; continue; }
    if (c === "%") { while (i < src.length && src[i] !== "\n" && src[i] !== "\r") i += 1; continue; }
    if (c === "(") {
      let depth = 1;
      let out = "";
      i += 1;
      while (i < src.length && depth > 0) {
        const ch = src[i];
        if (ch === "\\") {
          const nx = src[i + 1] ?? "";
          if (/[0-7]/.test(nx)) {
            const oct = /^[0-7]{1,3}/.exec(src.slice(i + 1, i + 4))[0];
            out += String.fromCharCode(parseInt(oct, 8) & 0xff);
            i += 1 + oct.length;
          } else if (nx === "\r" || nx === "\n") {
            i += nx === "\r" && src[i + 2] === "\n" ? 3 : 2;
          } else {
            out += PDF_ESCAPES[nx] ?? nx;
            i += 2;
          }
          continue;
        }
        if (ch === "(") depth += 1;
        if (ch === ")") { depth -= 1; if (!depth) { i += 1; break; } }
        out += ch;
        i += 1;
      }
      tokens.push({ t: "s", v: out });
      continue;
    }
    if (c === "<" && src[i + 1] === "<") { tokens.push({ t: "o", v: "<<" }); i += 2; continue; }
    if (c === ">" && src[i + 1] === ">") { tokens.push({ t: "o", v: ">>" }); i += 2; continue; }
    if (c === "<") {
      const end = src.indexOf(">", i);
      if (end < 0) break;
      let hex = src.slice(i + 1, end).replace(/\s+/g, "");
      if (hex.length % 2) hex += "0";
      tokens.push({ t: "s", v: Buffer.from(hex, "hex").toString("latin1") });
      i = end + 1;
      continue;
    }
    if (c === "[" || c === "]") { tokens.push({ t: c }); i += 1; continue; }
    let j = i + 1;
    while (j < src.length && !isSpace(src[j]) && !isDelim(src[j])) j += 1;
    const word = src.slice(i, j);
    i = j;
    if (c === "/") tokens.push({ t: "n", v: word });
    else if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(word)) tokens.push({ t: "d", v: Number(word) });
    else {
      if (word === "BI") throw financeFileError("PDF_UNSUPPORTED", "PDF inline images are not supported.");
      tokens.push({ t: "o", v: word });
    }
  }
  return tokens;
}

/** Returns positioned text runs [{ page, x, y, text }]. */
export async function extractPdfTextItems(buffer) {
  if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") throw financeFileError("PDF_INVALID", "File is not a valid PDF.");
  // pdf-lib inflates object and xref streams without a bound; the provider format uses neither.
  const rawPdf = buffer.toString("latin1").replace(/#([0-9A-Fa-f]{2})/g, (_m, hex) => String.fromCharCode(parseInt(hex, 16)));
  if (/\/(ObjStm|XRef)\b/.test(rawPdf)) {
    throw financeFileError("PDF_UNSUPPORTED", "This PDF structure is not the supported Delhivery format.");
  }
  let doc;
  try {
    doc = await PDFDocument.load(buffer, { updateMetadata: false, throwOnInvalidObject: true });
  } catch {
    throw financeFileError("PDF_INVALID", "PDF could not be read or is encrypted.");
  }
  const items = [];
  try {
    const pages = doc.getPages();
    if (!pages.length || pages.length > PDF_MAX_PAGES) throw financeFileError("PDF_UNSUPPORTED", "PDF page count is not supported.");
    let budget = PDF_MAX_CONTENT_BYTES;
    pages.forEach((page, pageIndex) => {
      const fonts = page.node.Resources()?.lookup(PDFName.of("Font"));
      if (fonts instanceof PDFDict) {
        for (const [, ref] of fonts.entries()) {
          const font = doc.context.lookup(ref);
          const subtype = font instanceof PDFDict ? String(font.get(PDFName.of("Subtype"))) : "";
          const encoding = font instanceof PDFDict ? font.lookup(PDFName.of("Encoding")) : undefined;
          if (!["/Type1", "/TrueType"].includes(subtype) || encoding instanceof PDFDict) {
            throw financeFileError("PDF_UNSUPPORTED", "PDF font encoding is not the supported Delhivery format.");
          }
        }
      }
      const contents = page.node.Contents();
      if (!contents) return;
      const streams = contents instanceof PDFArray ? contents.asArray().map((ref) => doc.context.lookup(ref)) : [contents];
      const parts = streams.map((stream) => {
        const decoded = decodePdfStream(stream, budget);
        budget -= decoded.length;
        return decoded.toString("latin1");
      });
      let stack = [];
      let array = null;
      let x = 0; let y = 0; let lineX = 0; let lineY = 0; let leading = 0; let size = 8;
      const emit = (text) => {
        if (text.trim()) {
          if (items.length >= PDF_MAX_ITEMS) throw financeFileError("PDF_TOO_LARGE", "PDF has too much text.");
          items.push({ page: pageIndex, x, y, text });
        }
        x += text.length * size * 0.45;
      };
      const move = (dx, dy) => { lineX += dx; lineY += dy; x = lineX; y = lineY; };
      for (const token of tokenizePdf(parts.join("\n"))) {
        if (token.t === "[") { array = []; continue; }
        if (token.t === "]") { stack.push({ t: "a", v: array || [] }); array = null; continue; }
        if (array) { array.push(token); continue; }
        if (token.t !== "o") { stack.push(token); continue; }
        const n = stack.map((item) => item.v);
        const last = stack[stack.length - 1];
        switch (token.v) {
          case "BT": x = y = lineX = lineY = 0; break;
          case "Tf": size = Number(n[1]) || size; break;
          case "TL": leading = Number(n[0]) || 0; break;
          case "Tm": lineX = x = Number(n[4]) || 0; lineY = y = Number(n[5]) || 0; break;
          case "Td": move(Number(n[0]) || 0, Number(n[1]) || 0); break;
          case "TD": leading = -(Number(n[1]) || 0); move(Number(n[0]) || 0, Number(n[1]) || 0); break;
          case "T*": move(0, -leading); break;
          case "Tj": if (last?.t === "s") emit(last.v); break;
          case "'": case '"': move(0, -leading); if (last?.t === "s") emit(last.v); break;
          case "TJ":
            if (last?.t === "a") emit(last.v.map((part) => (part.t === "s" ? part.v : part.t === "d" && part.v < -200 ? " " : "")).join(""));
            break;
          default: break;
        }
        stack = [];
      }
    });
  } catch (error) {
    if (error?.financeFile) throw error;
    throw financeFileError("PDF_INVALID", "PDF content could not be read.");
  }
  if (!items.length) throw financeFileError("PDF_NO_TEXT", "PDF has no readable text.");
  return items;
}
