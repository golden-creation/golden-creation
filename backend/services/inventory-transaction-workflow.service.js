import crypto from "node:crypto";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { canApproveCounts } from "./physical-count.service.js";
import { SHEET_PERSISTENCE_TABLES } from "../scripts/inventory-sheet-persistence-schema.js";
import { loadOperationalQuarantine } from "./catalog-identity-conflicts.js";
import { detectInventorySchema } from "./inventory-schema-compat.js";
import { loadUnitConfigContext } from "./inventory-unit-config.js";
import { loadApprovedBusyCodeMappings, withInventoryWorkflowLock } from "./busy-correction-approval.service.js";
import { loadApprovedVerifiedBusySnapshot } from "./busy-verified-snapshot.service.js";
import {
  TRANSACTION_GATES,
  processInventoryTransactions,
} from "./inventory-transaction-engine.js";
import { inspectTransactionWorkbook, transactionsFromExcelRegister } from "./inventory-transaction-excel-adapter.js";
import {
  busyApiIntegrationStatus,
  createBusyApiConnector,
  createDisabledBusyNetworkAdapter,
  createFakeBusyTransport,
} from "./busy-api-connector.js";

const WORKSHEET = {
  purchase: "busy_purchase_register_txn",
  sales: "busy_sales_register_txn",
};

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

function worksheetFor(importType) {
  return importType === "sales" ? WORKSHEET.sales : WORKSHEET.purchase;
}

function syncRefFor(hash) {
  return `BIT-${String(hash).slice(0, 36)}`;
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
    throw httpError("Purchase and sales processing requires the four Google Sheets persistence tables", 409);
  }
}

function requireApprover(admin) {
  if (!canApproveCounts(admin)) throw httpError("Purchase and sales approval permission is required", 403);
}

async function loadCatalog(query) {
  let products = [];
  try {
    products = await query("SELECT id, sku FROM products WHERE deleted_at IS NULL");
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
    try {
      products = await query("SELECT id, sku FROM products");
    } catch (inner) {
      if (inner?.code !== "ER_NO_SUCH_TABLE" && inner?.errno !== 1146) throw inner;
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
    });
  }
  return catalog;
}

async function loadWebsiteContext(query) {
  const websiteOrdersByRef = new Map();
  const websiteOrderItems = [];
  const addOrder = (order) => {
    for (const key of [order.order_number, order.sequential_order_no].map((value) => String(value || "").trim()).filter(Boolean)) {
      const current = websiteOrdersByRef.get(key) || [];
      if (!current.some((row) => Number(row.id) === Number(order.id))) current.push(order);
      websiteOrdersByRef.set(key, current);
    }
  };
  try {
    const orders = await query(
      `SELECT id, order_number, CAST(sequential_order_no AS CHAR) AS sequential_order_no, order_status, payment_status, physical_stock_deducted_at
         FROM orders`
    );
    for (const order of orders) addOrder(order);
  } catch (error) {
    if (error?.code === "ER_BAD_FIELD_ERROR") {
      const orders = await query(
        "SELECT id, order_number, CAST(sequential_order_no AS CHAR) AS sequential_order_no, order_status, payment_status FROM orders"
      ).catch(() => []);
      for (const order of orders) addOrder(order);
    } else if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) {
      throw error;
    }
  }
  try {
    const extra = await query("SELECT id, payment_method FROM orders");
    const byId = new Map(extra.map((row) => [Number(row.id), row.payment_method]));
    for (const list of websiteOrdersByRef.values()) {
      for (const order of list) order.payment_method = byId.get(Number(order.id)) || order.payment_method;
    }
  } catch {
    // Historical orders may not store payment_method. Payment logic is unchanged.
  }
  try {
    const items = await query("SELECT id, order_id, product_id, variant_sku FROM order_items");
    websiteOrderItems.push(...items);
  } catch (error) {
    if (error?.code === "ER_BAD_FIELD_ERROR") {
      const items = await query("SELECT id, order_id, product_id FROM order_items").catch(() => []);
      websiteOrderItems.push(...items);
    } else if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) {
      throw error;
    }
  }
  return { websiteOrdersByRef, websiteOrderItems };
}

