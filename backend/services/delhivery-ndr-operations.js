/**
 * Authorized Delhivery NDR operations.
 * Re-attempt and pickup reschedule use the documented POST /api/p/update contract.
 * Submission acknowledgement is not final provider success. UPL status is reconciled separately.
 * Refunds, stock restoration, and order mutation stay OFF.
 */

import {
  NDR_ACTIONS,
  buildNdrAction,
  classifyNdrResponse,
  lookupNdrStatus,
  submitNdrAction,
} from "./delhivery-returns.js";
import {
  describeControlledNdrGateClosure,
  evaluateNdrExecutionGates,
  isNdrExecutionEnabled,
} from "./delhivery-ndr-execution-gate.js";
import { createServerOwnedProductionFetch } from "./delhivery-admin-booking-flow.js";

export const DELHIVERY_NDR_PROTECTED_ORDER_NUMBER = "108";
export const DELHIVERY_NDR_PROTECTED_AWB = "48351010003194";
export const DELHIVERY_NDR_BLOCKED_ORDER_NUMBER = "106";
export const DELHIVERY_NDR_OPEN_STATUSES = Object.freeze(["requested", "reconciliation_required"]);

function clean(value) {
  return String(value ?? "").trim();
}

function isMissingSchema(error) {
  const code = clean(error?.code);
  return code === "ER_NO_SUCH_TABLE" || code === "ER_BAD_FIELD_ERROR";
}

function isDuplicateKey(error) {
  return clean(error?.code) === "ER_DUP_ENTRY";
}

export function ndrSafetyFlags() {
  return {
    finalSuccess: false,
    acknowledged: false,
    changesOrder: false,
    notifiesCustomer: false,
    refunded: false,
    stockRestored: false,
    retried: false,
  };
}

export function normalizeNdrShipmentStatus(value) {
  const raw = clean(value).toLowerCase();
  if (!raw) return "";
  if (raw.includes("pending")) return "Pending";
  if (raw.includes("cancelled") || raw.includes("canceled")) return "Cancelled";
  return clean(value);
}

export function extractNdrStatusCode(...values) {
  for (const value of values) {
    const match = clean(value).toUpperCase().match(/\bEOD-\d+\b/);
    if (match) return match[0];
  }
  return "";
}

export function deriveNdrAttemptCount({ storedAttemptCount, priorActionCount } = {}) {
  const stored = Number(storedAttemptCount);
  if (stored === 1 || stored === 2) return stored;
  const prior = Number(priorActionCount) || 0;
  const next = prior + 1;
  return next === 1 || next === 2 ? next : 0;
}

export function evaluateNdrPrerequisites(shipment = {}, request = {}) {
  const action = clean(request.action);
  if (!NDR_ACTIONS.has(action)) {
    return { ok: false, code: "NDR_ACTION_UNSUPPORTED", message: "That NDR action is not documented." };
  }
  if (request.confirm !== true) {
    return { ok: false, code: "NDR_CONFIRMATION_REQUIRED", message: "NDR confirmation is required." };
  }
  if (!shipment || !Number(shipment.id)) {
    return { ok: false, code: "SHIPMENT_NOT_FOUND", message: "Shipment was not found." };
  }
  const orderNumber = clean(shipment.orderNumber || shipment.order_number);
  const awb = clean(shipment.awbNumber || shipment.awb_number);
  if (orderNumber === DELHIVERY_NDR_BLOCKED_ORDER_NUMBER) {
    return { ok: false, code: "ORDER_106_BLOCKED", message: "Order 106 remains independently blocked." };
  }
  if (orderNumber === DELHIVERY_NDR_PROTECTED_ORDER_NUMBER || awb === DELHIVERY_NDR_PROTECTED_AWB) {
    return { ok: false, code: "PROTECTED_LIVE_SHIPMENT", message: "Order 108 / AWB 48351010003194 remains on HOLD." };
  }
  if (clean(request.awb) && clean(request.awb) !== awb) {
    return { ok: false, code: "CLIENT_AWB_REJECTED", message: "A client AWB is not accepted." };
  }
  if (!awb || awb.startsWith("MOCK-")) {
    return { ok: false, code: "AWB_REQUIRED", message: "NDR requires a persisted real AWB." };
  }
  if (clean(shipment.bookingStatus || shipment.booking_status) !== "booked") {
    return { ok: false, code: "BOOKING_REQUIRED", message: "NDR requires a booked shipment." };
  }
  if (shipment.ndrSchemaMissing === true) {
    return { ok: false, code: "NDR_SCHEMA_MISSING", message: "NDR storage is not installed." };
  }
  if (shipment.openNdrAction === true) {
    return { ok: false, code: "NDR_DUPLICATE", message: "An unresolved NDR action must be reconciled first." };
  }
  const shipmentStatus = normalizeNdrShipmentStatus(shipment.rawStatus || shipment.shipmentStatus);
  if (!shipmentStatus) {
    return { ok: false, code: "NDR_STATUS_UNRESOLVED", message: "Current shipment tracking status is required." };
  }
  const statusCode = extractNdrStatusCode(shipment.statusCode, shipment.rawStatus, shipment.failureReason);
  const attemptCount = deriveNdrAttemptCount({
    storedAttemptCount: shipment.attemptCount,
    priorActionCount: shipment.priorNdrActionCount,
  });
  try {
    const payload = buildNdrAction({
      action,
      awb,
      statusCode,
      attemptCount,
      shipmentStatus,
      pendingOpenAction: shipment.openNdrAction === true,
      otpCancelled: shipment.otpCancelled === true,
    });
    return {
      ok: true,
      action,
      awb,
      statusCode,
      attemptCount,
      shipmentStatus,
      payload,
    };
  } catch (error) {
    return {
      ok: false,
      code: error?.code || "NDR_INELIGIBLE",
      message: error?.message || "NDR is not eligible for this shipment.",
    };
  }
}

