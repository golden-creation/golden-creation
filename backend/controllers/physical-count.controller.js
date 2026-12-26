import ExcelJS from "exceljs";
import db from "../config/db.js";
import { preserveItemCode } from "../services/inventory-reconciliation.js";
import {
  approveCountSession,
  reviewCountSession,
  confirmCountImport,
  inspectCountWorkbook,
  listCountCatalog,
  listCountSessions,
  loadCountSession,
  previewCountImport,
  rejectCountSession,
  reviewVariantReconciliation,
  saveCountDraft,
  submitCountSession,
} from "../services/physical-count.service.js";
import { busyStockUploadMiddleware } from "./inventory-reconciliation.controller.js";
import {
  allocatePreparedBtcCase,
  buildCountReconciliation,
  countWorkflowSummary,
  listPreparedBtcCases,
  prepareBtcCasesFromReconciliation,
  previewSheetCountImport,
  stageSheetCountImport,
} from "../services/physical-count-workflow.service.js";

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

function sendError(res, error, fallback) {
  const status = error.status || (error.code === "ER_NO_SUCH_TABLE" ? 503 : 500);
  res.status(status).json({ message: error.message || fallback });
}

export { busyStockUploadMiddleware as countUploadMiddleware };

export async function getCountCatalog(req, res) {
  try {
    res.json(await listCountCatalog(dbQuery, req.query));
  } catch (error) {
    sendError(res, error, "Failed to load count catalog");
  }
}

