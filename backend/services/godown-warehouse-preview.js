import crypto from "node:crypto";
import {
  mapGodownWorksheetRows,
  suggestGodownColumnMapping,
  headerCells,
} from "./inventory-spreadsheet-mapping.js";
import { readInventoryWorkbook, worksheetMatrix } from "./inventory-spreadsheet-reader.js";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { loadHistoricalBusyIdentityIndex } from "./inventory-historical-adapter.js";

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
  if (!query) return new Map();
  return loadHistoricalBusyIdentityIndex(query);
}

async function loadWebsiteSkuIndex(query) {
  const index = new Map();
  if (!query) return index;
  try {
    let products;
    try {
      products = await query("SELECT id, sku FROM products WHERE deleted_at IS NULL AND sku IS NOT NULL AND sku <> ''");
    } catch (error) {
      if (error?.code !== "ER_BAD_FIELD_ERROR") throw error;
      products = await query("SELECT id, sku FROM products WHERE sku IS NOT NULL AND sku <> ''");
    }
    for (const row of products) {
      const sku = preserveItemCode(row.sku).trim();
      if (!sku) continue;
      const current = index.get(sku) || [];
      current.push({ productId: row.id, variantId: null });
      index.set(sku, current);
    }
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  try {
    const variants = await query("SELECT id, product_id, sku FROM product_variants WHERE sku IS NOT NULL AND sku <> ''");
    for (const row of variants) {
      const sku = preserveItemCode(row.sku).trim();
      if (!sku) continue;
      const current = index.get(sku) || [];
      current.push({ productId: row.product_id, variantId: row.id });
      index.set(sku, current);
    }
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146 && error?.code !== "ER_BAD_FIELD_ERROR") throw error;
  }
  return index;
}

function matchWebsiteSku(sku, websiteIndex) {
  if (!sku) return { matchStatus: "invalid", productId: null, variantId: null };
  const matches = websiteIndex.get(sku) || [];
  if (matches.length === 1) return { matchStatus: "mapped", productId: matches[0].productId, variantId: matches[0].variantId };
  if (matches.length > 1) return { matchStatus: "ambiguous", productId: null, variantId: null };
  return { matchStatus: "unmatched", productId: null, variantId: null };
}

export function warehouseMatchingSha256(rows) {
  const payload = (rows || [])
    .map((row) => [
      row.rowNumber,
      preserveItemCode(row.variantSku || ""),
      row.balanceMissing ? "missing" : row.balance,
      row.busyMatchStatus || "",
      row.websiteMatchStatus || "",
      row.productId || "",
      row.variantId || "",
    ].join("|"))
    .join("\n");
  return sha256(payload);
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
  persist = true,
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
  const websiteIndex = await loadWebsiteSkuIndex(query);
  const seen = new Map();
  const rows = mapped.rows.map((row) => {
    const sku = preserveItemCode(row.variantSku).trim();
    if (sku) seen.set(sku, (seen.get(sku) || 0) + 1);
    const uomMap = mapUomFromBusy(sku, busyIndex);
    const websiteMatch = matchWebsiteSku(sku, websiteIndex);
    const errors = [...row.errors];
    if (sku && !busyIndex.has(sku) && busyIndex.size) errors.push("Godown SKU is absent from BUSY");
    const quantityKindValue = row.balanceMissing
      ? "missing"
      : Number(row.balance) === 0
        ? "unverified_zero"
        : "unverified";
    return {
      ...row,
      variantSku: sku,
      productDescription: row.title || "",
      uom: uomMap.uom,
      uomSource: uomMap.uomSource,
      uomEvidence: uomMap.uom
        ? `BUSY identity ${uomMap.uomSource}`
        : uomMap.uomSource === "ambiguous_busy_uom"
          ? "Ambiguous BUSY UOM; conversion was not invented"
          : "UOM not mapped; conversion was not invented",
      countDate: null,
      verificationStatus: "unverified_recorded_balance",
      quantityKind: quantityKindValue,
      busyMatchStatus: !sku ? "invalid" : busyIndex.has(sku) ? "matched" : busyIndex.size ? "absent_from_busy" : "unverified",
      websiteMatchStatus: websiteMatch.matchStatus,
      productId: websiteMatch.productId,
      variantId: websiteMatch.variantId,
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
      unmatchedWebsite: rows.filter((row) => row.websiteMatchStatus !== "mapped").length,
      unverifiedZero: rows.filter((row) => row.quantityKind === "unverified_zero").length,
    },
    matchingSha256: warehouseMatchingSha256(rows),
    physicalBuckets: ["shop", "warehouse"],
    busyMainStoreIsCombinedBookStock: true,
    shopPhysicalFromBusyMinusWarehouse: false,
    duplicateWarehouseCountingPrevented: true,
    rows,
  };
  if (persist && query && await schemaReady(query)) {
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
    const error = new Error("Warehouse Excel staging review requires an isolated database preview");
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
  const error = new Error("Warehouse recorded balances stay staging-only and cannot update operational warehouse stock");
  error.status = 409;
  throw error;
}
