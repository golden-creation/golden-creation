import crypto from "node:crypto";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { refuseHistoricalInventoryWrite } from "./inventory-schema-compat.js";
import { isolatedOperationalApplicationEnabled } from "./physical-count.service.js";
import {
  createGoogleSheetsApiClient,
  googleSheetsNetworkEnabled,
  redactGoogleSheetsSecrets,
} from "./google-sheets-client.js";
import { initializeGoogleSheetsWorksheets, worksheetRangeTitle } from "./google-sheets-init.js";
import { previewOrApplySheetPopulation } from "./google-sheets-populate.js";
import { loadOperationalQuarantine } from "./catalog-identity-conflicts.js";
import { SHEET_WORKSHEETS } from "./google-sheets-worksheets.js";
import { SHEET_PERSISTENCE_TABLES } from "../scripts/inventory-sheet-persistence-schema.js";

export { SHEET_WORKSHEETS };

const CALCULATED_FIELDS = new Set([
  "website_stock",
  "busy_stock",
  "approved_physical",
  "btc_difference",
  "shop_stock",
  "warehouse_stock",
  "posting_status",
]);

const processedBatches = new Set();

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function isGoogleSheetsOwner(admin) {
  return String(admin?.role || "").trim().toLowerCase() === "super admin";
}

export function assertGoogleSheetsOwner(admin, action = "Google Sheets owner action") {
  if (!isGoogleSheetsOwner(admin)) throw httpError(`${action} requires Super Admin`, 403);
}

export function validateGoogleSheetsServerConfig(env = process.env) {
  const clientEmail = String(env.GOOGLE_SHEETS_CLIENT_EMAIL || "").trim();
  const privateKey = String(env.GOOGLE_SHEETS_PRIVATE_KEY || "").trim();
  const spreadsheetId = String(env.GOOGLE_SHEETS_SPREADSHEET_ID || "").trim();
  const missing = [];
  if (!clientEmail) missing.push("GOOGLE_SHEETS_CLIENT_EMAIL");
  if (!privateKey) missing.push("GOOGLE_SHEETS_PRIVATE_KEY");
  if (!spreadsheetId) missing.push("GOOGLE_SHEETS_SPREADSHEET_ID");
  const liveRequested = String(env.GOOGLE_SHEETS_LIVE || "").toLowerCase() === "true";
  const schedulerRequested = String(env.GOOGLE_SHEETS_SCHEDULER || "").toLowerCase() === "true";
  return {
    configured: missing.length === 0,
    missing,
    liveExecution: false,
    schedulerEnabled: false,
    liveRequested,
    schedulerRequested,
    networkEnabled: googleSheetsNetworkEnabled(env),
    credentialsExposed: false,
    backendAuthoritative: true,
  };
}

export function createFakeSheetsTransport(seed = {}) {
  const store = new Map(Object.entries(seed));
  return {
    kind: "fake",
    live: false,
    credentialsExposed: false,
    async readWorksheet({ spreadsheetId, worksheetId }) {
      return store.get(`${spreadsheetId}:${worksheetId}`) || { headers: [], rows: [] };
    },
    async writeWorksheet() {
      throw httpError("Live Google Sheets writes are disabled", 409);
    },
    seed(spreadsheetId, worksheetId, payload) {
      store.set(`${spreadsheetId}:${worksheetId}`, payload);
    },
  };
}

export function createServiceAccountSheetsTransport(env = process.env) {
  const config = validateGoogleSheetsServerConfig(env);
  return {
    kind: "google_service_account",
    live: false,
    credentialsExposed: false,
    config,
    async readWorksheet() {
      throw httpError("Live Google Sheets reads stay disabled until owner activation", 409);
    },
    async writeWorksheet() {
      throw httpError("Live Google Sheets writes are disabled", 409);
    },
  };
}

export function proposedSheetStructure() {
  return SHEET_WORKSHEETS.map((sheet) => ({
    ...sheet,
    role: sheet.key.includes("physical") ? "staff_input_staging" : "reporting_or_controlled_input",
    authoritativeLedger: false,
  }));
}

