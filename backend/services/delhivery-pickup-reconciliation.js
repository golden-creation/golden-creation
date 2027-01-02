/**
 * STEP 29-F79 — Manual pickup reconciliation for uncertain provider outcomes.
 * Reuses durable pickup request/attempt tables. Does not invent a provider lookup API.
 * Documented create contract remains POST /fm/request/new/ only.
 * Production reconciliation writes stay OFF until separate owner approval.
 * Owner decision: protected request 1 remains on HOLD and cannot be resolved/released.
 */

import { sanitizeProviderDetail } from "./delhivery-client.js";
import {
  DELHIVERY_AUTHORIZED_PICKUP_AWB,
  DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE,
  DELHIVERY_AUTHORIZED_PICKUP_ORDER_NUMBER,
  DELHIVERY_PICKUP_CONTRACT,
  isPickupExecutionEnabled,
} from "./delhivery-pickup.js";

/** Production write gate for reconciling pickup request rows. Default OFF. */
export const DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED = false;

/** Known production uncertain request (Order 108 / AWB 48351010003194). */
export const DELHIVERY_PROTECTED_PICKUP_REQUEST_ID = 1;
export const DELHIVERY_PROTECTED_PICKUP_REQUEST_REFERENCE = "PU-1797419946890-1";

/**
 * Authorized production reconciliation target for the failed order 134 pickup.
 * Persistence remains disabled until verified provider evidence and owner approval.
 */
export const DELHIVERY_AUTHORIZED_RECONCILIATION_REQUEST_ID = 2;
export const DELHIVERY_AUTHORIZED_RECONCILIATION_REQUEST_REFERENCE = "PU-1798875745887-1";
export const DELHIVERY_AUTHORIZED_RECONCILIATION_ORDER_NUMBER = "134";
export const DELHIVERY_AUTHORIZED_RECONCILIATION_AWB = "48351010003231";
export const DELHIVERY_AUTHORIZED_RECONCILIATION_MANIFEST_REFERENCE = "GC-MF-20270102T07203";
export const DELHIVERY_AUTHORIZED_RECONCILIATION_SHIPMENT_ID = 13;
export const DELHIVERY_AUTHORIZED_RECONCILIATION_DATE = "2027-01-04";
export const DELHIVERY_AUTHORIZED_RECONCILIATION_TIME = "17:00:00";

export const PICKUP_RECONCILIATION_OUTCOMES = Object.freeze({
  PROVIDER_CONFIRMED_EXISTS: "provider_confirmed_exists",
  PROVIDER_CONFIRMED_ABSENT: "provider_confirmed_absent",
  UNRESOLVED_INSUFFICIENT_EVIDENCE: "unresolved_insufficient_evidence",
});

export const PICKUP_RECONCILIATION_EVIDENCE_TYPES = Object.freeze({
  PROVIDER_REFERENCE: "provider_reference",
  PORTAL_PICKUP_ID: "portal_pickup_id",
  PORTAL_SCREEN_REF: "portal_screen_ref",
  PORTAL_SUPPORT_TICKET: "portal_support_ticket",
  OPERATOR_ATTESTATION: "operator_attestation",
});

function clean(value) {
  return String(value ?? "").trim();
}

function moneyAdminId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

function isProtectedPickupRequest(row = {}) {
  const requestReference = clean(row.requestReference || row.request_reference);
  if (requestReference === DELHIVERY_PROTECTED_PICKUP_REQUEST_REFERENCE) return true;
  const requestId = Number(row.id || row.requestId || row.pickupRequestId);
  const manifest = clean(row.manifestReference || row.manifest_reference);
  return requestId === DELHIVERY_PROTECTED_PICKUP_REQUEST_ID
    && manifest === DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE;
}

function isoPickupDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(value);
  }
  const match = clean(value).match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : "";
}

function uniqueClean(values) {
  return [...new Set(values.map((value) => clean(value)).filter(Boolean))];
}

/** Collect request-owned identity. Never defaults another claim onto order 108 AWB. */
export function pickupReconciliationIdentityContext(row = {}) {
  const shipments = Array.isArray(row.shipments) ? row.shipments : [];
  const awbs = uniqueClean([
    row.awb,
    row.awbNumber,
    row.awb_number,
    ...shipments.map((shipment) => shipment?.awbNumber || shipment?.awb_number),
  ]);
  const orderNumbers = uniqueClean([
    row.orderNumber,
    row.order_number,
    ...shipments.map((shipment) => shipment?.orderNumber || shipment?.order_number),
  ]);
  return {
    ...row,
    requestReference: clean(row.requestReference || row.request_reference),
    manifestReference: clean(row.manifestReference || row.manifest_reference),
    pickupDate: isoPickupDate(row.pickupDate || row.pickup_date) || clean(row.pickupDate || row.pickup_date),
    awbs,
    awb: awbs[0] || "",
    orderNumbers,
    orderNumber: orderNumbers[0] || "",
  };
}

