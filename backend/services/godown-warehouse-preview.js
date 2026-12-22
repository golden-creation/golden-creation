import crypto from "node:crypto";
import {
  mapGodownWorksheetRows,
  suggestGodownColumnMapping,
  headerCells,
} from "./inventory-spreadsheet-mapping.js";
import { readInventoryWorkbook, worksheetMatrix } from "./inventory-spreadsheet-reader.js";
import { preserveItemCode } from "./inventory-reconciliation.js";

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function token() {
  return crypto.randomBytes(24).toString("hex");
}

async function schemaReady(query) {
  try {
    await query("SELECT id FROM inventory_import_previews LIMIT 0");
    return true;
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) return false;
    throw error;
  }
}

async function loadBusyIdentityIndex(query) {
  const index = new Map();
  if (!query) return index;
  try {
    const rows = await query(`
      SELECT line_row.item_code, line_row.uom
        FROM busy_stock_snapshot_lines line_row
        INNER JOIN busy_stock_snapshots snapshot_row
          ON snapshot_row.id = line_row.snapshot_id
         AND snapshot_row.status = 'confirmed'
    `);
    for (const row of rows) {
      const code = preserveItemCode(row.item_code).trim();
      if (!code) continue;
      const current = index.get(code) || [];
      current.push(String(row.uom || "").trim());
      index.set(code, current);
    }
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  return index;
}

function mapUomFromBusy(sku, busyIndex) {
  const units = [...new Set((busyIndex.get(sku) || []).filter(Boolean))];
  if (units.length === 1) return { uom: units[0], uomSource: "unambiguous_busy_identity" };
  if (units.length > 1) return { uom: null, uomSource: "ambiguous_busy_uom" };
  return { uom: null, uomSource: "unmapped" };
}

export async function inspectGodownWorkbook(buffer, fileName) {
  const workbook = await readInventoryWorkbook(buffer, fileName);
  return {
    fileName,
    fileSha256: sha256(buffer),
    syntheticFixture: /synthetic/i.test(fileName),
    genuineGodownFormat: workbook.some((sheet) => sheet.name === "Products"),
    countDate: null,
    verificationStatus: "unverified_recorded_balance",
    operationalApplication: "not_applied",
    worksheets: workbook.map((sheet) => {
      const headers = headerCells(sheet, 1);
      return {
        name: sheet.name,
        rowCount: sheet.rows.length,
        headerRow: 1,
        headers: headers.map((header) => header.header),
        mapping: suggestGodownColumnMapping(headers),
      };
    }),
  };
}

export async function previewGodownWarehouseImport(query, {
  buffer,
  fileName,
  worksheetName = "Products",
  headerRow = 1,
  mapping = {},
  busyIdentityRows = [],
  adminId = null,
}) {
  const workbook = await readInventoryWorkbook(buffer, fileName);
  const sheet = worksheetMatrix(workbook, worksheetName);
  const mapped = mapGodownWorksheetRows(sheet, {
    headerRow,
    mapping: Object.keys(mapping || {}).length ? mapping : suggestGodownColumnMapping(headerCells(sheet, headerRow)),
  });
  if (!mapped.ok) {
    const error = new Error(`Required mapping is incomplete: ${mapped.missing.join(", ")}`);
    error.status = 422;
    throw error;
  }
  const busyIndex = await loadBusyIdentityIndex(query);
  for (const row of busyIdentityRows) {
    const code = preserveItemCode(row.itemCode).trim();
    if (!code) continue;
    const current = busyIndex.get(code) || [];
    current.push(String(row.uom || "").trim());
    busyIndex.set(code, current);
  }
  const seen = new Map();
  const rows = mapped.rows.map((row) => {
    const sku = preserveItemCode(row.variantSku).trim();
    if (sku) seen.set(sku, (seen.get(sku) || 0) + 1);
    const uomMap = mapUomFromBusy(sku, busyIndex);
    const errors = [...row.errors];
    if (sku && !busyIndex.has(sku) && busyIndex.size) errors.push("Godown SKU is absent from BUSY");
    return {
      ...row,
      variantSku: sku,
      uom: uomMap.uom,
      uomSource: uomMap.uomSource,
      countDate: null,
      verificationStatus: "unverified_recorded_balance",
      staffReviewStatus: errors.length ? "staff_review_required" : "pending_staff_verification",
      operationalApplication: "not_applied",
      errors,
    };
  });
  for (const row of rows) {
    if (row.variantSku && seen.get(row.variantSku) > 1) {
      row.errors.push("Duplicate Variant SKU");
      row.staffReviewStatus = "staff_review_required";
    }
  }
  const preview = {
    fileName,
    fileSha256: sha256(buffer),
    worksheetName: sheet.name,
    headerRow: Number(headerRow) || 1,
    mapping: mapped.mapping,
    syntheticFixture: /synthetic/i.test(fileName),
    genuineWorkbookPreviewOnly: !/synthetic/i.test(fileName),
    countDate: null,
    countDateInvented: false,
    verificationStatus: "unverified_recorded_balance",
    operationalApplication: "not_applied",
    warehouseQuantitiesApplied: false,
    summary: {
      totalRows: rows.length,
      missingBalance: rows.filter((row) => row.balanceMissing).length,
      blankMovement: rows.filter((row) => row.inboundBlank && row.outboundBlank).length,
      balanceDisagreement: rows.filter((row) => row.errors.includes("QTY + IN - OUT does not agree with balance")).length,
      absentFromBusy: rows.filter((row) => row.errors.includes("Godown SKU is absent from BUSY")).length,
      duplicateSku: rows.filter((row) => row.errors.includes("Duplicate Variant SKU")).length,
    },
    rows,
  };
  if (query && await schemaReady(query)) {
    const previewToken = token();
    await query(
      `INSERT INTO inventory_import_previews
        (preview_token, import_kind, file_name, file_sha256, semantic_sha256, snapshot_date, mapping_json, preview_json, created_by, expires_at)
       VALUES (?, 'godown_warehouse_recorded', ?, ?, ?, '1970-01-01', ?, ?, ?, DATE_ADD(NOW(), INTERVAL 2 HOUR))`,
      [previewToken, fileName, preview.fileSha256, sha256(rows.map((row) => `${row.variantSku}|${row.balance}`).join("\n")), JSON.stringify(preview.mapping), JSON.stringify(preview), adminId]
    );
    preview.previewToken = previewToken;
  }
  return preview;
}

export async function reviewGodownWarehousePreview(query, { previewToken, staffNote = "" } = {}) {
  if (!query || !(await schemaReady(query))) {
    const error = new Error("Godown staging review requires an isolated database preview");
    error.status = 409;
    throw error;
  }
  const previews = await query("SELECT * FROM inventory_import_previews WHERE preview_token = ? LIMIT 1", [previewToken]);
  const previewRow = previews[0];
  if (!previewRow) {
    const error = new Error("Preview token was not found");
    error.status = 404;
    throw error;
  }
  const preview = typeof previewRow.preview_json === "string" ? JSON.parse(previewRow.preview_json) : previewRow.preview_json;
  preview.staffReview = {
    status: "staff_reviewed_staging_only",
    note: String(staffNote || "").trim(),
    reviewedAt: new Date().toISOString(),
    operationalApplication: "not_applied",
  };
  preview.operationalApplication = "not_applied";
  preview.warehouseQuantitiesApplied = false;
  await query("UPDATE inventory_import_previews SET preview_json = ? WHERE preview_token = ?", [JSON.stringify(preview), previewToken]);
  return preview;
}

export async function confirmGodownWarehouseImport() {
  const error = new Error("Godown recorded balances stay staging-only and cannot update operational warehouse stock");
  error.status = 409;
  throw error;
}
