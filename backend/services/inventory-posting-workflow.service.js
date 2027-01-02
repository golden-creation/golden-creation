import crypto from "node:crypto";
import { MANUAL_ENTRY_GATES } from "./inventory-manual-entry.js";
import { previewManualEntryBatch } from "./inventory-manual-entry.service.js";
import { withInventoryWorkflowLock } from "./busy-correction-approval.service.js";
import { canApproveCounts } from "./physical-count.service.js";
import {
  hydratePostingLine,
  isolatedPostingEnabled,
  postingIdentityExists,
  readCombinedStock,
} from "./inventory-posting-engine.js";
import {
  postApprovedCounts,
  postBtcResolution,
  postInventoryAdjustment,
  postingGates,
  postManualTransactions,
  postStockTransfer,
  reverseIsolatedPosting,
} from "./inventory-posting.service.js";

export const POSTING_WORKFLOW_SECTIONS = [
  "shop",
  "warehouse",
  "purchase",
  "sales",
  "transfer",
  "adjustment",
  "btc",
];

export const POSTING_WORKFLOW_STATUSES = [
  "draft",
  "submitted",
  "approved",
  "posted",
  "rejected",
  "reversed",
];

const WORKSHEET_KEY = "inventory_posting_wf";

function httpError(message, status, extra = {}) {
  const error = new Error(message);
  error.status = status;
  Object.assign(error, extra);
  return error;
}