export function isAuthorizedPickupReconciliationTarget(row = {}) {
  if (isProtectedPickupRequest(row)) return false;
  const identity = pickupReconciliationIdentityContext(row);
  if (identity.requestReference !== DELHIVERY_AUTHORIZED_RECONCILIATION_REQUEST_REFERENCE) return false;
  const requestId = Number(identity.id || identity.requestId || identity.pickupRequestId);
  if (Number.isInteger(requestId) && requestId > 0 && requestId !== DELHIVERY_AUTHORIZED_RECONCILIATION_REQUEST_ID) {
    return false;
  }
  if (identity.manifestReference && identity.manifestReference !== DELHIVERY_AUTHORIZED_RECONCILIATION_MANIFEST_REFERENCE) {
    return false;
  }
  const pickupDate = isoPickupDate(identity.pickupDate);
  if (pickupDate && pickupDate !== DELHIVERY_AUTHORIZED_RECONCILIATION_DATE) return false;
  if (identity.awbs.length && !identity.awbs.includes(DELHIVERY_AUTHORIZED_RECONCILIATION_AWB)) return false;
  if (identity.orderNumbers.length && !identity.orderNumbers.includes(DELHIVERY_AUTHORIZED_RECONCILIATION_ORDER_NUMBER)) {
    return false;
  }
  if (identity.orderNumbers.includes(DELHIVERY_AUTHORIZED_PICKUP_ORDER_NUMBER)) return false;
  if (identity.awbs.includes(DELHIVERY_AUTHORIZED_PICKUP_AWB)) return false;
  return true;
}

export function assertAuthorizedPickupReconciliationScope(row = {}) {
  if (isProtectedPickupRequest(row)) {
    return {
      ok: false,
      code: "PICKUP_HISTORICAL_HOLD",
      message: "Order 108 and pickup request 1 are on owner HOLD; reconciliation may be viewed only.",
    };
  }
  if (!isAuthorizedPickupReconciliationTarget(row)) {
    return {
      ok: false,
      code: "PICKUP_RECONCILIATION_NOT_AUTHORIZED",
      message: "Production pickup reconciliation is authorized only for failed claim PU-1798875745887-1.",
    };
  }
  return { ok: true, code: "", message: "" };
}

async function loadPickupRequestShipments(query, requestId) {
  if (typeof query !== "function") return [];
  try {
    const links = await query(
      `SELECT ps.shipment_id AS shipmentId, s.order_number AS orderNumber, s.awb_number AS awbNumber
         FROM delhivery_pickup_shipments ps
         LEFT JOIN delhivery_shipments s ON s.id = ps.shipment_id
        WHERE ps.pickup_request_id = ?`,
      [requestId]
    );
    return Array.isArray(links) ? links : [];
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.code === "ER_BAD_FIELD_ERROR") return [];
    throw error;
  }
}

