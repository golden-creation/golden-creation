import crypto from "node:crypto";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { canApproveCounts } from "./physical-count.service.js";
import { SHEET_PERSISTENCE_TABLES } from "../scripts/inventory-sheet-persistence-schema.js";
import { loadOperationalQuarantine } from "./catalog-identity-conflicts.js";
import { detectInventorySchema } from "./inventory-schema-compat.js";
import { loadUnitConfigContext } from "./inventory-unit-config.js";
import { readProductUomSummaries } from "./inventory-product-uom.service.js";
import { withInventoryWorkflowLock } from "./busy-correction-approval.service.js";
import { loadApprovedCountEvidence } from "./physical-count-workflow.service.js";
import { loadApprovedVerifiedBusySnapshot } from "./busy-verified-snapshot.service.js";
import { isolatedPostingEnabled, postingSchemaReady } from "./inventory-posting-engine.js";
import { anyInternalTransferGateEnabled, transferDirectionAllowed } from "./inventory-internal-gates.js";
import { postStockTransfer } from "./inventory-posting.service.js";
import { SHEET_WORKSHEETS } from "./google-sheets-worksheets.js";
import {
  BTC_ALLOCATION_REASONS,
  MOVEMENT_GATES,
  classifyBtcResolution,
  matchBillToCutSales,
  previewSheetRows,
  quantityText,
  simulateAdjustment,
  simulatePartialReceipt,
  simulateTransfer,
} from "./inventory-movement-engine.js";

const KEYS = {
  transfer: "stock_transfer_workflow",
  adjustment: "inventory_adjustment_workflow",
  btc: "btc_resolution_workflow",
  transferSheet: "transfers",
  btcSheet: "btc",
  transferSheetPreview: "transfers_sheet_preview",
  btcSheetPreview: "btc_sheet_preview",
};

const OPEN_TRANSFER_STATUSES = new Set(["xfer_draft", "xfer_submitted", "xfer_approved", "xfer_in_transit"]);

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
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function syncRef(prefix, hash) {
  return `${prefix}-${String(hash).slice(0, 36)}`;
}

function assertUpdated(result, message) {
  if (Number(result?.affectedRows || 0) !== 1) throw httpError(message, 409);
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
    throw httpError("Inventory movement processing requires the four Google Sheets persistence tables", 409);
  }
}

function requireApprover(admin, action) {
  if (!canApproveCounts(admin)) throw httpError(`${action} requires Super Admin or inventory_approve`, 403);
}

async function loadCatalog(query) {
  let products = [];
  try {
    products = await query("SELECT id, sku, name, barcode FROM products WHERE deleted_at IS NULL");
  } catch (error) {
    if (error?.code === "ER_BAD_FIELD_ERROR" || error?.errno === 1054) {
      products = await query("SELECT id, sku, name FROM products WHERE deleted_at IS NULL");
    } else if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) {
      throw error;
    }
  }
  let variants = [];
  try {
    variants = await query("SELECT id, product_id, sku FROM product_variants");
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  const catalog = [];
  for (const product of products) {
    const sku = preserveItemCode(product.sku).trim();
    if (!sku) continue;
    catalog.push({
      catalogIdentity: `p${product.id}:v0:${sku}`,
      itemCode: sku,
      productId: Number(product.id),
      variantId: null,
      name: product.name || "",
      barcode: product.barcode || "",
    });
  }
  for (const variant of variants) {
    const sku = preserveItemCode(variant.sku).trim();
    if (!sku) continue;
    catalog.push({
      catalogIdentity: `p${variant.product_id}:v${variant.id}:${sku}`,
      itemCode: sku,
      productId: Number(variant.product_id),
      variantId: Number(variant.id),
      name: "",
      barcode: "",
    });
  }
  return catalog;
}

function catalogMatches(row, needle) {
  if (!needle) return true;
  return [row.itemCode, row.name, row.barcode].some((value) => String(value || "").toLowerCase().includes(needle));
}

