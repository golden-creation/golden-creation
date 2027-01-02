import ExcelJS from "exceljs";
import db from "../config/db.js";
import { preserveItemCode } from "../services/inventory-reconciliation.js";
import {
  approveBtcCase,
  confirmBtcPosting,
  exportBtcCases,
  listBtcCases,
  loadBtcCase,
  openBtcCases,
  rejectBtcCase,
  resolveBtcCase,
  saveBtcAllocations,
} from "../services/btc-reconciliation.service.js";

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

export async function openBtcReconciliationCases(req, res) {
  try {
    res.json(await openBtcCases(dbQuery, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to open BTC cases");
  }
}

export async function getBtcReconciliationCases(req, res) {
  try {
    const cases = await listBtcCases(dbQuery, req.query);
    if (cases.some((row) => row.historical)) {
      const { loadInventoryReconciliation } = await import("../services/inventory-reconciliation-query.js");
      const { previewHistoricalBtcDiscrepancies } = await import("../services/inventory-q5-compat.js");
      const dashboard = await loadInventoryReconciliation(dbQuery, { exportAll: true, page: 1, limit: 50 });
      const discrepancyPreview = await previewHistoricalBtcDiscrepancies(dbQuery, dashboard.items);
      res.json({
        cases,
        discrepancyPreview,
        historical: true,
        postingEnabled: false,
      });
      return;
    }
    res.json({ cases });
  } catch (error) {
    sendError(res, error, "Failed to load BTC cases");
  }
}

export async function getBtcReconciliationCase(req, res) {
  try {
    res.json(await loadBtcCase(dbQuery, Number(req.params.id)));
  } catch (error) {
    sendError(res, error, "Failed to load BTC case");
  }
}

export async function saveBtcReconciliationAllocations(req, res) {
  try {
    res.json(await saveBtcAllocations(dbQuery, Number(req.params.id), {
      allocations: req.body?.allocations || [],
      remarks: req.body?.remarks || "",
      evidence: req.body?.evidence || null,
      admin: req.admin,
    }));
  } catch (error) {
    sendError(res, error, "Failed to save BTC allocations");
  }
}

export async function approveBtcReconciliationCase(req, res) {
  try {
    res.json(await approveBtcCase(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to approve BTC case");
  }
}

export async function rejectBtcReconciliationCase(req, res) {
  try {
    res.json(await rejectBtcCase(dbQuery, Number(req.params.id), req.admin, req.body?.reason || ""));
  } catch (error) {
    sendError(res, error, "Failed to reject BTC case");
  }
}

export async function confirmBtcReconciliationPosting(req, res) {
  try {
    res.json(await confirmBtcPosting(dbQuery, Number(req.params.id), req.admin, req.body?.notes || ""));
  } catch (error) {
    sendError(res, error, "Failed to confirm independent posting");
  }
}

export async function resolveBtcReconciliationCase(req, res) {
  try {
    res.json(await resolveBtcCase(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to resolve BTC case");
  }
}

export async function exportBtcReconciliationCases(req, res) {
  try {
    const rows = await exportBtcCases(dbQuery);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("BTC Reconciliation");
    sheet.columns = [
      { header: "Case", key: "case_ref", width: 24 },
      { header: "Item Code", key: "item_code", width: 22 },
      { header: "Product Name", key: "product_name", width: 28 },
      { header: "Original BTC Quantity", key: "original_quantity", width: 20 },
      { header: "Remaining Quantity", key: "remaining_quantity", width: 18 },
      { header: "Awaiting BUSY Synchronization", key: "awaiting_sync_quantity", width: 28 },
      { header: "Quarantined Quantity", key: "quarantined_quantity", width: 20 },
      { header: "Reason", key: "reason", width: 24 },
      { header: "Historical Status", key: "historical_status", width: 18 },
      { header: "BUSY Qty", key: "busy_qty", width: 12 },
      { header: "Shop Qty", key: "shop_qty", width: 12 },
      { header: "Warehouse Qty", key: "warehouse_qty", width: 16 },
      { header: "Physical Total", key: "physical_total", width: 16 },
      { header: "BTC Difference", key: "btc_difference", width: 16 },
      { header: "Sign", key: "difference_sign", width: 24 },
      { header: "Status", key: "status", width: 14 },
      { header: "BUSY Snapshot", key: "busy_snapshot_id", width: 16 },
      { header: "Shop Session", key: "shop_session_id", width: 14 },
      { header: "Warehouse Session", key: "warehouse_session_id", width: 18 },
      { header: "Allocations", key: "allocations", width: 36 },
      { header: "Remarks", key: "remarks", width: 28 },
    ];
    for (const row of rows) {
      const added = sheet.addRow(row);
      added.getCell("item_code").numFmt = "@";
      added.getCell("item_code").value = preserveItemCode(row.item_code);
    }
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="btc-reconciliation.xlsx"');
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    sendError(res, error, "Failed to export BTC cases");
  }
}