export async function loadPickupRequestForReconciliation(query, requestId, { forUpdate = false } = {}) {
  const id = Number(requestId);
  if (!Number.isInteger(id) || id <= 0 || typeof query !== "function") return null;
  const rows = await query(
    `SELECT id, request_reference AS requestReference, pickup_location AS pickupLocation,
            pickup_date AS pickupDate, pickup_time AS pickupTime, expected_package_count AS expectedPackageCount,
            manifest_reference AS manifestReference, provider_reference AS providerReference,
            request_status AS requestStatus, created_by AS createdBy
       FROM delhivery_pickup_requests
      WHERE id = ?
      LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
    [id]
  );
  const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
  if (!row) return null;
  row.shipments = await loadPickupRequestShipments(query, id);
  return pickupReconciliationIdentityContext(row);
}

/**
 * Manual Delhivery One portal workflow when no verified provider pickup lookup API exists.
 * Staff confirm existence/absence in the portal, then record evidence here.
 */
export function describeDelhiveryOnePortalReconciliationWorkflow() {
  return Object.freeze({
    providerLookupApiAvailable: false,
    documentedCreateContract: DELHIVERY_PICKUP_CONTRACT,
    steps: Object.freeze([
      "Sign in to Delhivery One with warehouse credentials (never paste tokens into admin UI).",
      "Open Pickup / FM requests for the registered facility and the IST date of the selected request.",
      "For authorized claim PU-1798875745887-1: search facility, IST date 2027-01-04, AWB 48351010003231 / manifest GC-MF-20270102T07203.",
      "If a provider pickup_id exists: record outcome provider_confirmed_exists with that reference.",
      "If no matching pickup exists after exhaustive portal search: record provider_confirmed_absent with request-specific portal screen/ticket evidence.",
      "If evidence is incomplete or ambiguous: leave unresolved_insufficient_evidence; do not submit a duplicate pickup.",
      "Never release the active location claim or retry /fm/request/new/ without confirmed absence + owner-approved write gate.",
    ]),
    forbidden: Object.freeze([
      "Inventing a provider GET/list pickup API",
      "Automatic retry of pickup request id 1",
      "Rebooking AWB 48351010003194",
      "Resolving or releasing pickup request id 1 while the owner HOLD remains active",
      "Using order 108 AWB 48351010003194 as absence evidence for claim PU-1798875745887-1",
      "Reconciling any production claim other than PU-1798875745887-1",
      "Marking the shipment picked up from reconciliation alone",
      "Deleting request or attempt history",
    ]),
  });
}

export function describePickupReconciliationGates() {
  return Object.freeze({
    pickupExecutionEnabled: isPickupExecutionEnabled() === true,
    pickupReconciliationWriteEnabled: DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED === true,
    authorizedReconciliationRequestReference: DELHIVERY_AUTHORIZED_RECONCILIATION_REQUEST_REFERENCE,
    authorizedReconciliationRequestId: DELHIVERY_AUTHORIZED_RECONCILIATION_REQUEST_ID,
    protectedPickupRequestReference: DELHIVERY_PROTECTED_PICKUP_REQUEST_REFERENCE,
    providerLookupApiAvailable: false,
    contract: DELHIVERY_PICKUP_CONTRACT,
  });
}

export function assertPickupReconciliationWriteAllowed(deps = {}) {
  if (deps.isolatedFake === true && deps.reconciliationWriteOverride === true) {
    return { ok: true, writeEnabled: true, isolated: true };
  }
  if (DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED !== true) {
    return {
      ok: false,
      code: "PICKUP_RECONCILIATION_WRITE_DISABLED",
      message: "Pickup reconciliation persistence is disabled pending separate owner approval.",
      writeEnabled: false,
    };
  }
  return { ok: true, writeEnabled: true, isolated: false };
}

const WEAK_ABSENCE_REF = /^(none|n\/a|na|empty|null|-|searched|search|no\s*pickup|not\s*found|no\s*results?|generic|support|ok|done)$/i;
const GENERIC_EMPTY_SEARCH_REASON = /\b(empty\s+portal\s+search|no\s+results?|searched?\s+(the\s+)?portal|generic\s+support|support\s+said\s+no)\b/i;

/**
 * Absence claim-release requires request-specific authoritative evidence.
 * Empty portal search, generic support replies, or arbitrary refs cannot release the active claim.
 */
export function assertAuthoritativeAbsenceEvidence(input = {}, context = {}) {
  const evidenceType = clean(input.evidenceType);
  const evidenceRef = clean(input.evidenceRef || input.providerReference);
  const reason = clean(input.reason || input.reconciliationReason);
  const requestReference = clean(context.requestReference || context.request_reference);
  const requestId = clean(context.id || context.requestId || context.pickupRequestId);
  const identity = pickupReconciliationIdentityContext(context);
  const awbs = identity.awbs;
  const manifest = clean(identity.manifestReference);
  const errors = [];

  if (![
    PICKUP_RECONCILIATION_EVIDENCE_TYPES.PORTAL_SCREEN_REF,
    PICKUP_RECONCILIATION_EVIDENCE_TYPES.PORTAL_SUPPORT_TICKET,
  ].includes(evidenceType)) {
    errors.push("ABSENCE_EVIDENCE_TYPE_REQUIRED");
  }
  if (!evidenceRef || evidenceRef.length < 8 || WEAK_ABSENCE_REF.test(evidenceRef)) {
    errors.push("ABSENCE_EVIDENCE_NOT_AUTHORITATIVE");
  }
  const haystack = `${evidenceRef} ${reason}`.toLowerCase();
  const anchors = [
    requestReference,
    requestId && `pickup-${requestId}`,
    requestId && `#${requestId}`,
    ...awbs,
    ...identity.orderNumbers,
    manifest,
  ]
    .map((value) => clean(value).toLowerCase())
    .filter(Boolean);
  const anchored = anchors.some((anchor) => anchor.length >= 3 && haystack.includes(anchor));
  if (!anchored) {
    errors.push("ABSENCE_EVIDENCE_NOT_REQUEST_SPECIFIC");
  }
  if (GENERIC_EMPTY_SEARCH_REASON.test(reason) && !anchored) {
    errors.push("ABSENCE_EMPTY_SEARCH_INSUFFICIENT");
  }
  if (input.authorizedReviewConfirmed !== true && context.authorizedReviewConfirmed !== true) {
    errors.push("AUTHORIZED_REVIEW_REQUIRED");
  }
  return { ok: errors.length === 0, errors, code: errors[0] || "" };
}