async function loadOperationalStockMaps(query) {
  const shop = new Map();
  const warehouse = new Map();
  try {
    const rows = await query(
      `SELECT c.product_id, c.bucket, c.stock_on_hand, p.sku
         FROM product_stock_counts c
         INNER JOIN products p ON p.id = c.product_id AND p.deleted_at IS NULL
        WHERE c.bucket IN ('shop', 'warehouse')`
    );
    for (const row of rows) {
      if (row.stock_on_hand === null || row.stock_on_hand === undefined || row.stock_on_hand === "") continue;
      const qty = Number(row.stock_on_hand);
      if (!Number.isFinite(qty)) continue;
      const sku = preserveItemCode(row.sku).trim();
      const identity = sku ? `p${row.product_id}:v0:${sku}` : "";
      const target = row.bucket === "warehouse" ? warehouse : shop;
      if (identity) target.set(identity, qty);
      if (sku) target.set(sku, qty);
    }
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  return { shop, warehouse };
}

function operationalQty(maps, evidence, row, bucket) {
  if (!row.variantId) {
    const operational = bucket === "warehouse" ? maps.warehouse : maps.shop;
    if (operational.has(row.catalogIdentity)) return operational.get(row.catalogIdentity);
    if (operational.has(row.itemCode)) return operational.get(row.itemCode);
  }
  return evidence.get(row.catalogIdentity)?.counted_qty ?? evidence.get(row.itemCode)?.counted_qty ?? null;
}

function overlayOperationalQty(map, operational) {
  for (const [key, qty] of operational.entries()) map.set(key, qty);
  return map;
}

function countMap(evidence) {
  const map = new Map();
  for (const [key, row] of evidence.entries()) {
    map.set(key, row.counted_qty);
    if (row.item_code) map.set(row.item_code, row.counted_qty);
  }
  return map;
}

function countDateMap(evidence) {
  const map = new Map();
  for (const [key, row] of evidence.entries()) {
    map.set(key, row.countDate || "");
    if (row.item_code) map.set(row.item_code, row.countDate || "");
  }
  return map;
}

async function loadSnapshotCutoff(query) {
  try {
    const snapshot = await loadApprovedVerifiedBusySnapshot(query);
    return {
      currentBusyStockReadable: Boolean(snapshot.currentBusyStockReadable),
      snapshotDate: snapshot.snapshotDate || snapshot.snapshot?.snapshotDate || "",
    };
  } catch {
    throw httpError("Verified BUSY snapshot cutoff could not be loaded", 409);
  }
}

async function loadContext(query, { sourceBucket, destinationBucket } = {}) {
  let unitConfig = null;
  try {
    const detection = await detectInventorySchema(query);
    unitConfig = await loadUnitConfigContext(query);
    if (unitConfig) unitConfig.detection = detection;
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  let quarantine;
  try {
    quarantine = await loadOperationalQuarantine(query);
  } catch {
    throw httpError("Quarantine evidence could not be loaded", 409);
  }
  const catalog = await loadCatalog(query);
  const shopEvidence = await loadApprovedCountEvidence(query, "shop");
  const warehouseEvidence = await loadApprovedCountEvidence(query, "warehouse");
  const operational = await loadOperationalStockMaps(query);
  const sourceEvidence = sourceBucket === "warehouse" ? warehouseEvidence : sourceBucket === "shop" ? shopEvidence : new Map();
  const destEvidence = destinationBucket === "warehouse" ? warehouseEvidence : destinationBucket === "shop" ? shopEvidence : new Map();
  const sourceOperational = sourceBucket === "warehouse" ? operational.warehouse : sourceBucket === "shop" ? operational.shop : new Map();
  const destOperational = destinationBucket === "warehouse" ? operational.warehouse : destinationBucket === "shop" ? operational.shop : new Map();
  const cutoff = await loadSnapshotCutoff(query);
  return {
    catalog,
    unitConfig,
    quarantine,
    sourceQtyByIdentity: overlayOperationalQty(countMap(sourceEvidence), sourceOperational),
    destinationQtyByIdentity: overlayOperationalQty(countMap(destEvidence), destOperational),
    sourceCountDates: countDateMap(sourceEvidence),
    destinationCountDates: countDateMap(destEvidence),
    shopCountDates: countDateMap(shopEvidence),
    warehouseCountDates: countDateMap(warehouseEvidence),
    currentBusyStockReadable: cutoff.currentBusyStockReadable,
    snapshotDate: cutoff.snapshotDate,
  };
}

async function loadPendingReservations(query, sourceBucket, excludeTransferId = null) {
  const reserved = new Map();
  if (!sourceBucket) return reserved;
  const rows = await loadSessions(query, KEYS.transfer);
  for (const session of rows) {
    if (!OPEN_TRANSFER_STATUSES.has(session.status)) continue;
    if (excludeTransferId && Number(session.id) === Number(excludeTransferId)) continue;
    const payload = parseJson(session.error_json);
    if (payload.sourceBucket !== sourceBucket) continue;
    for (const line of payload.lines || []) {
      const qty = Number(line.inventoryQuantity || line.quantity || 0);
      if (!Number.isFinite(qty) || qty <= 0) continue;
      for (const key of [line.catalogIdentity, line.itemCode].filter(Boolean)) {
        reserved.set(key, (reserved.get(key) || 0) + qty);
      }
    }
  }
  return reserved;
}

function sheetPreviewKey(worksheetKey) {
  return worksheetKey === "btc" ? KEYS.btcSheetPreview : KEYS.transferSheetPreview;
}

async function loadSessions(query, worksheetKey) {
  return query(
    "SELECT * FROM inventory_sheet_sync_history WHERE worksheet_key = ? ORDER BY id DESC LIMIT 200",
    [worksheetKey]
  ).catch(() => []);
}

async function loadSession(query, id, worksheetKey) {
  const rows = await query(
    "SELECT * FROM inventory_sheet_sync_history WHERE id = ? AND worksheet_key = ? LIMIT 1",
    [id, worksheetKey]
  );
  if (!rows[0]) throw httpError("Movement record was not found", 404);
  return rows[0];
}

function sessionPayload(session) {
  const payload = parseJson(session.error_json);
  return {
    ...payload,
    id: session.id,
    batchRef: session.sync_ref,
    status: String(session.status || "").replace(/^xfer_/, "").replace(/^adj_/, "").replace(/^btc_/, "") || payload.status,
    historyStatus: session.status,
    createdAt: session.created_at,
    actorId: session.actor_id,
    postingEnabled: payload.postingEnabled === true,
    operationalStockChanged: payload.operationalStockChanged === true,
  };
}

async function writeLines(query, syncRefValue, worksheetKey, lines) {
  for (const [index, line] of lines.entries()) {
    const identity = String(line.catalogIdentity || line.itemCode || `line-${index + 1}`).slice(0, 160);
    await query(
      `INSERT INTO inventory_sheet_row_versions
        (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
       VALUES (?, ?, ?, 1, ?, ?)
       ON DUPLICATE KEY UPDATE row_version = row_version + 1, row_hash = VALUES(row_hash), payload_json = VALUES(payload_json)`,
      [syncRefValue, worksheetKey, identity, sha256(JSON.stringify(line)), JSON.stringify(line)]
    );
  }
}

export async function listMovementCatalog(query, { q = "" } = {}) {
  await requirePersistence(query);
  const catalog = await loadCatalog(query);
  const shop = await loadApprovedCountEvidence(query, "shop");
  const warehouse = await loadApprovedCountEvidence(query, "warehouse");
  const operational = await loadOperationalStockMaps(query);
  const needle = String(q || "").trim().toLowerCase();
  const rows = catalog
    .filter((row) => catalogMatches(row, needle))
    .slice(0, 100);
  const units = rows.length ? await readProductUomSummaries(query, rows.map((row) => row.productId)) : new Map();
  return rows.map((row) => {
    const uom = units.get(Number(row.productId));
    return {
      ...row,
      shopQty: operationalQty(operational, shop, row, "shop"),
      warehouseQty: operationalQty(operational, warehouse, row, "warehouse"),
      ...(uom ? { uom } : {}),
    };
  });
}

export async function previewStockTransfer(query, payload = {}) {
  await requirePersistence(query);
  const context = await loadContext(query, payload);
  context.reservedQtyByIdentity = await loadPendingReservations(query, payload.sourceBucket, payload.excludeTransferId || null);
  const simulated = simulateTransfer(payload, context);
  return { ...simulated, previewOnly: true, executionEnabled: false };
}

export async function saveStockTransferDraft(query, payload = {}, admin = null) {
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "XFER-MUTATE-LOCK", async () => {
    const preview = await previewStockTransfer(query, payload);
    if (preview.blocked) throw httpError(preview.errors[0] || preview.lines.find((line) => line.blocked)?.errors?.[0] || "Transfer preview is blocked", 422);
    const clientRequestId = String(payload.clientRequestId || payload.requestId || "").trim().slice(0, 80);
    const identity = clientRequestId || crypto.randomUUID();
    const hash = sha256(identity);
    const ref = syncRef("STF", hash);
    const existing = await query("SELECT id FROM inventory_sheet_sync_history WHERE sync_ref = ? LIMIT 1", [ref]);
    if (existing[0]) throw httpError("This stock transfer was already staged", 409);
    const insert = await query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES (?, 'stock-transfers', ?, ?, ?, 0, 0, 'xfer_draft', 1, ?, ?)`,
      [
        ref,
        KEYS.transfer,
        preview.lines.length,
        preview.lines.length,
        admin?.id || null,
        JSON.stringify({
          kind: "stock_transfer",
          transferRef: ref,
          clientRequestId: identity,
          sourceBucket: preview.sourceBucket,
          destinationBucket: preview.destinationBucket,
          transferDate: payload.transferDate || new Date().toISOString().slice(0, 10),
          remarks: String(payload.remarks || "").slice(0, 500),
          lines: preview.lines,
          simulation: preview,
          staffName: admin?.name || admin?.email || "",
          audit: [{ action: "draft", actorId: admin?.id || null, at: new Date().toISOString() }],
          postingEnabled: false,
          operationalStockChanged: false,
        }),
      ]
    );
    try {
      await writeLines(query, ref, KEYS.transfer, preview.lines);
    } catch (error) {
      await query("DELETE FROM inventory_sheet_row_versions WHERE spreadsheet_id = ?", [ref]).catch(() => {});
      await query("DELETE FROM inventory_sheet_sync_history WHERE id = ?", [insert.insertId]).catch(() => {});
      throw error;
    }
    return loadStockTransfer(query, insert.insertId);
  });
}

export async function listStockTransfers(query) {
  if (!(await sheetPersistenceReady(query))) return [];
  const rows = await loadSessions(query, KEYS.transfer);
  return rows.map(sessionPayload);
}

export async function loadStockTransfer(query, id) {
  await requirePersistence(query);
  const session = await loadSession(query, id, KEYS.transfer);
  const payload = sessionPayload(session);
  const lines = await query(
    "SELECT payload_json FROM inventory_sheet_row_versions WHERE spreadsheet_id = ? AND worksheet_key = ?",
    [session.sync_ref, KEYS.transfer]
  );
  return {
    transfer: payload,
    lines: lines.map((row) => parseJson(row.payload_json)),
    audit: payload.audit || [],
    executionEnabled: false,
  };
}

async function mutateTransfer(query, id, admin, { from, to, action, extra = {}, approver = false, reason = "" }) {
  if (approver) requireApprover(admin, action);
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "XFER-MUTATE-LOCK", async () => {
    const loaded = await loadStockTransfer(query, id);
    const current = String(loaded.transfer.historyStatus || "");
    if (current === `xfer_${to}`) throw httpError(`Transfer is already ${to.replace("_", " ")}`, 409);
    if (!from.includes(current)) throw httpError(`Transfer cannot move from ${current} to ${to}`, 409);
    if ((action === "reject" || action === "cancel") && !String(reason || "").trim()) {
      throw httpError("A reason is required", 422);
    }
    if (action === "approve" || action === "dispatch") {
      const preview = await previewStockTransfer(query, {
        sourceBucket: loaded.transfer.sourceBucket,
        destinationBucket: loaded.transfer.destinationBucket,
        lines: loaded.lines,
        excludeTransferId: id,
      });
      if (preview.blocked) {
        throw httpError(preview.errors[0] || preview.lines.find((line) => line.blocked)?.errors?.[0] || "Transfer reservation is blocked", 422);
      }
    }
    const payload = {
      ...loaded.transfer,
      ...extra,
      status: to,
      postingEnabled: false,
      operationalStockChanged: false,
      audit: [...(loaded.audit || []), { action, actorId: admin?.id || null, reason: reason || "", at: new Date().toISOString() }],
    };
    const updated = await query(
      "UPDATE inventory_sheet_sync_history SET status = ?, preview_only = 1, error_json = ? WHERE id = ? AND status = ?",
      [`xfer_${to}`, JSON.stringify(payload), id, current]
    );
    assertUpdated(updated, "Transfer changed during concurrent approval");
    return loadStockTransfer(query, id);
  });
}

export async function submitStockTransfer(query, id, admin) {
  return mutateTransfer(query, id, admin, { from: ["xfer_draft"], to: "submitted", action: "submit" });
}

export async function approveStockTransfer(query, id, admin) {
  return mutateTransfer(query, id, admin, { from: ["xfer_submitted"], to: "approved", action: "approve", approver: true });
}

export async function dispatchStockTransfer(query, id, admin) {
  return mutateTransfer(query, id, admin, { from: ["xfer_approved"], to: "in_transit", action: "dispatch", approver: true });
}

export async function receiveStockTransfer(query, id, admin, receipts = []) {
  requireApprover(admin, "Transfer receipt");
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "XFER-MUTATE-LOCK", async () => {
    const loaded = await loadStockTransfer(query, id);
    if (loaded.transfer.historyStatus === "xfer_received") throw httpError("Transfer was already received", 409);
    if (loaded.transfer.historyStatus !== "xfer_in_transit") throw httpError("Only in-transit transfers can be received", 409);
    const receipt = simulatePartialReceipt({ lines: loaded.lines }, receipts.length ? receipts : loaded.lines.map((line) => ({
      itemCode: line.itemCode,
      receivedQuantity: line.inventoryQuantity || line.quantity,
    })));
    if (receipt.blocked) throw httpError(receipt.lines.find((line) => line.errors.length)?.errors[0] || "Receipt is blocked", 422);
    let operationalStockChanged = false;
    const isolatedReady = isolatedPostingEnabled() ? await postingSchemaReady(query) : { ok: false };
    const internalAllowed = transferDirectionAllowed(loaded.transfer.sourceBucket, loaded.transfer.destinationBucket);
    if (!isolatedPostingEnabled() && anyInternalTransferGateEnabled() && !internalAllowed) {
      throw httpError("This internal transfer direction stays disabled until the matching production gate is enabled", 409);
    }
    const internalReady = internalAllowed && !isolatedPostingEnabled() ? await postingSchemaReady(query) : { ok: false };
    if (internalAllowed && !isolatedPostingEnabled() && !internalReady.ok) {
      throw httpError(`Internal transfer posting schema is not compatible: ${internalReady.reason}`, 409);
    }
    const postingReady = { ok: Boolean(isolatedReady.ok || internalReady.ok) };
    if (postingReady.ok) {
      const posted = await postStockTransfer(query, {
        sourceBucket: loaded.transfer.sourceBucket,
        destinationBucket: loaded.transfer.destinationBucket,
        approvedWorkflow: true,
        clientRequestId: loaded.transfer.batchRef || `xfer-${id}`,
        lines: (receipt.lines || loaded.lines).map((line) => {
          const stockUom = line.conversion?.ok ? String(line.conversion.inventoryUom || "").trim() : "";
          return {
            productId: line.productId,
            variantId: line.variantId || null,
            itemCode: line.itemCode,
            quantity: line.receivedQuantity || line.inventoryQuantity || line.quantity,
            uom: stockUom || line.uom || line.inventoryUom || "Pcs.",
            verifiedUom: stockUom || line.verifiedUom || line.inventoryUom || line.uom || "Pcs.",
          };
        }),
      }, admin);
      operationalStockChanged = posted.posted === true || posted.idempotentReplay === true;
    }
    const payload = {
      ...loaded.transfer,
      status: "received",
      receipt,
      discrepancyReported: receipt.partial,
      postingEnabled: postingReady.ok,
      operationalStockChanged,
      audit: [...(loaded.audit || []), { action: "receive", actorId: admin?.id || null, at: new Date().toISOString() }],
    };
    const updated = await query(
      "UPDATE inventory_sheet_sync_history SET status = 'xfer_received', error_json = ? WHERE id = ? AND status = 'xfer_in_transit'",
      [JSON.stringify(payload), id]
    );
    assertUpdated(updated, "Transfer was already received or changed concurrently");
    try {
      await writeLines(query, loaded.transfer.batchRef, KEYS.transfer, receipt.lines);
    } catch (error) {
      await query(
        "UPDATE inventory_sheet_sync_history SET status = 'xfer_in_transit', error_json = ? WHERE id = ? AND status = 'xfer_received'",
        [JSON.stringify(loaded.transfer), id]
      ).catch(() => {});
      throw error;
    }
    return loadStockTransfer(query, id);
  });
}

export async function rejectStockTransfer(query, id, admin, reason = "") {
  return mutateTransfer(query, id, admin, { from: ["xfer_submitted", "xfer_approved"], to: "rejected", action: "reject", approver: true, reason });
}

export async function cancelStockTransfer(query, id, admin, reason = "") {
  return mutateTransfer(query, id, admin, { from: ["xfer_draft", "xfer_submitted", "xfer_approved", "xfer_in_transit"], to: "cancelled", action: "cancel", reason });
}

export async function simulateStockTransferExecution(query, id) {
  const loaded = await loadStockTransfer(query, id);
  return {
    transferId: loaded.transfer.id,
    simulated: true,
    executionEnabled: false,
    operationalStockChanged: false,
    companyStockConserved: loaded.transfer.simulation?.companyStockConserved !== false,
    busyMainStoreUnchanged: true,
    lines: loaded.lines,
    gates: MOVEMENT_GATES,
  };
}

async function loadPreviousAdjustments(query) {
  const rows = await loadSessions(query, KEYS.adjustment);
  return rows.map(sessionPayload);
}

async function loadExistingTransactions(query) {
  const rows = await query(
    "SELECT payload_json FROM inventory_sheet_row_versions WHERE worksheet_key IN ('busy_purchase_register_txn', 'busy_sales_register_txn')"
  ).catch(() => []);
  return rows.map((row) => parseJson(row.payload_json));
}

export async function previewInventoryAdjustment(query, payload = {}) {
  await requirePersistence(query);
  const context = await loadContext(query, {});
  context.previousAdjustments = await loadPreviousAdjustments(query);
  context.existingTransactions = await loadExistingTransactions(query);
  return simulateAdjustment(payload, context);
}

export async function saveInventoryAdjustmentDraft(query, payload = {}, admin = null) {
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "ADJ-MUTATE-LOCK", async () => {
    const preview = await previewInventoryAdjustment(query, payload);
    if (preview.blocked) throw httpError(preview.errors[0] || "Adjustment preview is blocked", 422);
    const hash = sha256(JSON.stringify([preview.catalogIdentity, preview.reason, preview.quantity, payload.adjustmentDate || "", payload.evidence || ""]));
    const ref = syncRef("ADJ", hash);
    const existing = await query("SELECT id, status FROM inventory_sheet_sync_history WHERE sync_ref = ? LIMIT 1", [ref]);
    if (existing[0] && existing[0].status !== "adj_reversed") throw httpError("This inventory adjustment was already staged", 409);
    const storedRef = existing[0] ? syncRef("ADR", sha256(`${ref}|${Date.now()}`)) : ref;
    const insert = await query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES (?, 'inventory-adjustments', ?, 1, 1, 0, 0, 'adj_draft', 1, ?, ?)`,
      [
        storedRef,
        KEYS.adjustment,
        admin?.id || null,
        JSON.stringify({
          kind: "inventory_adjustment",
          ...preview,
          adjustmentDate: payload.adjustmentDate || new Date().toISOString().slice(0, 10),
          evidence: payload.evidence || payload.supportingEvidence,
          audit: [{ action: "draft", actorId: admin?.id || null, at: new Date().toISOString() }],
          postingEnabled: false,
          operationalStockChanged: false,
        }),
      ]
    );
    try {
      await writeLines(query, storedRef, KEYS.adjustment, [preview]);
    } catch (error) {
      await query("DELETE FROM inventory_sheet_row_versions WHERE spreadsheet_id = ?", [storedRef]).catch(() => {});
      await query("DELETE FROM inventory_sheet_sync_history WHERE id = ?", [insert.insertId]).catch(() => {});
      throw error;
    }
    return loadInventoryAdjustment(query, insert.insertId);
  });
}

