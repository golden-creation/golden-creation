import { canApproveCounts } from "./physical-count.service.js";
import { loadInventoryReconciliation } from "./inventory-reconciliation-query.js";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { detectInventorySchema, SCHEMA_KIND } from "./inventory-schema-compat.js";
import { listHistoricalBtcHistory, listHistoricalBtcRecords, previewHistoricalBtcDiscrepancies } from "./inventory-q5-compat.js";
import { refuseHistoricalInventoryWrite } from "./inventory-schema-compat.js";

export const BTC_REASONS = ["damaged", "untraceable", "bill_to_cut", "excess", "other"];

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function differenceSign(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount === 0) return "zero";
  return amount > 0 ? "positive" : "negative";
}

function caseRef() {
  return `BTC-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
}

async function schemaReady(query) {
  try {
    await query("SELECT id FROM inventory_reconciliation_cases LIMIT 0");
    return true;
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) return false;
    throw error;
  }
}

async function writeAudit(query, caseId, action, admin, notes = "") {
  await query(
    "INSERT INTO inventory_btc_audit_logs (case_id, action, actor_id, notes) VALUES (?, ?, ?, ?)",
    [caseId, action, admin?.id || null, notes]
  );
}

export function validateAllocations(btcDifference, allocations = []) {
  const sign = differenceSign(btcDifference);
  if (sign === "zero") {
    if (allocations.length) throw httpError("Zero-difference cases do not take reason allocations", 422);
    return [];
  }
  if (!allocations.length) throw httpError("Quantity-wise reason allocation is required", 422);
  let total = 0;
  const normalized = allocations.map((row) => {
    const reason = String(row.reasonCategory || row.reason_category || "").trim();
    const quantity = Number(row.quantity);
    if (!BTC_REASONS.includes(reason)) throw httpError("Unknown reconciliation reason category", 422);
    if (!Number.isFinite(quantity) || quantity <= 0) throw httpError("Allocation quantity must be greater than zero", 422);
    if (sign === "positive" && reason === "excess") throw httpError("Excess applies only to negative differences", 422);
    if (sign === "negative" && ["damaged", "untraceable", "bill_to_cut"].includes(reason)) {
      throw httpError("Damaged, untraceable, and Bill to Cut apply to positive differences", 422);
    }
    total += quantity;
    return { reasonCategory: reason, quantity, remarks: String(row.remarks || "").trim() };
  });
  if (Math.abs(total - Math.abs(Number(btcDifference))) > 1e-9) {
    throw httpError("Allocated quantities must equal the absolute BTC difference", 422);
  }
  return normalized;
}

export async function openBtcCases(query, admin) {
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    throw httpError("Historical BTC records are read-only; opening STEP 43 cases is blocked", 409);
  }
  if (!(await schemaReady(query))) throw httpError("BTC reconciliation schema is not installed on this isolated database", 503);
  const dashboard = await loadInventoryReconciliation(query, { exportAll: true, page: 1, limit: 50 });
  const opened = [];
  for (const item of dashboard.items) {
    if (item.btcDifference === null || item.btcDifference === undefined) continue;
    const existing = await query(
      `SELECT id FROM inventory_reconciliation_cases
        WHERE item_code = ?
          AND busy_snapshot_id <=> ?
          AND shop_session_id <=> ?
          AND warehouse_session_id <=> ?
          AND status IN ('pending', 'approved', 'resolved')
        LIMIT 1`,
      [item.itemCode, item.busySnapshotId, item.shopCountSessionId, item.warehouseCountSessionId]
    );
    if (existing[0]) continue;
    const sign = differenceSign(item.btcDifference);
    const status = sign === "zero" ? "resolved" : "pending";
    const result = await query(
      `INSERT INTO inventory_reconciliation_cases
        (case_ref, product_id, variant_id, item_code, busy_qty, shop_qty, warehouse_qty, physical_total, btc_difference,
         difference_sign, busy_snapshot_id, shop_session_id, warehouse_session_id, status, posting_required, opened_by, opened_at, resolved_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), ?)`,
      [
        caseRef(),
        item.productId,
        item.variantId,
        preserveItemCode(item.itemCode),
        item.busyBookStock,
        item.shopStock,
        item.warehouseStock,
        item.totalPhysicalStock,
        item.btcDifference,
        sign,
        item.busySnapshotId,
        item.shopCountSessionId,
        item.warehouseCountSessionId,
        status,
        sign === "zero" ? 0 : 1,
        admin?.id || null,
        sign === "zero" ? new Date() : null,
      ]
    );
    await writeAudit(query, result.insertId, "opened", admin, `BUSY snapshot ${item.busySnapshotId || "none"}`);
    opened.push(result.insertId);
  }
  return { opened: opened.length, cases: await listBtcCases(query) };
}

export async function listBtcCases(query, filters = {}) {
  if (!(await schemaReady(query))) {
    const detection = await detectInventorySchema(query).catch(() => null);
    if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
      const historical = await listHistoricalBtcRecords(query);
      const prepared = await query(
        "SELECT id, sync_ref, status, error_json, created_at FROM inventory_sheet_sync_history WHERE worksheet_key = 'btc' AND status LIKE 'btc_%' ORDER BY id DESC LIMIT 200"
      ).catch(() => []);
      const evidence = prepared.map((row) => {
        const payload = typeof row.error_json === "string" ? JSON.parse(row.error_json || "{}") : (row.error_json || {});
        return {
          id: row.id,
          case_ref: payload.caseRef || row.sync_ref,
          item_code: payload.itemCode || payload.catalogIdentity || "",
          status: String(row.status || "").replace(/^btc_/, ""),
          btc_difference: payload.difference,
          opened_at: row.created_at,
          historical: false,
          evidenceOnly: true,
        };
      });
      return [...evidence, ...historical.records];
    }
    throw httpError("BTC reconciliation schema is not installed on this isolated database", 503);
  }
  const clauses = [];
  const values = [];
  if (filters.status) {
    clauses.push("status = ?");
    values.push(filters.status);
  }
  if (filters.q) {
    clauses.push("item_code LIKE ?");
    values.push(`%${filters.q}%`);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return query(`SELECT * FROM inventory_reconciliation_cases ${where} ORDER BY id DESC LIMIT 200`, values);
}

export async function loadBtcCase(query, caseId) {
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    const historical = await listHistoricalBtcRecords(query);
    const record = historical.records.find((row) => Number(row.id) === Number(caseId));
    if (!record) throw httpError("Historical BTC record was not found", 404);
    const history = await listHistoricalBtcHistory(query, record.id);
    return {
      case: record,
      allocations: [],
      audit: history.rows,
      historical: true,
      lifecycleInferred: false,
      relyOnNullableUnique: false,
    };
  }
  const rows = await query("SELECT * FROM inventory_reconciliation_cases WHERE id = ? LIMIT 1", [caseId]);
  if (!rows[0]) throw httpError("Reconciliation case was not found", 404);
  const allocations = await query("SELECT * FROM inventory_btc_allocations WHERE case_id = ? ORDER BY id", [caseId]);
  const audit = await query("SELECT * FROM inventory_btc_audit_logs WHERE case_id = ? ORDER BY id", [caseId]);
  return { case: rows[0], allocations, audit };
}

export async function saveBtcAllocations(query, caseId, { allocations = [], remarks = "", evidence = null, admin }) {
  await refuseHistoricalInventoryWrite(query, "Historical BTC records are read-only");
  const detail = await loadBtcCase(query, caseId);
  if (detail.case.status !== "pending") throw httpError("Only pending cases can be allocated", 409);
  const normalized = validateAllocations(detail.case.btc_difference, allocations);
  await query("DELETE FROM inventory_btc_allocations WHERE case_id = ?", [caseId]);
  for (const row of normalized) {
    await query(
      "INSERT INTO inventory_btc_allocations (case_id, reason_category, quantity, remarks, created_by) VALUES (?, ?, ?, ?, ?)",
      [caseId, row.reasonCategory, row.quantity, row.remarks, admin?.id || null]
    );
  }
  await query(
    "UPDATE inventory_reconciliation_cases SET remarks = ?, evidence_json = ? WHERE id = ?",
    [String(remarks || "").slice(0, 500), evidence ? JSON.stringify(evidence) : detail.case.evidence_json, caseId]
  );
  await writeAudit(query, caseId, "allocated", admin, remarks);
  return loadBtcCase(query, caseId);
}

export async function approveBtcCase(query, caseId, admin) {
  if (!canApproveCounts(admin)) throw httpError("BTC approval requires Super Admin or inventory_approve", 403);
  await refuseHistoricalInventoryWrite(query, "Historical BTC records are read-only");
  const detail = await loadBtcCase(query, caseId);
  if (detail.case.status !== "pending") throw httpError("Only pending cases can be approved", 409);
  if (detail.case.difference_sign !== "zero") validateAllocations(detail.case.btc_difference, detail.allocations);
  await query(
    "UPDATE inventory_reconciliation_cases SET status = 'approved', approved_by = ?, approved_at = NOW() WHERE id = ?",
    [admin?.id || null, caseId]
  );
  await writeAudit(query, caseId, "approved", admin, "Approval did not change BUSY or website stock");
  return loadBtcCase(query, caseId);
}

export async function rejectBtcCase(query, caseId, admin, reason = "") {
  if (!canApproveCounts(admin)) throw httpError("BTC rejection requires Super Admin or inventory_approve", 403);
  await refuseHistoricalInventoryWrite(query, "Historical BTC records are read-only");
  const detail = await loadBtcCase(query, caseId);
  if (!["pending", "approved"].includes(detail.case.status)) throw httpError("This case cannot be rejected", 409);
  await query(
    "UPDATE inventory_reconciliation_cases SET status = 'rejected', rejected_by = ?, rejected_at = NOW(), rejection_reason = ? WHERE id = ?",
    [admin?.id || null, String(reason || "").slice(0, 500), caseId]
  );
  await writeAudit(query, caseId, "rejected", admin, reason);
  return loadBtcCase(query, caseId);
}

export async function confirmBtcPosting(query, caseId, admin, notes = "") {
  if (!canApproveCounts(admin)) throw httpError("Independent posting confirmation requires Super Admin or inventory_approve", 403);
  await refuseHistoricalInventoryWrite(query, "Historical BTC records are read-only");
  const detail = await loadBtcCase(query, caseId);
  if (detail.case.status !== "approved") throw httpError("Posting can be confirmed only after case approval", 409);
  await query(
    `UPDATE inventory_reconciliation_cases
        SET posting_confirmed = 1, posting_confirmed_by = ?, posting_confirmed_at = NOW()
      WHERE id = ?`,
    [admin?.id || null, caseId]
  );
  await writeAudit(query, caseId, "posting_confirmed", admin, notes || "Independent stock adjustment or BUSY posting confirmed");
  return loadBtcCase(query, caseId);
}

export async function resolveBtcCase(query, caseId, admin) {
  if (!canApproveCounts(admin)) throw httpError("Resolving a BTC case requires Super Admin or inventory_approve", 403);
  await refuseHistoricalInventoryWrite(query, "Historical BTC records are read-only");
  const detail = await loadBtcCase(query, caseId);
  if (detail.case.status !== "approved" && !(detail.case.status === "resolved" && detail.case.difference_sign === "zero")) {
    throw httpError("Only approved cases can be resolved", 409);
  }
  if (Number(detail.case.posting_required) === 1 && Number(detail.case.posting_confirmed) !== 1) {
    throw httpError("A case cannot be marked fully resolved until required stock adjustment or BUSY posting is independently confirmed", 409);
  }
  await query(
    "UPDATE inventory_reconciliation_cases SET status = 'resolved', resolved_by = ?, resolved_at = NOW() WHERE id = ?",
    [admin?.id || null, caseId]
  );
  await writeAudit(query, caseId, "resolved", admin, "Resolved after independent posting confirmation");
  return loadBtcCase(query, caseId);
}

export async function exportBtcCases(query) {
  const cases = await listBtcCases(query);
  const rows = [];
  for (const item of cases) {
    const allocations = item.historical
      ? []
      : await query("SELECT reason_category, quantity, remarks FROM inventory_btc_allocations WHERE case_id = ?", [item.id]);
    rows.push({
      case_ref: item.case_ref,
      item_code: preserveItemCode(item.item_code),
      product_name: item.product_name || "",
      original_quantity: item.historical ? item.original_quantity : "",
      remaining_quantity: item.historical ? item.remaining_quantity : "",
      awaiting_sync_quantity: item.historical ? item.awaiting_sync_quantity : "",
      quarantined_quantity: item.historical ? item.quarantined_quantity : "",
      reason: item.reason || "",
      historical_status: item.historical ? item.status : "",
      busy_qty: item.historical ? "" : item.busy_qty,
      shop_qty: item.historical ? "" : item.shop_qty,
      warehouse_qty: item.historical ? "" : item.warehouse_qty,
      physical_total: item.historical ? "" : item.physical_total,
      btc_difference: item.historical ? "" : item.btc_difference,
      difference_sign: item.historical ? "historical_btc_not_stock" : item.difference_sign,
      status: item.status,
      busy_snapshot_id: item.busy_snapshot_id,
      shop_session_id: item.shop_session_id,
      warehouse_session_id: item.warehouse_session_id,
      posting_required: item.posting_required,
      posting_confirmed: item.posting_confirmed,
      allocations: allocations.map((row) => `${row.reason_category}:${row.quantity}`).join("; "),
      remarks: item.remarks || "",
    });
  }
  return rows;
}