/**
 * Validate evidence for a reconciliation decision. Server-owned — never trusts client booleans alone.
 * @param {object} input
 * @param {object} [context] pickup request row (requestReference/id/awb/manifest) for absence anchoring
 */
export function validatePickupReconciliationEvidence(input = {}, context = {}) {
  const outcome = clean(input.outcome);
  const evidenceType = clean(input.evidenceType);
  const evidenceRef = clean(input.evidenceRef || input.providerReference);
  const reason = clean(input.reason || input.reconciliationReason);
  const errors = [];

  if (!Object.values(PICKUP_RECONCILIATION_OUTCOMES).includes(outcome)) {
    errors.push("INVALID_OUTCOME");
  }
  if (!Object.values(PICKUP_RECONCILIATION_EVIDENCE_TYPES).includes(evidenceType)) {
    errors.push("INVALID_EVIDENCE_TYPE");
  }
  if (!reason || reason.length < 8) {
    errors.push("RECONCILIATION_REASON_REQUIRED");
  }
  if (reason.length > 255) {
    errors.push("RECONCILIATION_REASON_TOO_LONG");
  }

  if (outcome === PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_EXISTS) {
    if (!evidenceRef) errors.push("PROVIDER_REFERENCE_REQUIRED");
    if (![
      PICKUP_RECONCILIATION_EVIDENCE_TYPES.PROVIDER_REFERENCE,
      PICKUP_RECONCILIATION_EVIDENCE_TYPES.PORTAL_PICKUP_ID,
    ].includes(evidenceType)) {
      errors.push("EVIDENCE_TYPE_MUST_BE_PROVIDER_REF");
    }
  }

  if (outcome === PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_ABSENT) {
    if (evidenceType === PICKUP_RECONCILIATION_EVIDENCE_TYPES.PROVIDER_REFERENCE) {
      errors.push("ABSENCE_CANNOT_USE_PROVIDER_REFERENCE");
    }
    if (evidenceType === PICKUP_RECONCILIATION_EVIDENCE_TYPES.OPERATOR_ATTESTATION) {
      errors.push("ABSENCE_OPERATOR_ATTESTATION_INSUFFICIENT");
    }
    const absence = assertAuthoritativeAbsenceEvidence(input, context);
    for (const code of absence.errors) {
      if (!errors.includes(code)) errors.push(code);
    }
  }

  if (outcome === PICKUP_RECONCILIATION_OUTCOMES.UNRESOLVED_INSUFFICIENT_EVIDENCE) {
    // Evidence ref optional; reason required. Status stays reconciliation_required; claim retained.
  }

  const safeEvidenceRef = sanitizeProviderDetail(evidenceRef, [], 160);
  const safeReason = sanitizeProviderDetail(reason, [], 255);

  return {
    ok: errors.length === 0,
    code: errors[0] || "",
    errors,
    outcome,
    evidenceType,
    evidenceRef: safeEvidenceRef,
    reason: safeReason,
  };
}

export function mapReconciliationOutcomeToStatus(outcome) {
  if (outcome === PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_EXISTS) return "requested";
  if (outcome === PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_ABSENT) return "resolved_absent";
  return "reconciliation_required";
}

export function describeAllowedPickupReconciliationActions(row = {}) {
  const status = clean(row.requestStatus || row.request_status);
  const writeEnabled = DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED === true;
  const protectedHold = isProtectedPickupRequest(row);
  const authorizedTarget = isAuthorizedPickupReconciliationTarget(row);
  const base = {
    canView: true,
    canRecordEvidencePreview: !protectedHold,
    canPersistReconciliation: writeEnabled && status === "reconciliation_required" && !protectedHold && authorizedTarget,
    canRetryPickup: false,
    canReleaseClaimBlindly: false,
    canDeleteHistory: false,
    canRebookProtectedAwb: false,
    protectedHold,
    authorizedReconciliationTarget: authorizedTarget,
    portalWorkflowRequired: true,
    nextActions: [],
  };
  if (protectedHold) {
    base.nextActions = [
      "Owner HOLD is active for order 108 / pickup request 1.",
      "Preserve shipment, AWB, booking attempt, pickup claim, tracking, order, payment, and audit records.",
      "Do not cancel, retry, release, rebook, resolve, or modify this pickup request.",
    ];
    return base;
  }
  if (!authorizedTarget) {
    base.nextActions = [
      "Production reconciliation write path is authorized only for failed claim PU-1798875745887-1.",
      "Do not retry, release, or modify this pickup request from the authorized claim path.",
    ];
    return base;
  }
  if (status === "reconciliation_required") {
    base.nextActions = [
      "Open Delhivery One portal and verify pickup existence for facility + IST window + AWB 48351010003231",
      writeEnabled
        ? "Persist provider_confirmed_exists / provider_confirmed_absent / unresolved with evidence for PU-1798875745887-1 only"
        : "Preview reconciliation only — persistence gate is closed pending verified provider evidence and owner approval",
      "Do not submit a duplicate /fm/request/new/ while this request remains active",
    ];
  } else if (status === "requested") {
    base.nextActions = [
      "Provider pickup is recorded. Monitor tracking; do not create another pickup for this location while active.",
    ];
  } else if (status === "resolved_absent") {
    base.nextActions = [
      "Active location claim released. A new pickup may be submitted only after separate execution-gate approval.",
    ];
  } else {
    base.nextActions = ["Review attempt history. No automatic retry."];
  }
  return base;
}