export async function loadNdrShipment(query, shipmentId) {
  const rows = await query(
    `SELECT s.id, s.order_id AS orderId, s.order_number AS orderNumber, s.awb_number AS awbNumber,
            s.booking_status AS bookingStatus, s.provider_status AS providerStatus
       FROM delhivery_shipments s WHERE s.id = ? LIMIT 1`,
    [shipmentId]
  );
  const shipment = rows[0] ? { ...rows[0] } : null;
  if (!shipment) return null;
  let rawStatus = "";
  try {
    const events = await query(
      `SELECT raw_status AS rawStatus FROM delhivery_tracking_events
        WHERE awb_number = ? ORDER BY scanned_at DESC LIMIT 1`,
      [shipment.awbNumber]
    );
    rawStatus = clean(events[0]?.rawStatus || events[0]?.raw_status);
  } catch (error) {
    if (!isMissingSchema(error)) throw error;
  }
  shipment.rawStatus = rawStatus;
  shipment.statusCode = extractNdrStatusCode(rawStatus);
  shipment.otpCancelled = /otp/i.test(rawStatus) && /cancel/i.test(rawStatus);
  try {
    const cases = await query(
      `SELECT id, status_code AS statusCode, attempt_count AS attemptCount, failure_reason AS failureReason,
              shipment_status AS shipmentStatus, case_status AS caseStatus
         FROM delhivery_ndr_cases
        WHERE awb_number = ?
        ORDER BY id DESC LIMIT 1`,
      [shipment.awbNumber]
    );
    if (cases[0]) {
      shipment.ndrCaseId = Number(cases[0].id);
      shipment.statusCode = extractNdrStatusCode(cases[0].statusCode, shipment.statusCode, cases[0].failureReason);
      shipment.attemptCount = Number(cases[0].attemptCount) || shipment.attemptCount;
      shipment.failureReason = clean(cases[0].failureReason);
      if (!shipment.rawStatus) shipment.rawStatus = clean(cases[0].shipmentStatus);
    }
    const actions = await query(
      `SELECT id, action_status AS actionStatus
         FROM delhivery_ndr_actions
        WHERE awb_number = ?
        ORDER BY id DESC`,
      [shipment.awbNumber]
    );
    shipment.priorNdrActionCount = Array.isArray(actions) ? actions.length : 0;
    shipment.openNdrAction = (actions || []).some((row) => DELHIVERY_NDR_OPEN_STATUSES.includes(clean(row.actionStatus || row.action_status)));
  } catch (error) {
    if (!isMissingSchema(error)) throw error;
    shipment.ndrSchemaMissing = true;
  }
  return shipment;
}

export async function listNdrAuditHistory(query, { shipmentId = 0, limit = 50 } = {}) {
  const bounded = Math.min(Math.max(Number(limit) || 50, 1), 100);
  try {
    const rows = await query(
      `SELECT a.id, a.ndr_case_id, a.shipment_id, a.awb_number, a.action_code, a.provider_reference,
              a.action_status, a.error_code, a.final_success, a.created_by, a.created_at, a.updated_at
         FROM delhivery_ndr_actions a
        WHERE (? = 0 OR a.shipment_id = ?)
        ORDER BY a.id DESC
        LIMIT ?`,
      [Number(shipmentId) || 0, Number(shipmentId) || 0, bounded]
    );
    return {
      ok: true,
      schemaReady: true,
      rows: (rows || []).map((row) => ({
        actionId: Number(row.id),
        caseId: Number(row.ndr_case_id),
        shipmentId: Number(row.shipment_id),
        awbNumber: clean(row.awb_number),
        action: clean(row.action_code),
        providerReference: clean(row.provider_reference),
        actionStatus: clean(row.action_status),
        errorCode: clean(row.error_code),
        acknowledged: Boolean(clean(row.provider_reference)),
        finalSuccess: Number(row.final_success) === 1,
        createdBy: Number(row.created_by) || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        refunded: false,
        stockRestored: false,
      })),
      providerRequest: false,
    };
  } catch (error) {
    if (isMissingSchema(error)) {
      return { ok: false, schemaReady: false, code: "NDR_SCHEMA_MISSING", rows: [], providerRequest: false };
    }
    throw error;
  }
}

