import crypto from "node:crypto";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { refuseHistoricalInventoryWrite } from "./inventory-schema-compat.js";

export const SHEET_WORKSHEETS = [
  { key: "item_master", title: "Item Master", protectedFields: ["website_stock", "busy_stock", "approved_physical"] },
  { key: "busy_book_stock", title: "BUSY Book Stock", protectedFields: ["busy_stock"] },
  { key: "shop_physical", title: "Shop Physical Stock", protectedFields: ["approved_physical"] },
  { key: "warehouse_physical", title: "Warehouse Physical Stock", protectedFields: ["approved_physical"] },
  { key: "btc", title: "BTC Reconciliation", protectedFields: ["btc_difference", "status"] },
  { key: "purchase", title: "Purchase Register", protectedFields: ["posting_status"] },
  { key: "sales", title: "Sales Register", protectedFields: ["posting_status"] },
  { key: "transfers", title: "Stock Transfers", protectedFields: ["status"] },
  { key: "summary", title: "Inventory Summary", protectedFields: ["website_stock", "busy_stock", "shop_stock", "warehouse_stock"] },
  { key: "sync_history", title: "Sync History", protectedFields: ["sync_ref", "status"] },
];

const CALCULATED_FIELDS = new Set([
  "website_stock",
  "busy_stock",
  "approved_physical",
  "btc_difference",
  "shop_stock",
  "warehouse_stock",
  "posting_status",
]);

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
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

export function proposedSheetStructure() {
  return SHEET_WORKSHEETS.map((sheet) => ({
    ...sheet,
    role: sheet.key.includes("physical") ? "staff_input_staging" : "reporting_or_controlled_input",
    authoritativeLedger: false,
  }));
}

function rowIdentity(row, mapping) {
  return preserveItemCode(row[mapping.itemCode] ?? row.item_code ?? row.sku ?? "");
}

function rowHash(row) {
  return sha256(JSON.stringify(row));
}

