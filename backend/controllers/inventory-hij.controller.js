import ExcelJS from "exceljs";
import db from "../config/db.js";
import { preserveItemCode } from "../services/inventory-reconciliation.js";
import {
  approveTransfer,
  cancelTransfer,
  completeTransfer,
  exportTransfers,
  listTransferCatalog,
  listTransfers,
  loadTransfer,
  rejectTransfer,
  saveTransferDraft,
  submitTransfer,
} from "../services/stock-transfer.service.js";
import {
  applyIsolatedLifecycleEvent,
  getManualOrderStockPolicy,
  inspectExistingOrderLifecycle,
  ORDER_LIFECYCLE_MATRIX,
  setManualOrderStockPolicy,
} from "../services/order-inventory-lifecycle.service.js";
import {
  createFakeSheetsTransport,
  initializeAuthorizedWorksheets,
  populateAuthorizedSheets,
  isGoogleSheetsOwner,
  listSheetHistory,
  previewStaffCorrectionWorkflow,
  persistStaffCorrectionPreview,
  previewAuthorizedSheetSync,
  previewSheetSync,
  proposedSheetStructure,
  publicSheetFoundationConfig,
  saveSheetConfig,
  stageSheetCounts,
  verifyGoogleSheetsConnection,
} from "../services/google-sheets-adapter.js";
import { isolatedOperationalApplicationEnabled } from "../services/physical-count.service.js";
import { listMovementHistory } from "../services/inventory-movement-history.service.js";

const fakeTransport = createFakeSheetsTransport();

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

async function writeWorkbook(res, fileName, columns, rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Inventory");
  sheet.columns = columns;
  for (const row of rows) {
    const added = sheet.addRow(row);
    if (row.item_code !== undefined || row.sku !== undefined) {
      const key = row.item_code !== undefined ? "item_code" : "sku";
      added.getCell(key).numFmt = "@";
      added.getCell(key).value = preserveItemCode(row[key]);
    }
  }
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  await workbook.xlsx.write(res);
  res.end();
}

export async function getTransferCatalog(req, res) {
  try {
    res.json({ items: await listTransferCatalog(dbQuery, req.query) });
  } catch (error) {
    sendError(res, error, "Failed to load transfer catalog");
  }
}

export async function getTransfers(req, res) {
  try {
    res.json({ transfers: await listTransfers(dbQuery, req.query) });
  } catch (error) {
    sendError(res, error, "Failed to load transfers");
  }
}

export async function getTransfer(req, res) {
  try {
    res.json(await loadTransfer(dbQuery, Number(req.params.id)));
  } catch (error) {
    sendError(res, error, "Failed to load transfer");
  }
}

