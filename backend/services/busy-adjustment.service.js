import crypto from "node:crypto";
import { canApproveCounts } from "./physical-count.service.js";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { detectInventorySchema, refuseHistoricalInventoryWrite, SCHEMA_KIND } from "./inventory-schema-compat.js";
import { assertIdentityNotQuarantinedForOperations } from "./catalog-identity-conflicts.js";

export const ADJUSTMENT_STATES = [
  "draft",
  "pending_approval",
  "approved",
  "awaiting_busy_posting",
  "posting_confirmation_pending",
  "posted_and_verified",
  "rejected",
  "reconciliation_required",
];

export const ADJUSTMENT_REASONS = [
  "damaged",
  "untraceable",
  "bill_to_cut",
  "excess",
  "purchase_correction",
  "sales_correction",
  "other",
];

const OPEN_STATES = new Set(["draft", "pending_approval", "approved", "awaiting_busy_posting", "posting_confirmation_pending", "reconciliation_required"]);

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function adjustmentRef() {
  return `ADJ-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
}

async function schemaReady(query) {
  try {
    await query("SELECT id FROM inventory_busy_adjustments LIMIT 0");
    return true;
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) return false;
    throw error;
  }
}

async function writeAudit(query, adjustmentId, action, admin, notes = "", evidence = null) {
  await query(
    "INSERT INTO inventory_busy_adjustment_audit (adjustment_id, action, actor_id, notes, evidence_json) VALUES (?, ?, ?, ?, ?)",
    [adjustmentId, action, admin?.id || null, notes, evidence ? JSON.stringify(evidence) : null]
  );
}

async function latestSnapshotId(query) {
  const rows = await query(
    "SELECT id FROM busy_stock_snapshots WHERE status = 'confirmed' ORDER BY snapshot_date DESC, id DESC LIMIT 1"
  ).catch(() => []);
  return rows[0]?.id ? Number(rows[0].id) : null;
}

function directionForReason(reason, differenceSign) {
  if (reason === "excess" || differenceSign === "negative") return "increase_busy";
  return "decrease_busy";
}

export async function loadAdjustment(query, adjustmentId) {
  const rows = await query("SELECT * FROM inventory_busy_adjustments WHERE id = ? LIMIT 1", [adjustmentId]);
  if (!rows[0]) throw httpError("Adjustment was not found", 404);
  const lines = await query("SELECT * FROM inventory_busy_adjustment_lines WHERE adjustment_id = ? ORDER BY id", [adjustmentId]);
  const audit = await query("SELECT * FROM inventory_busy_adjustment_audit WHERE adjustment_id = ? ORDER BY id", [adjustmentId]);
  return {
    adjustment: rows[0],
    lines,
    audit,
    busyApiEnabled: false,
    officialBusyImportFormat: false,
  };
}

export async function listAdjustments(query, filters = {}) {
  if (!(await schemaReady(query))) {
    const detection = await detectInventorySchema(query).catch(() => null);
    if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
      const evidence = await query(
        "SELECT id, sync_ref, status, error_json, created_at FROM inventory_sheet_sync_history WHERE worksheet_key = 'inventory_adjustment_workflow' ORDER BY id DESC LIMIT 200"
      ).catch(() => []);
      return evidence.map((row) => {
        const payload = typeof row.error_json === "string" ? JSON.parse(row.error_json || "{}") : (row.error_json || {});
        return {
          id: row.id,
          adjustment_ref: payload.batchRef || row.sync_ref,
          item_code: payload.itemCode || payload.catalogIdentity || "",
          quantity: payload.quantity ?? null,
          status: String(row.status || "").replace(/^adj_/, ""),
          created_at: row.created_at,
          evidenceOnly: true,
        };
      });
    }
    throw httpError("BUSY adjustment schema is not installed on this isolated database", 503);
  }
  const clauses = [];
  const values = [];
  if (filters.status) {
    clauses.push("status = ?");
    values.push(filters.status);
  }
  if (filters.q) {
    clauses.push("(adjustment_ref LIKE ? OR item_code LIKE ?)");
    values.push(`%${filters.q}%`, `%${filters.q}%`);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return query(`SELECT * FROM inventory_busy_adjustments ${where} ORDER BY id DESC LIMIT 200`, values);
}

async function assertLatestSnapshot(query, snapshotId) {
  const latest = await latestSnapshotId(query);
  if (snapshotId && latest && Number(snapshotId) !== Number(latest)) {
    throw httpError("Stale BUSY snapshot approval is not allowed", 409);
  }
}

export async function prepareAdjustments(query, admin, payload = {}) {
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    throw httpError("Historical BUSY adjustments stay blocked until an approved current snapshot and physical counts exist", 409);
  }
  if (!(await schemaReady(query))) throw httpError("BUSY adjustment schema is not installed on this isolated database", 503);
  const prepared = [];
  const cases = await query(
    `SELECT * FROM inventory_reconciliation_cases
      WHERE status = 'approved' AND posting_required = 1
      ORDER BY id`
  ).catch(() => []);
  for (const item of cases) {
    const existing = await query(
      `SELECT id FROM inventory_busy_adjustments
        WHERE btc_case_id = ? AND status NOT IN ('rejected')
        LIMIT 1`,
      [item.id]
    );
    if (existing[0]) continue;
    const allocations = await query("SELECT * FROM inventory_btc_allocations WHERE case_id = ? ORDER BY id", [item.id]);
    if (!allocations.length) continue;
    const allocated = allocations.reduce((sum, row) => sum + Number(row.quantity), 0);
    if (Math.abs(allocated - Math.abs(Number(item.btc_difference))) > 1e-9) {
      throw httpError("Quantity over-allocation is not allowed", 422);
    }
    const direction = item.difference_sign === "negative" ? "increase_busy" : "decrease_busy";
    const inserted = await query(
      `INSERT INTO inventory_busy_adjustments
        (adjustment_ref, source_kind, btc_case_id, item_code, product_id, variant_id, busy_snapshot_id,
         shop_session_id, warehouse_session_id, inventory_uom, proposed_direction, quantity, status,
         staff_id, staff_name, remarks, busy_api_enabled, official_busy_import_format)
       VALUES (?, 'btc_case', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, 0, 0)`,
      [
        adjustmentRef(),
        item.id,
        preserveItemCode(item.item_code),
        item.product_id,
        item.variant_id,
        item.busy_snapshot_id,
        item.shop_session_id,
        item.warehouse_session_id,
        payload.inventoryUom || null,
        direction,
        allocated,
        admin?.id || null,
        admin?.name || admin?.email || "",
        item.remarks || "",
      ]
    );
    for (const line of allocations) {
      if (!ADJUSTMENT_REASONS.includes(line.reason_category) && line.reason_category !== "other") {
        throw httpError("Unauthorized adjustment reason", 422);
      }
      await query(
        `INSERT INTO inventory_busy_adjustment_lines
          (adjustment_id, reason_category, quantity, proposed_direction, remarks)
         VALUES (?, ?, ?, ?, ?)`,
        [inserted.insertId, line.reason_category, line.quantity, directionForReason(line.reason_category, item.difference_sign), line.remarks]
      );
    }
    await writeAudit(query, inserted.insertId, "prepared", admin, `BTC case ${item.case_ref}`);
    prepared.push(inserted.insertId);
  }

  const corrections = await query(
    `SELECT line.id, line.item_code, line.qty, line.import_kind, line.review_status, batch.id AS batch_id
       FROM inventory_register_lines line
       INNER JOIN inventory_register_batches batch ON batch.id = line.batch_id
      WHERE line.review_status IN ('unmatched', 'correction', 'manual_review')
      ORDER BY line.id DESC LIMIT 50`
  ).catch(() => []);
  for (const line of corrections) {
    const existing = await query(
      `SELECT id FROM inventory_busy_adjustments
        WHERE register_batch_id = ? AND item_code = ? AND source_kind = ? AND status NOT IN ('rejected')
        LIMIT 1`,
      [line.batch_id, line.item_code, line.import_kind === "sales" ? "sales_correction" : "purchase_correction"]
    );
    if (existing[0]) continue;
    const sourceKind = line.import_kind === "sales" ? "sales_correction" : "purchase_correction";
    const inserted = await query(
      `INSERT INTO inventory_busy_adjustments
        (adjustment_ref, source_kind, register_batch_id, item_code, proposed_direction, quantity, status,
         staff_id, staff_name, remarks, busy_api_enabled, official_busy_import_format)
       VALUES (?, ?, ?, ?, 'review', ?, 'draft', ?, ?, ?, 0, 0)`,
      [
        adjustmentRef(),
        sourceKind,
        line.batch_id,
        preserveItemCode(line.item_code),
        Number(line.qty || 0),
        admin?.id || null,
        admin?.name || admin?.email || "",
        "Register correction requires authorized review",
      ]
    );
    await query(
      `INSERT INTO inventory_busy_adjustment_lines
        (adjustment_id, reason_category, quantity, proposed_direction, remarks)
       VALUES (?, ?, ?, 'review', ?)`,
      [inserted.insertId, sourceKind, Number(line.qty || 0), line.review_status]
    );
    await writeAudit(query, inserted.insertId, "prepared", admin, sourceKind);
    prepared.push(inserted.insertId);
  }

  return { prepared: prepared.length, adjustments: await listAdjustments(query), busyApiEnabled: false };
}

export async function submitAdjustment(query, adjustmentId, admin) {
  await refuseHistoricalInventoryWrite(query, "Historical BUSY adjustments stay blocked until an approved current snapshot and physical counts exist");
  const detail = await loadAdjustment(query, adjustmentId);
  await assertIdentityNotQuarantinedForOperations(query, detail.adjustment.item_code, "BUSY posting");
  if (detail.adjustment.status !== "draft") throw httpError("Only draft adjustments can be submitted", 409);
  await query("UPDATE inventory_busy_adjustments SET status = 'pending_approval' WHERE id = ?", [adjustmentId]);
  await writeAudit(query, adjustmentId, "submitted", admin);
  return loadAdjustment(query, adjustmentId);
}

export async function approveAdjustment(query, adjustmentId, admin) {
  if (!canApproveCounts(admin)) throw httpError("Adjustment approval requires Super Admin or inventory_approve", 403);
  await refuseHistoricalInventoryWrite(query, "Historical BUSY adjustments stay blocked until an approved current snapshot and physical counts exist");
  const detail = await loadAdjustment(query, adjustmentId);
  await assertIdentityNotQuarantinedForOperations(query, detail.adjustment.item_code, "BUSY posting");
  if (detail.adjustment.status === "approved" || detail.adjustment.status === "awaiting_busy_posting") {
    throw httpError("Adjustment was already approved", 409);
  }
  if (detail.adjustment.status !== "pending_approval") throw httpError("Only pending adjustments can be approved", 409);
  try {
    await assertLatestSnapshot(query, detail.adjustment.busy_snapshot_id);
  } catch (error) {
    await query("UPDATE inventory_busy_adjustments SET status = 'reconciliation_required' WHERE id = ?", [adjustmentId]);
    await writeAudit(query, adjustmentId, "stale_snapshot", admin, error.message);
    throw error;
  }
  await query(
    "UPDATE inventory_busy_adjustments SET status = 'awaiting_busy_posting', approved_by = ?, approved_at = NOW() WHERE id = ?",
    [admin?.id || null, adjustmentId]
  );
  await writeAudit(query, adjustmentId, "approved", admin, "Approval did not change BUSY stock");
  return loadAdjustment(query, adjustmentId);
}

export async function rejectAdjustment(query, adjustmentId, admin, reason = "") {
  if (!canApproveCounts(admin)) throw httpError("Adjustment rejection requires Super Admin or inventory_approve", 403);
  await refuseHistoricalInventoryWrite(query, "Historical BUSY adjustments stay blocked until an approved current snapshot and physical counts exist");
  const detail = await loadAdjustment(query, adjustmentId);
  if (!OPEN_STATES.has(detail.adjustment.status) || detail.adjustment.status === "posted_and_verified") {
    throw httpError("This adjustment cannot be rejected", 409);
  }
  await query(
    "UPDATE inventory_busy_adjustments SET status = 'rejected', rejected_by = ?, rejected_at = NOW() WHERE id = ?",
    [admin?.id || null, adjustmentId]
  );
  await writeAudit(query, adjustmentId, "rejected", admin, reason);
  return loadAdjustment(query, adjustmentId);
}

export async function confirmAdjustmentPosting(query, adjustmentId, admin, evidence = {}) {
  if (!canApproveCounts(admin)) throw httpError("Posting confirmation requires Super Admin or inventory_approve", 403);
  await refuseHistoricalInventoryWrite(query, "Historical BUSY adjustments stay blocked until an approved current snapshot and physical counts exist");
  const detail = await loadAdjustment(query, adjustmentId);
  await assertIdentityNotQuarantinedForOperations(query, detail.adjustment.item_code, "BUSY posting");
  if (detail.adjustment.status === "posting_confirmation_pending" || detail.adjustment.posting_confirmed_at) {
    throw httpError("Posting confirmation was already recorded", 409);
  }
  if (!["approved", "awaiting_busy_posting"].includes(detail.adjustment.status)) {
    throw httpError("Posting can be confirmed only after approval", 409);
  }
  if (!evidence || (!evidence.reference && !evidence.notes && !evidence.voucher)) {
    throw httpError("Independent posting evidence is required", 422);
  }
  await query(
    `UPDATE inventory_busy_adjustments
        SET status = 'posting_confirmation_pending', posting_evidence_json = ?, posting_confirmed_by = ?, posting_confirmed_at = NOW()
      WHERE id = ?`,
    [JSON.stringify(evidence), admin?.id || null, adjustmentId]
  );
  await writeAudit(query, adjustmentId, "posting_confirmed", admin, "Independent posting evidence recorded; BUSY stock is not yet verified", evidence);
  return loadAdjustment(query, adjustmentId);
}

export async function verifyAdjustmentPosting(query, adjustmentId, admin, payload = {}) {
  if (!canApproveCounts(admin)) throw httpError("Posting verification requires Super Admin or inventory_approve", 403);
  await refuseHistoricalInventoryWrite(query, "Historical BUSY adjustments stay blocked until an approved current snapshot and physical counts exist");
  const detail = await loadAdjustment(query, adjustmentId);
  await assertIdentityNotQuarantinedForOperations(query, detail.adjustment.item_code, "BUSY posting");
  if (detail.adjustment.status === "posted_and_verified") throw httpError("Adjustment was already verified", 409);
  if (detail.adjustment.status !== "posting_confirmation_pending") {
    throw httpError("Verification requires independent posting confirmation first", 409);
  }
  const snapshotId = Number(payload.snapshotId || payload.verificationSnapshotId || 0);
  const transactionEvidence = payload.transactionEvidence || payload.evidence || null;
  if (!snapshotId && !transactionEvidence) {
    throw httpError("A subsequent BUSY snapshot or equivalent verified transaction evidence is required", 422);
  }
  if (snapshotId) {
    const snapshots = await query("SELECT * FROM busy_stock_snapshots WHERE id = ? LIMIT 1", [snapshotId]);
    if (!snapshots[0]) throw httpError("Verification snapshot was not found", 404);
    if (detail.adjustment.busy_snapshot_id && Number(snapshotId) === Number(detail.adjustment.busy_snapshot_id)) {
      throw httpError("Verification requires a subsequent BUSY snapshot", 409);
    }
  }
  await query(
    `UPDATE inventory_busy_adjustments
        SET status = 'posted_and_verified', verification_snapshot_id = ?, verification_evidence_json = ?, verified_by = ?, verified_at = NOW()
      WHERE id = ?`,
    [snapshotId || null, transactionEvidence ? JSON.stringify(transactionEvidence) : null, admin?.id || null, adjustmentId]
  );
  if (detail.adjustment.btc_case_id) {
    await query(
      `UPDATE inventory_reconciliation_cases
          SET posting_confirmed = 1, posting_confirmed_by = ?, posting_confirmed_at = NOW()
        WHERE id = ?`,
      [admin?.id || null, detail.adjustment.btc_case_id]
    ).catch(() => {});
  }
  await writeAudit(query, adjustmentId, "posted_and_verified", admin, "Verified against subsequent BUSY evidence", {
    snapshotId: snapshotId || null,
    transactionEvidence,
  });
  return loadAdjustment(query, adjustmentId);
}

export async function exportAdjustmentProposal(query) {
  const adjustments = await listAdjustments(query);
  const rows = [];
  for (const item of adjustments) {
    const lines = await query("SELECT * FROM inventory_busy_adjustment_lines WHERE adjustment_id = ?", [item.id]);
    for (const line of lines) {
      rows.push({
        adjustment_ref: item.adjustment_ref,
        item_code: preserveItemCode(item.item_code),
        reason: line.reason_category,
        quantity: line.quantity,
        inventory_uom: item.inventory_uom || "",
        proposed_direction: line.proposed_direction,
        status: item.status,
        busy_snapshot_id: item.busy_snapshot_id,
        shop_session_id: item.shop_session_id,
        warehouse_session_id: item.warehouse_session_id,
        staff_name: item.staff_name || "",
        official_busy_import_format: "no",
        notes: "Authorized BUSY operator proposal only. Not a verified official BUSY import format.",
      });
    }
  }
  return rows;
}

export function adjustmentGates() {
  return {
    busyApiEnabled: false,
    officialBusyImportFormat: false,
    productionPostingEnabled: false,
  };
}
