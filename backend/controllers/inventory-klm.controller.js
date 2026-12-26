import ExcelJS from "exceljs";
import db from "../config/db.js";
import { preserveItemCode } from "../services/inventory-reconciliation.js";
import { omitPurchaseCost, sanitizeExcelRow } from "../services/inventory-excel.js";
import {
  adjustmentGates,
  approveAdjustment,
  confirmAdjustmentPosting,
  exportAdjustmentProposal,
  listAdjustments,
  loadAdjustment,
  prepareAdjustments,
  rejectAdjustment,
  submitAdjustment,
  verifyAdjustmentPosting,
} from "../services/busy-adjustment.service.js";
import {
  applyWebsiteSync,
  exportWebsiteSyncCorrection,
  getSellableStockPolicy,
  listWebsiteSyncHistory,
  previewWebsiteSync,
  setSellableStockPolicy,
  websiteSyncGates,
} from "../services/website-stock-sync.service.js";
import { INVENTORY_REPORTS, exportInventoryReport, loadInventoryReport } from "../services/inventory-reports.service.js";
import { isolatedOperationalApplicationEnabled } from "../services/physical-count.service.js";
import { internalInventoryGates } from "../services/inventory-internal-gates.js";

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

async function writeWorkbook(res, fileName, rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Inventory");
  const sanitized = (rows || []).map((row) => sanitizeExcelRow(row));
  const keys = sanitized[0] ? Object.keys(sanitized[0]) : ["item_code"];
  sheet.columns = keys.map((key) => ({ header: key, key, width: 22 }));
  for (const row of sanitized) {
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

export async function getInventoryGates(req, res) {
  res.json({
    busyApiEnabled: false,
    googleSheetsLive: false,
    googleSheetsScheduler: false,
    websiteSyncProduction: false,
    transferExecutionIsolatedOnly: true,
    countApplicationIsolatedOnly: true,
    registerPostingEnabled: false,
    adjustmentBusyApiEnabled: false,
    isolatedOperationalApplication: isolatedOperationalApplicationEnabled(),
    internalInventory: internalInventoryGates(),
    officialBusyImportFormat: false,
    syntheticDataIsBusinessInventory: false,
    genuineBusyConfirmEnabled: false,
    godownApplyEnabled: false,
    warehouseApplyEnabled: false,
    isolatedFakeControls: isolatedOperationalApplicationEnabled(),
  });
}

export async function prepareBusyAdjustments(req, res) {
  try {
    res.json(await prepareAdjustments(dbQuery, req.admin, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to prepare BUSY adjustments");
  }
}

export async function getBusyAdjustments(req, res) {
  try {
    res.json({ adjustments: await listAdjustments(dbQuery, req.query), gates: adjustmentGates() });
  } catch (error) {
    sendError(res, error, "Failed to load BUSY adjustments");
  }
}

export async function getBusyAdjustment(req, res) {
  try {
    res.json(await loadAdjustment(dbQuery, Number(req.params.id)));
  } catch (error) {
    sendError(res, error, "Failed to load BUSY adjustment");
  }
}

export async function submitBusyAdjustment(req, res) {
  try {
    res.json(await submitAdjustment(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to submit BUSY adjustment");
  }
}

export async function approveBusyAdjustment(req, res) {
  try {
    res.json(await approveAdjustment(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to approve BUSY adjustment");
  }
}

export async function rejectBusyAdjustment(req, res) {
  try {
    res.json(await rejectAdjustment(dbQuery, Number(req.params.id), req.admin, req.body?.reason || ""));
  } catch (error) {
    sendError(res, error, "Failed to reject BUSY adjustment");
  }
}

export async function confirmBusyAdjustmentPosting(req, res) {
  try {
    res.json(await confirmAdjustmentPosting(dbQuery, Number(req.params.id), req.admin, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to confirm BUSY posting");
  }
}

export async function verifyBusyAdjustmentPosting(req, res) {
  try {
    res.json(await verifyAdjustmentPosting(dbQuery, Number(req.params.id), req.admin, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to verify BUSY posting");
  }
}

export async function exportBusyAdjustmentProposal(req, res) {
  try {
    await writeWorkbook(res, "busy-adjustment-proposal.xlsx", (await exportAdjustmentProposal(dbQuery)).map((row) => omitPurchaseCost(row, req.admin)));
  } catch (error) {
    sendError(res, error, "Failed to export BUSY adjustment proposal");
  }
}

export async function getWebsiteSyncFoundation(req, res) {
  try {
    res.json({
      policy: await getSellableStockPolicy(dbQuery),
      history: await listWebsiteSyncHistory(dbQuery).catch(() => []),
      gates: websiteSyncGates(),
    });
  } catch (error) {
    sendError(res, error, "Failed to load website synchronization");
  }
}

export async function updateWebsiteSyncPolicy(req, res) {
  try {
    res.json(await setSellableStockPolicy(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to update sellable-stock policy");
  }
}

export async function previewWebsiteStockSync(req, res) {
  try {
    res.json(await previewWebsiteSync(dbQuery, req.admin, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to preview website synchronization");
  }
}

export async function applyWebsiteStockSync(req, res) {
  try {
    res.json(await applyWebsiteSync(Number(req.params.id), req.admin, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to apply website synchronization");
  }
}

export async function exportWebsiteStockSync(req, res) {
  try {
    await writeWorkbook(res, "website-sync-correction.xlsx", await exportWebsiteSyncCorrection(dbQuery, Number(req.params.id)));
  } catch (error) {
    sendError(res, error, "Failed to export website synchronization correction");
  }
}

export async function getInventoryReports(req, res) {
  try {
    if (!req.query.report) {
      res.json({ reports: INVENTORY_REPORTS, gates: { productionActivation: false } });
      return;
    }
    res.json(await loadInventoryReport(dbQuery, req.query.report, req.query, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to load inventory report");
  }
}

export async function exportInventoryReports(req, res) {
  try {
    const reportKey = req.query.report || "complete_reconciliation";
    await writeWorkbook(res, `${reportKey}.xlsx`, await exportInventoryReport(dbQuery, reportKey, req.query, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to export inventory report");
  }
}