async function reserveNdrAction(query, shipment, prerequisites, adminId) {
  let caseId = Number(shipment.ndrCaseId) || 0;
  if (!caseId) {
    const inserted = await query(
      `INSERT INTO delhivery_ndr_cases
        (shipment_id, order_number, awb_number, failure_reason, status_code, shipment_status, attempt_count, case_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'open')`,
      [
        Number(shipment.id),
        clean(shipment.orderNumber),
        prerequisites.awb,
        prerequisites.statusCode || prerequisites.shipmentStatus,
        prerequisites.statusCode,
        prerequisites.shipmentStatus,
        prerequisites.attemptCount,
      ]
    );
    caseId = Number(inserted?.insertId);
  }
  try {
    const inserted = await query(
      `INSERT INTO delhivery_ndr_actions
        (ndr_case_id, shipment_id, awb_number, action_code, action_status, created_by)
       VALUES (?, ?, ?, ?, 'requested', ?)`,
      [caseId, Number(shipment.id), prerequisites.awb, prerequisites.action, Number(adminId)]
    );
    return { ok: true, caseId, actionId: Number(inserted?.insertId) };
  } catch (error) {
    if (isDuplicateKey(error)) {
      return { ok: false, code: "NDR_DUPLICATE", message: "An unresolved NDR action must be reconciled first." };
    }
    throw error;
  }
}

async function persistNdrActionResult(query, actionId, result) {
  const acknowledged = result.outcome === "acknowledged" && clean(result.providerReference);
  const status = result.outcome === "not_sent"
    ? "failed"
    : (acknowledged || result.outcome === "reconciliation_required" ? "reconciliation_required" : "failed");
  await query(
    `UPDATE delhivery_ndr_actions
        SET action_status = ?, provider_reference = ?, error_code = ?, final_success = 0
      WHERE id = ?`,
    [status, clean(result.providerReference) || null, clean(result.errorCode) || null, actionId]
  );
  return status;
}

export async function executeAuthorizedNdrAction(shipment, request = {}, deps = {}) {
  const env = deps.env || process.env;
  const gates = evaluateNdrExecutionGates({ env });
  const safety = ndrSafetyFlags();
  if (!isNdrExecutionEnabled(env) && deps.injectedTestExecution !== true) {
    return {
      ok: false,
      code: "NDR_EXECUTION_DISABLED",
      providerRequest: false,
      executionEnabled: false,
      ndrSourceGateEnabled: gates.sourceEnabled,
      ndrRuntimeEnabled: gates.runtimeEnabled,
      ndrGateClosed: gates.killSwitchClosed,
      ...safety,
    };
  }
  if (!(Number(request.adminId) > 0)) {
    return { ok: false, code: "ADMIN_UNAUTHORIZED", providerRequest: false, ...safety };
  }
  const prerequisites = evaluateNdrPrerequisites(shipment, request);
  if (!prerequisites.ok) {
    return { ...prerequisites, providerRequest: false, ...safety };
  }
  if (typeof deps.query !== "function") {
    return { ok: false, code: "NDR_PERSISTENCE_REQUIRED", providerRequest: false, ...safety };
  }
  const reserved = await reserveNdrAction(deps.query, shipment, prerequisites, request.adminId);
  if (!reserved.ok) {
    return { ...reserved, providerRequest: false, ...safety };
  }
  let fetchImpl = deps.fetchImpl;
  if (typeof fetchImpl !== "function") {
    try {
      fetchImpl = createServerOwnedProductionFetch(env);
    } catch {
      fetchImpl = undefined;
    }
  }
  const submitted = await submitNdrAction({
    action: prerequisites.action,
    awb: prerequisites.awb,
    statusCode: prerequisites.statusCode,
    attemptCount: prerequisites.attemptCount,
    shipmentStatus: prerequisites.shipmentStatus,
  }, { env, fetchImpl });
  const classified = submitted.providerReference
    ? classifyNdrResponse({ request_id: submitted.providerReference })
    : submitted;
  const actionStatus = await persistNdrActionResult(deps.query, reserved.actionId, {
    ...submitted,
    ...classified,
  });
  return {
    ok: classified.outcome === "acknowledged",
    code: classified.outcome === "acknowledged" ? "NDR_ACKNOWLEDGED" : (classified.errorCode || "NDR_RECONCILIATION_REQUIRED"),
    actionId: reserved.actionId,
    caseId: reserved.caseId,
    actionStatus,
    providerReference: clean(classified.providerReference),
    acknowledged: classified.outcome === "acknowledged",
    finalSuccess: false,
    reconciliationRequired: true,
    providerRequest: submitted.requests > 0,
    executionEnabled: isNdrExecutionEnabled(env),
    ndrSourceGateEnabled: gates.sourceEnabled,
    ndrRuntimeEnabled: gates.runtimeEnabled,
    ndrGateClosed: gates.killSwitchClosed,
    gateClosure: describeControlledNdrGateClosure(),
    changesOrder: false,
    notifiesCustomer: false,
    refunded: false,
    stockRestored: false,
    retried: false,
  };
}