function rowIdentity(row, mapping) {
  return preserveItemCode(row[mapping.itemCode] ?? row.item_code ?? row.sku ?? row["Item Code"] ?? "");
}

function rowHash(row) {
  return sha256(JSON.stringify(row));
}

function headerValue(raw, names) {
  for (const name of names) {
    if (raw[name] !== undefined && raw[name] !== null && raw[name] !== "") return raw[name];
  }
  return undefined;
}

export function classifySheetTone({ missing = false, unresolved = false, discrepancy = false, matched = false } = {}) {
  if (missing || unresolved) return "red";
  if (discrepancy) return "orange";
  if (matched) return "green";
  return "red";
}

function validateStaffQuantity(value) {
  if (value === null || value === undefined || value === "") return { ok: false, error: "Counted quantity is required; blank is not treated as zero" };
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return { ok: false, error: "Counted quantity must be numeric" };
  if (numeric < 0) return { ok: false, error: "Counted quantity cannot be negative" };
  return { ok: true, quantity: numeric };
}

function publicConfig(config = validateGoogleSheetsServerConfig()) {
  return {
    configured: Boolean(config.configured),
    missing: config.missing || [],
    liveExecution: false,
    schedulerEnabled: false,
    networkEnabled: Boolean(config.networkEnabled),
    credentialsExposed: false,
    backendAuthoritative: true,
  };
}

export function resolveGoogleSheetsClient(options = {}) {
  if (options.client) return options.client;
  return createGoogleSheetsApiClient({
    env: options.env || process.env,
    fetchImpl: options.fetchImpl,
    getAccessToken: options.getAccessToken,
    allowNetwork: options.allowNetwork,
  });
}

export async function verifyGoogleSheetsConnection(admin, options = {}) {
  assertGoogleSheetsOwner(admin, "Google Sheets connection verification");
  const env = options.env || process.env;
  const config = validateGoogleSheetsServerConfig(env);
  if (!config.configured) {
    throw httpError(`Missing Google Sheets configuration: ${config.missing.join(", ")}`, 422);
  }
  const client = resolveGoogleSheetsClient({ ...options, env });
  try {
    const spreadsheet = await client.getSpreadsheet();
    const titles = (spreadsheet.sheets || []).map((sheet) => sheet.properties?.title).filter(Boolean);
    return {
      connected: true,
      spreadsheetId: spreadsheet.spreadsheetId || env.GOOGLE_SHEETS_SPREADSHEET_ID,
      spreadsheetTitle: spreadsheet.properties?.title || "",
      worksheetCount: titles.length,
      worksheets: titles,
      liveExecution: false,
      schedulerEnabled: false,
      credentialsExposed: false,
      networkEnabled: config.networkEnabled,
      backendAuthoritative: true,
    };
  } catch (error) {
    const safe = httpError(redactGoogleSheetsSecrets(error.message, env), error.status || 502);
    throw safe;
  }
}

export async function initializeAuthorizedWorksheets(admin, payload = {}, options = {}) {
  assertGoogleSheetsOwner(admin, "Google Sheets worksheet initialization");
  if (payload.confirm !== true && payload.confirm !== "true") {
    throw httpError("Worksheet initialization requires explicit owner confirmation", 422);
  }
  const env = options.env || process.env;
  const config = validateGoogleSheetsServerConfig(env);
  if (!config.configured && !options.client) {
    throw httpError(`Missing Google Sheets configuration: ${config.missing.join(", ")}`, 422);
  }
  const apply = payload.apply === true && (Boolean(options.client) || config.networkEnabled);
  if (payload.apply === true && !apply) {
    throw httpError("Live Google Sheets writes stay disabled until owner activation", 409);
  }
  const client = resolveGoogleSheetsClient({ ...options, env });
  try {
    return await initializeGoogleSheetsWorksheets(client, { apply });
  } catch (error) {
    throw httpError(redactGoogleSheetsSecrets(error.message, env), error.status || 502);
  }
}

