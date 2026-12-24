import crypto from "node:crypto";
import { connectionQuery, getConnection } from "./commerce.service.js";
import { mapWorksheetRows, suggestColumnMapping, headerCells, validateRequiredMapping, detectStockStatusHeader, extractStockStatusPeriod } from "./inventory-spreadsheet-mapping.js";
import { readInventoryWorkbook, worksheetMatrix } from "./inventory-spreadsheet-reader.js";
import { preserveItemCode } from "./inventory-reconciliation.js";
import {
  listHistoricalBusySnapshots,
  loadHistoricalBusyImportDetail,
} from "./inventory-historical-adapter.js";
import { detectInventorySchema, isUnsafeSchema, SCHEMA_KIND } from "./inventory-schema-compat.js";
import { loadUnitConfigContext, uomFromUnitConfigContext } from "./inventory-unit-config.js";

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function token() {
  return crypto.randomBytes(24).toString("hex");
}

function dateOnly(value) {
  if (!value) return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, "0");
    const day = String(value.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  const text = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return "";
  return dateOnly(parsed);
}

async function dropStaleItemMaps(query) {
  try {
    await query(`
    DELETE map_row
      FROM inventory_item_map map_row
      LEFT JOIN products p
        ON p.id = map_row.product_id
       AND p.deleted_at IS NULL
      LEFT JOIN product_variants v
        ON v.id = map_row.variant_id
     WHERE p.id IS NULL
        OR (map_row.variant_id IS NOT NULL AND v.id IS NULL)
    `);
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
}

async function schemaReady(query) {
  try {
    await query("SELECT id FROM busy_stock_snapshots LIMIT 0");
    await query("SELECT id FROM inventory_import_previews LIMIT 0");
    return true;
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) return false;
    throw error;
  }
}