export async function reconcileAuthorizedNdrAction(actionId, deps = {}) {
  const env = deps.env || process.env;
  const safety = ndrSafetyFlags();
  if (!(Number(deps.adminId) > 0)) {
    return { ok: false, code: "ADMIN_UNAUTHORIZED", providerRequest: false, ...safety };
  }
  if (typeof deps.query !== "function") {
    return { ok: false, code: "NDR_PERSISTENCE_REQUIRED", providerRequest: false, ...safety };
  }
  let rows;
  try {
    rows = await deps.query(
      `SELECT a.id, a.shipment_id AS shipmentId, a.awb_number AS awbNumber, a.provider_reference AS providerReference,
              a.action_status AS actionStatus, s.order_number AS orderNumber
         FROM delhivery_ndr_actions a
         LEFT JOIN delhivery_shipments s ON s.id = a.shipment_id
        WHERE a.id = ? LIMIT 1`,
      [Number(actionId)]
    );
  } catch (error) {
    if (isMissingSchema(error)) {
      return { ok: false, code: "NDR_SCHEMA_MISSING", providerRequest: false, ...safety };
    }
    throw error;
  }
  const action = rows[0];
  if (!action) return { ok: false, code: "NDR_ACTION_NOT_FOUND", providerRequest: false, ...safety };
  if (clean(action.orderNumber) === DELHIVERY_NDR_BLOCKED_ORDER_NUMBER) {
    return { ok: false, code: "ORDER_106_BLOCKED", providerRequest: false, ...safety };
  }
  if (clean(action.orderNumber) === DELHIVERY_NDR_PROTECTED_ORDER_NUMBER || clean(action.awbNumber) === DELHIVERY_NDR_PROTECTED_AWB) {
    return { ok: false, code: "PROTECTED_LIVE_SHIPMENT", providerRequest: false, ...safety };
  }
  const upl = clean(action.providerReference);
  if (!upl) {
    return { ok: false, code: "NDR_UPL_MISSING", providerRequest: false, reconciliationRequired: true, ...safety };
  }
  let fetchImpl = deps.fetchImpl;
  if (typeof fetchImpl !== "function") {
    try {
      fetchImpl = createServerOwnedProductionFetch(env);
    } catch {
      fetchImpl = undefined;
    }
  }
  const lookup = await lookupNdrStatus(upl, { env, fetchImpl, waybill: clean(action.awbNumber) });
  const finalSuccess = lookup.finalSuccess === true;
  const nextStatus = lookup.outcome === "succeeded"
    ? "succeeded"
    : (lookup.outcome === "failed" ? "failed" : "reconciliation_required");
  await deps.query(
    `UPDATE delhivery_ndr_actions
        SET action_status = ?, error_code = ?, final_success = ?
      WHERE id = ?`,
    [nextStatus, clean(lookup.errorCode) || null, finalSuccess ? 1 : 0, Number(actionId)]
  );
  return {
    ok: lookup.outcome === "succeeded" || lookup.outcome === "failed",
    code: lookup.outcome === "succeeded" ? "NDR_FINAL_SUCCESS" : (lookup.errorCode || "NDR_STATUS_AMBIGUOUS"),
    actionId: Number(actionId),
    providerReference: upl,
    actionStatus: nextStatus,
    acknowledged: true,
    finalSuccess,
    eligibleSuccessVerified: lookup.eligibleSuccessVerified === true,
    reconciliationRequired: nextStatus === "reconciliation_required",
    providerRequest: lookup.requests > 0,
    ...safety,
    finalSuccess,
    acknowledged: true,
  };
}