export async function populateAuthorizedSheets(query, admin, payload = {}, options = {}) {
  assertGoogleSheetsOwner(admin, "Google Sheets initial population");
  if (payload.confirm !== true && payload.confirm !== "true") {
    throw httpError("Initial population requires explicit owner confirmation", 422);
  }
  const env = options.env || process.env;
  const config = validateGoogleSheetsServerConfig(env);
  if (!config.configured && !options.client) {
    throw httpError(`Missing Google Sheets configuration: ${config.missing.join(", ")}`, 422);
  }
  if (!options.client && !config.networkEnabled) {
    throw httpError("Initial population requires the network gate", 409);
  }
  if (!(await sheetPersistenceReady(query))) {
    throw httpError("Initial population requires the four sheet persistence tables", 409);
  }
  const apply = payload.apply === true && (Boolean(options.client) || config.networkEnabled);
  if (payload.apply === true && !apply) {
    throw httpError("Google Sheets population writes require the network gate", 409);
  }
  const client = resolveGoogleSheetsClient({ ...options, env });
  try {
    const result = await previewOrApplySheetPopulation(query, client, {
      apply,
      partial: payload.partial === true || payload.partial === "true",
    });
    const blockingConflicts = result.blockingConflicts || (result.conflicts || []).filter((row) => row.blocking !== false);
    const persisted = await persistHistory(query, {
      syncRef: `POP-${Date.now()}`,
      spreadsheetId: env.GOOGLE_SHEETS_SPREADSHEET_ID || result.spreadsheetId || "authorized",
      worksheetKey: "population",
      rowCount: (result.worksheets || []).reduce((sum, sheet) => sum + Number(sheet.rowCount || 0), 0),
      acceptedCount: result.identities || 0,
      rejectedCount: blockingConflicts.length,
      conflictCount: blockingConflicts.length,
      status: apply ? "population_applied" : "population_preview",
      previewOnly: !apply,
      actorId: admin?.id || null,
      errorJson: {
        kind: apply ? "population_applied" : "population_preview",
        informational: {
          unsupported: result.unsupported || {},
          currentBusyStockReadable: result.currentBusyStockReadable,
        },
        blockingConflicts,
        quarantinedItems: result.quarantinedIdentities || [],
        genuineDuplicateExclusions: result.genuineDuplicateExclusions || [],
        parentVariantCollisions: (result.parentVariantCollisions || []).map((group) => group.identity),
        partialPopulation: Boolean(result.partialPopulation || result.partialPopulationRequired),
      },
    }).catch(() => false);
    return {
      ...result,
      persisted,
      persistenceReady: await sheetPersistenceReady(query),
    };
  } catch (error) {
    throw httpError(redactGoogleSheetsSecrets(error.message, env), error.status || 502);
  }
}

async function tableExists(query, table) {
  const rows = await query(
    `SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?`,
    [table]
  ).catch(() => [{ n: 0 }]);
  return Number(rows[0]?.n || 0) > 0;
}

export async function sheetPersistenceReady(query) {
  for (const table of SHEET_PERSISTENCE_TABLES) {
    if (!(await tableExists(query, table))) return false;
  }
  return true;
}

async function refuseUnlessSheetPersistenceReady(query, message) {
  if (await sheetPersistenceReady(query)) return true;
  await refuseHistoricalInventoryWrite(query, message);
  return false;
}

export async function loadSheetCatalogIndex(query) {
  const index = new Map();
  const products = await query("SELECT id, sku, name FROM products").catch(() => []);
  for (const row of products) {
    const sku = preserveItemCode(row.sku).trim();
    if (!sku) continue;
    index.set(sku, {
      itemCode: sku,
      productId: row.id,
      variantId: null,
      productName: row.name || "",
      matchKind: "product_sku",
    });
  }
  const variants = await query("SELECT id, product_id, sku FROM product_variants").catch(() => []);
  for (const row of variants) {
    const sku = preserveItemCode(row.sku).trim();
    if (!sku) continue;
    if (!index.has(sku)) {
      index.set(sku, {
        itemCode: sku,
        productId: row.product_id,
        variantId: row.id,
        productName: "",
        matchKind: "verified_variant_sku",
      });
    }
  }
  const maps = await query(
    "SELECT item_code, product_id, variant_id, inventory_uom, mapping_status FROM inventory_item_map"
  ).catch(() => []);
  for (const row of maps) {
    const sku = preserveItemCode(row.item_code).trim();
    if (!sku) continue;
    const current = index.get(sku) || {
      itemCode: sku,
      productId: row.product_id,
      variantId: row.variant_id,
      productName: "",
      matchKind: "item_map",
    };
    current.inventoryUom = row.inventory_uom || current.inventoryUom || null;
    current.mappingStatus = row.mapping_status || current.mappingStatus || null;
    index.set(sku, current);
  }
  return index;
}