function text(value) {
  return String(value ?? "").trim();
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

function requirePostingSection(sectionInput) {
  const section = text(sectionInput).toLowerCase();
  if (!POSTING_WORKFLOW_SECTIONS.includes(section)) {
    throw httpError("This section does not post stock from the manual entry workflow.", 400);
  }
  return section;
}

function actorName(admin) {
  return text(admin?.full_name || admin?.name || admin?.email || "system") || "system";
}

function workflowRef(value) {
  return `WF-${crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 37)}`;
}

function requireApprover(admin) {
  if (!canApproveCounts(admin)) {
    throw httpError("Posting approval requires inventory_approve permission or Super Admin.", 403);
  }
}

async function requirePersistence(query) {
  try {
    await query("SELECT 1 FROM inventory_sheet_sync_history LIMIT 1");
  } catch (error) {
    if (error.code === "ER_NO_SUCH_TABLE") {
      throw httpError("Inventory workflow persistence is not available on this database.", 503);
    }
    throw error;
  }
}

async function websiteQty(query, productId) {
  const rows = await query("SELECT stock_quantity FROM products WHERE id = ? LIMIT 1", [productId]).catch(() => []);
  return rows[0] ? Number(rows[0].stock_quantity) : null;
}

async function loadWorkflow(query, ref) {
  const rows = await query(
    `SELECT id, sync_ref, status, error_json, actor_id, created_at
       FROM inventory_sheet_sync_history
      WHERE worksheet_key = ? AND sync_ref = ?
      LIMIT 1`,
    [WORKSHEET_KEY, ref]
  );
  if (!rows[0]) throw httpError("Posting workflow record was not found.", 404);
  return { ...rows[0], body: parseJson(rows[0].error_json) };
}

async function saveWorkflow(query, { ref, status, body, admin }) {
  const existing = await query(
    `SELECT id FROM inventory_sheet_sync_history WHERE worksheet_key = ? AND sync_ref = ? LIMIT 1`,
    [WORKSHEET_KEY, ref]
  );
  const values = [
    status,
    JSON.stringify(body),
    body.rows?.length || 0,
    body.rows?.length || 0,
    body.validationErrors?.length || 0,
    admin?.id || null,
  ];
  if (existing[0]) {
    await query(
      `UPDATE inventory_sheet_sync_history
          SET status = ?, error_json = ?, row_count = ?, accepted_count = ?,
              rejected_count = ?, actor_id = ?
        WHERE id = ?`,
      [...values, existing[0].id]
    );
    return existing[0].id;
  }
  await query(
    `INSERT INTO inventory_sheet_sync_history
       (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count,
        conflict_count, status, preview_only, actor_id, error_json)
     VALUES (?, 'inventory-posting-wf', ?, ?, ?, ?, 0, ?, 0, ?, ?)`,
    [
      ref,
      WORKSHEET_KEY,
      body.rows?.length || 0,
      body.rows?.length || 0,
      body.validationErrors?.length || 0,
      status,
      admin?.id || null,
      JSON.stringify(body),
    ]
  );
  return true;
}

function acceptedRows(preview) {
  return (preview.rows || []).filter((row) => row.status === "accepted");
}

function rejectedErrors(preview) {
  return (preview.rows || [])
    .filter((row) => row.status === "rejected")
    .flatMap((row) => (row.errors || []).map((error) => `Row ${row.rowNumber}: ${error}`));
}

function locationFor(section, row, context) {
  if (section === "shop") return { source: "shop", destination: "" };
  if (section === "warehouse" || section === "purchase") return { source: "warehouse", destination: "" };
  if (section === "sales" || section === "btc") return { source: text(row.bucket || context.bucket) || "shop", destination: "" };
  if (section === "adjustment") return { source: text(row.bucket || context.bucket) || "shop", destination: "" };
  return {
    source: text(row.sourceBucket || context.sourceBucket),
    destination: text(row.destinationBucket || context.destinationBucket),
  };
}

function proposedQuantity(section, row, current) {
  const quantity = Number(row.newCount ?? row.quantity ?? 0);
  if (current == null || !Number.isFinite(current)) {
    if (section === "shop" || section === "warehouse") return quantity;
    return null;
  }
  if (section === "shop" || section === "warehouse") return quantity;
  if (section === "purchase") return current + quantity;
  if (section === "sales" || section === "btc") return current - quantity;
  if (section === "adjustment") {
    const reason = text(row.reason);
    const direction = text(row.direction).toLowerCase();
    const decrease = ["damaged", "missing", "supplier_return", "write_off"].includes(reason)
      || direction === "decrease"
      || direction === "out";
    return decrease ? current - quantity : current + quantity;
  }
  if (section === "transfer") return current - quantity;
  return current;
}

async function confirmationLine(query, section, row, context) {
  const productId = Number(row.productId || row.catalogMatch?.productId);
  const variantId = row.variantId || row.catalogMatch?.variantId || null;
  const verifiedUom = text(row.verifiedUom || row.catalogMatch?.inventoryUom || row.uom);
  const locations = locationFor(section, row, context);
  const errors = [];
  if (!productId) errors.push("Verified catalog match is required before posting.");
  if (section === "btc" && !productId) errors.push("BTC posting requires a verified product or SKU.");
  let stock = null;
  let websiteStock = null;
  let conversionOk = true;
  if (productId) {
    stock = await readCombinedStock(query, { productId, variantId });
    websiteStock = await websiteQty(query, productId);
    try {
      await hydratePostingLine(query, {
        productId,
        variantId,
        itemCode: row.itemCode,
        quantity: row.newCount ?? row.quantity,
        newCount: row.newCount,
        uom: row.uom,
        verifiedUom,
      });
    } catch (error) {
      conversionOk = false;
      errors.push(error.message || "UOM conversion is blocked");
    }
  }
  const current = stock && locations.source ? stock[locations.source] : null;
  const reserved = stock && locations.source
    ? Number(locations.source === "shop" ? stock.shopReserved : stock.warehouseReserved || 0)
    : null;
  const available = current == null || reserved == null ? null : current - reserved;
  const quantity = Number(row.newCount ?? row.quantity ?? 0);
  const proposed = proposedQuantity(section, row, current);
  if ((section === "sales" || section === "purchase" || section === "transfer" || section === "adjustment" || section === "btc")
    && current == null) {
    errors.push("Physical stock is not recorded. Missing counts are not treated as zero.");
  }
  if (proposed != null && reserved != null && proposed < reserved) {
    errors.push("Proposed stock would overcommit reserved quantity.");
  }
  if (proposed != null && proposed < 0) {
    errors.push("Proposed stock would become negative.");
  }
  const destinationCurrent = stock && locations.destination ? stock[locations.destination] : null;
  return {
    rowNumber: row.rowNumber,
    productId: productId || null,
    variantId: variantId || null,
    productName: row.productName || row.catalogMatch?.productName || "",
    sku: row.itemCode || row.busyItemCode || "",
    verifiedUom,
    enteredUom: text(row.uom),
    currentStock: current,
    adjustmentQuantity: quantity,
    proposedNewStock: proposed,
    sourceLocation: locations.source,
    destinationLocation: locations.destination,
    destinationCurrentStock: destinationCurrent,
    destinationProposedStock: section === "transfer" && destinationCurrent != null ? destinationCurrent + quantity : null,
    reservedQuantity: reserved,
    availableQuantity: available,
    reason: text(row.reason || row.remarks || ""),
    reference: text(row.voucherNo || row.caseId || row.evidence || context.sourceReference || context.countDate || ""),
    websiteStock,
    conversionOk,
    errors,
  };
}

export async function previewPostingWorkflow(query, payload = {}, admin = null) {
  const section = requirePostingSection(payload.section);
  const preview = await previewManualEntryBatch(query, payload, admin);
  const gates = await postingGates(query);
  const lines = [];
  for (const row of acceptedRows(preview)) {
    lines.push(await confirmationLine(query, section, row, payload.context || {}));
  }
  const validationErrors = [
    ...rejectedErrors(preview),
    ...lines.flatMap((line) => line.errors.map((error) => `Row ${line.rowNumber}: ${error}`)),
  ];
  return {
    section,
    preview,
    confirmation: lines,
    validationErrors,
    accepted: preview.accepted,
    rejected: preview.rejected,
    pending: preview.pending,
    canApprove: canApproveCounts(admin),
    canSubmit: true,
    isolatedPostingEnabled: Boolean(gates.isolatedPostingEnabled),
    productionPostingEnabled: false,
    gates: {
      ...MANUAL_ENTRY_GATES,
      ...gates,
      productionPostingEnabled: false,
      websiteStockWrites: false,
      busyBookStockWrites: false,
      busyApiNetworkEnabled: false,
      googleSheetsSyncEnabled: false,
    },
    actualStockPosting: Boolean(gates.isolatedPostingEnabled) && validationErrors.length === 0,
  };
}

function postingPayloadFromWorkflow(section, workflow) {
  const rows = workflow.rows || [];
  const context = workflow.context || {};
  const clientRequestId = workflow.workflowRef;
  if (section === "shop" || section === "warehouse") {
    return {
      bucket: section,
      sessionRef: clientRequestId,
      lines: rows.map((row) => ({
        productId: row.productId || row.catalogMatch?.productId,
        variantId: row.variantId || row.catalogMatch?.variantId,
        itemCode: row.itemCode,
        newCount: row.newCount,
        uom: row.uom || row.verifiedUom,
      })),
    };
  }
  if (section === "purchase" || section === "sales") {
    return {
      importType: section,
      clientRequestId,
      lines: rows.map((row, index) => ({
        productId: row.productId || row.catalogMatch?.productId,
        variantId: row.variantId || row.catalogMatch?.variantId,
        itemCode: row.itemCode,
        voucherNo: row.voucherNo,
        voucherLineId: row.voucherLineId || String(index + 1),
        quantity: row.quantity,
        uom: row.uom || row.verifiedUom,
        verifiedUom: row.verifiedUom,
        stableVoucherLineIdentity: `${section}|${row.voucherNo}|${row.voucherLineId || index + 1}|${row.itemCode}`,
      })),
    };
  }
  if (section === "transfer") {
    return {
      clientRequestId,
      sourceBucket: context.sourceBucket || rows[0]?.sourceBucket,
      destinationBucket: context.destinationBucket || rows[0]?.destinationBucket,
      lines: rows.map((row) => ({
        productId: row.productId || row.catalogMatch?.productId,
        variantId: row.variantId || row.catalogMatch?.variantId,
        itemCode: row.itemCode,
        quantity: row.quantity,
        uom: row.uom || row.verifiedUom,
      })),
    };
  }
  const lines = rows.map((row) => ({
    productId: row.productId || row.catalogMatch?.productId,
    variantId: row.variantId || row.catalogMatch?.variantId,
    itemCode: row.itemCode,
    quantity: row.quantity,
    uom: row.uom || row.verifiedUom,
    reason: section === "btc" ? "btc_resolution" : row.reason,
    direction: section === "btc" ? "decrease" : row.direction,
    bucket: row.bucket || context.bucket || "shop",
  }));
  if (section === "btc") return { clientRequestId, lines };
  return { clientRequestId, lines };
}

async function executeSectionPosting(query, section, payload, admin) {
  if (section === "shop" || section === "warehouse") return postApprovedCounts(query, payload, admin);
  if (section === "purchase" || section === "sales") return postManualTransactions(query, payload, admin);
  if (section === "transfer") return postStockTransfer(query, payload, admin);
  if (section === "adjustment") return postInventoryAdjustment(query, payload, admin);
  return postBtcResolution(query, payload, admin);
}

export async function submitPostingWorkflow(query, payload = {}, admin = null) {
  const section = requirePostingSection(payload.section);
  const clientRequestId = text(payload.clientRequestId);
  if (!clientRequestId) throw httpError("A client request id is required to submit inventory for approval.", 400);
  const ref = workflowRef(clientRequestId);
  return withInventoryWorkflowLock(query, "IPW-MUTATE-LOCK", async () => {
    await requirePersistence(query);
    const existingRows = await query(
      `SELECT status, error_json FROM inventory_sheet_sync_history WHERE worksheet_key = ? AND sync_ref = ? LIMIT 1`,
      [WORKSHEET_KEY, ref]
    );
    if (existingRows[0] && ["submitted", "approved", "posted", "reversed"].includes(existingRows[0].status)) {
      return { ...parseJson(existingRows[0].error_json), duplicate: true, status: existingRows[0].status };
    }
    const preview = await previewPostingWorkflow(query, payload, admin);
    if (!acceptedRows(preview.preview).length) {
      throw httpError("No accepted rows are available to submit.", 409, {
        validationErrors: preview.validationErrors,
        confirmation: preview.confirmation,
      });
    }
    if (preview.validationErrors.length) {
      throw httpError("This entry has validation errors and cannot be submitted.", 409, {
        validationErrors: preview.validationErrors,
        confirmation: preview.confirmation,
      });
    }
    const body = {
      workflowRef: ref,
      clientRequestId,
      section,
      status: "submitted",
      rows: acceptedRows(preview.preview),
      context: payload.context || {},
      confirmation: preview.confirmation,
      validationErrors: [],
      submittedBy: actorName(admin),
      submittedByAdminId: admin?.id || null,
      submittedAt: new Date().toISOString(),
      postingIdentity: null,
      actualStockPosting: false,
      websiteStockUpdated: false,
      busyBookStockUpdated: false,
    };
    await saveWorkflow(query, { ref, status: "submitted", body, admin });
    return { ...body, duplicate: false, posted: false };
  });
}

export async function approveAndPostWorkflow(query, payload = {}, admin = null) {
  requireApprover(admin);
  const ref = text(payload.workflowRef);
  if (!ref) throw httpError("A workflow reference is required to approve and post.", 400);
  return withInventoryWorkflowLock(query, "IPW-MUTATE-LOCK", async () => {
    const record = await loadWorkflow(query, ref);
    if (record.body.status === "posted" || record.status === "posted") {
      return { ...record.body, duplicate: true, posted: true };
    }
    if (record.body.status === "reversed" || record.status === "reversed") {
      throw httpError("A reversed workflow cannot be posted again.", 409);
    }
    if (!["submitted", "approved"].includes(record.body.status || record.status)) {
      throw httpError("Only submitted inventory can be approved and posted.", 409);
    }
    const section = requirePostingSection(record.body.section);
    const postingPayload = postingPayloadFromWorkflow(section, record.body);
    const posted = await executeSectionPosting(query, section, postingPayload, admin);
    const postingIdentity = posted.identity || ref;
    const body = {
      ...record.body,
      status: "posted",
      approvedBy: actorName(admin),
      approvedByAdminId: admin?.id || null,
      postedAt: new Date().toISOString(),
      postingIdentity,
      postingResult: {
        identity: postingIdentity,
        posted: posted.posted,
        idempotentReplay: Boolean(posted.idempotentReplay),
        websiteStockChanged: false,
        busyBookStockChanged: false,
      },
      actualStockPosting: true,
      websiteStockUpdated: false,
      busyBookStockUpdated: false,
    };
    await saveWorkflow(query, { ref, status: "posted", body, admin });
    return { ...body, duplicate: Boolean(posted.idempotentReplay) };
  });
}

export async function rejectPostingWorkflow(query, payload = {}, admin = null) {
  requireApprover(admin);
  const ref = text(payload.workflowRef);
  const reason = text(payload.reason);
  if (!ref) throw httpError("A workflow reference is required to reject.", 400);
  if (!reason) throw httpError("A rejection reason is required.", 400);
  return withInventoryWorkflowLock(query, "IPW-MUTATE-LOCK", async () => {
    const record = await loadWorkflow(query, ref);
    if (["posted", "reversed"].includes(record.body.status || record.status)) {
      throw httpError("Posted inventory cannot be rejected; use an authorized reversal.", 409);
    }
    const body = {
      ...record.body,
      status: "rejected",
      rejectReason: reason,
      rejectedBy: actorName(admin),
      rejectedAt: new Date().toISOString(),
      actualStockPosting: false,
    };
    await saveWorkflow(query, { ref, status: "rejected", body, admin });
    return body;
  });
}

export async function reversePostedWorkflow(query, payload = {}, admin = null) {
  requireApprover(admin);
  const ref = text(payload.workflowRef);
  const reason = text(payload.reason);
  if (!ref) throw httpError("A workflow reference is required to reverse a posted transaction.", 400);
  if (!reason) throw httpError("A reversal reason is required.", 400);
  return withInventoryWorkflowLock(query, "IPW-MUTATE-LOCK", async () => {
    const record = await loadWorkflow(query, ref);
    if ((record.body.status || record.status) === "reversed") {
      return { ...record.body, duplicate: true };
    }
    if ((record.body.status || record.status) !== "posted") {
      throw httpError("Only posted inventory can be reversed.", 409);
    }
    const reversed = await reverseIsolatedPosting(query, record.body.postingIdentity, admin, reason);
    const body = {
      ...record.body,
      status: "reversed",
      reversedBy: actorName(admin),
      reversedAt: new Date().toISOString(),
      reversalReason: reason,
      reversalIdentity: reversed.identity,
      reversalResult: { reversed: true, identity: reversed.identity },
    };
    await saveWorkflow(query, { ref, status: "reversed", body, admin });
    return body;
  });
}

export async function listPostingHistory(query, filters = {}, admin = null) {
  await requirePersistence(query);
  const rows = await query(
    `SELECT id, sync_ref, status, error_json, actor_id, created_at
       FROM inventory_sheet_sync_history
      WHERE worksheet_key = ?
      ORDER BY id DESC
      LIMIT 500`,
    [WORKSHEET_KEY]
  );
  const from = text(filters.from || filters.dateFrom);
  const to = text(filters.to || filters.dateTo);
  const sku = text(filters.sku || filters.product).toLowerCase();
  const busy = text(filters.busyCode).toLowerCase();
  const location = text(filters.location).toLowerCase();
  const type = text(filters.transactionType || filters.section).toLowerCase();
  const staff = text(filters.staff).toLowerCase();
  const status = text(filters.status).toLowerCase();
  const items = rows.map((row) => {
    const body = parseJson(row.error_json);
    return {
      id: row.id,
      workflowRef: row.sync_ref,
      status: body.status || row.status,
      section: body.section,
      staff: body.submittedBy || body.approvedBy || "",
      submittedAt: body.submittedAt || row.created_at,
      postedAt: body.postedAt || null,
      confirmation: body.confirmation || [],
      rejectReason: body.rejectReason || "",
      postingIdentity: body.postingIdentity || null,
      reversalIdentity: body.reversalIdentity || null,
      body,
    };
  }).filter((item) => {
    if (status && item.status !== status) return false;
    if (type && item.section !== type) return false;
    if (staff && !String(item.staff).toLowerCase().includes(staff)) return false;
    const stamp = String(item.submittedAt || "");
    if (from && stamp && stamp.slice(0, 10) < from) return false;
    if (to && stamp && stamp.slice(0, 10) > to) return false;
    const lines = item.confirmation || [];
    if (sku && !lines.some((line) => `${line.sku} ${line.productName}`.toLowerCase().includes(sku))) return false;
    if (busy && !lines.some((line) => String(line.sku || "").toLowerCase().includes(busy))) return false;
    if (location && !lines.some((line) => String(line.sourceLocation || "").toLowerCase() === location
      || String(line.destinationLocation || "").toLowerCase() === location)) return false;
    return true;
  });
  return {
    items,
    canApprove: canApproveCounts(admin),
    isolatedPostingEnabled: isolatedPostingEnabled(),
    productionPostingEnabled: false,
    gates: await postingGates(query),
  };
}

export async function getPostingWorkflowRecord(query, ref, admin = null) {
  const record = await loadWorkflow(query, ref);
  return {
    ...record.body,
    status: record.body.status || record.status,
    canApprove: canApproveCounts(admin),
    productionPostingEnabled: false,
  };
}

export function postingWorkflowGates() {
  return {
    productionPostingEnabled: false,
    websiteStockWrites: false,
    busyBookStockWrites: false,
    busyApiNetworkEnabled: false,
    googleSheetsSyncEnabled: false,
    isolatedOnly: true,
    sections: POSTING_WORKFLOW_SECTIONS,
    statuses: POSTING_WORKFLOW_STATUSES,
  };
}

export { postingIdentityExists };
