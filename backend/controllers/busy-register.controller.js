import ExcelJS from "exceljs";
import db from "../config/db.js";
import { preserveItemCode } from "../services/inventory-reconciliation.js";
import {
  confirmBusyRegisterImport,
  exportRegisterHistory,
  inspectBusyRegisterWorkbook,
  listRegisterHistory,
  loadRegisterPreview,
  previewBusyRegisterImport,
} from "../services/busy-register-preview.js";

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

async function writeWorkbook(res, fileName, columns, rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Register");
  sheet.columns = columns;
  for (const row of rows) {
    const added = sheet.addRow(row);
    if (row.item_code !== undefined) {
      added.getCell("item_code").numFmt = "@";
      added.getCell("item_code").value = preserveItemCode(row.item_code);
    }
  }
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  await workbook.xlsx.write(res);
  res.end();
}

export async function inspectBusyRegisterWorkbookRequest(req, res) {
  try {
    if (!req.file?.buffer) return res.status(400).json({ message: "Workbook file is required" });
    const payload = await inspectBusyRegisterWorkbook(req.file.buffer, req.file.originalname);
    res.setHeader("Cache-Control", "private, no-store");
    res.json(payload);
  } catch (error) {
    sendImportError(res, error, "Failed to inspect register workbook");
  }
}

export async function previewBusyRegisterWorkbookRequest(req, res) {
  try {
    if (!req.file?.buffer) return res.status(400).json({ message: "Workbook file is required" });
    const payload = await previewBusyRegisterImport(dbQuery, {
      buffer: req.file.buffer,
      fileName: req.file.originalname,
      worksheetName: req.body?.worksheetName,
      headerRow: req.body?.headerRow,
      mapping: parseMapping(req.body?.mapping),
      importType: req.body?.importType,
      snapshotEndDate: req.body?.snapshotEndDate,
      adminId: req.admin?.id || null,
    });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(payload);
  } catch (error) {
    sendImportError(res, error, "Failed to preview BUSY register");
  }
}

export async function confirmBusyRegisterWorkbookRequest(req, res) {
  try {
    if (!req.file?.buffer) return res.status(400).json({ message: "Workbook file is required to confirm the preview" });
    const payload = await confirmBusyRegisterImport(dbQuery, {
      previewToken: req.body?.previewToken,
      fileSha256: req.body?.fileSha256,
      buffer: req.file.buffer,
      adminId: req.admin?.id || null,
    });
    res.json(payload);
  } catch (error) {
    sendImportError(res, error, "Failed to confirm register staging");
  }
}

export async function getBusyRegisterHistory(req, res) {
  try {
    res.json({
      history: await listRegisterHistory(dbQuery, {
        importType: req.query.importType,
        party: req.query.party,
        dateFrom: req.query.dateFrom,
        dateTo: req.query.dateTo,
        reviewStatus: req.query.reviewStatus,
      }),
    });
  } catch (error) {
    sendImportError(res, error, "Failed to load register history");
  }
}

export async function downloadBusyRegisterCorrection(req, res) {
  try {
    let preview = null;
    if (req.file?.buffer) {
      preview = await previewBusyRegisterImport(dbQuery, {
        buffer: req.file.buffer,
        fileName: req.file.originalname,
        worksheetName: req.body?.worksheetName,
        headerRow: req.body?.headerRow,
        mapping: parseMapping(req.body?.mapping),
        importType: req.body?.importType,
        snapshotEndDate: req.body?.snapshotEndDate,
        adminId: req.admin?.id || null,
        persist: false,
      });
      const expectedHash = String(req.body?.fileSha256 || "").trim();
      if (expectedHash && expectedHash !== preview.fileSha256) {
        return res.status(409).json({ message: "Correction workbook file does not match the validated preview" });
      }
      const expectedItems = req.body?.itemCount;
      if (expectedItems !== undefined && expectedItems !== "" && Number(expectedItems) !== Number(preview.itemCount)) {
        return res.status(409).json({ message: "Register preview evidence changed. Preview the workbook again." });
      }
      const expectedMatching = String(req.body?.matchingSha256 || "").trim();
      if (!expectedMatching) {
        return res.status(409).json({ message: "Preview the register again before downloading the correction workbook" });
      }
      if (expectedMatching !== preview.matchingSha256) {
        return res.status(409).json({
          message: "Catalog matching changed after preview. Preview the workbook again.",
          unmatchedReviewCount: preview.unmatchedReviewCount,
        });
      }
    } else {
      preview = await loadRegisterPreview(dbQuery, String(req.query.previewToken || ""));
    }
    const rows = (preview.lines || [])
      .filter((line) => (line.errors || []).length || line.reviewStatus === "manual_review_required" || line.matchStatus !== "mapped")
      .map((line) => ({
        row: line.rowNumber,
        bill_no: line.billNo,
        item_code: preserveItemCode(line.itemCode),
        qty: line.qty,
        unit: line.unit,
        status: line.reviewStatus || line.matchStatus,
        errors: (line.errors || []).join("; "),
      }));
    await writeWorkbook(res, "busy-register-correction.xlsx", [
      { header: "Row", key: "row", width: 10 },
      { header: "Bill No", key: "bill_no", width: 18 },
      { header: "Item Code", key: "item_code", width: 22 },
      { header: "Qty", key: "qty", width: 10 },
      { header: "Unit", key: "unit", width: 12 },
      { header: "Status", key: "status", width: 24 },
      { header: "Errors", key: "errors", width: 48 },
    ], rows);
  } catch (error) {
    sendImportError(res, error, "Failed to download register correction workbook");
  }
}

export async function exportBusyRegisterHistory(req, res) {
  try {
    const payload = await exportRegisterHistory(dbQuery, { importType: req.query.importType });
    await writeWorkbook(res, "busy-register-history.xlsx", [
      { header: "Kind", key: "import_kind", width: 16 },
      { header: "Bill No", key: "bill_no", width: 18 },
      { header: "Date", key: "bill_date", width: 14 },
      { header: "Item Code", key: "item_code", width: 22 },
      { header: "Qty", key: "qty", width: 10 },
      { header: "Unit", key: "unit", width: 12 },
      { header: "Barcode", key: "barcode", width: 18 },
      { header: "Item Amount", key: "item_amount", width: 14 },
      { header: "Match", key: "match_status", width: 14 },
      { header: "Review", key: "review_status", width: 24 },
      { header: "Movement Preview", key: "movement_preview_qty", width: 18 },
    ], payload.lines);
  } catch (error) {
    sendImportError(res, error, "Failed to export register history");
  }
}
