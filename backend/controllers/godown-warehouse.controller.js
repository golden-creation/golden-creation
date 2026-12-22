import db from "../config/db.js";
import {
  confirmGodownWarehouseImport,
  inspectGodownWorkbook,
  previewGodownWarehouseImport,
  reviewGodownWarehousePreview,
} from "../services/godown-warehouse-preview.js";

function dbQuery(sql, values = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, values, (error, rows) => {
      if (error) reject(error);
      else resolve(rows);
    });
  });
}

function parseMapping(value) {
  if (!value) return {};
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

function sendImportError(res, error, fallback) {
  const status = error.status || (error.code === "ER_NO_SUCH_TABLE" ? 503 : 500);
  res.status(status).json({ message: error.message || fallback });
}

export async function inspectGodownWorkbookRequest(req, res) {
  try {
    if (!req.file?.buffer) return res.status(400).json({ message: "Workbook file is required" });
    const payload = await inspectGodownWorkbook(req.file.buffer, req.file.originalname);
    res.setHeader("Cache-Control", "private, no-store");
    res.json(payload);
  } catch (error) {
    sendImportError(res, error, "Failed to inspect Godown workbook");
  }
}

export async function previewGodownWorkbookRequest(req, res) {
  try {
    if (!req.file?.buffer) return res.status(400).json({ message: "Workbook file is required" });
    const payload = await previewGodownWarehouseImport(dbQuery, {
      buffer: req.file.buffer,
      fileName: req.file.originalname,
      worksheetName: req.body?.worksheetName || "Products",
      headerRow: req.body?.headerRow || 1,
      mapping: parseMapping(req.body?.mapping),
      adminId: req.admin?.id || null,
    });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(payload);
  } catch (error) {
    sendImportError(res, error, "Failed to preview Godown workbook");
  }
}

export async function reviewGodownWorkbookRequest(req, res) {
  try {
    const payload = await reviewGodownWarehousePreview(dbQuery, {
      previewToken: req.body?.previewToken,
      staffNote: req.body?.staffNote,
    });
    res.json(payload);
  } catch (error) {
    sendImportError(res, error, "Failed to review Godown staging preview");
  }
}

export async function confirmGodownWorkbookRequest(req, res) {
  try {
    await confirmGodownWarehouseImport();
  } catch (error) {
    sendImportError(res, error, "Failed to confirm Godown workbook");
  }
}
