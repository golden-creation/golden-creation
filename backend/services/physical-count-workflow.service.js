import crypto from "node:crypto";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { catalogIdentityKey, loadOperationalQuarantine } from "./catalog-identity-conflicts.js";
import { detectInventorySchema, SCHEMA_KIND } from "./inventory-schema-compat.js";
import { loadProductInventoryUom } from "./inventory-unit-config.js";
import { loadHistoricalBusyEvidence } from "./inventory-q5-compat.js";
import {
  cutoffCompatible,
  dateOnly,
  listPostSnapshotMovements,
  loadApprovedVerifiedBusySnapshot,
} from "./busy-verified-snapshot.service.js";
import { SHEET_WORKSHEETS } from "./google-sheets-worksheets.js";
import { SHEET_PERSISTENCE_TABLES } from "../scripts/inventory-sheet-persistence-schema.js";

export const COUNT_WORKFLOW_STATUSES = {
  draft: "draft",
  submitted: "pending_verification",
  under_review: "under_review",
  approved: "approved",
  rejected: "rejected",
};

const HISTORY_STATUS = {
  draft: "count_draft",
  submitted: "count_submitted",
  under_review: "count_under_review",
  approved: "count_approved",
  rejected: "count_rejected",
};

const HISTORY_TO_SESSION = {
  count_draft: "draft",
  count_submitted: "pending_verification",
  count_under_review: "under_review",
  count_approved: "approved",
  count_rejected: "rejected",
  count_claim: "under_review",
};

function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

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