async function loadPrevious(query, importType) {
  const worksheetKey = worksheetFor(importType);
  const previousStableIdentities = new Set();
  const previousWebsiteLineRefs = new Set();
  const previousVoucherLines = new Map();
  const previousVoucherFingerprints = new Set();
  const hashes = new Set();
  const periods = [];
  if (!(await sheetPersistenceReady(query))) {
    return { previousStableIdentities, previousWebsiteLineRefs, previousVoucherLines, previousVoucherFingerprints, hashes, periods };
  }
  const sessions = await query(
    "SELECT sync_ref, status, error_json FROM inventory_sheet_sync_history WHERE worksheet_key = ? ORDER BY id ASC",
    [worksheetKey]
  ).catch(() => []);
  for (const session of sessions) {
    if (session.status === "txn_batch_reversed") continue;
    const payload = parseJson(session.error_json);
    if (payload.fileSha256) hashes.add(payload.fileSha256);
    if (payload.dateFrom && payload.dateTo) periods.push({ from: payload.dateFrom, to: payload.dateTo, status: session.status });
    const rows = await query(
      "SELECT payload_json FROM inventory_sheet_row_versions WHERE spreadsheet_id = ? AND worksheet_key = ?",
      [session.sync_ref, worksheetKey]
    ).catch(() => []);
    for (const row of rows) {
      const item = parseJson(row.payload_json);
      if (item.stableVoucherLineIdentity) {
        previousStableIdentities.add(item.stableVoucherLineIdentity);
        previousVoucherLines.set(item.stableVoucherLineIdentity, item);
      }
      if (item.website?.websiteOrderItemRef) {
        previousWebsiteLineRefs.add(`web:${item.website.websiteOrderId}:${item.website.websiteOrderItemRef}`);
      }
      if (item.voucherFingerprint) previousVoucherFingerprints.add(item.voucherFingerprint);
    }
  }
  return { previousStableIdentities, previousWebsiteLineRefs, previousVoucherLines, previousVoucherFingerprints, hashes, periods, sessions };
}

function overlappingPeriod(periods, dateFrom, dateTo) {
  if (!dateFrom || !dateTo) return false;
  return periods.some((period) => period.from && period.to && period.from <= dateTo && dateFrom <= period.to);
}

async function buildContext(query, { importType, source, fileSha256, dateFrom, dateTo }) {
  const previous = await loadPrevious(query, importType);
  const snapshot = await loadApprovedVerifiedBusySnapshot(query);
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
  } catch (error) {
    throw httpError("Quarantine evidence could not be loaded", 409);
  }
  const website = await loadWebsiteContext(query);
  return {
    source,
    catalog: await loadCatalog(query),
    approvedMappings: await loadApprovedBusyCodeMappings(query),
    unitConfig,
    quarantine,
    snapshotDate: snapshot.snapshot?.snapshotDate || "",
    snapshot,
    duplicateFile: Boolean(fileSha256 && previous.hashes.has(fileSha256)),
    overlappingPeriod: overlappingPeriod(previous.periods, dateFrom, dateTo),
    ...previous,
    ...website,
  };
}

export async function inspectBusyTransactions(buffer, fileName) {
  return inspectTransactionWorkbook(buffer, fileName);
}