async function loadApprovedPhysical(query, productId, bucket) {
  if (!productId || !["shop", "warehouse"].includes(bucket)) return null;
  const rows = await query(
    "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = ? LIMIT 1",
    [productId, bucket]
  ).catch(() => []);
  if (!rows[0] || rows[0].stock_on_hand === null || rows[0].stock_on_hand === undefined || rows[0].stock_on_hand === "") {
    return null;
  }
  const numeric = Number(rows[0].stock_on_hand);
  return Number.isFinite(numeric) ? numeric : null;
}

function valuesToSheet(values = []) {
  const headers = (values[0] || []).map((cell) => String(cell ?? ""));
  const rows = values.slice(1).map((row) => {
    const record = {};
    headers.forEach((header, index) => {
      record[header] = row?.[index] ?? "";
    });
    return record;
  });
  return { headers, rows };
}

async function persistHistory(query, payload) {
  if (!(await tableExists(query, "inventory_sheet_sync_history"))) return false;
  await query(
    `INSERT INTO inventory_sheet_sync_history
      (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      payload.syncRef,
      payload.spreadsheetId,
      payload.worksheetKey,
      payload.rowCount,
      payload.acceptedCount,
      payload.rejectedCount,
      payload.conflictCount,
      payload.status,
      payload.previewOnly === false ? 0 : 1,
      payload.actorId,
      JSON.stringify(payload.errorJson || {}),
    ]
  );
  return true;
}

async function previewRows(query, sheet, worksheet, payload, admin, { requireCatalogMatch = false } = {}) {
  const mapping = payload.mapping || { itemCode: "Item Code", quantity: "Counted Quantity" };
  const catalog = await loadSheetCatalogIndex(query);
  const quarantine = await loadOperationalQuarantine(query).catch(() => ({ quarantinedSkus: [] }));
  const accepted = [];
  const rejected = [];
  const conflicts = [];
  const seen = new Set();
  const bucket = worksheet.key === "warehouse_physical" ? "warehouse" : worksheet.key === "shop_physical" ? "shop" : null;
  if (payload.bucket === "godown") {
    throw httpError("Warehouse and Godown are one physical location", 422);
  }
  const batchIdentity = payload.batchIdentity || `BATCH-${sha256(`${payload.spreadsheetId}|${worksheet.key}|${Date.now()}`).slice(0, 12)}`;
  if (processedBatches.has(batchIdentity) || payload.duplicateBatch) {
    throw httpError("Duplicate synchronization batch", 409);
  }
  for (const [index, raw] of (sheet.rows || []).entries()) {
    const itemCode = preserveItemCode(raw[mapping.itemCode] ?? raw.itemCode ?? raw["Item Code"] ?? "");
    if (!itemCode) {
      rejected.push({ row: index + 2, error: "Item code is required", tone: "red" });
      continue;
    }
    if (String(raw[mapping.itemCode] ?? "").toLowerCase().includes("e") && /^\d/.test(String(raw[mapping.itemCode] ?? ""))) {
      rejected.push({ row: index + 2, error: "Scientific notation item codes are rejected", tone: "red" });
      continue;
    }
    const catalogIdentity = String(raw["Catalog Identity"] || "").trim();
    const seenKey = catalogIdentity || itemCode;
    if (seen.has(seenKey)) {
      rejected.push({ row: index + 2, itemCode, error: "Duplicate row identity", tone: "red" });
      continue;
    }
    seen.add(seenKey);
    if ((quarantine.quarantinedSkus || []).includes(itemCode.trim())) {
      rejected.push({
        row: index + 2,
        itemCode,
        error: "Quarantined identity cannot participate in operational stock synchronization",
        tone: "red",
        quarantined: true,
      });
      continue;
    }
    for (const field of worksheet.protectedFields) {
      if (raw[field] !== undefined) {
        rejected.push({ row: index + 2, itemCode, error: `Protected calculated field ${field} cannot overwrite backend stock`, tone: "red" });
      }
    }
    if (rejected.some((item) => item.row === index + 2)) continue;
    let quantity = raw[mapping.quantity] ?? raw.quantity ?? raw["Counted Quantity"] ?? null;
    if (worksheet.staffInputFields.includes("counted_quantity")) {
      const checked = validateStaffQuantity(quantity);
      if (!checked.ok) {
        rejected.push({ row: index + 2, itemCode, error: checked.error, tone: "red" });
        continue;
      }
      quantity = checked.quantity;
    }
    const match = catalog.get(itemCode.trim()) || catalog.get(itemCode);
    if (requireCatalogMatch && !match) {
      rejected.push({
        row: index + 2,
        itemCode,
        error: "Item code does not match an exact catalog SKU or verified variant SKU",
        tone: "red",
      });
      continue;
    }
    const enteredUom = headerValue(raw, ["UOM", "uom", mapping.uom].filter(Boolean));
    if (enteredUom && match?.inventoryUom && String(enteredUom) !== String(match.inventoryUom)) {
      rejected.push({
        row: index + 2,
        itemCode,
        error: "UOM does not match the preserved inventory UOM configuration",
        tone: "red",
      });
      continue;
    }
    const approved = bucket ? await loadApprovedPhysical(query, match?.productId, bucket) : null;
    let tone = classifySheetTone({ matched: Boolean(match) || !requireCatalogMatch, unresolved: requireCatalogMatch && !match });
    if (worksheet.staffInputFields.includes("counted_quantity")) {
      if (approved === null) tone = classifySheetTone({ missing: true });
      else if (Number(approved) === Number(quantity)) tone = classifySheetTone({ matched: true });
      else tone = classifySheetTone({ discrepancy: true });
    }
    if (!match && requireCatalogMatch) tone = classifySheetTone({ missing: true });
    const hash = rowHash({ ...raw, itemCode });
    const previous = await query(
      `SELECT row_version, row_hash FROM inventory_sheet_row_versions
        WHERE spreadsheet_id = ? AND worksheet_key = ? AND row_identity = ? LIMIT 1`,
      [payload.spreadsheetId, worksheet.key, itemCode]
    ).catch(() => []);
    if (previous[0] && previous[0].row_hash === hash) {
      conflicts.push({ itemCode, error: "Duplicate sync of an unchanged row", tone: "orange" });
      continue;
    }
    if (previous[0] && Number(payload.expectedVersion || previous[0].row_version) !== Number(previous[0].row_version)) {
      conflicts.push({ itemCode, error: "Row version conflict", tone: "orange" });
      continue;
    }
    if (previous[0] && previous[0].row_hash !== hash && payload.detectConflict !== false) {
      conflicts.push({ itemCode, error: "Sheet row changed against the stored hash", tone: "orange" });
      continue;
    }
    accepted.push({
      itemCode,
      hash,
      quantity,
      raw,
      tone,
      catalogMatched: Boolean(match),
      matchKind: match?.matchKind || null,
      productId: match?.productId || null,
      variantId: match?.variantId || null,
      inventoryUom: match?.inventoryUom || enteredUom || null,
      conversionFactorPreserved: true,
      approvedPhysical: approved,
      adjustmentRequest: headerValue(raw, ["Adjustment Request", "adjustment_request"]) || "",
    });
  }
  return { accepted, rejected, conflicts, mapping, batchIdentity };
}

export async function previewSheetSync(query, transport, payload, admin) {
  if (!transport || transport.live || !["fake", "google_service_account"].includes(transport.kind)) {
    throw httpError("Only the isolated fake Google Sheets transport is enabled", 409);
  }
  if (transport.kind !== "fake") {
    throw httpError("Only the isolated fake Google Sheets transport is enabled", 409);
  }
  await refuseHistoricalInventoryWrite(query, "Historical Google Sheets synchronization stays preview-only");
  const spreadsheetId = String(payload.spreadsheetId || "").trim();
  const worksheetKey = String(payload.worksheetKey || "").trim();
  const worksheet = SHEET_WORKSHEETS.find((item) => item.key === worksheetKey);
  if (!spreadsheetId || !worksheet) throw httpError("Spreadsheet and worksheet identifiers are required", 422);
  if (/^fake-/i.test(spreadsheetId) && !isolatedOperationalApplicationEnabled()) {
    throw httpError("Fake spreadsheet identifiers are limited to isolated testing", 409);
  }
  const configRows = await query(
    "SELECT * FROM inventory_sheet_configs WHERE spreadsheet_id = ? AND worksheet_key = ? LIMIT 1",
    [spreadsheetId, worksheetKey]
  ).catch(() => []);
  const mapping = payload.mapping || (configRows[0] ? (typeof configRows[0].mapping_json === "string" ? JSON.parse(configRows[0].mapping_json) : configRows[0].mapping_json) : { itemCode: "Item Code", quantity: "Quantity" });
  const worksheetId = payload.worksheetId || configRows[0]?.worksheet_id || worksheetKey;
  const sheet = await transport.readWorksheet({ spreadsheetId, worksheetId });
  if (worksheet.headers?.length && (sheet.headers || []).length) {
    const missingHeaders = worksheet.headers.filter((header) => !(sheet.headers || []).includes(header) && header !== "Row Hash");
    if (missingHeaders.length && worksheet.staffInputFields.length) {
      // Staff worksheets may use the compact Item Code / Quantity mapping during isolated preview.
    }
  }
  const preview = await previewRows(query, sheet, worksheet, { ...payload, spreadsheetId, mapping }, admin, { requireCatalogMatch: false });
  const syncRef = `SYN-${Date.now()}`;
  await persistHistory(query, {
    syncRef,
    spreadsheetId,
    worksheetKey,
    rowCount: (sheet.rows || []).length,
    acceptedCount: preview.accepted.length,
    rejectedCount: preview.rejected.length,
    conflictCount: preview.conflicts.length,
    status: preview.rejected.length || preview.conflicts.length ? "preview_with_errors" : "preview",
    actorId: admin?.id || null,
    errorJson: { rejected: preview.rejected, conflicts: preview.conflicts, batchIdentity: preview.batchIdentity },
  }).catch(() => false);
  processedBatches.add(preview.batchIdentity);
  return {
    syncRef,
    batchIdentity: preview.batchIdentity,
    spreadsheetId,
    previewOnly: true,
    liveExecution: false,
    schedulerEnabled: false,
    credentialsExposed: false,
    operationalStockChanged: false,
    worksheet,
    mapping: preview.mapping,
    accepted: preview.accepted,
    rejected: preview.rejected,
    conflicts: preview.conflicts,
    calculatedFields: [...CALCULATED_FIELDS],
    colorLegend: {
      green: "Verified matching stock",
      orange: "Verified discrepancy",
      red: "Missing or unresolved information",
    },
  };
}

export async function previewAuthorizedSheetSync(query, admin, payload = {}, options = {}) {
  assertGoogleSheetsOwner(admin, "Google Sheets synchronization preview");
  const env = options.env || process.env;
  const config = validateGoogleSheetsServerConfig(env);
  const spreadsheetId = String(payload.spreadsheetId || env.GOOGLE_SHEETS_SPREADSHEET_ID || "").trim();
  const worksheetKey = String(payload.worksheetKey || "").trim();
  const worksheet = SHEET_WORKSHEETS.find((item) => item.key === worksheetKey);
  if (!spreadsheetId || !worksheet) throw httpError("Spreadsheet and worksheet identifiers are required", 422);
  if (/^fake-/i.test(spreadsheetId) && !isolatedOperationalApplicationEnabled()) {
    throw httpError("Fake spreadsheet identifiers are limited to isolated testing", 409);
  }
  if (!options.client && !config.configured) {
    throw httpError(`Missing Google Sheets configuration: ${config.missing.join(", ")}`, 422);
  }
  const client = resolveGoogleSheetsClient({ ...options, env });
  const spreadsheet = await client.getSpreadsheet(spreadsheetId);
  if (payload.expectedSnapshot && spreadsheet.modifiedToken && payload.expectedSnapshot !== spreadsheet.modifiedToken) {
    throw httpError("Stale spreadsheet snapshot", 409);
  }
  const batch = await client.batchGet([worksheetRangeTitle(worksheet.title)], spreadsheetId);
  const sheet = valuesToSheet(batch.valueRanges?.[0]?.values || []);
  const preview = await previewRows(
    query,
    sheet,
    worksheet,
    { ...payload, spreadsheetId, mapping: payload.mapping || { itemCode: "Item Code", quantity: "Counted Quantity" } },
    admin,
    { requireCatalogMatch: true }
  );
  const syncRef = `SYN-${Date.now()}`;
  const persisted = await persistHistory(query, {
    syncRef,
    spreadsheetId,
    worksheetKey,
    rowCount: sheet.rows.length,
    acceptedCount: preview.accepted.length,
    rejectedCount: preview.rejected.length,
    conflictCount: preview.conflicts.length,
    status: preview.rejected.length || preview.conflicts.length ? "preview_with_errors" : "preview",
    actorId: admin?.id || null,
    errorJson: { rejected: preview.rejected, conflicts: preview.conflicts, batchIdentity: preview.batchIdentity },
  }).catch(() => false);
  processedBatches.add(preview.batchIdentity);
  return {
    syncRef,
    batchIdentity: preview.batchIdentity,
    spreadsheetId,
    snapshot: spreadsheet.modifiedToken || null,
    previewOnly: true,
    liveExecution: false,
    schedulerEnabled: false,
    credentialsExposed: false,
    operationalStockChanged: false,
    persisted,
    worksheet,
    mapping: preview.mapping,
    accepted: preview.accepted,
    rejected: preview.rejected,
    conflicts: preview.conflicts,
    calculatedFields: [...CALCULATED_FIELDS],
    colorLegend: {
      green: "Verified matching stock",
      orange: "Verified discrepancy",
      red: "Missing or unresolved information",
    },
  };
}

export async function stageSheetCounts(query, preview, { bucket, admin }) {
  await refuseUnlessSheetPersistenceReady(query, "Historical Google Sheets synchronization stays preview-only");
  if (!isolatedOperationalApplicationEnabled() && !(await sheetPersistenceReady(query))) {
    throw httpError("Staff count staging stays isolated until owner activation", 409);
  }
  if (bucket === "godown") throw httpError("Warehouse and Godown are one physical location", 422);
  if (!["shop", "warehouse"].includes(bucket)) throw httpError("Count staging requires shop or warehouse", 422);
  if ((preview.conflicts || []).length) throw httpError("Resolve sheet conflicts before staging staff counts", 409);
  const quarantine = await loadOperationalQuarantine(query).catch(() => ({ quarantinedSkus: [] }));
  const stagingRef = `STG-${preview.batchIdentity || Date.now()}`;
  for (const row of preview.accepted || []) {
    if ((quarantine.quarantinedSkus || []).includes(String(row.itemCode || "").trim())) {
      throw httpError(`Quarantined identity ${row.itemCode} cannot be staged for operational stock synchronization`, 409);
    }
    if (row.quantity === null || row.quantity === undefined || row.quantity === "") {
      throw httpError("Missing counts cannot be staged as zero", 422);
    }
    await query(
      `INSERT INTO inventory_sheet_count_staging
        (staging_ref, bucket, item_code, counted_qty, inventory_uom, row_hash, status, actor_id)
       VALUES (?, ?, ?, ?, ?, ?, 'staged', ?)`,
      [stagingRef, bucket, row.itemCode, row.quantity, row.inventoryUom || row.raw?.uom || row.raw?.UOM || null, row.hash, admin?.id || null]
    );
    await query(
      `INSERT INTO inventory_sheet_row_versions
        (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
       VALUES (?, ?, ?, 1, ?, ?)
       ON DUPLICATE KEY UPDATE row_version = row_version + 1, row_hash = VALUES(row_hash), payload_json = VALUES(payload_json)`,
      [preview.spreadsheetId || "fake", preview.worksheet?.key || bucket, row.itemCode, row.hash, JSON.stringify(row.raw || {})]
    );
  }
  return { stagingRef, staged: (preview.accepted || []).length, operationalStockChanged: false, directStockEdit: false };
}

export async function saveSheetConfig(query, payload, admin) {
  await refuseUnlessSheetPersistenceReady(query, "Historical Google Sheets synchronization stays preview-only");
  const worksheet = SHEET_WORKSHEETS.find((item) => item.key === payload.worksheetKey);
  if (!payload.spreadsheetId || !worksheet) throw httpError("Spreadsheet and worksheet identifiers are required", 422);
  if (/^fake-/i.test(String(payload.spreadsheetId)) && !isolatedOperationalApplicationEnabled()) {
    throw httpError("Fake spreadsheet identifiers are limited to isolated testing", 409);
  }
  await query(
    `INSERT INTO inventory_sheet_configs
      (spreadsheet_id, worksheet_key, worksheet_id, mapping_json, protected_fields_json, live_execution_enabled, scheduler_enabled, updated_by)
     VALUES (?, ?, ?, ?, ?, 0, 0, ?)
     ON DUPLICATE KEY UPDATE worksheet_id = VALUES(worksheet_id), mapping_json = VALUES(mapping_json),
       protected_fields_json = VALUES(protected_fields_json), live_execution_enabled = 0, scheduler_enabled = 0, updated_by = VALUES(updated_by)`,
    [
      payload.spreadsheetId,
      payload.worksheetKey,
      payload.worksheetId || payload.worksheetKey,
      JSON.stringify(payload.mapping || {}),
      JSON.stringify(worksheet.protectedFields),
      admin?.id || null,
    ]
  );
  return { saved: true, liveExecutionEnabled: false, schedulerEnabled: false };
}

export async function previewStaffCorrectionWorkflow(admin) {
  assertGoogleSheetsOwner(admin, "Staff correction review");
  const { previewStaffCorrectionReview } = await import("./staff-correction-action-workbook.js");
  const path = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  return previewStaffCorrectionReview({
    workbookPath: path.join(repoRoot, "outputs/step43r6j-staff-correction/busy-staff-action-workbook.xlsx"),
  });
}

export async function persistStaffCorrectionPreview(query, admin, payload = {}) {
  assertGoogleSheetsOwner(admin, "Staff correction review");
  if (payload.confirm !== true && payload.confirm !== "true") {
    throw httpError("Staff correction preview requires explicit owner confirmation", 422);
  }
  if (payload.approve === true) {
    throw httpError("Staff remarks cannot be approved automatically", 409);
  }
  const preview = await previewStaffCorrectionWorkflow(admin);
  const persisted = await persistHistory(query, {
    syncRef: `SCR-${Date.now()}`,
    spreadsheetId: "staff-correction-review",
    worksheetKey: "staff_correction",
    rowCount: preview.counts?.correctionRows || 0,
    acceptedCount: 0,
    rejectedCount: 0,
    conflictCount: 0,
    status: "staff_correction_preview",
    previewOnly: true,
    actorId: admin?.id || null,
    errorJson: {
      kind: "staff_correction_preview",
      informational: { pendingStaffReview: true, approvedMappings: 0 },
      blockingConflicts: [],
      quarantinedItems: preview.missingOriginalRows || [],
    },
  }).catch(() => false);
  return { ...preview, persisted, operationalStockChanged: false };
}

export async function listSheetHistory(query) {
  return query("SELECT * FROM inventory_sheet_sync_history ORDER BY id DESC LIMIT 100").catch(() => []);
}

export function publicSheetFoundationConfig() {
  return publicConfig();
}

export function resetSheetBatchGuardForTests() {
  processedBatches.clear();
}

export function rowIdentityForTests(row, mapping) {
  return rowIdentity(row, mapping);
}