export async function listInventoryAdjustments(query) {
  if (!(await sheetPersistenceReady(query))) return [];
  return (await loadSessions(query, KEYS.adjustment)).map(sessionPayload);
}

export async function loadInventoryAdjustment(query, id) {
  await requirePersistence(query);
  const session = await loadSession(query, id, KEYS.adjustment);
  const payload = sessionPayload(session);
  return { adjustment: payload, audit: payload.audit || [], executionEnabled: false };
}

async function mutateAdjustment(query, id, admin, { from, to, action, approver = false, reason = "" }) {
  if (approver) requireApprover(admin, action);
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "ADJ-MUTATE-LOCK", async () => {
    const loaded = await loadInventoryAdjustment(query, id);
    const current = loaded.adjustment.historyStatus;
    if (current === `adj_${to}`) throw httpError(`Adjustment is already ${to}`, 409);
    if (!from.includes(current)) throw httpError(`Adjustment cannot move from ${current} to ${to}`, 409);
    if ((action === "reject" || action === "reverse") && !String(reason || "").trim()) throw httpError("A reason is required", 422);
    const payload = {
      ...loaded.adjustment,
      status: to,
      reversalReason: action === "reverse" ? reason : loaded.adjustment.reversalReason,
      postingEnabled: false,
      operationalStockChanged: false,
      audit: [...(loaded.audit || []), { action, actorId: admin?.id || null, reason: reason || "", at: new Date().toISOString() }],
    };
    const updated = await query(
      "UPDATE inventory_sheet_sync_history SET status = ?, error_json = ? WHERE id = ? AND status = ?",
      [`adj_${to}`, JSON.stringify(payload), id, current]
    );
    assertUpdated(updated, "Adjustment changed during concurrent approval");
    return loadInventoryAdjustment(query, id);
  });
}