/**
 * Preview-only decision surface. Never writes.
 */
export function previewPickupReconciliation(requestRow = {}, input = {}, deps = {}) {
  const identity = pickupReconciliationIdentityContext(requestRow);
  const validated = validatePickupReconciliationEvidence(input, {
    ...identity,
    authorizedReviewConfirmed: input.authorizedReviewConfirmed === true,
  });
  const status = clean(identity.requestStatus || identity.request_status);
  const actions = describeAllowedPickupReconciliationActions(identity);
  const gates = describePickupReconciliationGates();
  const portal = describeDelhiveryOnePortalReconciliationWorkflow();

  if (deps.enforceAuthorizedScope === true) {
    const scoped = assertAuthorizedPickupReconciliationScope(identity);
    if (!scoped.ok) {
      return {
        ok: false,
        code: scoped.code,
        message: scoped.message,
        requestStatus: status,
        requestReference: identity.requestReference,
        validated,
        actions,
        gates,
        portalWorkflow: portal,
        wouldWrite: false,
        pickedUp: false,
        changesOrder: false,
        providerRequest: false,
        releasesActiveLocation: false,
      };
    }
  }

  if (actions.protectedHold) {
    return {
      ok: false,
      code: "PICKUP_HISTORICAL_HOLD",
      message: "Order 108 and pickup request 1 are on owner HOLD; reconciliation may be viewed only.",
      requestStatus: status,
      validated,
      actions,
      gates,
      portalWorkflow: portal,
      wouldWrite: false,
      pickedUp: false,
      changesOrder: false,
      providerRequest: false,
      releasesActiveLocation: false,
    };
  }

  if (status && status !== "reconciliation_required") {
    return {
      ok: false,
      code: "PICKUP_NOT_AWAITING_RECONCILIATION",
      message: "Only reconciliation_required pickup requests can be reconciled.",
      requestStatus: status,
      validated,
      actions,
      gates,
      portalWorkflow: portal,
      wouldWrite: false,
      pickedUp: false,
      changesOrder: false,
      providerRequest: false,
    };
  }

  if (!validated.ok) {
    return {
      ok: false,
      code: validated.code,
      errors: validated.errors,
      actions,
      gates,
      portalWorkflow: portal,
      wouldWrite: false,
      pickedUp: false,
      changesOrder: false,
      providerRequest: false,
    };
  }

  const nextStatus = mapReconciliationOutcomeToStatus(validated.outcome);
  return {
    ok: true,
    code: "",
    outcome: validated.outcome,
    evidenceType: validated.evidenceType,
    evidenceRef: validated.evidenceRef,
    reason: validated.reason,
    nextStatus,
    releasesActiveLocation: nextStatus === "resolved_absent",
    setsProviderReference: validated.outcome === PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_EXISTS,
    actions,
    gates,
    portalWorkflow: portal,
    wouldWrite: gates.pickupReconciliationWriteEnabled === true,
    pickedUp: false,
    changesOrder: false,
    providerRequest: false,
    retried: false,
  };
}

async function withPickupReconciliationTransaction(query, deps, work) {
  if (typeof deps?.runInTransaction === "function") {
    return deps.runInTransaction(async (txQuery) => work(txQuery));
  }
  if (deps?.isolatedFake === true || typeof query !== "function") {
    return work(query);
  }
  await query("START TRANSACTION");
  try {
    const result = await work(query);
    if (result && result.ok === false) {
      await query("ROLLBACK");
      return result;
    }
    await query("COMMIT");
    return result;
  } catch (error) {
    try {
      await query("ROLLBACK");
    } catch {
      // surface original
    }
    throw error;
  }
}

/**
 * Persist a manual reconciliation decision atomically.
 * Preserves original request + attempts. Never deletes. Never retries provider.
 */