export async function previewBusyTransactions(query, payload = {}, admin = null) {
  await requirePersistence(query);
  const importType = payload.importType === "sales" ? "sales" : "purchase";
  const source = payload.source === "busy_api_fake" ? "busy_api_fake" : payload.source === "manual" ? "manual" : "excel";
  let adapterResult;
  let fileSha256 = payload.fileSha256 || "";
  if (source === "manual") {
    if (!Array.isArray(payload.transactions) || !payload.transactions.length) {
      throw httpError("Manual purchase or sales rows are required", 400);
    }
    adapterResult = {
      fileName: payload.fileName || "manual-entry",
      importType,
      transactions: payload.transactions.map((row, index) => ({
        ...row,
        source: "manual",
        importType,
        sourceRow: row.sourceRow || index + 1,
      })),
    };
    fileSha256 = sha256(JSON.stringify({ source: "manual", importType, transactions: adapterResult.transactions }));
  } else if (source === "excel") {
    if (!payload.buffer) throw httpError("Workbook file is required", 400);
    fileSha256 = sha256(payload.buffer);
    adapterResult = await transactionsFromExcelRegister({
      buffer: payload.buffer,
      fileName: payload.fileName,
      worksheetName: payload.worksheetName,
      headerRow: payload.headerRow,
      mapping: payload.mapping,
      importType,
    });
  } else {
    const connector = createBusyApiConnector({
      transport: payload.fakeTransport || createFakeBusyTransport({ pages: payload.fakePages || {} }),
      networkEnabled: false,
    });
    const capability = importType === "sales" ? "salesRegister" : "purchaseRegister";
    const fetched = await connector.fetchAll(capability, { checkpoint: payload.checkpoint || null, idempotencyPrefix: payload.idempotencyPrefix || "preview" });
    adapterResult = {
      fileName: payload.fileName || `busy-api-fake-${capability}`,
      importType,
      transactions: fetched.records,
      checkpoint: fetched.checkpoint,
      pages: fetched.pages,
    };
    fileSha256 = sha256(JSON.stringify(adapterResult.transactions));
  }
  const dates = (adapterResult.transactions || []).map((row) => row.transactionDate).filter(Boolean).sort();
  const context = await buildContext(query, {
    importType,
    source,
    fileSha256,
    dateFrom: dates[0] || "",
    dateTo: dates[dates.length - 1] || "",
  });
  const processed = processInventoryTransactions(adapterResult.transactions, context);
  return {
    importType,
    source,
    fileName: adapterResult.fileName || payload.fileName || "",
    fileSha256,
    worksheetName: adapterResult.worksheetName || payload.worksheetName || "",
    mapping: adapterResult.mapping || payload.mapping || {},
    dateFrom: dates[0] || null,
    dateTo: dates[dates.length - 1] || null,
    snapshotDate: processed.snapshotDate,
    counts: processed.counts,
    transactions: processed.transactions,
    matchingSha256: processed.matchingSha256,
    bills: adapterResult.bills || [],
    checkpoint: adapterResult.checkpoint || null,
    pages: adapterResult.pages || null,
    actorId: admin?.id || null,
    gates: TRANSACTION_GATES,
    postingEnabled: false,
    schedulerEnabled: false,
    busyApi: busyApiIntegrationStatus(),
    operationalStockChanged: false,
    websiteStockChanged: false,
    assumedFactorOne: false,
  };
}

export async function stageBusyTransactions(query, payload = {}, admin = null) {
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "BIT-MUTATE-LOCK", async () => {
    const preview = await previewBusyTransactions(query, payload, admin);
    const syncRef = syncRefFor(preview.fileSha256);
    const existing = await query(
      "SELECT id, sync_ref, error_json FROM inventory_sheet_sync_history WHERE worksheet_key = ?",
      [worksheetFor(preview.importType)]
    ).catch(() => []);
    if (existing.some((row) => row.sync_ref === syncRef || parseJson(row.error_json).fileSha256 === preview.fileSha256)) {
      throw httpError("This purchase or sales batch was already staged", 409);
    }
    let insert;
    try {
      insert = await query(
        `INSERT INTO inventory_sheet_sync_history
          (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
         VALUES (?, 'busy-transactions', ?, ?, ?, ?, ?, 'txn_batch_staged', 1, ?, ?)`,
        [
          syncRef,
          worksheetFor(preview.importType),
          preview.transactions.length,
          preview.counts.eligible,
          preview.counts.rejected,
          preview.counts.ambiguous + preview.counts.duplicate + preview.counts.already_accounted,
          admin?.id || null,
          JSON.stringify({
            kind: "busy_inventory_transactions",
            importType: preview.importType,
            source: preview.source,
            fileName: preview.fileName,
            fileSha256: preview.fileSha256,
            dateFrom: preview.dateFrom,
            dateTo: preview.dateTo,
            snapshotDate: preview.snapshotDate,
            counts: preview.counts,
            matchingSha256: preview.matchingSha256,
            postingEnabled: false,
            schedulerEnabled: false,
            googleSheetsSyncEnabled: false,
            operationalStockChanged: false,
            websiteStockChanged: false,
            audit: [{ action: "stage", actorId: admin?.id || null, at: new Date().toISOString() }],
          }),
        ]
      );
    } catch (error) {
      if (error?.code === "ER_DUP_ENTRY" || error?.errno === 1062) {
        throw httpError("This purchase or sales batch was already staged", 409);
      }
      throw error;
    }
    try {
      for (const row of preview.transactions) {
        const identity = String(row.stableVoucherLineIdentity || row.sourceLineIdentity || `${row.voucherIdentity}:${row.originalItemCode}:${row.sourceRow}`).slice(0, 160);
        await query(
          `INSERT INTO inventory_sheet_row_versions
            (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
           VALUES (?, ?, ?, 1, ?, ?)`,
          [syncRef, worksheetFor(preview.importType), identity, sha256(JSON.stringify(row)), JSON.stringify(row)]
        );
      }
    } catch (error) {
      await query("DELETE FROM inventory_sheet_row_versions WHERE spreadsheet_id = ?", [syncRef]).catch(() => {});
      await query("DELETE FROM inventory_sheet_sync_history WHERE id = ? AND sync_ref = ?", [insert.insertId, syncRef]).catch(() => {});
      throw error;
    }
    return loadBusyTransactionBatch(query, insert.insertId);
  });
}

