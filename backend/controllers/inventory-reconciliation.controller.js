import ExcelJS from "exceljs";
import multer from "multer";
import db from "../config/db.js";
import {
  loadInventoryReconciliation,
  loadInventoryReconciliationExport,
  reconciliationExportRows,
} from "../services/inventory-reconciliation-query.js";
import { preserveItemCode } from "../services/inventory-reconciliation.js";
import {
  confirmBusyStockImport,
  inspectBusyWorkbook,
  listBusyImportHistory,
  listInventoryItemMaps,
  listMappingProfiles,
  loadBusyImportDetail,
  previewBusyStockImport,
  saveInventoryItemMap,
  saveMappingProfile,
} from "../services/busy-stock-import.js";

export const busyStockUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024, files: 1 },
  fileFilter: (_req, file, callback) => {
    const name = String(file?.originalname || "").toLowerCase();
    if (!name.endsWith(".xlsx") && !name.endsWith(".xls") && !name.endsWith(".csv")) {
      return callback(Object.assign(new Error("Import a .xls, .xlsx, or .csv file."), { code: "FILE_TYPE" }));
    }
    return callback(null, true);
  },
}).single("file");

function dbQuery(sql, values = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, values, (error, rows) => {
      if (error) reject(error);
      else resolve(rows);
    });
  });
}

function respondError(res, error, message) {
  console.log(`${message}:`, error);
  const status = error.status || (error.code === "ER_NO_SUCH_TABLE" || error.code === "ER_BAD_FIELD_ERROR" ? 503 : 500);
  res.status(status).json({ message: error.message || message });
}

export async function getInventoryReconciliation(req, res) {
  try {
    const payload = await loadInventoryReconciliation(dbQuery, req.query);
    res.setHeader("Cache-Control", "private, no-store");
    res.json(payload);
  } catch (error) {
    respondError(res, error, "Failed to load inventory reconciliation");
  }
}