export async function persistPickupReconciliation(query, requestId, input = {}, deps = {}) {
  const adminId = moneyAdminId(deps.adminId || input.adminId);
  if (!adminId) {
    return {
      ok: false,
      code: "ADMIN_UNAUTHORIZED",
      message: "Shipping administrator authorization is required.",
      providerRequest: false,
      pickedUp: false,
      changesOrder: false,
    };
  }

  const writeGate = assertPickupReconciliationWriteAllowed(deps);
  if (!writeGate.ok) {
    return {
      ok: false,
      code: writeGate.code,
      message: writeGate.message,
      providerRequest: false,
      pickedUp: false,
      changesOrder: false,
      writeEnabled: false,
    };
  }

  const id = Number(requestId);
  if (!Number.isInteger(id) || id <= 0) {
    return { ok: false, code: "PICKUP_REQUEST_ID_REQUIRED", providerRequest: false, pickedUp: false };
  }

  return withPickupReconciliationTransaction(query, deps, async (txQuery) => {
    const loaded = typeof txQuery === "function"
      ? await loadPickupRequestForReconciliation(txQuery, id, { forUpdate: true })
      : null;
    const fakeLoaded = !loaded && typeof deps.loadRequest === "function" ? deps.loadRequest(id) : null;
    const row = loaded || (fakeLoaded ? pickupReconciliationIdentityContext(fakeLoaded) : null);
    if (!row) {
      return { ok: false, code: "PICKUP_REQUEST_NOT_FOUND", providerRequest: false, pickedUp: false };
    }
    if (typeof txQuery === "function" && (!Array.isArray(row.shipments) || row.shipments.length === 0)) {
      row.shipments = await loadPickupRequestShipments(txQuery, id);
    }

    if (isProtectedPickupRequest(row)) {
      return {
        ok: false,
        code: "PICKUP_HISTORICAL_HOLD",
        message: "Order 108 and pickup request 1 are on owner HOLD; do not resolve, release, retry, rebook, cancel, or modify.",
        pickupRequestId: id,
        requestReference: row.requestReference,
        providerRequest: false,
        pickedUp: false,
        changesOrder: false,
        releasesActiveLocation: false,
      };
    }

    const enforceAuthorizedScope = deps.isolatedFake !== true;
    if (enforceAuthorizedScope) {
      const scoped = assertAuthorizedPickupReconciliationScope(row);
      if (!scoped.ok) {
        return {
          ...scoped,
          pickupRequestId: id,
          requestReference: row.requestReference,
          providerRequest: false,
          pickedUp: false,
          changesOrder: false,
          releasesActiveLocation: false,
        };
      }
    }

    const preview = previewPickupReconciliation(row, input, { enforceAuthorizedScope });
    if (!preview.ok) {
      return { ...preview, pickupRequestId: id };
    }

    // Concurrent protection: only transition from reconciliation_required.
    const nextStatus = preview.nextStatus;
    const providerReference = preview.setsProviderReference
      ? preview.evidenceRef
      : (clean(row.providerReference) || null);

    if (typeof deps.applyFakePersist === "function") {
      const applied = deps.applyFakePersist({
        id,
        nextStatus,
        providerReference,
        preview,
        adminId,
      });
      if (applied?.ok === false) return applied;
    } else if (typeof txQuery === "function") {
      const updated = await txQuery(
        `UPDATE delhivery_pickup_requests
            SET request_status = ?,
                provider_reference = ?,
                reconciliation_outcome = ?,
                reconciliation_evidence_type = ?,
                reconciliation_evidence_ref = ?,
                reconciliation_reason = ?,
                reconciled_by = ?,
                reconciled_at = CURRENT_TIMESTAMP,
                updated_at = CURRENT_TIMESTAMP
          WHERE id = ?
            AND request_status = 'reconciliation_required'`,
        [
          nextStatus,
          providerReference,
          preview.outcome,
          preview.evidenceType,
          preview.evidenceRef,
          preview.reason,
          adminId,
          id,
        ]
      );
      // mysql2 execute returns ResultSetHeader for UPDATE; normalize affected rows.
      const header = updated && !Array.isArray(updated) ? updated : null;
      const affected = Number(
        header?.affectedRows
        ?? updated?.affectedRows
        ?? updated?.affected_rows
        ?? (Array.isArray(updated) ? 0 : 0)
      );
      if (affected !== 1) {
        return {
          ok: false,
          code: "PICKUP_RECONCILIATION_CONFLICT",
          message: "Pickup request was already reconciled or is no longer awaiting reconciliation.",
          pickupRequestId: id,
          providerRequest: false,
          pickedUp: false,
          changesOrder: false,
        };
      }
      await txQuery(
        `INSERT INTO delhivery_pickup_attempts
          (pickup_request_id, attempt_status, error_code, provider_detail, created_by)
         VALUES (?, ?, ?, ?, ?)`,
        [
          id,
          `reconciled_${preview.outcome}`.slice(0, 40),
          preview.outcome.slice(0, 80),
          sanitizeProviderDetail(`${preview.evidenceType}:${preview.evidenceRef}`, [], 240),
          adminId,
        ]
      );
    }

    return {
      ok: true,
      code: "",
      pickupRequestId: id,
      requestReference: row.requestReference,
      previousStatus: row.requestStatus,
      requestStatus: nextStatus,
      outcome: preview.outcome,
      evidenceType: preview.evidenceType,
      evidenceRef: preview.evidenceRef,
      providerReference: providerReference || null,
      releasesActiveLocation: preview.releasesActiveLocation,
      reconciledBy: adminId,
      portalWorkflow: describeDelhiveryOnePortalReconciliationWorkflow(),
      providerRequest: false,
      retried: false,
      pickedUp: false,
      changesOrder: false,
      historyPreserved: true,
      claimReleasedBlindly: false,
    };
  });
}