export async function loadBusyTransactionBatch(query, batchId = null) {
  await requirePersistence(query);
  const session = batchId
    ? (await query(
      "SELECT * FROM inventory_sheet_sync_history WHERE id = ? AND worksheet_key IN (?, ?) LIMIT 1",
      [batchId, WORKSHEET.purchase, WORKSHEET.sales]
    ))[0]
    : (await query(
      "SELECT * FROM inventory_sheet_sync_history WHERE worksheet_key IN (?, ?) ORDER BY id DESC LIMIT 1",
      [WORKSHEET.purchase, WORKSHEET.sales]
    ))[0];
  if (!session) return { batch: null, transactions: [], audit: [] };
  const payload = parseJson(session.error_json);
  const rows = await query(
    "SELECT payload_json FROM inventory_sheet_row_versions WHERE spreadsheet_id = ? AND worksheet_key = ? ORDER BY id",
    [session.sync_ref, session.worksheet_key]
  );
  return {
    batch: {
      ...payload,
      id: session.id,
      batchRef: session.sync_ref,
      status: session.status,
      createdAt: session.created_at,
      actorId: session.actor_id,
      postingEnabled: false,
      schedulerEnabled: false,
      approved: session.status === "txn_batch_approved",
    },
    transactions: rows.map((row) => parseJson(row.payload_json)),
    audit: payload.audit || [],
  };
}

export async function listBusyTransactionHistory(query, importType = "") {
  if (!(await sheetPersistenceReady(query))) return [];
  const keys = importType === "sales"
    ? [WORKSHEET.sales]
    : importType === "purchase"
      ? [WORKSHEET.purchase]
      : [WORKSHEET.purchase, WORKSHEET.sales];
  const rows = await query(
    `SELECT id, sync_ref, worksheet_key, status, error_json, created_at, actor_id
       FROM inventory_sheet_sync_history
      WHERE worksheet_key IN (${keys.map(() => "?").join(",")})
      ORDER BY id DESC LIMIT 50`,
    keys
  ).catch(() => []);
  return rows.map((row) => {
    const payload = parseJson(row.error_json);
    return {
      id: row.id,
      batchRef: row.sync_ref,
      worksheetKey: row.worksheet_key,
      status: row.status,
      createdAt: row.created_at,
      actorId: row.actor_id,
      importType: payload.importType,
      source: payload.source,
      fileName: payload.fileName,
      dateFrom: payload.dateFrom,
      dateTo: payload.dateTo,
      counts: payload.counts,
      postingEnabled: false,
    };
  });
}