export async function previewSheetSync(query, transport, payload, admin) {
  if (!transport || transport.kind !== "fake" || transport.live) {
    throw httpError("Only the isolated fake Google Sheets transport is enabled", 409);
  }
  await refuseHistoricalInventoryWrite(query, "Historical Google Sheets synchronization stays preview-only");
  const spreadsheetId = String(payload.spreadsheetId || "").trim();
  const worksheetKey = String(payload.worksheetKey || "").trim();
  const worksheet = SHEET_WORKSHEETS.find((item) => item.key === worksheetKey);
  if (!spreadsheetId || !worksheet) throw httpError("Spreadsheet and worksheet identifiers are required", 422);
  const configRows = await query(
    "SELECT * FROM inventory_sheet_configs WHERE spreadsheet_id = ? AND worksheet_key = ? LIMIT 1",
    [spreadsheetId, worksheetKey]
  ).catch(() => []);
  const mapping = payload.mapping || (configRows[0] ? (typeof configRows[0].mapping_json === "string" ? JSON.parse(configRows[0].mapping_json) : configRows[0].mapping_json) : { itemCode: "Item Code", quantity: "Quantity" });
  const worksheetId = payload.worksheetId || configRows[0]?.worksheet_id || worksheetKey;
  const sheet = await transport.readWorksheet({ spreadsheetId, worksheetId });
  const accepted = [];
  const rejected = [];
  const conflicts = [];
  const seen = new Set();
  for (const [index, raw] of (sheet.rows || []).entries()) {
    const itemCode = preserveItemCode(raw[mapping.itemCode] ?? raw.itemCode ?? raw["Item Code"] ?? "");
    if (!itemCode) {
      rejected.push({ row: index + 2, error: "Item code is required" });
      continue;
    }
    if (/^\d+$/.test(String(raw[mapping.itemCode] ?? "")) && String(raw[mapping.itemCode]).includes("e")) {
      rejected.push({ row: index + 2, error: "Scientific notation item codes are rejected" });
      continue;
    }
    if (seen.has(itemCode)) {
      rejected.push({ row: index + 2, itemCode, error: "Duplicate row identity" });
      continue;
    }
    seen.add(itemCode);
    for (const field of worksheet.protectedFields) {
      if (raw[field] !== undefined && payload.allowProtectedOverwrite) {
        rejected.push({ row: index + 2, itemCode, error: `Protected calculated field ${field} cannot overwrite backend stock` });
      }
    }
    const identity = itemCode;
    const hash = rowHash({ ...raw, itemCode });
    const previous = await query(
      `SELECT row_version, row_hash FROM inventory_sheet_row_versions
        WHERE spreadsheet_id = ? AND worksheet_key = ? AND row_identity = ? LIMIT 1`,
      [spreadsheetId, worksheetKey, identity]
    ).catch(() => []);
    if (previous[0] && previous[0].row_hash === hash) {
      conflicts.push({ itemCode, error: "Duplicate sync of an unchanged row" });
      continue;
    }
    if (previous[0] && Number(payload.expectedVersion || previous[0].row_version) !== Number(previous[0].row_version)) {
      conflicts.push({ itemCode, error: "Row version conflict" });
      continue;
    }
    if (previous[0] && previous[0].row_hash !== hash && payload.detectConflict !== false) {
      conflicts.push({ itemCode, error: "Sheet row changed against the stored hash" });
    }
    accepted.push({ itemCode, hash, quantity: raw[mapping.quantity] ?? raw.quantity ?? null, raw });
  }
  const syncRef = `SYN-${Date.now()}`;
  await query(
    `INSERT INTO inventory_sheet_sync_history
      (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    [
      syncRef,
      spreadsheetId,
      worksheetKey,
      (sheet.rows || []).length,
      accepted.length,
      rejected.length,
      conflicts.length,
      rejected.length || conflicts.length ? "preview_with_errors" : "preview",
      admin?.id || null,
      JSON.stringify({ rejected, conflicts }),
    ]
  );
  return {
    syncRef,
    spreadsheetId,
    previewOnly: true,
    liveExecution: false,
    schedulerEnabled: false,
    credentialsExposed: false,
    worksheet,
    mapping,
    accepted,
    rejected,
    conflicts,
    calculatedFields: [...CALCULATED_FIELDS],
  };
}

export async function stageSheetCounts(query, preview, { bucket, admin }) {
  await refuseHistoricalInventoryWrite(query, "Historical Google Sheets synchronization stays preview-only");
  if (!["shop", "warehouse"].includes(bucket)) throw httpError("Count staging requires shop or warehouse", 422);
  const stagingRef = `STG-${Date.now()}`;
  for (const row of preview.accepted || []) {
    await query(
      `INSERT INTO inventory_sheet_count_staging
        (staging_ref, bucket, item_code, counted_qty, inventory_uom, row_hash, status, actor_id)
       VALUES (?, ?, ?, ?, ?, ?, 'staged', ?)`,
      [stagingRef, bucket, row.itemCode, row.quantity, row.raw?.uom || row.raw?.UOM || null, row.hash, admin?.id || null]
    );
    await query(
      `INSERT INTO inventory_sheet_row_versions
        (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
       VALUES (?, ?, ?, 1, ?, ?)
       ON DUPLICATE KEY UPDATE row_version = row_version + 1, row_hash = VALUES(row_hash), payload_json = VALUES(payload_json)`,
      [preview.spreadsheetId || "fake", preview.worksheet?.key || bucket, row.itemCode, row.hash, JSON.stringify(row.raw || {})]
    );
  }
  return { stagingRef, staged: (preview.accepted || []).length, operationalStockChanged: false };
}

export async function saveSheetConfig(query, payload, admin) {
  await refuseHistoricalInventoryWrite(query, "Historical Google Sheets synchronization stays preview-only");
  const worksheet = SHEET_WORKSHEETS.find((item) => item.key === payload.worksheetKey);
  if (!payload.spreadsheetId || !worksheet) throw httpError("Spreadsheet and worksheet identifiers are required", 422);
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

export async function listSheetHistory(query) {
  return query("SELECT * FROM inventory_sheet_sync_history ORDER BY id DESC LIMIT 100");
}