export async function submitInventoryAdjustment(query, id, admin) {
  return mutateAdjustment(query, id, admin, { from: ["adj_draft"], to: "submitted", action: "submit" });
}

export async function approveInventoryAdjustment(query, id, admin) {
  return mutateAdjustment(query, id, admin, { from: ["adj_submitted"], to: "approved", action: "approve", approver: true });
}

export async function rejectInventoryAdjustment(query, id, admin, reason = "") {
  return mutateAdjustment(query, id, admin, { from: ["adj_submitted", "adj_approved"], to: "rejected", action: "reject", approver: true, reason });
}

export async function reverseInventoryAdjustment(query, id, admin, reason = "") {
  return mutateAdjustment(query, id, admin, { from: ["adj_approved"], to: "reversed", action: "reverse", approver: true, reason });
}

async function loadPreparedBtc(query, id) {
  const rows = await query(
    "SELECT * FROM inventory_sheet_sync_history WHERE id = ? AND worksheet_key = 'btc' LIMIT 1",
    [id]
  );
  if (!rows[0]) throw httpError("Prepared BTC case was not found", 404);
  return { session: rows[0], payload: parseJson(rows[0].error_json) };
}

async function loadSalesEvidence(query) {
  const batches = await query(
    "SELECT sync_ref, status FROM inventory_sheet_sync_history WHERE worksheet_key = 'busy_sales_register_txn'"
  ).catch(() => []);
  const approved = new Set(batches.filter((row) => row.status === "txn_batch_approved").map((row) => row.sync_ref));
  const reversed = new Set(batches.filter((row) => row.status === "txn_batch_reversed").map((row) => row.sync_ref));
  const rows = await query(
    "SELECT spreadsheet_id, payload_json FROM inventory_sheet_row_versions WHERE worksheet_key = 'busy_sales_register_txn'"
  ).catch(() => []);
  return rows
    .filter((row) => !reversed.has(row.spreadsheet_id))
    .map((row) => ({
      ...parseJson(row.payload_json),
      approvedEvidence: approved.has(row.spreadsheet_id),
    }));
}