export async function approveBusyTransactionBatch(query, admin, batchId) {
  requireApprover(admin);
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "BIT-MUTATE-LOCK", async () => {
    const loaded = await loadBusyTransactionBatch(query, Number(batchId));
    if (!loaded.batch) throw httpError("Transaction batch was not found", 404);
    if (loaded.batch.status === "txn_batch_approved") throw httpError("This transaction batch is already approved", 409);
    if (loaded.batch.status !== "txn_batch_staged") throw httpError("Only staged transaction batches can be approved", 409);
    const payload = {
      ...loaded.batch,
      postingEnabled: false,
      schedulerEnabled: false,
      operationalStockChanged: false,
      websiteStockChanged: false,
      audit: [...(loaded.audit || []), { action: "approve_evidence", actorId: admin?.id || null, at: new Date().toISOString() }],
    };
    await query(
      "UPDATE inventory_sheet_sync_history SET status = 'txn_batch_approved', preview_only = 1, error_json = ? WHERE id = ?",
      [JSON.stringify(payload), loaded.batch.id]
    );
    return loadBusyTransactionBatch(query, loaded.batch.id);
  });
}

export async function simulateBusyTransactionPosting(query, batchId) {
  const loaded = await loadBusyTransactionBatch(query, Number(batchId));
  if (!loaded.batch) throw httpError("Transaction batch was not found", 404);
  return {
    batchId: loaded.batch.id,
    postingEnabled: false,
    simulated: true,
    operationalStockChanged: false,
    websiteStockChanged: false,
    busyPosted: false,
    lines: (loaded.transactions || []).map((row) => ({
      voucherIdentity: row.voucherIdentity,
      originalItemCode: row.originalItemCode,
      status: row.status,
      saleSource: row.saleSource,
      stockImpactPreview: row.stockImpactPreview,
      postingBlocked: true,
      reason: row.status === "eligible"
        ? "Operational posting remains disabled"
        : (row.errors || [])[0] || "Posting blocked",
    })),
  };
}

export async function reverseBusyTransactionBatch(query, admin, batchId, reason = "") {
  requireApprover(admin);
  if (!String(reason || "").trim()) throw httpError("A reversal reason is required", 422);
  await requirePersistence(query);
  return withInventoryWorkflowLock(query, "BIT-MUTATE-LOCK", async () => {
    const loaded = await loadBusyTransactionBatch(query, Number(batchId));
    if (!loaded.batch) throw httpError("Transaction batch was not found", 404);
    if (loaded.batch.status === "txn_batch_reversed") throw httpError("This transaction batch is already reversed", 409);
    const payload = {
      ...loaded.batch,
      reversalReason: String(reason).trim(),
      postingEnabled: false,
      operationalStockChanged: false,
      websiteStockChanged: false,
      audit: [...(loaded.audit || []), { action: "reverse_evidence", reason: String(reason).trim(), actorId: admin?.id || null, at: new Date().toISOString() }],
    };
    await query(
      "UPDATE inventory_sheet_sync_history SET status = 'txn_batch_reversed', error_json = ? WHERE id = ?",
      [JSON.stringify(payload), loaded.batch.id]
    );
    return loadBusyTransactionBatch(query, loaded.batch.id);
  });
}

export function transactionReportRows(loaded) {
  return (loaded.transactions || []).map((row) => ({
    source: row.source,
    transaction_type: row.transactionType,
    voucher_identity: row.voucherIdentity,
    voucher_line_id: row.voucherLineId,
    transaction_date: row.transactionDate,
    material_centre: row.materialCentre,
    item_code: preserveItemCode(row.originalItemCode),
    quantity: row.quantity,
    uom: row.uom,
    inventory_quantity: row.conversion?.inventoryQuantity ?? "",
    status: row.status,
    sale_source: row.saleSource || "",
    website_order: row.website?.websiteOrderNumber || "",
    stock_impact_preview: row.stockImpactPreview,
    errors: (row.errors || []).join("; "),
  }));
}

export function runTransactionSchedulerTick() {
  return {
    ran: false,
    schedulerEnabled: false,
    postingEnabled: false,
    reason: "scheduler_disabled",
  };
}

export async function runManualTransactionBatch(query, payload = {}, admin = null) {
  return stageBusyTransactions(query, payload, admin);
}

export function futureGoogleSheetsTransactionSync() {
  return {
    enabled: false,
    persistence: "inventory_sheet_sync_history",
    reason: "google_sheets_sync_disabled",
  };
}

export function disabledBusyApiNetwork() {
  return createDisabledBusyNetworkAdapter();
}