export async function listPickupRequestsForReconciliation(query, filter = {}) {
  if (typeof query !== "function") return [];
  const status = clean(filter.status || "reconciliation_required");
  const rows = await query(
    `SELECT r.id, r.request_reference AS requestReference, r.pickup_location AS pickupLocation,
            r.pickup_date AS pickupDate, r.pickup_time AS pickupTime,
            r.expected_package_count AS expectedPackageCount, r.manifest_reference AS manifestReference,
            r.provider_reference AS providerReference, r.request_status AS requestStatus,
            r.reconciliation_outcome AS reconciliationOutcome,
            r.reconciliation_evidence_type AS reconciliationEvidenceType,
            r.reconciliation_evidence_ref AS reconciliationEvidenceRef,
            r.reconciliation_reason AS reconciliationReason,
            r.reconciled_by AS reconciledBy, r.reconciled_at AS reconciledAt,
            r.created_by AS createdBy, r.created_at AS createdAt, r.updated_at AS updatedAt
       FROM delhivery_pickup_requests r
      WHERE (? = '' OR r.request_status = ?)
      ORDER BY r.id DESC
      LIMIT 50`,
    [status === "all" ? "" : status, status === "all" ? "" : status]
  );
  const list = Array.isArray(rows) ? rows : [];
  for (const row of list) {
    const attempts = await query(
      `SELECT id, attempt_status AS attemptStatus, error_code AS errorCode,
              provider_detail AS providerDetail, created_by AS createdBy, created_at AS createdAt
         FROM delhivery_pickup_attempts
        WHERE pickup_request_id = ?
        ORDER BY id ASC`,
      [row.id]
    );
    row.attempts = Array.isArray(attempts) ? attempts.map((attempt) => ({
      ...attempt,
      providerDetail: sanitizeProviderDetail(attempt.providerDetail, [], 240),
    })) : [];
    const links = await query(
      `SELECT ps.shipment_id AS shipmentId, s.order_number AS orderNumber, s.awb_number AS awbNumber
         FROM delhivery_pickup_shipments ps
         LEFT JOIN delhivery_shipments s ON s.id = ps.shipment_id
        WHERE ps.pickup_request_id = ?`,
      [row.id]
    );
    row.shipments = Array.isArray(links) ? links : [];
    row.actions = describeAllowedPickupReconciliationActions(row);
    row.timezone = "Asia/Kolkata";
  }
  return list;
}