async function loadCatalogIndex(query) {
  const products = await query(
    "SELECT id, sku FROM products WHERE deleted_at IS NULL AND sku IS NOT NULL AND sku <> ''"
  );
  let variants = [];
  try {
    variants = await query("SELECT id, product_id, sku FROM product_variants WHERE sku IS NOT NULL AND sku <> ''");
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  let maps = [];
  try {
    maps = await query(`
      SELECT map_row.item_code, map_row.product_id, map_row.variant_id, map_row.inventory_uom
        FROM inventory_item_map map_row
        INNER JOIN products p
          ON p.id = map_row.product_id
         AND p.deleted_at IS NULL
        LEFT JOIN product_variants v
          ON v.id = map_row.variant_id
       WHERE map_row.mapping_status = 'mapped'
         AND (map_row.variant_id IS NULL OR v.id IS NOT NULL)
    `);
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  const skuIndex = new Map();
  const add = (code, target) => {
    const key = preserveItemCode(code).trim();
    if (!key) return;
    const current = skuIndex.get(key) || [];
    current.push(target);
    skuIndex.set(key, current);
  };
  for (const product of products) add(product.sku, { productId: Number(product.id), variantId: null, sku: preserveItemCode(product.sku).trim(), source: "product_sku" });
  for (const variant of variants) {
    add(variant.sku, { productId: Number(variant.product_id), variantId: Number(variant.id), sku: preserveItemCode(variant.sku).trim(), source: "variant_sku" });
  }
  const mapIndex = new Map();
  for (const row of maps) {
    mapIndex.set(preserveItemCode(row.item_code).trim(), {
      productId: Number(row.product_id),
      variantId: row.variant_id ? Number(row.variant_id) : null,
      inventoryUom: row.inventory_uom || "",
      source: "explicit_map",
    });
  }
  return { skuIndex, mapIndex };
}

function matchRow(row, catalog) {
  const code = preserveItemCode(row.itemCode).trim();
  if (catalog.mapIndex.has(code)) {
    return { ...catalog.mapIndex.get(code), matchStatus: "mapped" };
  }
  const matches = catalog.skuIndex.get(code) || [];
  if (matches.length === 1) return { ...matches[0], inventoryUom: row.uom, matchStatus: "mapped" };
  if (matches.length > 1) return { matchStatus: "ambiguous", matchCandidates: matches };
  return { matchStatus: "unmatched" };
}

function semanticHash(rows) {
  const payload = rows
    .filter((row) => row.matchStatus === "mapped" && row.closingQty !== null)
    .map((row) => `${row.itemCode}|${row.closingQty}|${row.uom}|${row.productId || ""}|${row.variantId || ""}`)
    .sort()
    .join("\n");
  return sha256(payload);
}

export async function inspectBusyWorkbook(buffer, fileName) {
  const workbook = await readInventoryWorkbook(buffer, fileName);
  return {
    fileName,
    fileSha256: sha256(buffer),
    syntheticFixture: /synthetic/i.test(fileName),
    officialBusyFormat: false,
    worksheets: workbook.map((sheet) => {
      const detected = detectStockStatusHeader(sheet);
      const period = extractStockStatusPeriod(sheet);
      const headerRows = [...new Set([1, 2, 3, detected?.headerRow].filter(Boolean))];
      return {
        name: sheet.name,
        rowCount: sheet.rows.length,
        detectedHeaderRow: detected?.headerRow || null,
        genuineStockStatusFormat: Boolean(detected?.genuineFormat),
        reportPeriod: period,
        headerSuggestions: headerRows.map((headerRow) => {
          const headers = headerCells(sheet, headerRow);
          return { headerRow, headers: headers.map((header) => header.header), mapping: suggestColumnMapping(headers) };
        }),
      };
    }),
  };
}

export async function previewBusyStockImport(query, {
  buffer,
  fileName,
  worksheetName,
  headerRow = 1,
  mapping = {},
  snapshotDate,
  adminId = null,
  persist = true,
}) {
  const detection = await detectInventorySchema(query);
  if (isUnsafeSchema(detection)) {
    const error = new Error(`BUSY inventory schema is incompatible: ${detection.kind}`);
    error.status = 503;
    throw error;
  }
  const historical = detection.kind === SCHEMA_KIND.HISTORICAL;
  const previewTableReady = await schemaReady(query);
  if (!historical && !previewTableReady) {
    const error = new Error("BUSY inventory schema is not installed on this isolated database");
    error.status = 503;
    throw error;
  }
  if (!historical) await dropStaleItemMaps(query);
  const workbook = await readInventoryWorkbook(buffer, fileName);
  const sheet = worksheetMatrix(workbook, worksheetName);
  const detected = detectStockStatusHeader(sheet);
  const period = extractStockStatusPeriod(sheet);
  const requestedHeaderRow = Number(headerRow) || 0;
  const resolvedHeaderRow = detected?.genuineFormat && (!requestedHeaderRow || requestedHeaderRow === 1)
    ? detected.headerRow
    : (requestedHeaderRow || detected?.headerRow || 1);
  const resolvedMapping = Object.keys(mapping || {}).length ? mapping : (detected?.mapping || {});
  const mapped = mapWorksheetRows(sheet, { headerRow: resolvedHeaderRow, mapping: resolvedMapping });
  if (!mapped.ok) {
    const error = new Error(`Required mapping is incomplete: ${mapped.missing.join(", ")}`);
    error.status = 422;
    throw error;
  }
  const catalog = await loadCatalogIndex(query);
  const historicalContext = historical ? await loadUnitConfigContext(query) : null;
  const seen = new Map();
  const rows = mapped.rows.map((row) => {
    const errors = [...row.errors];
    const code = preserveItemCode(row.itemCode).trim();
    if (code) {
      seen.set(code, (seen.get(code) || 0) + 1);
    }
    const match = row.itemCodeOk ? matchRow(row, catalog) : { matchStatus: "invalid" };
    if (historicalContext && match.matchStatus === "mapped" && match.productId && !match.variantId) {
      const mappedUom = uomFromUnitConfigContext(historicalContext, match.productId);
      match.inventoryUom = mappedUom.blocked ? "" : mappedUom.uom;
      match.conversionBlocked = mappedUom.blocked === true;
      match.conversionReason = mappedUom.reason || "";
    }
    if (match.matchStatus === "unmatched") errors.push("Unmatched item code");
    if (match.matchStatus === "ambiguous") errors.push("Ambiguous SKU match");
    const warnings = [...(row.warnings || [])];
    if (row.negativeBusyStock && !warnings.includes("Negative BUSY book quantity requires reconciliation")) {
      warnings.push("Negative BUSY book quantity requires reconciliation");
    }
    if (match.conversionBlocked && !warnings.includes("Unit conversion is blocked for this catalog identity")) {
      warnings.push("Unit conversion is blocked for this catalog identity");
    }
    return {
      ...row,
      itemCode: preserveItemCode(row.itemCode).trim(),
      matchStatus: errors.length ? (match.matchStatus === "mapped" ? "invalid" : match.matchStatus) : match.matchStatus,
      productId: match.matchStatus === "mapped" ? (match.productId || null) : null,
      variantId: match.matchStatus === "mapped" ? (match.variantId || null) : null,
      inventoryUom: match.inventoryUom || row.uom,
      bookStockScope: "combined_main_store",
      catalogFieldsUpdated: false,
      matchCandidates: match.matchCandidates || [],
      conversionBlocked: Boolean(match.conversionBlocked),
      warnings,
      errors,
    };
  });
  for (const row of rows) {
    const code = preserveItemCode(row.itemCode).trim();
    if (code && seen.get(code) > 1) {
      row.errors.push("Duplicate item code");
      row.matchStatus = "duplicate";
      row.productId = null;
      row.variantId = null;
    }
  }
  const duplicateRowsByCode = new Map();
  for (const row of rows) {
    const code = preserveItemCode(row.itemCode).trim();
    if (!code) continue;
    const current = duplicateRowsByCode.get(code) || [];
    current.push(row.rowNumber);
    duplicateRowsByCode.set(code, current);
  }
  for (const row of rows) {
    const code = preserveItemCode(row.itemCode).trim();
    if (code && (duplicateRowsByCode.get(code) || []).length > 1) {
      row.duplicateRowNumbers = duplicateRowsByCode.get(code);
    }
  }
  const accepted = rows.filter((row) => row.matchStatus === "mapped" && row.errors.length === 0);
  const rejected = rows.filter((row) => row.matchStatus !== "mapped" || row.errors.length > 0);
  const resolvedDate = dateOnly(snapshotDate || period.snapshotDate || rows.find((row) => row.snapshotDate)?.snapshotDate);
  if (!resolvedDate) {
    const error = new Error("Snapshot date is required");
    error.status = 422;
    throw error;
  }
  const fileSha256 = sha256(buffer);
  const semanticSha256 = semanticHash(accepted);
  const previewToken = token();
  const preview = {
    previewToken,
    fileName,
    fileSha256,
    semanticSha256,
    snapshotDate: resolvedDate,
    worksheetName: sheet.name,
    headerRow: resolvedHeaderRow,
    mapping: resolvedMapping,
    syntheticFixture: /synthetic/i.test(fileName),
    officialBusyFormat: false,
    genuineStockStatusFormat: Boolean(detected?.genuineFormat),
    genuineWorkbookPreviewOnly: !/synthetic/i.test(fileName),
    reportPeriod: period,
    bookStockScope: "combined_main_store",
    catalogFieldsUpdated: false,
    historicalCompatibility: historical,
    previewOnly: historical || !previewTableReady,
    conversionBlocked: historical,
    currentBusyStockReadable: detection.currentBusyStockReadable === true,
    summary: {
      totalRows: rows.length,
      accepted: accepted.length,
      rejected: rejected.length,
      unmatched: rows.filter((row) => row.matchStatus === "unmatched").length,
      duplicate: rows.filter((row) => row.matchStatus === "duplicate").length,
      ambiguous: rows.filter((row) => row.matchStatus === "ambiguous").length,
      missingItemCodes: rows.filter((row) => !row.itemCodeOk).length,
      negativeBusyStock: rows.filter((row) => row.negativeBusyStock).length,
      duplicateGroups: [...seen.entries()].filter(([, count]) => count > 1).map(([itemCode, count]) => ({ itemCode, count })),
    },
    rows,
  };
  if (previewTableReady && persist) {
    await query(
      `INSERT INTO inventory_import_previews
        (preview_token, import_kind, file_name, file_sha256, semantic_sha256, snapshot_date, mapping_json, preview_json, created_by, expires_at)
       VALUES (?, 'busy_stock_status', ?, ?, ?, ?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL 2 HOUR))`,
      [previewToken, fileName, fileSha256, semanticSha256, resolvedDate, JSON.stringify(mapping), JSON.stringify(preview), adminId]
    );
    for (const row of rejected) {
      await query(
        `INSERT INTO inventory_import_errors (import_kind, preview_token, source_row, item_code, error_code, error_message)
         VALUES ('busy_stock_status', ?, ?, ?, ?, ?)`,
        [previewToken, row.rowNumber, row.itemCode, row.matchStatus, row.errors.join("; ")]
      );
    }
  }
  return preview;
}

export async function confirmBusyStockImport(query, {
  previewToken,
  fileSha256,
  buffer = null,
  adminId = null,
}) {
  const detection = await detectInventorySchema(query);
  if (detection.kind === SCHEMA_KIND.HISTORICAL || isUnsafeSchema(detection)) {
    const error = new Error("Historical BUSY snapshots stay preview-only and cannot be overwritten");
    error.status = 409;
    throw error;
  }
  const connection = await getConnection();
  try {
    const lockRows = await connectionQuery(connection, "SELECT GET_LOCK(?, 30) AS locked", ["busy_stock_import"]);
    if (Number(lockRows[0]?.locked) !== 1) {
      const error = new Error("Another BUSY snapshot import is already running");
      error.status = 409;
      throw error;
    }
    await connectionQuery(connection, "START TRANSACTION");
    await dropStaleItemMaps((sql, values = []) => connectionQuery(connection, sql, values));
    const previews = await connectionQuery(
      connection,
      "SELECT * FROM inventory_import_previews WHERE preview_token = ? LIMIT 1",
      [previewToken]
    );
    const previewRow = previews[0];
    if (!previewRow) {
      const error = new Error("Preview token was not found");
      error.status = 404;
      throw error;
    }
    if (new Date(previewRow.expires_at).getTime() < Date.now()) {
      const error = new Error("Preview has expired");
      error.status = 409;
      throw error;
    }
    const uploadedHash = buffer ? sha256(buffer) : String(fileSha256 || "");
    if (!uploadedHash || String(previewRow.file_sha256) !== uploadedHash || (fileSha256 && String(fileSha256) !== uploadedHash)) {
      const error = new Error("Confirmation file does not match the preview");
      error.status = 409;
      throw error;
    }
    const preview = typeof previewRow.preview_json === "string" ? JSON.parse(previewRow.preview_json) : previewRow.preview_json;
    if (preview.genuineWorkbookPreviewOnly || (preview.genuineStockStatusFormat && !preview.syntheticFixture)) {
      const error = new Error("Genuine BUSY Stock Status workbooks stay preview-only and cannot update stock");
      error.status = 409;
      throw error;
    }
    const duplicateFile = await connectionQuery(connection, "SELECT id FROM busy_stock_snapshots WHERE file_sha256 = ? LIMIT 1", [uploadedHash]);
    if (duplicateFile.length) {
      const error = new Error("This workbook was already imported");
      error.status = 409;
      throw error;
    }
    const duplicateSemantic = await connectionQuery(connection, "SELECT id FROM busy_stock_snapshots WHERE semantic_sha256 = ? LIMIT 1", [preview.semanticSha256]);
    if (duplicateSemantic.length) {
      const error = new Error("An equivalent BUSY snapshot was already imported");
      error.status = 409;
      throw error;
    }
    const latest = await connectionQuery(
      connection,
      "SELECT id, snapshot_date FROM busy_stock_snapshots WHERE status = 'confirmed' ORDER BY snapshot_date DESC, id DESC LIMIT 1"
    );
    if (latest[0] && dateOnly(latest[0].snapshot_date) > preview.snapshotDate) {
      const error = new Error("Stale snapshot cannot replace a newer confirmed snapshot");
      error.status = 409;
      throw error;
    }
    const accepted = (preview.rows || []).filter((row) => row.matchStatus === "mapped" && (!row.errors || row.errors.length === 0));
    if (!accepted.length) {
      const error = new Error("No valid rows are available to confirm");
      error.status = 422;
      throw error;
    }
    const insert = await connectionQuery(
      connection,
      `INSERT INTO busy_stock_snapshots
        (file_name, file_sha256, semantic_sha256, snapshot_kind, snapshot_date, mapping_json, imported_by, imported_at, row_count, accepted_count, rejected_count, status, synthetic_fixture)
       VALUES (?, ?, ?, 'busy_stock_status', ?, ?, ?, NOW(), ?, ?, ?, 'confirmed', ?)`,
      [
        preview.fileName,
        preview.fileSha256,
        preview.semanticSha256,
        preview.snapshotDate,
        JSON.stringify(preview.mapping || {}),
        adminId,
        preview.summary.totalRows,
        accepted.length,
        preview.summary.rejected,
        preview.syntheticFixture ? 1 : 0,
      ]
    );
    const snapshotId = insert.insertId;
    for (const row of preview.rows || []) {
      await connectionQuery(
        connection,
        `INSERT INTO busy_stock_snapshot_lines
          (snapshot_id, item_code, item_name, uom, opening_qty, closing_qty, source_row, match_status, product_id, variant_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          snapshotId,
          preserveItemCode(row.itemCode),
          row.itemName || null,
          row.uom || null,
          row.openingQty,
          row.closingQty,
          row.rowNumber,
          row.matchStatus,
          row.productId,
          row.variantId,
        ]
      );
      if (row.matchStatus === "mapped" && row.productId) {
        await connectionQuery(
          connection,
          `INSERT IGNORE INTO inventory_item_map (item_code, product_id, variant_id, inventory_uom, mapping_status, created_by)
           VALUES (?, ?, ?, ?, 'mapped', ?)`,
          [preserveItemCode(row.itemCode).trim(), row.productId, row.variantId, row.inventoryUom || row.uom, adminId]
        );
      }
    }
    await connectionQuery(
      connection,
      "UPDATE inventory_import_errors SET snapshot_id = ? WHERE preview_token = ?",
      [snapshotId, previewToken]
    );
    await connectionQuery(connection, "COMMIT");
    return {
      snapshotId,
      accepted: accepted.length,
      rejected: preview.summary.rejected,
      snapshotDate: preview.snapshotDate,
      websiteStockChanged: false,
      physicalStockChanged: false,
    };
  } catch (error) {
    await connectionQuery(connection, "ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await connectionQuery(connection, "SELECT RELEASE_LOCK(?)", ["busy_stock_import"]).catch(() => {});
    connection.release();
  }
}

export async function listBusyImportHistory(query) {
  const detection = await detectInventorySchema(query);
  if (detection.kind === SCHEMA_KIND.HISTORICAL) return listHistoricalBusySnapshots(query);
  if (isUnsafeSchema(detection) || !(await schemaReady(query))) return [];
  return query(
    `SELECT id, file_name, file_sha256, snapshot_date, imported_at, row_count, accepted_count, rejected_count, status, synthetic_fixture
       FROM busy_stock_snapshots
      ORDER BY imported_at DESC, id DESC
      LIMIT 50`
  );
}

export async function loadBusyImportDetail(query, snapshotId) {
  const detection = await detectInventorySchema(query);
  if (detection.kind === SCHEMA_KIND.HISTORICAL) return loadHistoricalBusyImportDetail(query, snapshotId);
  if (isUnsafeSchema(detection)) return null;
  const snapshots = await query("SELECT * FROM busy_stock_snapshots WHERE id = ? LIMIT 1", [snapshotId]);
  if (!snapshots[0]) return null;
  const lines = await query(
    "SELECT * FROM busy_stock_snapshot_lines WHERE snapshot_id = ? ORDER BY source_row ASC",
    [snapshotId]
  );
  const errors = await query(
    "SELECT * FROM inventory_import_errors WHERE snapshot_id = ? ORDER BY source_row ASC",
    [snapshotId]
  );
  return { snapshot: snapshots[0], lines, errors };
}

export async function saveInventoryItemMap(query, { itemCode, productSku, variantSku, inventoryUom, adminId = null }) {
  const detection = await detectInventorySchema(query);
  if (detection.kind === SCHEMA_KIND.HISTORICAL || isUnsafeSchema(detection)) {
    const error = new Error("Historical unit configuration cannot be overwritten by inventory_item_map");
    error.status = 409;
    throw error;
  }
  const code = preserveItemCode(itemCode).trim();
  if (!code) {
    const error = new Error("Item code is required");
    error.status = 422;
    throw error;
  }
  const uom = String(inventoryUom || "").trim();
  if (!uom) {
    const error = new Error("Inventory UOM is required");
    error.status = 422;
    throw error;
  }
  let productId = null;
  let variantId = null;
  if (variantSku) {
    const variants = await query(
      "SELECT id, product_id, sku FROM product_variants WHERE sku = ? LIMIT 2",
      [String(variantSku).trim()]
    );
    if (variants.length !== 1) {
      const error = new Error("Variant SKU must match exactly one variant");
      error.status = 422;
      throw error;
    }
    productId = Number(variants[0].product_id);
    variantId = Number(variants[0].id);
  } else {
    const products = await query(
      "SELECT id, sku FROM products WHERE deleted_at IS NULL AND sku = ? LIMIT 2",
      [String(productSku || "").trim()]
    );
    if (products.length !== 1) {
      const error = new Error("Product SKU must match exactly one product");
      error.status = 422;
      throw error;
    }
    productId = Number(products[0].id);
  }
  await query(
    `INSERT INTO inventory_item_map (item_code, product_id, variant_id, inventory_uom, mapping_status, created_by)
     VALUES (?, ?, ?, ?, 'mapped', ?)
     ON DUPLICATE KEY UPDATE product_id = VALUES(product_id), variant_id = VALUES(variant_id), inventory_uom = VALUES(inventory_uom), mapping_status = 'mapped'`,
    [code, productId, variantId, uom, adminId]
  );
  return { itemCode: code, productId, variantId, inventoryUom: uom };
}

export async function listInventoryItemMaps(query) {
  const detection = await detectInventorySchema(query);
  if (detection.kind === SCHEMA_KIND.HISTORICAL) {
    const context = await loadUnitConfigContext(query);
    return context.products
      .filter((product) => product.active_unit_config_id != null)
      .map((product) => {
        const mapped = uomFromUnitConfigContext(context, product.id);
        return {
          item_code: product.sku,
          product_id: Number(product.id),
          variant_id: null,
          inventory_uom: mapped.uom || "",
          mapping_status: mapped.blocked ? "blocked" : "historical_config",
          persistence: "read_only_unit_config",
        };
      });
  }
  try {
    return await query(
      "SELECT id, item_code, product_id, variant_id, inventory_uom, mapping_status FROM inventory_item_map ORDER BY item_code"
    );
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) return [];
    throw error;
  }
}

export async function saveMappingProfile(query, { profileName, importKind = "busy_stock_status", worksheetName, headerRow, mapping, adminId }) {
  const detection = await detectInventorySchema(query);
  if (detection.kind === SCHEMA_KIND.HISTORICAL || isUnsafeSchema(detection)) {
    const error = new Error("Historical mapping profiles stay read-only");
    error.status = 409;
    throw error;
  }
  await query(
    `INSERT INTO inventory_mapping_profiles (profile_name, import_kind, worksheet_name, header_row, mapping_json, created_by)
     VALUES (?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE worksheet_name = VALUES(worksheet_name), header_row = VALUES(header_row), mapping_json = VALUES(mapping_json)`,
    [profileName, importKind, worksheetName || null, Number(headerRow) || 1, JSON.stringify(mapping || {}), adminId]
  );
}

export async function listMappingProfiles(query, importKind = "busy_stock_status") {
  try {
    return await query(
      "SELECT id, profile_name, import_kind, worksheet_name, header_row, mapping_json FROM inventory_mapping_profiles WHERE import_kind = ? ORDER BY profile_name",
      [importKind]
    );
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) return [];
    throw error;
  }
}

export async function loadPersistedBusyStockPreview(query, previewToken) {
  try {
    const rows = await query(
      "SELECT preview_json FROM inventory_import_previews WHERE preview_token = ? LIMIT 1",
      [previewToken]
    );
    if (!rows[0]) return null;
    return typeof rows[0].preview_json === "string" ? JSON.parse(rows[0].preview_json) : rows[0].preview_json;
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) {
      const missing = new Error("BUSY correction workbook requires the previewed workbook because import previews are not persisted on this schema");
      missing.status = 409;
      missing.code = error.code;
      throw missing;
    }
    throw error;
  }
}

export { validateRequiredMapping };