function canApproveCounts(admin) {
  const role = String(admin?.role || "").trim().toLowerCase();
  if (role === "super admin" || role === "technical developer") return true;
  const permissions = Array.isArray(admin?.permissions)
    ? admin.permissions
    : String(admin?.permissions || "").split(",").map((item) => item.trim()).filter(Boolean);
  try {
    const parsed = typeof admin?.permissions === "string" && admin.permissions.trim().startsWith("[")
      ? JSON.parse(admin.permissions)
      : permissions;
    return Array.isArray(parsed) && parsed.includes("inventory_approve");
  } catch {
    return permissions.includes("inventory_approve");
  }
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

function normalizeBucket(bucket) {
  const value = String(bucket || "").trim().toLowerCase();
  if (value === "shop" || value === "store") return "shop";
  if (value === "warehouse") return "warehouse";
  throw httpError("Count bucket must be shop or warehouse", 422);
}

export function parseStaffCount(value) {
  if (value === null || value === undefined || String(value).trim() === "") {
    return { counted: false, qty: null, kind: "blank" };
  }
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return { error: "Counted quantity must be numeric" };
  if (numeric < 0) return { error: "Negative physical counts are not allowed" };
  return { counted: true, qty: numeric, kind: numeric === 0 ? "zero" : "positive" };
}

export function classifyReconciliationRow({
  shopCounted = false,
  warehouseCounted = false,
  shopQty = null,
  warehouseQty = null,
  busyVerified = false,
  busyQty = null,
  blocking = false,
} = {}) {
  if (blocking) {
    return { category: "blocking_exception", tone: "red", difference: null, physicalTotal: null };
  }
  if (!shopCounted || !warehouseCounted) {
    return { category: "missing_counts", tone: "red", difference: null, physicalTotal: null };
  }
  const physicalTotal = Number(shopQty) + Number(warehouseQty);
  if (!busyVerified || busyQty === null || busyQty === undefined) {
    return { category: "unverified_busy", tone: "red", difference: null, physicalTotal };
  }
  const difference = Number((physicalTotal - Number(busyQty)).toFixed(6));
  if (difference === 0) {
    return { category: "balanced", tone: "green", difference, physicalTotal };
  }
  if (difference < 0) {
    return { category: "shortage", tone: "orange", difference, physicalTotal };
  }
  return { category: "excess", tone: "orange", difference, physicalTotal };
}

export function historicalStatusToSession(status) {
  return HISTORY_TO_SESSION[status] || status;
}

export function sessionStatusToHistory(status) {
  if (status === "pending_verification") return HISTORY_STATUS.submitted;
  if (status === "under_review") return HISTORY_STATUS.under_review;
  if (status === "approved") return HISTORY_STATUS.approved;
  if (status === "rejected") return HISTORY_STATUS.rejected;
  return HISTORY_STATUS.draft;
}

async function requirePersistence(query) {
  if (!(await sheetPersistenceReady(query))) {
    throw httpError("Physical count workflow requires the four Google Sheets persistence tables", 409);
  }
}

async function columnExists(query, table, column) {
  const rows = await query(
    "SELECT 1 AS present FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ? LIMIT 1",
    [table, column]
  ).catch(() => []);
  return Boolean(rows[0]);
}

async function loadIdentityIndex(query) {
  const products = await query("SELECT id, sku, name FROM products WHERE deleted_at IS NULL").catch(() => []);
  let variants = [];
  try {
    variants = await query("SELECT id, product_id, sku FROM product_variants");
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  const bySku = new Map();
  const byIdentity = new Map();
  const add = (item) => {
    const sku = preserveItemCode(item.itemCode).trim();
    if (!sku) return;
    const identity = catalogIdentityKey(item);
    const record = { ...item, itemCode: sku, catalogIdentity: identity };
    byIdentity.set(identity, record);
    const current = bySku.get(sku) || [];
    current.push(record);
    bySku.set(sku, current);
  };
  for (const product of products) {
    add({
      itemCode: product.sku,
      productId: Number(product.id),
      variantId: null,
      productName: product.name || "",
      matchKind: "product_sku",
    });
  }
  for (const variant of variants) {
    add({
      itemCode: variant.sku,
      productId: Number(variant.product_id),
      variantId: Number(variant.id),
      productName: "",
      matchKind: "verified_variant_sku",
    });
  }
  return { bySku, byIdentity };
}

async function uomMatchesVerified(query, entered, mapped) {
  if (!entered || !mapped) return true;
  if (entered.toLowerCase() === mapped.toLowerCase()) return true;
  const aliases = await query(
    "SELECT unit_id, alias, normalized_alias FROM inventory_unit_aliases"
  ).catch(() => []);
  const find = (value) => aliases.find((row) => {
    const alias = String(row.alias || "").trim().toLowerCase();
    const normalized = String(row.normalized_alias || "").trim().toLowerCase();
    return alias === value.toLowerCase() || normalized === value.toLowerCase();
  });
  const enteredAlias = find(entered);
  const mappedAlias = find(mapped);
  return Boolean(enteredAlias && mappedAlias && Number(enteredAlias.unit_id) === Number(mappedAlias.unit_id));
}

async function verifiedUom(query, productId, variantId) {
  const rows = await query(
    "SELECT inventory_uom FROM inventory_item_map WHERE product_id = ? AND ((variant_id IS NULL AND ? IS NULL) OR variant_id = ?) LIMIT 1",
    [productId, variantId, variantId]
  ).catch(() => []);
  const mapped = String(rows[0]?.inventory_uom || "").trim();
  if (mapped) return mapped;
  if (variantId) return "";
  const historical = await loadProductInventoryUom(query, productId).catch(() => ({ uom: "" }));
  return String(historical.uom || "").trim();
}

function matchIdentity(row, index) {
  const catalogIdentity = String(row.catalogIdentity || row["Catalog Identity"] || "").trim();
  if (catalogIdentity && index.byIdentity.has(catalogIdentity)) {
    return { ...index.byIdentity.get(catalogIdentity), matchStatus: "mapped" };
  }
  const sku = preserveItemCode(row.itemCode).trim();
  const matches = index.bySku.get(sku) || [];
  if (matches.length === 1) return { ...matches[0], matchStatus: "mapped" };
  if (matches.length > 1) {
    const identities = new Set(matches.map((item) => item.catalogIdentity));
    if (identities.size === matches.length && catalogIdentity) {
      return { matchStatus: "unmatched" };
    }
    return { matchStatus: "ambiguous", matches };
  }
  return { matchStatus: "unmatched" };
}

function rowHash(row) {
  return sha256([
    row.catalogIdentity || "",
    row.itemCode || "",
    row.counted ? String(row.qty) : "",
    row.uom || "",
    row.countDate || "",
    row.remarks || "",
  ].join("|"));
}

function batchIdentityFor(payload, rows) {
  if (payload.batchIdentity) return String(payload.batchIdentity).slice(0, 40);
  return `BAT-${sha256(`${payload.spreadsheetId || "manual"}|${payload.worksheetKey}|${rows.map((row) => row.hash).sort().join(",")}`).slice(0, 16)}`;
}

async function existingBatch(query, batchIdentity) {
  const rows = await query(
    `SELECT id, sync_ref, status, error_json
       FROM inventory_sheet_sync_history
      WHERE JSON_UNQUOTE(JSON_EXTRACT(error_json, '$.batchIdentity')) = ?
      ORDER BY id DESC LIMIT 1`,
    [batchIdentity]
  );
  return rows[0] || null;
}

export async function previewSheetCountImport(query, payload = {}, admin = null) {
  await requirePersistence(query);
  const worksheetKey = String(payload.worksheetKey || "").trim();
  const worksheet = SHEET_WORKSHEETS.find((item) => item.key === worksheetKey);
  if (!worksheet || !["shop_physical", "warehouse_physical"].includes(worksheetKey)) {
    throw httpError("Count import requires Shop Physical Stock or Warehouse Physical Stock", 422);
  }
  const bucket = worksheetKey === "warehouse_physical" ? "warehouse" : "shop";
  const sourceRows = Array.isArray(payload.rows) ? payload.rows : [];
  if (!sourceRows.length) {
    throw httpError("Manual count preview requires staff-entered worksheet rows while Google network stays OFF", 422);
  }
  const index = await loadIdentityIndex(query);
  const quarantine = await loadOperationalQuarantine(query);
  const seen = new Set();
  const accepted = [];
  const rejected = [];
  const blank = [];
  const conflicts = [];
  for (const [offset, raw] of sourceRows.entries()) {
    const itemCode = preserveItemCode(raw.itemCode ?? raw["Item Code"] ?? "");
    const catalogIdentity = String(raw.catalogIdentity ?? raw["Catalog Identity"] ?? "").trim();
    const parsed = parseStaffCount(raw.countedQty ?? raw["Counted Quantity"] ?? raw.quantity);
    const enteredUom = String(raw.uom ?? raw.UOM ?? "").trim();
    const countDate = String(raw.countDate ?? raw["Count Date"] ?? "").trim();
    const remarks = String(raw.remarks ?? raw["Staff Remarks"] ?? "").trim();
    const rowNumber = Number(raw.rowNumber || offset + 2);
    if (!itemCode && !catalogIdentity) {
      rejected.push({ rowNumber, error: "Item code is required", tone: "red" });
      continue;
    }
    const quarantinedIdentities = new Set([
      ...(quarantine.persistedExclusions || []).map((row) => row.rowIdentity),
      ...(quarantine.genuineDuplicates || []).flatMap((group) => (group.members || []).map((member) => member.catalogIdentity)),
    ]);
    if (
      (quarantine.quarantinedSkus || []).includes(itemCode.trim())
      || (quarantine.genuineDuplicateSkus || []).includes(itemCode.trim())
      || quarantinedIdentities.has(catalogIdentity)
    ) {
      rejected.push({ rowNumber, itemCode, catalogIdentity, error: "Quarantined identity cannot enter count staging", tone: "red", quarantined: true });
      continue;
    }
    const match = matchIdentity({ itemCode, catalogIdentity }, index);
    if (match.matchStatus === "ambiguous") {
      rejected.push({ rowNumber, itemCode, catalogIdentity, error: "Ambiguous catalog identity", tone: "red" });
      continue;
    }
    if (match.matchStatus !== "mapped") {
      rejected.push({ rowNumber, itemCode, catalogIdentity, error: "Item does not match a stable product or variant identity", tone: "red" });
      continue;
    }
    const identity = match.catalogIdentity;
    if (quarantinedIdentities.has(identity)) {
      rejected.push({ rowNumber, itemCode, catalogIdentity: identity, error: "Quarantined identity cannot enter count staging", tone: "red", quarantined: true });
      continue;
    }
    if (parsed.error) {
      rejected.push({ rowNumber, itemCode, catalogIdentity: identity, error: parsed.error, tone: "red", staffEntered: { countedQty: raw.countedQty ?? raw["Counted Quantity"] ?? raw.quantity ?? "", uom: enteredUom, countDate, remarks } });
      continue;
    }
    const mappedUom = await verifiedUom(query, match.productId, match.variantId);
    if (parsed.counted && !mappedUom) {
      rejected.push({ rowNumber, itemCode, catalogIdentity: identity, error: "Verified inventory UOM is required", tone: "red" });
      continue;
    }
    if (parsed.counted && enteredUom && mappedUom && !(await uomMatchesVerified(query, enteredUom, mappedUom))) {
      rejected.push({ rowNumber, itemCode, catalogIdentity: identity, error: "Invalid or unverified UOM", tone: "red" });
      continue;
    }
    if (seen.has(identity)) {
      rejected.push({ rowNumber, itemCode, catalogIdentity: identity, error: "Duplicate catalog identity in this batch", tone: "red" });
      continue;
    }
    seen.add(identity);
    const previewRow = {
      rowNumber,
      itemCode,
      catalogIdentity: identity,
      productId: match.productId,
      variantId: match.variantId,
      counted: parsed.counted,
      qty: parsed.qty,
      kind: parsed.kind,
      uom: mappedUom || enteredUom || null,
      countDate,
      remarks,
      staffEntered: {
        countedQty: raw.countedQty ?? raw["Counted Quantity"] ?? raw.quantity ?? "",
        uom: enteredUom,
        countDate,
        remarks,
      },
    };
    previewRow.hash = rowHash(previewRow);
    const previous = await query(
      `SELECT row_version, row_hash FROM inventory_sheet_row_versions
        WHERE spreadsheet_id = ? AND worksheet_key = ? AND row_identity = ? LIMIT 1`,
      [payload.spreadsheetId || "manual-count-preview", worksheetKey, identity]
    ).catch(() => []);
    if (previous[0] && payload.expectedHashes?.[identity] && payload.expectedHashes[identity] !== previous[0].row_hash) {
      conflicts.push({ catalogIdentity: identity, error: "Concurrent sheet edit detected from stored row hash", tone: "orange" });
      continue;
    }
    if (previous[0] && previous[0].row_hash !== previewRow.hash) {
      const open = await query(
        `SELECT staging.id
           FROM inventory_sheet_count_staging staging
           INNER JOIN inventory_sheet_sync_history history ON history.sync_ref = staging.staging_ref
          WHERE staging.item_code = ?
            AND staging.bucket = ?
            AND history.status IN ('count_draft', 'count_submitted', 'count_under_review', 'count_claim')
          LIMIT 1`,
        [identity, bucket]
      ).catch(() => []);
      if (open[0]) {
        conflicts.push({ catalogIdentity: identity, error: "Concurrent sheet edit detected from stored row hash", storedHash: previous[0].row_hash, incomingHash: previewRow.hash, tone: "orange" });
        continue;
      }
    }
    if (!parsed.counted) blank.push(previewRow);
    else accepted.push(previewRow);
  }
  const batchIdentity = batchIdentityFor(payload, [...accepted, ...blank]);
  const duplicate = await existingBatch(query, batchIdentity);
  if (duplicate && payload.allowDuplicatePreview !== true) {
    conflicts.push({ error: "Duplicate count submission batch", batchIdentity, tone: "orange" });
  }
  return {
    previewOnly: true,
    liveExecution: false,
    schedulerEnabled: false,
    googleNetworkUsed: false,
    operationalStockChanged: false,
    websiteStockChanged: false,
    worksheetKey,
    bucket,
    batchIdentity,
    spreadsheetId: payload.spreadsheetId || "manual-count-preview",
    accepted,
    blank,
    rejected,
    conflicts,
    summary: {
      accepted: accepted.length,
      blank: blank.length,
      rejected: rejected.length,
      conflicts: conflicts.length,
      explicitZero: accepted.filter((row) => row.kind === "zero").length,
      positive: accepted.filter((row) => row.kind === "positive").length,
    },
    actorId: admin?.id || null,
    staffDataPreserved: true,
    shopPhysicalFromBusyMinusWarehouse: false,
  };
}

function rowsFromPreview(preview) {
  return [...(preview?.accepted || []), ...(preview?.blank || [])].map((row) => ({
    "Item Code": row.itemCode,
    "Catalog Identity": row.catalogIdentity,
    "Counted Quantity": row.counted ? row.qty : "",
    UOM: row.staffEntered?.uom || row.uom || "",
    "Count Date": row.staffEntered?.countDate || row.countDate || "",
    "Staff Remarks": row.staffEntered?.remarks || row.remarks || "",
    rowNumber: row.rowNumber,
  }));
}

export async function stageSheetCountImport(query, payload = {}, admin = null) {
  const previewSource = payload.rows?.length
    ? payload
    : {
        worksheetKey: payload.worksheetKey || payload.preview?.worksheetKey,
        batchIdentity: payload.batchIdentity || payload.preview?.batchIdentity,
        spreadsheetId: payload.spreadsheetId || payload.preview?.spreadsheetId,
        rows: payload.preview ? rowsFromPreview(payload.preview) : [],
      };
  const preview = await previewSheetCountImport(query, previewSource, admin);
  if ((preview.conflicts || []).length) throw httpError("Resolve duplicate or concurrent count conflicts before staging", 409);
  if (!(preview.accepted || []).length && !(preview.blank || []).length) {
    throw httpError("No staff-entered count rows are available to stage", 422);
  }
  const duplicate = await existingBatch(query, preview.batchIdentity);
  if (duplicate) throw httpError("This count batch was already submitted", 409);
  const stagingRef = `STG-${preview.batchIdentity}`.slice(0, 40);
  const rows = [...(preview.accepted || []), ...(preview.blank || [])];
  let historyId = null;
  try {
    const insert = await query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES (?, ?, ?, ?, ?, ?, 0, 'count_draft', 1, ?, ?)`,
      [
        stagingRef,
        preview.spreadsheetId,
        preview.worksheetKey,
        rows.length,
        preview.accepted.length,
        preview.rejected.length,
        admin?.id || null,
        JSON.stringify({
          bucket: preview.bucket,
          batchIdentity: preview.batchIdentity,
          blankCount: preview.blank.length,
          rejected: preview.rejected,
          staffDataPreserved: true,
          operationalStockChanged: false,
          audit: [{ action: "stage", actorId: admin?.id || null, at: new Date().toISOString() }],
        }),
      ]
    );
    historyId = insert.insertId;
    if (!historyId) throw httpError("Count staging could not be recorded", 500);
    for (const row of rows) {
      await query(
        `INSERT INTO inventory_sheet_count_staging
          (staging_ref, bucket, item_code, counted_qty, inventory_uom, row_hash, status, actor_id)
         VALUES (?, ?, ?, ?, ?, ?, 'draft', ?)`,
        [
          stagingRef,
          preview.bucket,
          String(row.catalogIdentity).slice(0, 120),
          row.counted ? row.qty : null,
          row.uom,
          row.hash,
          admin?.id || null,
        ]
      );
      await query(
        `INSERT INTO inventory_sheet_row_versions
          (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
         VALUES (?, ?, ?, 1, ?, ?)
         ON DUPLICATE KEY UPDATE row_version = row_version + 1, row_hash = VALUES(row_hash), payload_json = VALUES(payload_json)`,
        [
          preview.spreadsheetId,
          preview.worksheetKey,
          String(row.catalogIdentity).slice(0, 160),
          row.hash,
          JSON.stringify(row.staffEntered || row),
        ]
      );
    }
    return {
      sessionId: historyId,
      stagingRef,
      staged: preview.accepted.length,
      blankPreserved: preview.blank.length,
      rejected: preview.rejected.length,
      operationalStockChanged: false,
      websiteStockChanged: false,
    };
  } catch (error) {
    if (historyId) {
      await query("DELETE FROM inventory_sheet_count_staging WHERE staging_ref = ?", [stagingRef]).catch(() => {});
      await query(
        "DELETE FROM inventory_sheet_sync_history WHERE id = ? AND sync_ref = ? AND status = 'count_draft'",
        [historyId, stagingRef]
      ).catch(() => {});
    }
    if (error?.code === "ER_DUP_ENTRY" || error?.errno === 1062) {
      throw httpError("This count batch was already submitted", 409);
    }
    throw error;
  }
}

async function loadHistorySession(query, sessionId) {
  const rows = await query(
    "SELECT * FROM inventory_sheet_sync_history WHERE id = ? AND worksheet_key IN ('shop_physical', 'warehouse_physical') LIMIT 1",
    [sessionId]
  );
  if (!rows[0] || !HISTORY_TO_SESSION[rows[0].status]) return null;
  const payload = parseJson(rows[0].error_json);
  const staging = await query(
    "SELECT * FROM inventory_sheet_count_staging WHERE staging_ref = ? ORDER BY id",
    [rows[0].sync_ref]
  );
  return {
    session: {
      id: rows[0].id,
      session_ref: rows[0].sync_ref,
      bucket: payload.bucket || (rows[0].worksheet_key === "warehouse_physical" ? "warehouse" : "shop"),
      source: "historical_sheet_staging",
      status: HISTORY_TO_SESSION[rows[0].status],
      counted_at: rows[0].created_at,
      counted_by: rows[0].actor_id,
      notes: payload.notes || null,
      rejection_reason: payload.rejectionReason || null,
      historical: true,
      operationalApplication: "disabled",
      batchIdentity: payload.batchIdentity || null,
    },
    lines: staging.map((line) => ({
      id: line.id,
      session_id: rows[0].id,
      item_code: line.item_code,
      proposed_qty: line.counted_qty,
      counted: line.counted_qty === null || line.counted_qty === undefined ? 0 : 1,
      inventory_uom: line.inventory_uom,
      verification_status: line.status,
      operational_application: "not_applicable",
      previous_qty: payload.previousValues?.[line.item_code] ?? null,
    })),
    audit: payload.audit || [],
    historical: true,
    operationalStockChanged: false,
    websiteStockChanged: false,
  };
}

async function writeHistoryAudit(query, sessionId, historyRow, patch) {
  const payload = { ...parseJson(historyRow.error_json), ...patch };
  payload.audit = [...(payload.audit || []), patch.auditEntry].filter(Boolean);
  delete payload.auditEntry;
  if (payload.claim == null) delete payload.claim;
  const result = await query(
    "UPDATE inventory_sheet_sync_history SET status = ?, actor_id = ?, error_json = ? WHERE id = ? AND status = ?",
    [patch.historyStatus || historyRow.status, patch.actorId || historyRow.actor_id, JSON.stringify(payload), sessionId, historyRow.status]
  );
  if (Number(result?.affectedRows || 0) !== 1) {
    throw httpError("Count session status changed during this action", 409);
  }
}

const CLAIM_STALE_MS = 60_000;

async function claimHistorySession(query, sessionId, fromStatuses, admin = null) {
  const rows = await query(
    "SELECT id, status, error_json FROM inventory_sheet_sync_history WHERE id = ? LIMIT 1",
    [sessionId]
  );
  const current = rows[0];
  if (!current) throw httpError("Count session was not found", 404);
  const claimToken = crypto.randomBytes(8).toString("hex");
  const claimedAt = new Date().toISOString();
  if (current.status === "count_claim") {
    const payload = parseJson(current.error_json);
    const previousToken = String(payload.claim?.token || "");
    const claimedMs = Date.parse(payload.claim?.at || "");
    if (!previousToken || !Number.isFinite(claimedMs) || Date.now() - claimedMs < CLAIM_STALE_MS) {
      throw httpError("Count session is already being reviewed or was updated by another request", 409);
    }
    if (payload.claim?.from && !fromStatuses.includes(payload.claim.from)) {
      throw httpError("Count session is already being reviewed or was updated by another request", 409);
    }
    const reclaimed = await query(
      `UPDATE inventory_sheet_sync_history
          SET error_json = JSON_SET(
            COALESCE(error_json, '{}'),
            '$.claim',
            JSON_OBJECT('from', ?, 'at', ?, 'token', ?, 'actorId', ?)
          )
        WHERE id = ?
          AND status = 'count_claim'
          AND JSON_UNQUOTE(JSON_EXTRACT(error_json, '$.claim.token')) = ?`,
      [payload.claim?.from || fromStatuses[0], claimedAt, claimToken, admin?.id || null, sessionId, previousToken]
    );
    if (Number(reclaimed?.affectedRows || 0) !== 1) {
      throw httpError("Count session is already being reviewed or was updated by another request", 409);
    }
    return payload.claim?.from || fromStatuses[0];
  }
  if (!fromStatuses.includes(current.status)) {
    throw httpError("Count session is already being reviewed or was updated by another request", 409);
  }
  const result = await query(
    `UPDATE inventory_sheet_sync_history
        SET status = 'count_claim',
            error_json = JSON_SET(
              COALESCE(error_json, '{}'),
              '$.claim',
              JSON_OBJECT('from', ?, 'at', ?, 'token', ?, 'actorId', ?)
            )
      WHERE id = ? AND status = ?`,
    [current.status, claimedAt, claimToken, admin?.id || null, sessionId, current.status]
  );
  if (Number(result?.affectedRows || 0) !== 1) {
    throw httpError("Count session is already being reviewed or was updated by another request", 409);
  }
  return current.status;
}

async function releaseHistoryClaim(query, sessionId, status) {
  await query(
    "UPDATE inventory_sheet_sync_history SET status = ? WHERE id = ? AND status = 'count_claim'",
    [status, sessionId]
  ).catch(() => {});
}

export async function startCountReview(query, sessionId, admin) {
  if (!canApproveCounts(admin)) throw httpError("Count review permission is required", 403);
  await requirePersistence(query);
  const detail = await loadHistorySession(query, sessionId);
  if (!detail) throw httpError("Count session was not found", 404);
  if (detail.session.status !== "pending_verification") throw httpError("Only submitted sessions can move Under Review", 409);
  await claimHistorySession(query, sessionId, [HISTORY_STATUS.submitted], admin);
  try {
    const history = (await query("SELECT * FROM inventory_sheet_sync_history WHERE id = ? LIMIT 1", [sessionId]))[0];
    await writeHistoryAudit(query, sessionId, history, {
      historyStatus: HISTORY_STATUS.under_review,
      actorId: admin?.id || null,
      reviewedBy: admin?.id || null,
      reviewedAt: new Date().toISOString(),
      claim: null,
      auditEntry: { action: "under_review", actorId: admin?.id || null, at: new Date().toISOString() },
    });
    await query("UPDATE inventory_sheet_count_staging SET status = 'under_review' WHERE staging_ref = ?", [detail.session.session_ref]);
    return loadHistorySession(query, sessionId);
  } catch (error) {
    await releaseHistoryClaim(query, sessionId, HISTORY_STATUS.submitted);
    throw error;
  }
}

export async function approveHistoricalCountSession(query, sessionId, admin, { lineIds = [], notes = "" } = {}) {
  if (!canApproveCounts(admin)) throw httpError("Count approval permission is required", 403);
  await requirePersistence(query);
  const detail = await loadHistorySession(query, sessionId);
  if (!detail) throw httpError("Count session was not found", 404);
  if (!["pending_verification", "under_review"].includes(detail.session.status)) {
    throw httpError("Only submitted or under-review sessions can be approved", 409);
  }
  const selected = (detail.lines || []).filter((line) => Number(line.counted) === 1 && (!lineIds.length || lineIds.map(Number).includes(Number(line.id))));
  if (!selected.length) throw httpError("Select at least one counted line to approve", 422);
  const previousStatus = detail.session.status === "under_review" ? HISTORY_STATUS.under_review : HISTORY_STATUS.submitted;
  const previousLines = selected.map((line) => ({ id: line.id, status: line.verification_status }));
  const claimedFrom = await claimHistorySession(query, sessionId, [HISTORY_STATUS.submitted, HISTORY_STATUS.under_review], admin);
  try {
    const [stockBefore] = await query("SELECT COALESCE(SUM(stock_quantity), 0) AS qty FROM products").catch(() => [{ qty: 0 }]);
    for (const line of selected) {
      await query(
        "UPDATE inventory_sheet_count_staging SET status = 'approved', actor_id = ? WHERE id = ?",
        [admin?.id || null, line.id]
      );
    }
    const remaining = await query(
      "SELECT id FROM inventory_sheet_count_staging WHERE staging_ref = ? AND counted_qty IS NOT NULL AND status NOT IN ('approved', 'rejected')",
      [detail.session.session_ref]
    );
    const [stockAfter] = await query("SELECT COALESCE(SUM(stock_quantity), 0) AS qty FROM products").catch(() => [{ qty: 0 }]);
    if (Number(stockAfter.qty) !== Number(stockBefore.qty)) {
      throw httpError("Count approval must not change website sellable stock", 500);
    }
    const history = (await query("SELECT * FROM inventory_sheet_sync_history WHERE id = ? LIMIT 1", [sessionId]))[0];
    const fullyApproved = remaining.length === 0;
    await writeHistoryAudit(query, sessionId, history, {
      historyStatus: fullyApproved ? HISTORY_STATUS.approved : HISTORY_STATUS.under_review,
      actorId: admin?.id || null,
      approvedBy: admin?.id || null,
      approvedAt: new Date().toISOString(),
      notes: notes || null,
      operationalStockChanged: false,
      websiteStockChanged: false,
      claim: null,
      auditEntry: {
        action: lineIds.length ? "approve_items" : "approve_bulk",
        actorId: admin?.id || null,
        lineIds: selected.map((line) => line.id),
        at: new Date().toISOString(),
        notes: notes || null,
      },
    });
    const approved = await loadHistorySession(query, sessionId);
    return { ...approved, operationalStockChanged: false, websiteStockChanged: false, busyPosted: false };
  } catch (error) {
    const current = (await query("SELECT status FROM inventory_sheet_sync_history WHERE id = ? LIMIT 1", [sessionId]).catch(() => []))[0];
    if (current?.status === "count_claim") {
      for (const line of previousLines) {
        await query(
          "UPDATE inventory_sheet_count_staging SET status = ? WHERE id = ?",
          [line.status, line.id]
        ).catch(() => {});
      }
      await releaseHistoryClaim(query, sessionId, claimedFrom || previousStatus);
    }
    throw error;
  }
}

export async function rejectHistoricalCountSession(query, sessionId, admin, { reason = "", lineIds = [] } = {}) {
  if (!canApproveCounts(admin)) throw httpError("Count approval permission is required", 403);
  if (!String(reason || "").trim()) throw httpError("A rejection or correction reason is required", 422);
  await requirePersistence(query);
  const detail = await loadHistorySession(query, sessionId);
  if (!detail) throw httpError("Count session was not found", 404);
  if (!["pending_verification", "under_review"].includes(detail.session.status)) {
    throw httpError("Only submitted or under-review sessions can be rejected", 409);
  }
  const selected = (detail.lines || []).filter((line) => !lineIds.length || lineIds.map(Number).includes(Number(line.id)));
  if (!selected.length) throw httpError("Select at least one line to reject", 422);
  const previousStatus = detail.session.status === "under_review" ? HISTORY_STATUS.under_review : HISTORY_STATUS.submitted;
  const previousLines = selected.map((line) => ({ id: line.id, status: line.verification_status }));
  const claimedFrom = await claimHistorySession(query, sessionId, [HISTORY_STATUS.submitted, HISTORY_STATUS.under_review], admin);
  try {
    for (const line of selected) {
      await query(
        "UPDATE inventory_sheet_count_staging SET status = 'rejected', actor_id = ? WHERE id = ?",
        [admin?.id || null, line.id]
      );
    }
    const remaining = await query(
      "SELECT id FROM inventory_sheet_count_staging WHERE staging_ref = ? AND counted_qty IS NOT NULL AND status NOT IN ('rejected', 'approved')",
      [detail.session.session_ref]
    );
    const history = (await query("SELECT * FROM inventory_sheet_sync_history WHERE id = ? LIMIT 1", [sessionId]))[0];
    await writeHistoryAudit(query, sessionId, history, {
      historyStatus: remaining.length ? HISTORY_STATUS.under_review : HISTORY_STATUS.rejected,
      actorId: admin?.id || null,
      rejectionReason: String(reason).trim(),
      rejectedBy: admin?.id || null,
      rejectedAt: new Date().toISOString(),
      previousValues: Object.fromEntries((detail.lines || []).map((line) => [line.item_code, line.proposed_qty])),
      claim: null,
      auditEntry: {
        action: lineIds.length ? "reject_items" : "reject_bulk",
        actorId: admin?.id || null,
        reason: String(reason).trim(),
        lineIds: selected.map((line) => line.id),
        at: new Date().toISOString(),
      },
    });
    return loadHistorySession(query, sessionId);
  } catch (error) {
    const current = (await query("SELECT status FROM inventory_sheet_sync_history WHERE id = ? LIMIT 1", [sessionId]).catch(() => []))[0];
    if (current?.status === "count_claim") {
      for (const line of previousLines) {
        await query(
          "UPDATE inventory_sheet_count_staging SET status = ? WHERE id = ?",
          [line.status, line.id]
        ).catch(() => {});
      }
      await releaseHistoryClaim(query, sessionId, claimedFrom || previousStatus);
    }
    throw error;
  }
}

export async function loadApprovedCountEvidence(query, bucket) {
  await requirePersistence(query);
  const normalized = normalizeBucket(bucket);
  const rows = await query(
    `SELECT staging.item_code, staging.counted_qty, staging.inventory_uom, staging.staging_ref, history.id AS session_id, history.created_at
       FROM inventory_sheet_count_staging staging
       INNER JOIN inventory_sheet_sync_history history ON history.sync_ref = staging.staging_ref
      WHERE staging.bucket = ?
        AND staging.status = 'approved'
        AND staging.counted_qty IS NOT NULL
      ORDER BY staging.id DESC`,
    [normalized]
  );
  const worksheetKey = normalized === "warehouse" ? "warehouse_physical" : "shop_physical";
  const versionRows = await query(
    "SELECT row_identity, payload_json FROM inventory_sheet_row_versions WHERE worksheet_key = ?",
    [worksheetKey]
  ).catch(() => []);
  const countDates = new Map();
  for (const row of versionRows) {
    const payload = parseJson(row.payload_json);
    if (payload.countDate) countDates.set(row.row_identity, payload.countDate);
  }
  const latest = new Map();
  for (const row of rows) {
    if (!latest.has(row.item_code)) {
      latest.set(row.item_code, {
        ...row,
        countDate: countDates.get(row.item_code) || dateOnly(row.created_at),
      });
    }
  }
  return latest;
}

async function verifiedBusyByIdentity(query) {
  const approved = await loadApprovedVerifiedBusySnapshot(query).catch(() => ({
    currentBusyStockReadable: false,
    byIdentity: new Map(),
    byProduct: new Map(),
  }));
  const evidence = await loadHistoricalBusyEvidence(query).catch(() => ({ currentBusyStockReadable: false, byProduct: new Map() }));
  return {
    currentBusyStockReadable: Boolean(approved.currentBusyStockReadable),
    historicalSnapshotsTreatedAsCurrent: false,
    byProduct: evidence.byProduct || new Map(),
    approved,
  };
}

export async function buildCountReconciliation(query) {
  await requirePersistence(query);
  const shop = await loadApprovedCountEvidence(query, "shop");
  const warehouse = await loadApprovedCountEvidence(query, "warehouse");
  const identities = new Set([...shop.keys(), ...warehouse.keys()]);
  const busy = await verifiedBusyByIdentity(query);
  const snapshotDate = busy.approved?.snapshotDate || null;
  const movements = snapshotDate
    ? await listPostSnapshotMovements(query, snapshotDate)
    : { laterMovements: [], purchaseSalesAddedAgain: false, includedAlreadyInSnapshot: true };
  const index = await loadIdentityIndex(query);
  const rows = [];
  for (const identity of identities) {
    const shopRow = shop.get(identity);
    const warehouseRow = warehouse.get(identity);
    const match = index.byIdentity.get(identity);
    const historicalRows = match?.productId ? (busy.byProduct.get(match.productId) || []) : [];
    const approvedLine = busy.approved?.byIdentity?.get(identity) || null;
    const cutoffOk = !busy.currentBusyStockReadable
      || (
        cutoffCompatible(shopRow?.countDate, snapshotDate)
        && cutoffCompatible(warehouseRow?.countDate, snapshotDate)
      );
    const busyQty = approvedLine ? Number(approvedLine.inventoryQuantity) : null;
    const busyVerified = Boolean(busy.currentBusyStockReadable && approvedLine && cutoffOk);
    const classified = classifyReconciliationRow({
      shopCounted: Boolean(shopRow),
      warehouseCounted: Boolean(warehouseRow),
      shopQty: shopRow ? Number(shopRow.counted_qty) : null,
      warehouseQty: warehouseRow ? Number(warehouseRow.counted_qty) : null,
      busyVerified,
      busyQty: busyVerified ? busyQty : null,
      blocking: busy.currentBusyStockReadable && !cutoffOk,
    });
    rows.push({
      catalogIdentity: identity,
      itemCode: match?.itemCode || identity,
      productId: match?.productId || null,
      variantId: match?.variantId || null,
      shopQty: shopRow ? Number(shopRow.counted_qty) : null,
      warehouseQty: warehouseRow ? Number(warehouseRow.counted_qty) : null,
      shopCounted: Boolean(shopRow),
      warehouseCounted: Boolean(warehouseRow),
      shopCountDate: shopRow?.countDate || null,
      warehouseCountDate: warehouseRow?.countDate || null,
      busyQty: busyVerified ? busyQty : null,
      busyVerified,
      busyCoverage: approvedLine
        ? (busy.approved?.coverage || "partial")
        : (historicalRows[0]?.coverageStatus || "current_busy_book_stock_unverified"),
      snapshotDate,
      cutoffCompatible: cutoffOk,
      historicalBusySnapshots: historicalRows.length,
      purchaseSalesAddedAgain: false,
      ...classified,
      shopPhysicalFromBusyMinusWarehouse: false,
    });
  }
  const summary = {
    missing_counts: rows.filter((row) => row.category === "missing_counts").length,
    unverified_busy: rows.filter((row) => row.category === "unverified_busy").length,
    shortage: rows.filter((row) => row.category === "shortage").length,
    excess: rows.filter((row) => row.category === "excess").length,
    balanced: rows.filter((row) => row.category === "balanced").length,
    blocking_exception: rows.filter((row) => row.category === "blocking_exception").length,
  };
  const laterMovements = movements.laterMovements || [];
  const fullyVerified = Boolean(
    busy.currentBusyStockReadable
    && busy.approved?.coverage === "full"
    && laterMovements.length === 0
    && rows.length > 0
    && rows.every((row) => row.busyVerified && row.cutoffCompatible && row.shopCounted && row.warehouseCounted && row.category !== "blocking_exception")
  );
  return {
    rows,
    summary,
    currentBusyStockReadable: Boolean(busy.currentBusyStockReadable),
    historicalBusyTreatedAsCurrent: false,
    shopPhysicalFromBusyMinusWarehouse: false,
    operationalStockChanged: false,
    websiteStockChanged: false,
    snapshotDate,
    snapshotCoverage: busy.approved?.coverage || null,
    purchaseSalesAddedAgain: false,
    purchaseSalesAlreadyIncludedInSnapshot: true,
    laterMovements,
    fullyVerified,
    btcPreparationEnabled: fullyVerified,
    postingEnabled: false,
    colorLegend: {
      green: "Verified matching stock",
      orange: "Verified shortage or excess",
      red: "Missing counts, unverified BUSY, or blocking exceptions",
    },
  };
}

function reconciliationEventKey(row) {
  return sha256([
    row.catalogIdentity,
    row.shopQty,
    row.warehouseQty,
    row.busyQty,
    row.category,
  ].join("|")).slice(0, 24);
}

export async function prepareBtcCasesFromReconciliation(query, admin, { verifiedBusyByIdentity: injectedBusy = null } = {}) {
  if (!canApproveCounts(admin)) throw httpError("BTC preparation requires Super Admin or inventory_approve", 403);
  await requirePersistence(query);
  const reconciliation = await buildCountReconciliation(query);
  const busyReadable = Boolean(injectedBusy) || reconciliation.fullyVerified;
  if (!busyReadable) {
    return {
      prepared: 0,
      blocked: true,
      reason: reconciliation.currentBusyStockReadable
        ? "BTC preparation requires fully verified reconciliation evidence at a compatible cutoff."
        : "Current BUSY book stock is unverified. Historical snapshots are not treated as current confirmed stock.",
      cases: await listPreparedBtcCases(query),
      postingEnabled: false,
      operationalAdjustmentEnabled: false,
    };
  }
  const prepared = [];
  for (const row of reconciliation.rows) {
    const busyQty = injectedBusy ? injectedBusy[row.catalogIdentity] : row.busyQty;
    const classified = classifyReconciliationRow({
      shopCounted: row.shopCounted,
      warehouseCounted: row.warehouseCounted,
      shopQty: row.shopQty,
      warehouseQty: row.warehouseQty,
      busyVerified: busyQty !== null && busyQty !== undefined,
      busyQty,
    });
    if (!["shortage", "excess"].includes(classified.category)) continue;
    const eventKey = reconciliationEventKey({ ...row, busyQty, category: classified.category });
    const existing = await query(
      "SELECT id FROM inventory_sheet_sync_history WHERE sync_ref = ? LIMIT 1",
      [`BTC-${eventKey}`]
    );
    if (existing[0]) continue;
    const difference = classified.difference;
    await query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES (?, 'count-reconciliation', 'btc', 1, 1, 0, 0, 'btc_prepared', 1, ?, ?)`,
      [
        `BTC-${eventKey}`,
        admin?.id || null,
        JSON.stringify({
          caseRef: `BTC-${eventKey}`,
          catalogIdentity: row.catalogIdentity,
          itemCode: row.itemCode,
          shopQty: row.shopQty,
          warehouseQty: row.warehouseQty,
          physicalTotal: classified.physicalTotal,
          busyQty,
          difference,
          category: classified.category,
          status: "prepared",
          allocations: [],
          history: [{ action: "prepared", actorId: admin?.id || null, at: new Date().toISOString() }],
          postingEnabled: false,
          operationalAdjustmentEnabled: false,
        }),
      ]
    );
    prepared.push(`BTC-${eventKey}`);
  }
  return {
    prepared: prepared.length,
    blocked: false,
    cases: await listPreparedBtcCases(query),
    postingEnabled: false,
    operationalAdjustmentEnabled: false,
  };
}

export async function listPreparedBtcCases(query) {
  if (!(await sheetPersistenceReady(query))) return [];
  const rows = await query(
    "SELECT id, sync_ref, status, error_json, created_at, actor_id FROM inventory_sheet_sync_history WHERE worksheet_key = 'btc' AND status LIKE 'btc_%' ORDER BY id DESC LIMIT 200"
  ).catch(() => []);
  return rows.map((row) => ({ id: row.id, ...parseJson(row.error_json), historyStatus: row.status, createdAt: row.created_at }));
}

export async function allocatePreparedBtcCase(query, caseId, { allocations = [], admin }) {
  if (!canApproveCounts(admin)) throw httpError("BTC allocation requires Super Admin or inventory_approve", 403);
  const rows = await query(
    "SELECT * FROM inventory_sheet_sync_history WHERE id = ? AND worksheet_key = 'btc' LIMIT 1",
    [caseId]
  );
  if (!rows[0]) throw httpError("Prepared BTC case was not found", 404);
  if (!["btc_prepared", "btc_allocated"].includes(rows[0].status)) {
    throw httpError("Only prepared BTC cases can be allocated", 409);
  }
  const payload = parseJson(rows[0].error_json);
  const allowed = ["damaged", "untraceable", "bill_to_cut", "excess", "other"];
  const difference = Math.abs(Number(payload.difference));
  let total = 0;
  const normalized = allocations.map((row) => {
    const reason = String(row.reasonCategory || row.reason || "").trim();
    const quantity = Number(row.quantity);
    if (!allowed.includes(reason)) throw httpError("Unknown BTC reason", 422);
    if (!Number.isFinite(quantity) || quantity <= 0) throw httpError("Partial allocation quantity must be greater than zero", 422);
    total += quantity;
    return { reasonCategory: reason, quantity, remarks: String(row.remarks || "").trim() };
  });
  if (!normalized.length) throw httpError("Quantity-wise reason allocation is required", 422);
  if (Math.abs(total - difference) > 1e-9) throw httpError("Allocated quantities must equal the absolute difference", 422);
  payload.allocations = normalized;
  payload.status = "allocated";
  payload.history = [...(payload.history || []), { action: "allocated", actorId: admin?.id || null, at: new Date().toISOString(), allocations: normalized }];
  payload.postingEnabled = false;
  const updated = await query(
    "UPDATE inventory_sheet_sync_history SET status = 'btc_allocated', actor_id = ?, error_json = ? WHERE id = ? AND status IN ('btc_prepared', 'btc_allocated')",
    [admin?.id || null, JSON.stringify(payload), caseId]
  );
  if (Number(updated?.affectedRows || 0) !== 1) throw httpError("Prepared BTC case changed during allocation", 409);
  return { id: Number(caseId), ...payload, postingEnabled: false, operationalAdjustmentEnabled: false };
}

export async function countWorkflowSummary(query) {
  if (!(await sheetPersistenceReady(query))) {
    return { persistenceReady: false, pending: 0, approved: 0, exceptions: 0 };
  }
  const sessions = await query(
    "SELECT status, COUNT(*) AS n FROM inventory_sheet_sync_history WHERE status LIKE 'count_%' GROUP BY status"
  ).catch(() => []);
  const byStatus = Object.fromEntries(sessions.map((row) => [row.status, Number(row.n)]));
  const reconciliation = await buildCountReconciliation(query).catch(() => ({ summary: {}, rows: [] }));
  return {
    persistenceReady: true,
    pending: (byStatus.count_submitted || 0) + (byStatus.count_under_review || 0) + (byStatus.count_draft || 0),
    approved: byStatus.count_approved || 0,
    rejected: byStatus.count_rejected || 0,
    exceptions: (reconciliation.summary?.missing_counts || 0) + (reconciliation.summary?.unverified_busy || 0) + (reconciliation.summary?.blocking_exception || 0),
    reconciliation: reconciliation.summary || {},
    liveExecution: false,
    schedulerEnabled: false,
    operationalStockChanged: false,
  };
}

export async function historicalSchemaUsesPersistence(query) {
  const detection = await detectInventorySchema(query).catch(() => null);
  return detection?.kind === SCHEMA_KIND.HISTORICAL && await sheetPersistenceReady(query);
}

export { loadHistorySession as loadHistoricalWorkflowSession, columnExists };