export async function saveTransfer(req, res) {
  try {
    res.json(await saveTransferDraft(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to save transfer draft");
  }
}

export async function submitTransferRequest(req, res) {
  try {
    res.json(await submitTransfer(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to submit transfer");
  }
}

export async function approveTransferRequest(req, res) {
  try {
    res.json(await approveTransfer(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to approve transfer");
  }
}

export async function rejectTransferRequest(req, res) {
  try {
    res.json(await rejectTransfer(dbQuery, Number(req.params.id), req.admin, req.body?.reason || ""));
  } catch (error) {
    sendError(res, error, "Failed to reject transfer");
  }
}

export async function cancelTransferRequest(req, res) {
  try {
    res.json(await cancelTransfer(dbQuery, Number(req.params.id), req.admin, req.body?.reason || ""));
  } catch (error) {
    sendError(res, error, "Failed to cancel transfer");
  }
}

export async function completeTransferRequest(req, res) {
  try {
    res.json(await completeTransfer(Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to complete transfer");
  }
}

export async function exportTransferWorkbook(req, res) {
  try {
    await writeWorkbook(res, "stock-transfers.xlsx", [
      { header: "Transfer", key: "transfer_ref", width: 24 },
      { header: "Date", key: "transfer_date", width: 14 },
      { header: "Source", key: "source_bucket", width: 14 },
      { header: "Destination", key: "destination_bucket", width: 16 },
      { header: "Status", key: "status", width: 14 },
      { header: "Item Code", key: "item_code", width: 22 },
      { header: "Quantity", key: "quantity", width: 12 },
      { header: "UOM", key: "inventory_uom", width: 10 },
      { header: "Staff", key: "staff_name", width: 20 },
      { header: "Remarks", key: "remarks", width: 28 },
    ], await exportTransfers(dbQuery));
  } catch (error) {
    sendError(res, error, "Failed to export transfers");
  }
}

export async function getTransferSlip(req, res) {
  try {
    res.json(await loadTransfer(dbQuery, Number(req.params.id)));
  } catch (error) {
    sendError(res, error, "Failed to load transfer slip");
  }
}

export async function getOrderLifecycleMatrix(req, res) {
  try {
    res.json({
      matrix: ORDER_LIFECYCLE_MATRIX,
      inspection: inspectExistingOrderLifecycle({}),
      manualOrderStockPolicy: await getManualOrderStockPolicy(dbQuery),
      productionActivation: false,
    });
  } catch (error) {
    sendError(res, error, "Failed to load order lifecycle matrix");
  }
}

export async function updateManualOrderStockPolicy(req, res) {
  try {
    res.json(await setManualOrderStockPolicy(dbQuery, String(req.body?.policy || ""), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to update manual order stock policy");
  }
}

export async function runIsolatedLifecycleEvent(req, res) {
  try {
    res.json(await applyIsolatedLifecycleEvent(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to apply isolated lifecycle event");
  }
}

export async function getSheetFoundation(req, res) {
  try {
    res.json({
      structure: proposedSheetStructure(),
      liveExecution: false,
      schedulerEnabled: false,
      credentialsExposed: false,
      isolatedFakeControls: isolatedOperationalApplicationEnabled(),
      ownerControls: isGoogleSheetsOwner(req.admin),
      serverConfig: publicSheetFoundationConfig(),
      history: await listSheetHistory(dbQuery).catch(() => []),
      lastSync: (await listSheetHistory(dbQuery).catch(() => []))[0] || null,
    });
  } catch (error) {
    sendError(res, error, "Failed to load Google Sheets foundation");
  }
}

export async function saveSheetFoundationConfig(req, res) {
  try {
    res.json(await saveSheetConfig(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to save Google Sheets configuration");
  }
}

export async function seedFakeSheet(req, res) {
  try {
    if (!isolatedOperationalApplicationEnabled()) {
      return res.status(409).json({ message: "Fake Google Sheets controls are limited to isolated testing" });
    }
    fakeTransport.seed(req.body?.spreadsheetId, req.body?.worksheetId || req.body?.worksheetKey, {
      headers: req.body?.headers || [],
      rows: req.body?.rows || [],
    });
    res.json({ seeded: true, live: false });
  } catch (error) {
    sendError(res, error, "Failed to seed fake Google Sheet");
  }
}

export async function previewFakeSheetSync(req, res) {
  try {
    res.json(await previewSheetSync(dbQuery, fakeTransport, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to preview Google Sheets synchronization");
  }
}

export async function testSheetConnection(req, res) {
  try {
    res.json(await verifyGoogleSheetsConnection(req.admin));
  } catch (error) {
    sendError(res, error, "Failed to verify Google Sheets connection");
  }
}

export async function initializeSheetWorksheets(req, res) {
  try {
    res.json(await initializeAuthorizedWorksheets(req.admin, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to initialize Google Sheets worksheets");
  }
}

export async function populateSheetInventory(req, res) {
  try {
    res.json(await populateAuthorizedSheets(dbQuery, req.admin, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to populate Google Sheets inventory");
  }
}

export async function getStaffCorrectionReview(req, res) {
  try {
    res.json(await previewStaffCorrectionWorkflow(req.admin));
  } catch (error) {
    sendError(res, error, "Failed to preview staff correction review");
  }
}

export async function previewStaffCorrectionReview(req, res) {
  try {
    res.json(await persistStaffCorrectionPreview(dbQuery, req.admin, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to record staff correction preview");
  }
}

export async function previewAuthorizedSheets(req, res) {
  try {
    res.json(await previewAuthorizedSheetSync(dbQuery, req.admin, req.body || {}));
  } catch (error) {
    sendError(res, error, "Failed to preview Google Sheets synchronization");
  }
}

export async function stageFakeSheetCounts(req, res) {
  try {
    const preview = await previewSheetSync(dbQuery, fakeTransport, req.body || {}, req.admin);
    res.json(await stageSheetCounts(dbQuery, preview, { bucket: req.body?.bucket, admin: req.admin }));
  } catch (error) {
    sendError(res, error, "Failed to stage Google Sheets counts");
  }
}

export async function getMovementHistory(req, res) {
  try {
    res.json({ movements: await listMovementHistory(dbQuery, req.query) });
  } catch (error) {
    sendError(res, error, "Failed to load movement history");
  }
}

export async function exportMovementHistory(req, res) {
  try {
    const rows = await listMovementHistory(dbQuery, req.query);
    await writeWorkbook(res, "inventory-movement-history.xlsx", [
      { header: "Kind", key: "kind", width: 20 },
      { header: "Source", key: "sourceRef", width: 24 },
      { header: "SKU", key: "sku", width: 22 },
      { header: "Location", key: "location", width: 18 },
      { header: "Quantity", key: "quantity", width: 12 },
      { header: "Previous", key: "previousBalance", width: 12 },
      { header: "New", key: "newBalance", width: 12 },
      { header: "Status", key: "status", width: 18 },
      { header: "Application", key: "application", width: 16 },
      { header: "Actor", key: "actor", width: 16 },
      { header: "Timestamp", key: "timestamp", width: 22 },
      { header: "Reason", key: "notes", width: 32 },
    ], rows);
  } catch (error) {
    sendError(res, error, "Failed to export movement history");
  }
}