export function evidenceRequiredToResolvePickupRequestOne() {
  return Object.freeze({
    pickupRequestId: DELHIVERY_PROTECTED_PICKUP_REQUEST_ID,
    requestReference: DELHIVERY_PROTECTED_PICKUP_REQUEST_REFERENCE,
    orderNumber: DELHIVERY_AUTHORIZED_PICKUP_ORDER_NUMBER,
    awb: DELHIVERY_AUTHORIZED_PICKUP_AWB,
    manifestReference: DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE,
    currentStatus: "reconciliation_required",
    previousErrorHint: "DELHIVERY_REQUEST_FAILED (provider transport invoked; pickup_id never confirmed)",
    requiredForConfirmedExists: Object.freeze({
      outcome: PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_EXISTS,
      evidenceType: PICKUP_RECONCILIATION_EVIDENCE_TYPES.PORTAL_PICKUP_ID,
      evidenceRef: "Exact Delhivery One / provider pickup_id for this facility+IST window",
      reason: "Authorized admin note citing portal confirmation",
      adminIdentity: "Authenticated shipping admin id",
      writeGate: "Owner HOLD blocks persistence while active even if the write gate is separately approved",
    }),
    requiredForConfirmedAbsent: Object.freeze({
      outcome: PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_ABSENT,
      evidenceType: PICKUP_RECONCILIATION_EVIDENCE_TYPES.PORTAL_SCREEN_REF,
      evidenceRef: "Must be request-specific (include PU-1797419946890-1 or AWB/manifest) — not empty/generic search",
      reason: "Authorized admin note; empty portal search alone is insufficient",
      authorizedReviewConfirmed: true,
      effect: "Blocked while owner HOLD remains active; it must not release the active claim",
      writeGate: "Owner HOLD blocks persistence while active even if the write gate is separately approved",
      rejects: Object.freeze([
        "Empty portal search",
        "Generic support response",
        "Arbitrary evidence reference",
        "Operator attestation alone",
      ]),
    }),
    insufficientEvidenceKeepsActive: Object.freeze({
      outcome: PICKUP_RECONCILIATION_OUTCOMES.UNRESOLVED_INSUFFICIENT_EVIDENCE,
      effect: "Remains reconciliation_required; owner HOLD stays active",
    }),
    never: Object.freeze([
      "Blind claim release without evidence",
      "Automatic /fm/request/new/ retry",
      "Rebooking AWB 48351010003194",
      "Marking shipment picked up",
      "Deleting attempt history",
    ]),
  });
}

export function evidenceRequiredToResolveAuthorizedPickupClaim() {
  return Object.freeze({
    pickupRequestId: DELHIVERY_AUTHORIZED_RECONCILIATION_REQUEST_ID,
    requestReference: DELHIVERY_AUTHORIZED_RECONCILIATION_REQUEST_REFERENCE,
    orderNumber: DELHIVERY_AUTHORIZED_RECONCILIATION_ORDER_NUMBER,
    awb: DELHIVERY_AUTHORIZED_RECONCILIATION_AWB,
    manifestReference: DELHIVERY_AUTHORIZED_RECONCILIATION_MANIFEST_REFERENCE,
    shipmentId: DELHIVERY_AUTHORIZED_RECONCILIATION_SHIPMENT_ID,
    pickupDate: DELHIVERY_AUTHORIZED_RECONCILIATION_DATE,
    pickupTime: DELHIVERY_AUTHORIZED_RECONCILIATION_TIME,
    currentStatus: "reconciliation_required",
    previousErrorHint: "DELHIVERY_REQUEST_FAILED:HTTP_400 (provider transport invoked; pickup_id never confirmed)",
    requiredForConfirmedExists: Object.freeze({
      outcome: PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_EXISTS,
      evidenceType: PICKUP_RECONCILIATION_EVIDENCE_TYPES.PORTAL_PICKUP_ID,
      evidenceRef: "Exact Delhivery One / provider pickup_id for PU-1798875745887-1 / AWB 48351010003231",
      reason: "Authorized admin note citing portal confirmation",
      adminIdentity: "Authenticated shipping admin id",
      writeGate: "Persistence remains disabled until verified provider evidence and owner approval",
    }),
    requiredForConfirmedAbsent: Object.freeze({
      outcome: PICKUP_RECONCILIATION_OUTCOMES.PROVIDER_CONFIRMED_ABSENT,
      evidenceType: PICKUP_RECONCILIATION_EVIDENCE_TYPES.PORTAL_SCREEN_REF,
      evidenceRef: "Must be request-specific (include PU-1798875745887-1, AWB 48351010003231, or manifest GC-MF-20270102T07203) — not empty/generic search or order 108 AWB",
      reason: "Authorized admin note; empty portal search alone is insufficient",
      authorizedReviewConfirmed: true,
      effect: "Would release only this claim after verified absence evidence and owner-approved write gate",
      writeGate: "Persistence remains disabled until verified provider evidence and owner approval",
      rejects: Object.freeze([
        "Empty portal search",
        "Generic support response",
        "Arbitrary evidence reference",
        "Operator attestation alone",
        "Order 108 AWB or request PU-1797419946890-1 used as absence evidence",
        "Wallet balance screenshot alone",
      ]),
    }),
    insufficientEvidenceKeepsActive: Object.freeze({
      outcome: PICKUP_RECONCILIATION_OUTCOMES.UNRESOLVED_INSUFFICIENT_EVIDENCE,
      effect: "Remains reconciliation_required; claim stays held",
    }),
    never: Object.freeze([
      "Blind claim release without evidence",
      "Automatic /fm/request/new/ retry",
      "Rebooking AWB 48351010003231",
      "Marking shipment picked up",
      "Deleting attempt history",
      "Resolving historical pickup PU-1797419946890-1 / order 108",
    ]),
  });
}
