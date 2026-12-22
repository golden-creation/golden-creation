import crypto from "node:crypto";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { refuseHistoricalInventoryWrite } from "./inventory-schema-compat.js";
import { isolatedOperationalApplicationEnabled } from "./physical-count.service.js";

export const SHEET_WORKSHEETS = [
  {
    key: "item_master",
    title: "Item Master",
    headers: ["Item Code", "Product Name", "BUSY Book Stock", "Website Sellable Stock", "Approved Physical", "Verification Status", "Row Hash"],
    staffInputFields: [],
    protectedFields: ["website_stock", "busy_stock", "approved_physical"],
  },
  {
    key: "busy_book_stock",
    title: "BUSY Book Stock",
    headers: ["Item Code", "BUSY Quantity", "UOM", "Snapshot Date", "Verification Status", "Row Hash"],
    staffInputFields: [],
    protectedFields: ["busy_stock"],
  },
  {
    key: "shop_physical",
    title: "Shop Physical Stock",
    headers: ["Item Code", "Counted Quantity", "UOM", "Count Date", "Staff Remarks", "Adjustment Request", "Verification Status", "Row Hash"],
    staffInputFields: ["counted_quantity", "uom", "count_date", "staff_remarks", "adjustment_request"],
    protectedFields: ["approved_physical"],
  },
  {
    key: "warehouse_physical",
    title: "Warehouse Physical Stock",
    headers: ["Item Code", "Counted Quantity", "UOM", "Count Date", "Staff Remarks", "Adjustment Request", "Verification Status", "Row Hash"],
    staffInputFields: ["counted_quantity", "uom", "count_date", "staff_remarks", "adjustment_request"],
    protectedFields: ["approved_physical"],
  },
  {
    key: "btc",
    title: "BTC Reconciliation",
    headers: ["Item Code", "Original BTC Quantity", "Remaining Quantity", "Awaiting BUSY Synchronization", "Quarantined Quantity", "Reason", "Historical Status", "Row Hash"],
    staffInputFields: [],
    protectedFields: ["btc_difference", "status"],
  },
  {
    key: "purchase",
    title: "Purchase Register",
    headers: ["Bill Number", "Transaction Date", "Item Code", "Quantity", "UOM", "Review Status", "Posting Status", "Row Hash"],
    staffInputFields: [],
    protectedFields: ["posting_status"],
  },
  {
    key: "sales",
    title: "Sales Register",
    headers: ["Bill Number", "Transaction Date", "Item Code", "Quantity", "UOM", "Sale Source", "Website Order Reference", "Review Status", "Posting Status", "Row Hash"],
    staffInputFields: [],
    protectedFields: ["posting_status"],
  },
  {
    key: "transfers",
    title: "Stock Transfers",
    headers: ["Transfer Ref", "Item Code", "From Bucket", "To Bucket", "Quantity", "Status", "Row Hash"],
    staffInputFields: [],
    protectedFields: ["status"],
  },
  {
    key: "summary",
    title: "Inventory Summary",
    headers: ["Item Code", "BUSY Book Stock", "Shop Physical Stock", "Warehouse Physical Stock", "Website Sellable Stock", "Reconciliation", "Row Hash"],
    staffInputFields: [],
    protectedFields: ["website_stock", "busy_stock", "shop_stock", "warehouse_stock"],
  },
  {
    key: "sync_history",
    title: "Sync History",
    headers: ["Sync Ref", "Worksheet", "Accepted", "Rejected", "Conflicts", "Status", "Actor", "Timestamp"],
    staffInputFields: [],
    protectedFields: ["sync_ref", "status"],
  },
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
  const accepted = [];
  const rejected = [];
  const conflicts = [];
  const seen = new Set();
  const batchIdentity = payload.batchIdentity || `BATCH-${sha256(`${spreadsheetId}|${worksheetKey}|${Date.now()}`).slice(0, 12)}`;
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
    if (seen.has(itemCode)) {
      rejected.push({ row: index + 2, itemCode, error: "Duplicate row identity", tone: "red" });
      continue;
    }
    seen.add(itemCode);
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
    const identity = itemCode;
    const hash = rowHash({ ...raw, itemCode });
    const previous = await query(
      `SELECT row_version, row_hash FROM inventory_sheet_row_versions
        WHERE spreadsheet_id = ? AND worksheet_key = ? AND row_identity = ? LIMIT 1`,
      [spreadsheetId, worksheetKey, identity]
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
      tone: classifySheetTone({ matched: true }),
      adjustmentRequest: headerValue(raw, ["Adjustment Request", "adjustment_request"]) || "",
    });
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
      JSON.stringify({ rejected, conflicts, batchIdentity }),
    ]
  );
  return {
    syncRef,
    batchIdentity,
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
    colorLegend: {
      green: "Verified matching stock",
      orange: "Verified discrepancy",
      red: "Missing or unresolved information",
    },
  };
}

export async function stageSheetCounts(query, preview, { bucket, admin }) {
  await refuseHistoricalInventoryWrite(query, "Historical Google Sheets synchronization stays preview-only");
  if (!isolatedOperationalApplicationEnabled()) {
    throw httpError("Staff count staging stays isolated until owner activation", 409);
  }
  if (!["shop", "warehouse"].includes(bucket)) throw httpError("Count staging requires shop or warehouse", 422);
  if ((preview.conflicts || []).length) throw httpError("Resolve sheet conflicts before staging staff counts", 409);
  const stagingRef = `STG-${preview.batchIdentity || Date.now()}`;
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
  return { stagingRef, staged: (preview.accepted || []).length, operationalStockChanged: false, directStockEdit: false };
}

export async function saveSheetConfig(query, payload, admin) {
  await refuseHistoricalInventoryWrite(query, "Historical Google Sheets synchronization stays preview-only");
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

export async function listSheetHistory(query) {
  return query("SELECT * FROM inventory_sheet_sync_history ORDER BY id DESC LIMIT 100");
}

export function rowIdentityForTests(row, mapping) {
  return rowIdentity(row, mapping);
}