export async function savePhysicalCountDraft(req, res) {
  try {
    res.json(await saveCountDraft(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to save count draft");
  }
}

export async function submitPhysicalCountSession(req, res) {
  try {
    res.json(await submitCountSession(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to submit count session");
  }
}

export async function approvePhysicalCountSession(req, res) {
  try {
    res.json(await approveCountSession(dbQuery, Number(req.params.id), req.admin, {
      reviewedAdjustment: Boolean(req.body?.reviewedAdjustment),
      notes: req.body?.notes || "",
      lineIds: req.body?.lineIds || [],
    }));
  } catch (error) {
    sendError(res, error, "Failed to approve count session");
  }
}

export async function reviewPhysicalCountSession(req, res) {
  try {
    res.json(await reviewCountSession(dbQuery, Number(req.params.id), req.admin));
  } catch (error) {
    sendError(res, error, "Failed to mark count session under review");
  }
}

export async function rejectPhysicalCountSession(req, res) {
  try {
    res.json(await rejectCountSession(dbQuery, Number(req.params.id), req.admin, req.body?.reason || "", req.body?.lineIds || []));
  } catch (error) {
    sendError(res, error, "Failed to reject count session");
  }
}

export async function getPhysicalCountSessions(req, res) {
  try {
    res.json({ sessions: await listCountSessions(dbQuery, req.query) });
  } catch (error) {
    sendError(res, error, "Failed to load count sessions");
  }
}

export async function getPhysicalCountSession(req, res) {
  try {
    const detail = await loadCountSession(dbQuery, Number(req.params.id));
    if (!detail) return res.status(404).json({ message: "Count session was not found" });
    res.json(detail);
  } catch (error) {
    sendError(res, error, "Failed to load count session");
  }
}

export async function inspectPhysicalCountWorkbook(req, res) {
  try {
    if (!req.file?.buffer) return res.status(400).json({ message: "Workbook file is required" });
    res.json(await inspectCountWorkbook(req.file.buffer, req.file.originalname));
  } catch (error) {
    sendError(res, error, "Failed to inspect count workbook");
  }
}

export async function previewPhysicalCountWorkbook(req, res) {
  try {
    if (!req.file?.buffer) return res.status(400).json({ message: "Workbook file is required" });
    res.json(await previewCountImport(dbQuery, {
      buffer: req.file.buffer,
      fileName: req.file.originalname,
      bucket: req.body?.bucket,
      worksheetName: req.body?.worksheetName,
      headerRow: req.body?.headerRow,
      mapping: parseMapping(req.body?.mapping),
    }, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to preview count workbook");
  }
}

export async function confirmPhysicalCountWorkbook(req, res) {
  try {
    if (!req.file?.buffer) return res.status(400).json({ message: "Workbook file is required to confirm the preview" });
    res.json(await confirmCountImport(dbQuery, {
      previewToken: req.body?.previewToken,
      buffer: req.file.buffer,
      admin: req.admin,
    }));
  } catch (error) {
    sendError(res, error, "Failed to confirm count import");
  }
}

export async function downloadPhysicalCountCorrection(req, res) {
  try {
    let rows;
    try {
      rows = await dbQuery("SELECT preview_json FROM inventory_count_previews WHERE preview_token = ? LIMIT 1", [String(req.query.previewToken || "")]);
    } catch (error) {
      if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) {
        return res.status(409).json({ message: "Physical count preview storage is not available on this schema" });
      }
      throw error;
    }
    if (!rows[0]) return res.status(404).json({ message: "Preview was not found" });
    const preview = typeof rows[0].preview_json === "string" ? JSON.parse(rows[0].preview_json) : rows[0].preview_json;
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Correction");
    sheet.columns = [
      { header: "Row", key: "row", width: 10 },
      { header: "Item Code", key: "item_code", width: 22 },
      { header: "Quantity", key: "qty", width: 14 },
      { header: "UOM", key: "uom", width: 12 },
      { header: "Status", key: "status", width: 16 },
      { header: "Errors", key: "errors", width: 48 },
    ];
    for (const row of preview.rows || []) {
      if (row.matchStatus === "mapped" && !(row.errors || []).length) continue;
      const added = sheet.addRow({
        row: row.rowNumber,
        item_code: preserveItemCode(row.itemCode),
        qty: row.countQty,
        uom: row.uom,
        status: row.matchStatus,
        errors: (row.errors || []).join("; "),
      });
      added.getCell("item_code").numFmt = "@";
      added.getCell("item_code").value = preserveItemCode(row.itemCode);
    }
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="physical-count-correction.xlsx"');
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    sendError(res, error, "Failed to download count correction workbook");
  }
}

export async function reviewPhysicalVariantReconciliation(req, res) {
  try {
    res.json(await reviewVariantReconciliation(dbQuery, {
      productId: Number(req.body?.productId),
      bucket: req.body?.bucket,
      notes: req.body?.notes || "",
      admin: req.admin,
    }));
  } catch (error) {
    sendError(res, error, "Failed to review variant reconciliation");
  }
}

async function writeExport(res, fileName, columns, rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Counts");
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

export async function exportPhysicalCounts(req, res) {
  try {
    const kind = String(req.query.kind || "");
    const catalog = await listCountCatalog(dbQuery, { bucket: kind.startsWith("warehouse") ? "warehouse" : "shop", q: req.query.q });
    if (kind === "shop_template" || kind === "warehouse_template") {
      await writeExport(res, `${kind}.xlsx`, [
        { header: "Item Code", key: "item_code", width: 22 },
        { header: "Product Name", key: "product_name", width: 32 },
        { header: "Variant", key: "variant", width: 18 },
        { header: "UOM", key: "uom", width: 12 },
        { header: "Recorded Qty", key: "recorded_qty", width: 14 },
        { header: "New Physical Count", key: "new_count", width: 20 },
        { header: "Notes", key: "notes", width: 24 },
      ], catalog.items.map((item) => ({
        item_code: item.itemCode,
        product_name: item.productName,
        variant: item.variant,
        uom: item.inventoryUom,
        recorded_qty: item.recordedQty === null ? "Not Recorded" : item.recordedQty,
        new_count: "",
        notes: "",
      })));
      return;
    }
    if (kind === "missing") {
      await writeExport(res, "missing-physical-counts.xlsx", [
        { header: "Item Code", key: "item_code", width: 22 },
        { header: "Product Name", key: "product_name", width: 32 },
        { header: "Recorded Qty", key: "recorded_qty", width: 16 },
      ], catalog.items.filter((item) => item.recordedQty === null).map((item) => ({
        item_code: item.itemCode,
        product_name: item.productName,
        recorded_qty: "Not Recorded",
      })));
      return;
    }
    if (kind === "pending") {
      const sessions = await listCountSessions(dbQuery, { status: "pending_verification" });
      await writeExport(res, "pending-count-approvals.xlsx", [
        { header: "Session", key: "session_ref", width: 24 },
        { header: "Bucket", key: "bucket", width: 14 },
        { header: "Status", key: "status", width: 22 },
        { header: "Counted At", key: "counted_at", width: 22 },
      ], sessions);
      return;
    }
    if (kind === "verified") {
      const sessions = await listCountSessions(dbQuery, {});
      await writeExport(res, "verified-physical-counts.xlsx", [
        { header: "Session", key: "session_ref", width: 24 },
        { header: "Bucket", key: "bucket", width: 14 },
        { header: "Status", key: "status", width: 16 },
      ], sessions.filter((session) => ["approved", "applied"].includes(session.status)));
      return;
    }
    if (kind === "discrepancies") {
      const sessions = await listCountSessions(dbQuery, {});
      const rows = [];
      for (const session of sessions.filter((item) => ["approved", "applied", "pending_verification"].includes(item.status))) {
        const detail = await loadCountSession(dbQuery, session.id);
        for (const line of detail.lines) {
          if (line.quantity_difference !== null && Number(line.quantity_difference) !== 0) {
            rows.push({
              item_code: line.item_code,
              session_ref: session.session_ref,
              previous_qty: line.previous_qty,
              proposed_qty: line.proposed_qty,
              difference: line.quantity_difference,
            });
          }
        }
      }
      await writeExport(res, "count-discrepancies.xlsx", [
        { header: "Item Code", key: "item_code", width: 22 },
        { header: "Session", key: "session_ref", width: 24 },
        { header: "Previous Qty", key: "previous_qty", width: 14 },
        { header: "Proposed Qty", key: "proposed_qty", width: 14 },
        { header: "Difference", key: "difference", width: 14 },
      ], rows);
      return;
    }
    if (kind === "variant_pending") {
      const shop = await listCountCatalog(dbQuery, { bucket: "shop" });
      await writeExport(res, "variant-counting-pending.xlsx", [
        { header: "Item Code", key: "item_code", width: 22 },
        { header: "Product Name", key: "product_name", width: 32 },
        { header: "Variant", key: "variant", width: 18 },
        { header: "Recorded Qty", key: "recorded_qty", width: 16 },
      ], shop.items.filter((item) => item.variantId && item.recordedQty === null).map((item) => ({
        item_code: item.itemCode,
        product_name: item.productName,
        variant: item.variant,
        recorded_qty: "Not Recorded",
      })));
      return;
    }
    if (kind === "reconciliation") {
      const reconciliation = await buildCountReconciliation(dbQuery);
      await writeExport(res, "count-reconciliation.xlsx", [
        { header: "Catalog Identity", key: "catalog_identity", width: 32 },
        { header: "Item Code", key: "item_code", width: 22 },
        { header: "Shop Qty", key: "shop_qty", width: 12 },
        { header: "Warehouse Qty", key: "warehouse_qty", width: 16 },
        { header: "Physical Total", key: "physical_total", width: 16 },
        { header: "BUSY Qty", key: "busy_qty", width: 12 },
        { header: "Category", key: "category", width: 22 },
        { header: "Tone", key: "tone", width: 10 },
      ], (reconciliation.rows || []).map((row) => ({
        catalog_identity: row.catalogIdentity,
        item_code: row.itemCode,
        shop_qty: row.shopCounted ? row.shopQty : "Not Counted",
        warehouse_qty: row.warehouseCounted ? row.warehouseQty : "Not Counted",
        physical_total: row.physicalTotal ?? "",
        busy_qty: row.busyVerified ? row.busyQty : "Unverified",
        category: row.category,
        tone: row.tone,
      })));
      return;
    }
    res.status(400).json({ message: "Unknown count export" });
  } catch (error) {
    sendError(res, error, "Failed to export physical counts");
  }
}

export async function previewSheetPhysicalCounts(req, res) {
  try {
    res.json(await previewSheetCountImport(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to preview Google Sheets physical counts");
  }
}

export async function stageSheetPhysicalCounts(req, res) {
  try {
    res.json(await stageSheetCountImport(dbQuery, req.body || {}, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to stage Google Sheets physical counts");
  }
}

export async function downloadSheetCountCorrection(req, res) {
  try {
    const preview = await previewSheetCountImport(dbQuery, req.body || {}, req.admin);
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Correction");
    sheet.columns = [
      { header: "Row", key: "row", width: 10 },
      { header: "Item Code", key: "item_code", width: 22 },
      { header: "Catalog Identity", key: "catalog_identity", width: 32 },
      { header: "Error", key: "error", width: 48 },
    ];
    for (const row of preview.rejected || []) {
      const added = sheet.addRow({
        row: row.rowNumber,
        item_code: preserveItemCode(row.itemCode),
        catalog_identity: row.catalogIdentity || "",
        error: row.error,
      });
      added.getCell("item_code").numFmt = "@";
    }
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="sheet-count-correction.xlsx"');
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    sendError(res, error, "Failed to download sheet count correction report");
  }
}

export async function getCountReconciliation(req, res) {
  try {
    res.json(await buildCountReconciliation(dbQuery));
  } catch (error) {
    sendError(res, error, "Failed to load count reconciliation");
  }
}

export async function getCountWorkflowSummary(req, res) {
  try {
    res.json(await countWorkflowSummary(dbQuery));
  } catch (error) {
    sendError(res, error, "Failed to load count workflow summary");
  }
}

export async function prepareCountBtcCases(req, res) {
  try {
    res.json(await prepareBtcCasesFromReconciliation(dbQuery, req.admin));
  } catch (error) {
    sendError(res, error, "Failed to prepare BTC cases");
  }
}

export async function getPreparedBtcCases(req, res) {
  try {
    res.json({ cases: await listPreparedBtcCases(dbQuery), postingEnabled: false });
  } catch (error) {
    sendError(res, error, "Failed to load prepared BTC cases");
  }
}

export async function allocatePreparedCountBtcCase(req, res) {
  try {
    res.json(await allocatePreparedBtcCase(dbQuery, Number(req.params.id), {
      allocations: req.body?.allocations || [],
      admin: req.admin,
    }));
  } catch (error) {
    sendError(res, error, "Failed to allocate prepared BTC case");
  }
}