export async function exportInventoryReconciliation(req, res) {
  try {
    const items = await loadInventoryReconciliationExport(dbQuery, req.query);
    const rows = reconciliationExportRows(items);
    const workbook = new ExcelJS.Workbook();
    workbook.creator = "Golden Creation";
    const sheet = workbook.addWorksheet("Inventory Reconciliation");
    sheet.columns = [
      { header: "Item Code", key: "item_code", width: 22 },
      { header: "Product Name", key: "product_name", width: 36 },
      { header: "Brand", key: "brand", width: 20 },
      { header: "Variant", key: "variant", width: 22 },
      { header: "Inventory UOM", key: "inventory_uom", width: 16 },
      { header: "BUSY Book Stock", key: "busy_book_stock", width: 18 },
      { header: "Shop Stock", key: "shop_stock", width: 16 },
      { header: "Warehouse Stock", key: "warehouse_stock", width: 18 },
      { header: "Total Physical Stock", key: "total_physical_stock", width: 20 },
      { header: "BTC Difference", key: "btc_difference", width: 16 },
      { header: "Website Sellable Stock", key: "website_sellable_stock", width: 22 },
      { header: "Count Verification", key: "count_verification", width: 22 },
      { header: "Reconciliation Status", key: "reconciliation_status", width: 22 },
      { header: "Last Counted Date", key: "last_counted_date", width: 22 },
      { header: "Last Imported Date", key: "last_imported_date", width: 22 },
      { header: "SKU Status", key: "sku_status", width: 14 },
      { header: "Website vs Physical", key: "website_physical_status", width: 28 },
    ];
    rows.forEach((row) => {
      const added = sheet.addRow({
        ...row,
        item_code: preserveItemCode(row.item_code),
      });
      added.getCell("item_code").numFmt = "@";
      added.getCell("item_code").value = preserveItemCode(row.item_code);
    });
    sheet.getRow(1).font = { bold: true };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="inventory-reconciliation.xlsx"');
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    respondError(res, error, "Failed to export inventory reconciliation");
  }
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

export async function inspectBusyStockWorkbook(req, res) {
  try {
    if (!req.file?.buffer) return res.status(400).json({ message: "Workbook file is required" });
    const payload = await inspectBusyWorkbook(req.file.buffer, req.file.originalname);
    res.setHeader("Cache-Control", "private, no-store");
    res.json(payload);
  } catch (error) {
    sendImportError(res, error, "Failed to inspect workbook");
  }
}

export async function previewBusyStockWorkbook(req, res) {
  try {
    if (!req.file?.buffer) return res.status(400).json({ message: "Workbook file is required" });
    const payload = await previewBusyStockImport(dbQuery, {
      buffer: req.file.buffer,
      fileName: req.file.originalname,
      worksheetName: req.body?.worksheetName,
      headerRow: req.body?.headerRow,
      mapping: parseMapping(req.body?.mapping),
      snapshotDate: req.body?.snapshotDate,
      adminId: req.admin?.id || null,
    });
    res.setHeader("Cache-Control", "private, no-store");
    res.json(payload);
  } catch (error) {
    sendImportError(res, error, "Failed to preview BUSY stock import");
  }
}

export async function confirmBusyStockWorkbook(req, res) {
  try {
    if (!req.file?.buffer) return res.status(400).json({ message: "Workbook file is required to confirm the preview" });
    const payload = await confirmBusyStockImport(dbQuery, {
      previewToken: req.body?.previewToken,
      fileSha256: req.body?.fileSha256,
      buffer: req.file.buffer,
      adminId: req.admin?.id || null,
    });
    res.json(payload);
  } catch (error) {
    sendImportError(res, error, "Failed to confirm BUSY stock import");
  }
}

export async function getBusyStockImportHistory(req, res) {
  try {
    const rows = await listBusyImportHistory(dbQuery);
    res.json({ history: rows });
  } catch (error) {
    sendImportError(res, error, "Failed to load BUSY import history");
  }
}

export async function getBusyStockImportDetail(req, res) {
  try {
    const detail = await loadBusyImportDetail(dbQuery, Number(req.params.id));
    if (!detail) return res.status(404).json({ message: "Snapshot was not found" });
    res.json(detail);
  } catch (error) {
    sendImportError(res, error, "Failed to load BUSY import detail");
  }
}

export async function downloadBusyStockCorrection(req, res) {
  try {
    const token = String(req.query.previewToken || "");
    const rows = await dbQuery(
      "SELECT preview_json FROM inventory_import_previews WHERE preview_token = ? LIMIT 1",
      [token]
    );
    if (!rows[0]) return res.status(404).json({ message: "Preview was not found" });
    const preview = typeof rows[0].preview_json === "string" ? JSON.parse(rows[0].preview_json) : rows[0].preview_json;
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("Correction");
    sheet.columns = [
      { header: "Row", key: "row", width: 10 },
      { header: "Item Code", key: "item_code", width: 22 },
      { header: "Item Name", key: "item_name", width: 32 },
      { header: "Closing Qty", key: "closing_qty", width: 14 },
      { header: "UOM", key: "uom", width: 12 },
      { header: "Status", key: "status", width: 16 },
      { header: "Errors", key: "errors", width: 48 },
    ];
    for (const row of preview.rows || []) {
      if (row.matchStatus === "mapped" && !(row.errors || []).length) continue;
      const added = sheet.addRow({
        row: row.rowNumber,
        item_code: preserveItemCode(row.itemCode),
        item_name: row.itemName,
        closing_qty: row.closingQty,
        uom: row.uom,
        status: row.matchStatus,
        errors: (row.errors || []).join("; "),
      });
      added.getCell("item_code").numFmt = "@";
      added.getCell("item_code").value = preserveItemCode(row.itemCode);
    }
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", 'attachment; filename="busy-stock-correction.xlsx"');
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    sendImportError(res, error, "Failed to download correction workbook");
  }
}

export async function getBusyMappingProfiles(req, res) {
  try {
    const rows = await listMappingProfiles(dbQuery);
    res.json({ profiles: rows });
  } catch (error) {
    sendImportError(res, error, "Failed to load mapping profiles");
  }
}

export async function getBusyItemMaps(req, res) {
  try {
    const rows = await listInventoryItemMaps(dbQuery);
    res.json({ maps: rows });
  } catch (error) {
    sendImportError(res, error, "Failed to load item maps");
  }
}

export async function saveBusyItemMap(req, res) {
  try {
    const payload = await saveInventoryItemMap(dbQuery, {
      itemCode: req.body?.itemCode,
      productSku: req.body?.productSku,
      variantSku: req.body?.variantSku,
      inventoryUom: req.body?.inventoryUom,
      adminId: req.admin?.id || null,
    });
    res.json(payload);
  } catch (error) {
    sendImportError(res, error, "Failed to save item map");
  }
}

export async function saveBusyMappingProfile(req, res) {
  try {
    await saveMappingProfile(dbQuery, {
      profileName: req.body?.profileName,
      worksheetName: req.body?.worksheetName,
      headerRow: req.body?.headerRow,
      mapping: req.body?.mapping,
      adminId: req.admin?.id || null,
    });
    res.json({ saved: true });
  } catch (error) {
    sendImportError(res, error, "Failed to save mapping profile");
  }
}