async function loadUsedVoucherLines(query, exceptCaseId = null) {
  const rows = await query(
    "SELECT id, error_json FROM inventory_sheet_sync_history WHERE worksheet_key = 'btc' AND status LIKE 'btc_%'"
  ).catch(() => []);
  const used = new Set();
  for (const row of rows) {
    if (exceptCaseId && Number(row.id) === Number(exceptCaseId)) continue;
    for (const line of parseJson(row.error_json).matchedVoucherLines || []) {
      if (line.stableVoucherLineIdentity) used.add(line.stableVoucherLineIdentity);
    }
  }
  return used;
}

export async function listBtcResolutionCases(query) {
  if (!(await sheetPersistenceReady(query))) return [];
  const prepared = await query(
    "SELECT * FROM inventory_sheet_sync_history WHERE worksheet_key = 'btc' AND status LIKE 'btc_%' ORDER BY id DESC LIMIT 200"
  ).catch(() => []);
  return prepared.map((row) => {
    const payload = parseJson(row.error_json);
    return {
      id: row.id,
      caseRef: payload.caseRef || row.sync_ref,
      itemCode: payload.itemCode,
      difference: payload.difference,
      remainingQuantity: payload.remainingQuantity ?? payload.difference,
      category: payload.category,
      status: payload.resolutionStatus || payload.status || row.status,
      allocations: payload.allocations || [],
      postingEnabled: false,
      busyStockChanged: false,
    };
  });
}

