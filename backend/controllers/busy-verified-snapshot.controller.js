import ExcelJS from "exceljs";
import db from "../config/db.js";
import { preserveItemCode } from "../services/inventory-reconciliation.js";
import {
  approveBusyCorrectionItems,
  bulkApproveEligibleCorrections,
  correctionReportRows,
  listBusyCorrectionHistory,
  loadCorrectionReview,
  previewBusyCorrectionReview,
  rejectBusyCorrectionItems,
  stageBusyCorrectionReview,
} from "../services/busy-correction-approval.service.js";
import {
  approveVerifiedBusySnapshot,
  listVerifiedBusySnapshots,
  loadVerifiedBusySnapshot,
  previewVerifiedBusySnapshot,
  snapshotReportRows,
  stageVerifiedBusySnapshot,
} from "../services/busy-verified-snapshot.service.js";

function dbQuery(sql, values = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, values, (error, rows) => {
      if (error) reject(error);
      else resolve(rows);
    });
  });
}

function sendError(res, error, fallback) {
  const status = error.status || (error.code === "ER_NO_SUCH_TABLE" ? 503 : 500);
  res.status(status).json({ message: error.message || fallback });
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

async function writeWorkbook(res, fileName, columns, rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Report");
  sheet.columns = columns;
  for (const row of rows) {
    const added = sheet.addRow(row);
    if (row.item_code !== undefined) {
      added.getCell("item_code").numFmt = "@";
      added.getCell("item_code").value = preserveItemCode(row.item_code);
    }
  }
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  await workbook.xlsx.write(res);
  res.end();
}

export async function getBusyCorrectionReview(req, res) {
  try {
    res.json(await loadCorrectionReview(dbQuery, req.query.sessionId ? Number(req.query.sessionId) : null, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to load BUSY correction review");
  }
}

export async function previewBusyCorrectionReviewRequest(req, res) {
  try {
    const buffer = req.file?.buffer || null;
    res.json(await previewBusyCorrectionReview(dbQuery, { buffer }, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to preview BUSY correction review");
  }
}

export async function stageBusyCorrectionReviewRequest(req, res) {
  try {
    const buffer = req.file?.buffer || null;
    res.json(await stageBusyCorrectionReview(dbQuery, { buffer }, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to stage BUSY correction review");
  }
}

export async function approveBusyCorrectionRequest(req, res) {
  try {
    res.json(await approveBusyCorrectionItems(dbQuery, req.admin, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to approve BUSY corrections");
  }
}

export async function bulkApproveBusyCorrectionRequest(req, res) {
  try {
    res.json(await bulkApproveEligibleCorrections(dbQuery, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to bulk-approve BUSY corrections");
  }
}

export async function rejectBusyCorrectionRequest(req, res) {
  try {
    res.json(await rejectBusyCorrectionItems(dbQuery, req.admin, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to reject BUSY corrections");
  }
}

export async function getBusyCorrectionHistory(req, res) {
  try {
    res.json({ history: await listBusyCorrectionHistory(dbQuery) });
  } catch (error) {
    sendError(res, error, "Failed to load BUSY correction history");
  }
}

export async function downloadBusyCorrectionReport(req, res) {
  try {
    const review = await loadCorrectionReview(dbQuery, req.query.sessionId ? Number(req.query.sessionId) : null, req.admin);
    await writeWorkbook(res, "busy-correction-review.xlsx", [
      { header: "Source row", key: "source_row", width: 14 },
      { header: "Item code", key: "item_code", width: 16 },
      { header: "Original item code", key: "original_item_code", width: 18 },
      { header: "Item name", key: "item_name", width: 36 },
      { header: "Status", key: "status", width: 16 },
      { header: "Class", key: "primary_class", width: 32 },
      { header: "Staff remarks", key: "staff_remarks", width: 40 },
      { header: "Bulk eligible", key: "bulk_eligible", width: 14 },
      { header: "Approved mapping", key: "approved_mapping", width: 16 },
      { header: "Reasons", key: "reasons", width: 48 },
    ], correctionReportRows(review));
  } catch (error) {
    sendError(res, error, "Failed to download BUSY correction report");
  }
}

export async function previewVerifiedBusySnapshotRequest(req, res) {
  try {
    if (!req.file?.buffer) {
      res.status(422).json({ message: "Upload a BUSY Stock Status workbook" });
      return;
    }
    res.json(await previewVerifiedBusySnapshot(dbQuery, {
      buffer: req.file.buffer,
      fileName: req.file.originalname,
      worksheetName: req.body.worksheetName,
      headerRow: req.body.headerRow,
      mapping: parseMapping(req.body.mapping),
      snapshotDate: req.body.snapshotDate,
    }, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to preview verified BUSY snapshot");
  }
}

export async function stageVerifiedBusySnapshotRequest(req, res) {
  try {
    if (!req.file?.buffer) {
      res.status(422).json({ message: "Upload a BUSY Stock Status workbook" });
      return;
    }
    res.json(await stageVerifiedBusySnapshot(dbQuery, {
      buffer: req.file.buffer,
      fileName: req.file.originalname,
      worksheetName: req.body.worksheetName,
      headerRow: req.body.headerRow,
      mapping: parseMapping(req.body.mapping),
      snapshotDate: req.body.snapshotDate,
    }, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to stage verified BUSY snapshot");
  }
}

export async function getVerifiedBusySnapshot(req, res) {
  try {
    res.json(await loadVerifiedBusySnapshot(dbQuery, req.params.id ? Number(req.params.id) : null));
  } catch (error) {
    sendError(res, error, "Failed to load verified BUSY snapshot");
  }
}

export async function approveVerifiedBusySnapshotRequest(req, res) {
  try {
    res.json(await approveVerifiedBusySnapshot(dbQuery, req.admin, Number(req.params.id)));
  } catch (error) {
    sendError(res, error, "Failed to approve verified BUSY snapshot");
  }
}

export async function getVerifiedBusySnapshotHistory(req, res) {
  try {
    res.json({ history: await listVerifiedBusySnapshots(dbQuery) });
  } catch (error) {
    sendError(res, error, "Failed to load verified BUSY snapshot history");
  }
}

export async function downloadVerifiedBusySnapshotReport(req, res) {
  try {
    const loaded = await loadVerifiedBusySnapshot(dbQuery, req.params.id ? Number(req.params.id) : null);
    await writeWorkbook(res, "busy-verified-snapshot.xlsx", [
      { header: "Item code", key: "item_code", width: 16 },
      { header: "Catalog identity", key: "catalog_identity", width: 28 },
      { header: "Closing qty", key: "closing_qty", width: 14 },
      { header: "UOM", key: "uom", width: 12 },
      { header: "Inventory qty", key: "inventory_qty", width: 14 },
      { header: "Inventory UOM", key: "inventory_uom", width: 14 },
      { header: "Status", key: "status", width: 12 },
      { header: "Issues", key: "issues", width: 48 },
    ], snapshotReportRows(loaded));
  } catch (error) {
    sendError(res, error, "Failed to download verified BUSY snapshot report");
  }
}
