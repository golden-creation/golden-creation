import crypto from "node:crypto";
import { previewBusyStockImport } from "./busy-stock-import.js";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { catalogIdentityKey, loadOperationalQuarantine, normalizeCatalogIdentity } from "./catalog-identity-conflicts.js";
import { canApproveCounts } from "./physical-count.service.js";
import { SHEET_PERSISTENCE_TABLES } from "../scripts/inventory-sheet-persistence-schema.js";
import { detectInventorySchema, SCHEMA_KIND } from "./inventory-schema-compat.js";
import {
  convertBaseToWebsiteQuantity,
  convertWithVerifiedFactor,
  loadUnitConfigContext,
  lookupConversionFactor,
  resolveAliasUnitId,
  uomFromUnitConfigContext,
  validateProductUnitConfig,
} from "./inventory-unit-config.js";
import { loadApprovedBusyCodeMappings, withInventoryWorkflowLock } from "./busy-correction-approval.service.js";

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function parseJson(value) {
  if (!value) return {};
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function dateOnly(value) {
  if (!value) return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const text = String(value).trim();
  const iso = text.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const dmy = text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  return "";
}

async function sheetPersistenceReady(query) {
  for (const table of SHEET_PERSISTENCE_TABLES) {
    const rows = await query(
      "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
      [table]
    ).catch(() => [{ n: 0 }]);
    if (Number(rows[0]?.n || 0) === 0) return false;
  }
  return true;
}

async function requirePersistence(query) {
  if (!(await sheetPersistenceReady(query))) {
    throw httpError("Verified BUSY snapshots require the four Google Sheets persistence tables", 409);
  }
}

function requireApprover(admin) {
  if (!canApproveCounts(admin)) throw httpError("Verified BUSY snapshot approval permission is required", 403);
}

export function convertBusyQuantityToInventoryUom(context, { productId, quantity, uom } = {}) {
  if (!context || context.detection?.kind !== SCHEMA_KIND.HISTORICAL || context.detection?.conversionFactorSourceVerified !== true) {
    return { ok: false, blocked: true, reason: "conversion_factor_source_unverified", assumedFactorOne: false };
  }
  const product = (context.products || []).find((row) => Number(row.id) === Number(productId));
  const config = (context.configs || []).find((row) => Number(row.id) === Number(product?.active_unit_config_id));
  const unitIds = new Set((context.units || []).map((row) => Number(row.id)));
  const validation = validateProductUnitConfig({ product, config, unitIds });
  if (!validation.ok) return { ok: false, blocked: true, reason: validation.reason, assumedFactorOne: false };
  const alias = resolveAliasUnitId(context.aliases || [], uom);
  if (!alias.unitId) return { ok: false, blocked: true, reason: alias.reason || "missing_busy_unit", assumedFactorOne: false };
  const enteredFactor = lookupConversionFactor(context.conversions || [], config.id, alias.unitId);
  if (!enteredFactor.factor) {
    return { ok: false, blocked: true, reason: enteredFactor.reason || "missing_conversion_factor", assumedFactorOne: false };
  }
  const inventoryFactor = lookupConversionFactor(context.conversions || [], config.id, config.main_unit_id);
  if (!inventoryFactor.factor) {
    return { ok: false, blocked: true, reason: inventoryFactor.reason || "missing_inventory_conversion_factor", assumedFactorOne: false };
  }
  const converted = convertWithVerifiedFactor({
    quantity,
    factorToBase: enteredFactor.factor,
    source: "product_unit_conversions.factor_to_base",
  });
  if (!converted.ok) return { ...converted, assumedFactorOne: false };
  const inventory = convertBaseToWebsiteQuantity({
    baseQuantity: converted.baseQuantity,
    websiteFactorToBase: inventoryFactor.factor,
  });
  if (!inventory.ok) return { ...inventory, assumedFactorOne: false };
  const mappedUom = uomFromUnitConfigContext(context, productId);
  return {
    ok: true,
    blocked: false,
    reason: null,
    assumedFactorOne: false,
    enteredQuantity: quantity,
    enteredUom: uom,
    factorToBase: enteredFactor.factor,
    inventoryFactorToBase: inventoryFactor.factor,
    baseQuantity: converted.baseQuantity,
    inventoryQuantity: inventory.websiteQuantity,
    inventoryUom: mappedUom.uom || "",
    source: "product_unit_conversions.factor_to_base",
  };
}

async function loadCatalogIdentities(query) {
  let products = [];
  try {
    products = await query("SELECT id, sku FROM products WHERE deleted_at IS NULL");
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  let variants = [];
  try {
    variants = await query("SELECT id, product_id, sku FROM product_variants");
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  const identities = [];
  for (const product of products) {
    const sku = preserveItemCode(product.sku).trim();
    if (!sku) continue;
    identities.push({
      catalogIdentity: catalogIdentityKey({ itemCode: sku, productId: product.id, variantId: null }),
      itemCode: sku,
      productId: Number(product.id),
      variantId: null,
    });
  }
  for (const variant of variants) {
    const sku = preserveItemCode(variant.sku).trim();
    if (!sku) continue;
    identities.push({
      catalogIdentity: catalogIdentityKey({ itemCode: sku, productId: variant.product_id, variantId: variant.id }),
      itemCode: sku,
      productId: Number(variant.product_id),
      variantId: Number(variant.id),
    });
  }
  return identities;
}

export function classifySnapshotCoverage({ expectedIdentities = [], acceptedIdentities = [] } = {}) {
  const expected = new Set(expectedIdentities.filter(Boolean));
  const accepted = new Set(acceptedIdentities.filter(Boolean));
  const missing = [...expected].filter((identity) => !accepted.has(identity));
  return {
    coverage: missing.length === 0 && expected.size > 0 ? "full" : "partial",
    expectedCount: expected.size,
    acceptedCount: accepted.size,
    missingIdentities: missing,
    missingCount: missing.length,
  };
}

async function existingSnapshotHashes(query) {
  const rows = await query(
    "SELECT id, sync_ref, status, error_json FROM inventory_sheet_sync_history WHERE worksheet_key = 'busy_verified_snapshot' ORDER BY id DESC"
  ).catch(() => []);
  return rows.map((row) => ({ ...row, payload: parseJson(row.error_json) }));
}

export async function previewVerifiedBusySnapshot(query, {
  buffer,
  fileName,
  worksheetName,
  headerRow,
  mapping,
  snapshotDate,
} = {}, admin = null) {
  await requirePersistence(query);
  if (!buffer) throw httpError("Upload a fresh BUSY Stock Status workbook", 422);
  const preview = await previewBusyStockImport(query, {
    buffer,
    fileName,
    worksheetName,
    headerRow,
    mapping,
    snapshotDate,
    adminId: admin?.id || null,
    persist: false,
  });
  const periodDate = dateOnly(preview.reportPeriod?.snapshotDate);
  const requestedDate = dateOnly(snapshotDate || preview.snapshotDate);
  if (!requestedDate) throw httpError("Report cutoff date is required", 422);
  if (periodDate && requestedDate && periodDate !== requestedDate) {
    throw httpError("Snapshot cutoff does not match the BUSY report period", 422);
  }
  const detection = await detectInventorySchema(query);
  const context = detection.kind === SCHEMA_KIND.HISTORICAL ? await loadUnitConfigContext(query) : null;
  const quarantine = await loadOperationalQuarantine(query);
  const mappings = await loadApprovedBusyCodeMappings(query);
  const catalog = await loadCatalogIdentities(query);
  const catalogBySku = new Map();
  for (const item of catalog) {
    const current = catalogBySku.get(item.itemCode) || [];
    current.push(item);
    catalogBySku.set(item.itemCode, current);
  }
  const rows = preview.rows.map((row) => {
    const itemCode = preserveItemCode(row.itemCode).trim();
    const issues = [...(row.errors || [])];
    if (!itemCode || row.itemCodeOk === false) issues.push("Missing item code");
    if (row.closingQty === null || row.closingQty === undefined || row.closingMissing) issues.push("Missing closing quantity");
    if (!String(row.uom || "").trim()) issues.push("Missing inventory UOM");
    if (row.negativeBusyStock) issues.push("Negative BUSY balance");
    if (row.matchStatus === "duplicate") issues.push("Duplicate item code");
    if (row.matchStatus === "ambiguous") issues.push("Ambiguous mapping");
    const approved = mappings.get(normalizeCatalogIdentity(itemCode));
    let productId = row.productId;
    let variantId = row.variantId;
    let catalogIdentity = null;
    let matchStatus = row.matchStatus;
    if (approved) {
      catalogIdentity = approved.catalogIdentity;
      const match = catalog.find((item) => item.catalogIdentity === approved.catalogIdentity);
      productId = match?.productId || productId;
      variantId = match?.variantId || variantId;
      matchStatus = "mapped";
      for (let index = issues.length - 1; index >= 0; index -= 1) {
        if (/unmatched|missing catalog/i.test(issues[index])) issues.splice(index, 1);
      }
    } else if (matchStatus === "mapped" && productId) {
      catalogIdentity = catalogIdentityKey({ itemCode, productId, variantId });
    } else {
      const matches = catalogBySku.get(itemCode) || [];
      if (matches.length === 1) {
        catalogIdentity = matches[0].catalogIdentity;
        productId = matches[0].productId;
        variantId = matches[0].variantId;
        matchStatus = "mapped";
      } else if (matches.length > 1) {
        matchStatus = "ambiguous";
        issues.push("Ambiguous mapping");
      } else if (matchStatus !== "duplicate") {
        matchStatus = "unmatched";
        issues.push("Missing catalog code");
      }
    }
    const quarantined = (quarantine.quarantinedSkus || []).includes(itemCode)
      || (quarantine.genuineDuplicateSkus || []).includes(itemCode);
    if (quarantined) issues.push("Quarantined identity");
    let conversion = { ok: false, blocked: true, reason: "unmapped", assumedFactorOne: false };
    if (matchStatus === "mapped" && productId && row.closingQty !== null && row.uom) {
      conversion = convertBusyQuantityToInventoryUom(context, {
        productId,
        quantity: row.closingQty,
        uom: row.uom,
      });
      if (!conversion.ok) issues.push(`Missing or unverified conversion: ${conversion.reason}`);
    }
    const accepted = issues.length === 0 && conversion.ok && !quarantined;
    return {
      rowNumber: row.rowNumber,
      itemCode,
      itemName: row.itemName || "",
      closingQty: row.closingQty,
      uom: row.uom,
      matchStatus,
      productId: productId || null,
      variantId: variantId || null,
      catalogIdentity,
      quarantined,
      conversion,
      inventoryQuantity: conversion.ok ? conversion.inventoryQuantity : null,
      inventoryUom: conversion.ok ? conversion.inventoryUom : "",
      assumedFactorOne: false,
      issues: [...new Set(issues)],
      accepted,
    };
  });
  const identityCounts = new Map();
  for (const row of rows) {
    if (!row.catalogIdentity) continue;
    identityCounts.set(row.catalogIdentity, (identityCounts.get(row.catalogIdentity) || 0) + 1);
  }
  for (const row of rows) {
    if (row.catalogIdentity && identityCounts.get(row.catalogIdentity) > 1) {
      row.issues = [...new Set([...(row.issues || []), "Duplicate catalog identity"])];
      row.accepted = false;
      row.matchStatus = "duplicate";
    }
  }
  const accepted = rows.filter((row) => row.accepted);
  const expected = catalog
    .filter((item) => !(quarantine.quarantinedSkus || []).includes(item.itemCode))
    .map((item) => item.catalogIdentity);
  const coverage = classifySnapshotCoverage({
    expectedIdentities: expected,
    acceptedIdentities: accepted.map((row) => row.catalogIdentity),
  });
  const blocking = {
    missingCodes: rows.filter((row) => row.issues.includes("Missing item code") || row.issues.includes("Missing catalog code")).length,
    duplicates: rows.filter((row) => row.issues.includes("Duplicate item code") || row.issues.includes("Duplicate catalog identity")).length,
    negatives: rows.filter((row) => row.issues.includes("Negative BUSY balance")).length,
    ambiguous: rows.filter((row) => row.issues.includes("Ambiguous mapping")).length,
    missingConversions: rows.filter((row) => row.issues.some((issue) => /conversion/i.test(issue))).length,
    missingClosingQty: rows.filter((row) => row.issues.includes("Missing closing quantity")).length,
    missingUom: rows.filter((row) => row.issues.includes("Missing inventory UOM")).length,
    quarantined: rows.filter((row) => row.quarantined).length,
  };
  const approvalBlocked = blocking.duplicates > 0
    || blocking.negatives > 0
    || blocking.ambiguous > 0
    || blocking.missingConversions > 0
    || blocking.missingClosingQty > 0
    || blocking.missingUom > 0
    || !requestedDate;
  return {
    previewOnly: true,
    fileName,
    fileSha256: preview.fileSha256,
    semanticSha256: preview.semanticSha256,
    snapshotDate: requestedDate,
    reportPeriod: preview.reportPeriod,
    coverage: coverage.coverage,
    coverageDetail: coverage,
    genuineWorkbook: preview.genuineStockStatusFormat === true || preview.genuineWorkbookPreviewOnly === true,
    historicalSnapshotsPreserved: true,
    historicalSnapshotsTreatedAsCurrent: false,
    currentBusyStockReadable: false,
    assumedFactorOne: false,
    operationalStockChanged: false,
    websiteStockChanged: false,
    busyPosted: false,
    approvalBlocked,
    blocking,
    summary: {
      totalRows: rows.length,
      accepted: accepted.length,
      rejected: rows.length - accepted.length,
      ...blocking,
    },
    rows,
    actorId: admin?.id || null,
  };
}

export async function stageVerifiedBusySnapshot(query, payload = {}, admin = null) {
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "BVS-MUTATE-LOCK", async () => {
    const preview = await previewVerifiedBusySnapshot(query, payload, admin);
    const syncRef = `BVS-${String(preview.fileSha256).slice(0, 36)}`;
    const existing = await existingSnapshotHashes(query);
    if (existing.some((row) => (
      row.sync_ref === syncRef
      || row.payload.fileSha256 === preview.fileSha256
      || row.payload.semanticSha256 === preview.semanticSha256
    ))) {
      throw httpError("This BUSY snapshot was already imported", 409);
    }
    let insert;
    try {
      insert = await query(
        `INSERT INTO inventory_sheet_sync_history
          (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
         VALUES (?, 'busy-verified-snapshot', 'busy_verified_snapshot', ?, ?, ?, ?, 'busy_snapshot_staged', 1, ?, ?)`,
        [
          syncRef,
          preview.rows.length,
          preview.summary.accepted,
          preview.summary.rejected,
          preview.coverageDetail.missingCount,
          admin?.id || null,
          JSON.stringify({
            kind: "busy_verified_snapshot",
            fileName: preview.fileName,
            fileSha256: preview.fileSha256,
            semanticSha256: preview.semanticSha256,
            snapshotDate: preview.snapshotDate,
            coverage: preview.coverage,
            coverageDetail: preview.coverageDetail,
            blocking: preview.blocking,
            approvalBlocked: preview.approvalBlocked,
            historicalSnapshotsPreserved: true,
            historicalSnapshotsTreatedAsCurrent: false,
            operationalStockChanged: false,
            websiteStockChanged: false,
            busyPosted: false,
            assumedFactorOne: false,
            audit: [{ action: "stage", actorId: admin?.id || null, at: new Date().toISOString() }],
          }),
        ]
      );
    } catch (error) {
      if (error?.code === "ER_DUP_ENTRY" || error?.errno === 1062) {
        throw httpError("This BUSY snapshot was already imported", 409);
      }
      throw error;
    }
    try {
      for (const row of preview.rows) {
        const identity = String(row.catalogIdentity || `busy:${row.itemCode}:${row.rowNumber}`).slice(0, 160);
        await query(
          `INSERT INTO inventory_sheet_row_versions
            (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
           VALUES (?, 'busy_verified_snapshot', ?, 1, ?, ?)`,
          [syncRef, identity, sha256(JSON.stringify(row)), JSON.stringify(row)]
        );
      }
    } catch (error) {
      await query("DELETE FROM inventory_sheet_row_versions WHERE spreadsheet_id = ? AND worksheet_key = 'busy_verified_snapshot'", [syncRef]).catch(() => {});
      await query("DELETE FROM inventory_sheet_sync_history WHERE id = ? AND sync_ref = ?", [insert.insertId, syncRef]).catch(() => {});
      throw error;
    }
    return loadVerifiedBusySnapshot(query, insert.insertId);
  });
}

export async function loadVerifiedBusySnapshot(query, snapshotId = null) {
  await requirePersistence(query);
  const session = snapshotId
    ? (await query("SELECT * FROM inventory_sheet_sync_history WHERE id = ? AND worksheet_key = 'busy_verified_snapshot' LIMIT 1", [snapshotId]))[0]
    : (await query("SELECT * FROM inventory_sheet_sync_history WHERE worksheet_key = 'busy_verified_snapshot' ORDER BY id DESC LIMIT 1"))[0];
  if (!session) return { snapshot: null, rows: [], audit: [] };
  const payload = parseJson(session.error_json);
  const rows = await query(
    "SELECT payload_json FROM inventory_sheet_row_versions WHERE spreadsheet_id = ? AND worksheet_key = 'busy_verified_snapshot' ORDER BY id",
    [session.sync_ref]
  );
  return {
    snapshot: {
      id: session.id,
      snapshotRef: session.sync_ref,
      status: session.status,
      createdAt: session.created_at,
      snapshotDate: payload.snapshotDate,
      coverage: payload.coverage,
      coverageDetail: payload.coverageDetail,
      blocking: payload.blocking,
      approvalBlocked: payload.approvalBlocked,
      fileName: payload.fileName,
      fileSha256: payload.fileSha256,
      approved: session.status === "busy_snapshot_approved",
      historicalSnapshotsPreserved: true,
      historicalSnapshotsTreatedAsCurrent: false,
      operationalStockChanged: false,
      websiteStockChanged: false,
      busyPosted: false,
    },
    rows: rows.map((row) => parseJson(row.payload_json)),
    audit: payload.audit || [],
  };
}

export async function approveVerifiedBusySnapshot(query, admin, snapshotId) {
  requireApprover(admin);
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "BVS-MUTATE-LOCK", () => approveVerifiedBusySnapshotUnlocked(query, admin, snapshotId));
}

async function approveVerifiedBusySnapshotUnlocked(query, admin, snapshotId) {
  const loaded = await loadVerifiedBusySnapshot(query, snapshotId);
  if (!loaded.snapshot) throw httpError("Verified BUSY snapshot was not found", 404);
  if (loaded.snapshot.status !== "busy_snapshot_staged") {
    throw httpError("Only a staged BUSY snapshot can be approved", 409);
  }
  if (loaded.snapshot.approvalBlocked) {
    throw httpError("BUSY snapshot has blocking exceptions and cannot become current verified evidence", 409);
  }
  const newer = await query(
    `SELECT id FROM inventory_sheet_sync_history
      WHERE worksheet_key = 'busy_verified_snapshot'
        AND id > ?
        AND status IN ('busy_snapshot_staged', 'busy_snapshot_approved', 'busy_snapshot_approving')
      LIMIT 1`,
    [loaded.snapshot.id]
  );
  if (newer[0]) throw httpError("A newer BUSY snapshot exists; this staged snapshot is stale", 409);

  const claimed = await query(
    "UPDATE inventory_sheet_sync_history SET status = 'busy_snapshot_approving' WHERE id = ? AND status = 'busy_snapshot_staged'",
    [loaded.snapshot.id]
  );
  if (Number(claimed?.affectedRows || 0) !== 1) throw httpError("BUSY snapshot changed during approval", 409);

  const previous = await query(
    "SELECT id, error_json FROM inventory_sheet_sync_history WHERE worksheet_key = 'busy_verified_snapshot' AND status = 'busy_snapshot_approved'"
  );
  const superseded = [];
  try {
    for (const row of previous) {
      const previousPayload = parseJson(row.error_json);
      previousPayload.supersededBy = loaded.snapshot.id;
      previousPayload.audit = [...(previousPayload.audit || []), { action: "supersede", actorId: admin?.id || null, at: new Date().toISOString() }];
      const supersededUpdate = await query(
        "UPDATE inventory_sheet_sync_history SET status = 'busy_snapshot_superseded', error_json = ? WHERE id = ? AND status = 'busy_snapshot_approved'",
        [JSON.stringify(previousPayload), row.id]
      );
      if (Number(supersededUpdate?.affectedRows || 0) !== 1) {
        throw httpError("BUSY snapshot changed during approval", 409);
      }
      superseded.push({ id: row.id, error_json: row.error_json });
    }
    const current = await query(
      "SELECT error_json FROM inventory_sheet_sync_history WHERE id = ? LIMIT 1",
      [loaded.snapshot.id]
    );
    const payload = parseJson(current[0]?.error_json);
    payload.audit = [...(payload.audit || []), { action: "approve", actorId: admin?.id || null, at: new Date().toISOString() }];
    payload.currentVerifiedBusyEvidence = true;
    payload.historicalSnapshotsTreatedAsCurrent = false;
    payload.operationalStockChanged = false;
    payload.websiteStockChanged = false;
    payload.busyPosted = false;
    const updated = await query(
      "UPDATE inventory_sheet_sync_history SET status = 'busy_snapshot_approved', actor_id = ?, error_json = ? WHERE id = ? AND status = 'busy_snapshot_approving'",
      [admin?.id || null, JSON.stringify(payload), loaded.snapshot.id]
    );
    if (Number(updated?.affectedRows || 0) !== 1) throw httpError("BUSY snapshot changed during approval", 409);
    return loadVerifiedBusySnapshot(query, loaded.snapshot.id);
  } catch (error) {
    for (const row of superseded) {
      await query(
        "UPDATE inventory_sheet_sync_history SET status = 'busy_snapshot_approved', error_json = ? WHERE id = ?",
        [row.error_json, row.id]
      ).catch(() => {});
    }
    await query(
      "UPDATE inventory_sheet_sync_history SET status = 'busy_snapshot_staged' WHERE id = ? AND status = 'busy_snapshot_approving'",
      [loaded.snapshot.id]
    ).catch(() => {});
    throw error;
  }
}

export async function listVerifiedBusySnapshots(query) {
  if (!(await sheetPersistenceReady(query))) return [];
  const rows = await query(
    "SELECT id, sync_ref, status, error_json, created_at, actor_id FROM inventory_sheet_sync_history WHERE worksheet_key = 'busy_verified_snapshot' ORDER BY id DESC LIMIT 50"
  ).catch(() => []);
  return rows.map((row) => {
    const payload = parseJson(row.error_json);
    return {
      id: row.id,
      snapshotRef: row.sync_ref,
      status: row.status,
      createdAt: row.created_at,
      actorId: row.actor_id,
      snapshotDate: payload.snapshotDate,
      coverage: payload.coverage,
      fileName: payload.fileName,
      approvalBlocked: payload.approvalBlocked,
      audit: payload.audit || [],
      historicalSnapshotsPreserved: true,
    };
  });
}

export async function loadApprovedVerifiedBusySnapshot(query) {
  if (!(await sheetPersistenceReady(query))) {
    return { currentBusyStockReadable: false, snapshot: null, byIdentity: new Map(), byProduct: new Map() };
  }
  const rows = await query(
    "SELECT * FROM inventory_sheet_sync_history WHERE worksheet_key = 'busy_verified_snapshot' AND status = 'busy_snapshot_approved' ORDER BY id DESC LIMIT 1"
  ).catch(() => []);
  if (!rows[0]) {
    return {
      currentBusyStockReadable: false,
      snapshot: null,
      byIdentity: new Map(),
      byProduct: new Map(),
      historicalSnapshotsTreatedAsCurrent: false,
    };
  }
  const loaded = await loadVerifiedBusySnapshot(query, rows[0].id);
  const byIdentity = new Map();
  const byProduct = new Map();
  for (const row of loaded.rows.filter((item) => item.accepted && item.inventoryQuantity !== null)) {
    byIdentity.set(row.catalogIdentity, row);
    if (row.productId && !row.variantId) byProduct.set(Number(row.productId), row);
  }
  return {
    currentBusyStockReadable: true,
    snapshot: loaded.snapshot,
    byIdentity,
    byProduct,
    historicalSnapshotsTreatedAsCurrent: false,
    coverage: loaded.snapshot.coverage,
    snapshotDate: loaded.snapshot.snapshotDate,
  };
}

export function snapshotReportRows(loaded) {
  return (loaded.rows || []).map((row) => ({
    item_code: row.itemCode,
    catalog_identity: row.catalogIdentity || "",
    closing_qty: row.closingQty,
    uom: row.uom,
    inventory_qty: row.inventoryQuantity,
    inventory_uom: row.inventoryUom,
    status: row.accepted ? "accepted" : "rejected",
    issues: (row.issues || []).join("; "),
  }));
}

export async function listPostSnapshotMovements(query, snapshotDate) {
  const cutoff = dateOnly(snapshotDate);
  if (!cutoff) return { laterMovements: [], includedAlreadyInSnapshot: true, tablesPresent: false };
  const tables = await query(
    "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('accounting_vouchers', 'busy_purchase_register', 'busy_sales_register')"
  ).catch(() => []);
  const names = new Set(tables.map((row) => row.name));
  const laterMovements = [];
  if (names.has("accounting_vouchers")) {
    const columns = await query(
      "SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'accounting_vouchers'"
    ).catch(() => []);
    const dateColumn = columns.map((row) => row.name).find((name) => ["voucher_date", "txn_date", "dated", "created_at"].includes(name));
    if (dateColumn) {
      const vouchers = await query(
        `SELECT id, ${dateColumn} AS movement_date FROM accounting_vouchers WHERE DATE(${dateColumn}) > ? LIMIT 50`,
        [cutoff]
      ).catch(() => []);
      for (const voucher of vouchers) {
        laterMovements.push({ source: "accounting_vouchers", id: voucher.id, date: dateOnly(voucher.movement_date) });
      }
    }
  }
  return {
    laterMovements,
    includedAlreadyInSnapshot: true,
    purchaseSalesAddedAgain: false,
    tablesPresent: names.size > 0,
  };
}

export function cutoffCompatible(left, right) {
  const a = dateOnly(left);
  const b = dateOnly(right);
  return Boolean(a && b && a === b);
}

export { dateOnly };