export async function allocateBtcResolution(query, id, admin, allocations = []) {
  requireApprover(admin, "BTC allocation");
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "BTCRES-MUTATE-LOCK", async () => {
    const loaded = await loadPreparedBtc(query, id);
    if (!["btc_prepared", "btc_allocated"].includes(loaded.session.status) && loaded.payload.resolutionStatus !== "allocated") {
      throw httpError("Only prepared or partially allocated BTC cases can be allocated", 409);
    }
    if (["resolved", "rejected"].includes(loaded.payload.resolutionStatus)) {
      throw httpError("Resolved or rejected BTC cases cannot be allocated", 409);
    }
    const difference = Math.abs(Number(loaded.payload.difference || 0));
    if (!Array.isArray(allocations) || !allocations.length) throw httpError("Quantity-wise reason allocation is required", 422);
    const previous = Array.isArray(loaded.payload.allocations) ? loaded.payload.allocations : [];
    let added = 0;
    const normalized = allocations.map((row) => {
      const reason = String(row.reasonCategory || row.reason || "").trim();
      const quantity = Number(row.quantity);
      if (!BTC_ALLOCATION_REASONS.includes(reason)) throw httpError("Unknown BTC reason", 422);
      if (!Number.isFinite(quantity) || quantity <= 0) throw httpError("Partial allocation quantity must be greater than zero", 422);
      added += quantity;
      return { reasonCategory: reason, quantity: quantityText(quantity), remarks: String(row.remarks || "").trim() };
    });
    const previousTotal = previous.reduce((sum, row) => sum + Number(row.quantity || 0), 0);
    const total = previousTotal + added;
    if (total - difference > 1e-9) throw httpError("Allocated quantities cannot exceed the BTC difference", 422);
    const remaining = quantityText(difference - total);
    const payload = {
      ...loaded.payload,
      allocations: [...previous, ...normalized],
      remainingQuantity: remaining,
      resolutionStatus: classifyBtcResolution({ allocated: total, difference, postingConfirmed: false }),
      history: [...(loaded.payload.history || []), { action: "allocate", actorId: admin?.id || null, at: new Date().toISOString() }],
      postingEnabled: false,
      busyStockChanged: false,
    };
    const updated = await query(
      "UPDATE inventory_sheet_sync_history SET status = 'btc_allocated', error_json = ? WHERE id = ? AND status IN ('btc_prepared', 'btc_allocated')",
      [JSON.stringify(payload), id]
    );
    assertUpdated(updated, "BTC case changed during concurrent allocation");
    return payload;
  });
}

export async function matchBtcSalesVouchers(query, id, admin) {
  requireApprover(admin, "BTC sales matching");
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "BTCRES-MUTATE-LOCK", async () => {
    const loaded = await loadPreparedBtc(query, id);
    if (["btc_resolved", "btc_rejected"].includes(loaded.session.status) || ["resolved", "rejected"].includes(loaded.payload.resolutionStatus)) {
      throw httpError("Resolved or rejected BTC cases cannot match sales vouchers", 409);
    }
    const context = await loadContext(query, {});
    const catalogRow = (context.catalog || []).find((row) => (
      row.catalogIdentity === loaded.payload.catalogIdentity
      || String(row.itemCode || "") === String(loaded.payload.itemCode || "")
    ));
    const sales = (await loadSalesEvidence(query)).map((sale) => ({
      ...sale,
      productId: sale.productId || catalogRow?.productId || loaded.payload.productId || null,
      uom: sale.uom || sale.originalUom || sale.inventoryUom || "",
    }));
    const match = matchBillToCutSales({
      itemCode: loaded.payload.itemCode,
      remainingQuantity: loaded.payload.remainingQuantity ?? loaded.payload.difference,
      difference: loaded.payload.difference,
      allocations: loaded.payload.allocations || [],
      matchedVoucherLines: loaded.payload.matchedVoucherLines || [],
    }, sales, {
      usedVoucherLines: await loadUsedVoucherLines(query, id),
      unitConfig: context.unitConfig,
      productId: loaded.payload.productId || null,
    });
    const newlyMatched = match.matches.filter((row) => row.status === "matched");
    const remainingReduced = newlyMatched.some((row) => Number(row.remainingReducedBy || 0) > 0);
    const payload = {
      ...loaded.payload,
      salesMatch: match,
      matchedVoucherLines: [...(loaded.payload.matchedVoucherLines || []), ...newlyMatched],
      remainingQuantity: remainingReduced ? match.remainingAfterMatch : (loaded.payload.remainingQuantity ?? loaded.payload.difference),
      history: [...(loaded.payload.history || []), { action: "match_sales", actorId: admin?.id || null, at: new Date().toISOString() }],
      busyStockChanged: false,
      postingConfirmed: loaded.payload.postingConfirmed === true,
    };
    const updated = await query(
      "UPDATE inventory_sheet_sync_history SET error_json = ? WHERE id = ? AND worksheet_key = 'btc' AND status IN ('btc_prepared', 'btc_allocated')",
      [JSON.stringify(payload), id]
    );
    assertUpdated(updated, "BTC case changed during voucher matching");
    return payload;
  });
}

export async function confirmBtcResolutionPosting(query, id, admin, evidence = {}) {
  requireApprover(admin, "BTC posting confirmation");
  if (!evidence.reference && !evidence.voucher && !evidence.snapshotId) {
    throw httpError("Authoritative BUSY evidence is required before posting can be confirmed", 422);
  }
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "BTCRES-MUTATE-LOCK", async () => {
    const loaded = await loadPreparedBtc(query, id);
    if (["btc_resolved", "btc_rejected"].includes(loaded.session.status) || ["resolved", "rejected"].includes(loaded.payload.resolutionStatus)) {
      throw httpError("Resolved or rejected BTC cases cannot confirm posting", 409);
    }
    const remaining = Number(loaded.payload.remainingQuantity ?? loaded.payload.difference ?? 0);
    const allocated = (loaded.payload.allocations || []).reduce((sum, row) => sum + Number(row.quantity || 0), 0);
    const difference = Math.abs(Number(loaded.payload.difference || 0));
    if (remaining > 1e-9 || allocated + 1e-9 < difference) {
      throw httpError("BTC posting confirmation requires a fully allocated verified difference", 409);
    }
    const payload = {
      ...loaded.payload,
      resolutionStatus: "posting_confirmed",
      postingEvidence: evidence,
      postingConfirmed: true,
      busyStockChanged: false,
      history: [...(loaded.payload.history || []), { action: "confirm_posting", actorId: admin?.id || null, at: new Date().toISOString() }],
    };
    const updated = await query(
      "UPDATE inventory_sheet_sync_history SET error_json = ? WHERE id = ? AND worksheet_key = 'btc' AND status IN ('btc_prepared', 'btc_allocated')",
      [JSON.stringify(payload), id]
    );
    assertUpdated(updated, "BTC case changed during posting confirmation");
    return payload;
  });
}

export async function resolveBtcResolutionCase(query, id, admin) {
  requireApprover(admin, "BTC resolution");
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "BTCRES-MUTATE-LOCK", async () => {
    const loaded = await loadPreparedBtc(query, id);
    if (!loaded.payload.postingConfirmed) {
      throw httpError("BUSY adjustments cannot be marked completed without verified confirmation", 409);
    }
    if (!loaded.payload.postingEvidence) {
      throw httpError("Authoritative BUSY evidence is required before marking the case resolved", 409);
    }
    const payload = {
      ...loaded.payload,
      resolutionStatus: "resolved",
      remainingQuantity: loaded.payload.remainingQuantity || "0.000000",
      busyStockChanged: false,
      history: [...(loaded.payload.history || []), { action: "resolve", actorId: admin?.id || null, at: new Date().toISOString() }],
    };
    const updated = await query(
      "UPDATE inventory_sheet_sync_history SET status = 'btc_resolved', error_json = ? WHERE id = ? AND status IN ('btc_prepared', 'btc_allocated')",
      [JSON.stringify(payload), id]
    );
    assertUpdated(updated, "BTC case changed during concurrent resolution");
    return payload;
  });
}

export async function rejectBtcResolutionCase(query, id, admin, reason = "") {
  requireApprover(admin, "BTC rejection");
  if (!String(reason || "").trim()) throw httpError("A rejection reason is required", 422);
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "BTCRES-MUTATE-LOCK", async () => {
    const loaded = await loadPreparedBtc(query, id);
    const payload = {
      ...loaded.payload,
      resolutionStatus: "rejected",
      rejectionReason: reason,
      busyStockChanged: false,
      history: [...(loaded.payload.history || []), { action: "reject", reason, actorId: admin?.id || null, at: new Date().toISOString() }],
    };
    const updated = await query(
      "UPDATE inventory_sheet_sync_history SET status = 'btc_rejected', error_json = ? WHERE id = ? AND status IN ('btc_prepared', 'btc_allocated')",
      [JSON.stringify(payload), id]
    );
    assertUpdated(updated, "BTC case changed during concurrent rejection");
    return payload;
  });
}

async function previousSheetRows(query, worksheetKey) {
  const rows = await query(
    "SELECT row_identity, row_hash, payload_json FROM inventory_sheet_row_versions WHERE worksheet_key = ?",
    [worksheetKey]
  ).catch(() => []);
  return rows.map((row) => ({ rowIdentity: row.row_identity, rowHash: row.row_hash, payload: parseJson(row.payload_json) }));
}

export async function previewMovementSheetSync(query, { worksheetKey, rows = [] } = {}) {
  await requirePersistence(query);
  if (!["transfers", "btc"].includes(worksheetKey)) throw httpError("Only Stock Transfers and BTC worksheets are prepared in this step", 422);
  const worksheet = SHEET_WORKSHEETS.find((item) => item.key === worksheetKey);
  const previous = await previousSheetRows(query, sheetPreviewKey(worksheetKey));
  const preview = previewSheetRows({ worksheetKey, rows, previous });
  return {
    ...preview,
    headers: worksheet?.headers || [],
    protectedFields: worksheet?.protectedFields || [],
    staffInputFields: worksheet?.staffInputFields || [],
  };
}

export async function stageMovementSheetSync(query, payload = {}, admin = null) {
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "SHEET-MUTATE-LOCK", async () => {
    const preview = await previewMovementSheetSync(query, payload);
    if (preview.duplicates.length || preview.conflicts.length) {
      throw httpError(preview.conflicts[0]?.reason || preview.duplicates[0]?.reason || "Sheet preview is blocked", 409);
    }
    const hash = sha256(JSON.stringify(preview.accepted.map((row) => row.rowHash)));
    const ref = syncRef(payload.worksheetKey === "btc" ? "BSH" : "TSH", hash);
    const existing = await query("SELECT id FROM inventory_sheet_sync_history WHERE sync_ref = ? LIMIT 1", [ref]);
    if (existing[0]) throw httpError("This sheet submission was already staged", 409);
    await query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES (?, 'google-sheets-preview', ?, ?, ?, 0, 0, 'sheet_preview_staged', 1, ?, ?)`,
      [
        ref,
        sheetPreviewKey(payload.worksheetKey),
        preview.accepted.length,
        preview.accepted.length,
        admin?.id || null,
        JSON.stringify({ ...preview, googleApiEnabled: false, schedulerEnabled: false }),
      ]
    );
    for (const row of preview.accepted) {
      await query(
        `INSERT INTO inventory_sheet_row_versions
          (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
         VALUES (?, ?, ?, 1, ?, ?)
         ON DUPLICATE KEY UPDATE row_version = row_version + 1, row_hash = VALUES(row_hash), payload_json = VALUES(payload_json)`,
        ["google-sheets-preview", sheetPreviewKey(payload.worksheetKey), row.rowIdentity, row.rowHash, JSON.stringify(row)]
      );
    }
    return preview;
  });
}

export function movementGates() {
  return { ...MOVEMENT_GATES };
}
