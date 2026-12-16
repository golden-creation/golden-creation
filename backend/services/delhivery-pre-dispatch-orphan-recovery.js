/**
 * STEP 29-F36 — Restricted one-time recovery for the confirmed pre-dispatch
 * orphan reservation (Order 108 / shipment 3 / attempt 1).
 *
 * Not a public admin endpoint. Invoked only through the operational command
 * or injected fake-only tests. Never opens booking gates or calls Delhivery.
 */

import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
} from "./delhivery-live-booking-adapter.js";

/** Caller must pass this Symbol. Request bodies cannot carry it. */
export const F36_OWNER_RECOVERY_AUTHORIZATION = Symbol("f36-owner-pre-dispatch-orphan-recovery");

/** Exact production orphan identity — hardcoded for this one-time recovery. */
export const F36_ORPHAN_TARGET = Object.freeze({
  orderId: 108,
  orderNumber: "108",
  shipmentId: 3,
  attemptId: 1,
  bookingReference: "108-1",
  parcelReference: "1",
  packingShipmentId: 2,
  packingBookingReference: "packing-108",
  packingStatus: "packing_saved",
  shipmentStatus: "booking_pending",
  attemptStatus: "in_flight",
  shipmentType: "forward",
  codAmount: 2425,
  createdAtPrefix: "2026-12-16 07:12:44",
  abandonedBookingReference: "108-1-abandoned-3",
  releaseErrorCode: "PRE_DISPATCH_ORPHAN_RELEASE|orig_ref=108-1|cause=RESERVATION_REPOSITORY_REQUIRED",
  attemptTerminalStatus: "failed",
  shipmentTerminalStatus: "failed",
  auditAttemptStatus: "not_sent",
});

function clean(value) {
  return String(value ?? "").trim();
}

function money(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : null;
}

function readAffectedRows(result) {
  if (result == null || typeof result !== "object") return null;
  if (Object.prototype.hasOwnProperty.call(result, "affectedRows")) {
    const value = Number(result.affectedRows);
    return Number.isFinite(value) ? value : null;
  }
  if (Object.prototype.hasOwnProperty.call(result, "affected_rows")) {
    const value = Number(result.affected_rows);
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

function formatCreatedAt(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    const iso = value.toISOString();
    // MySQL TIMESTAMP often surfaces as UTC Date; also accept local-style strings.
    return iso.replace("T", " ").replace(/\.\d{3}Z$/, "");
  }
  return clean(value).replace("T", " ").replace(/\.\d{3}Z$/, "");
}

function createdAtMatches(value, expectedPrefix) {
  const formatted = formatCreatedAt(value);
  return formatted === expectedPrefix
    || formatted.startsWith(expectedPrefix)
    || formatted.startsWith(expectedPrefix.replace(" ", "T"));
}

function failure(code, message, extra = {}) {
  return {
    ok: false,
    code,
    message,
    recovered: false,
    providerRequest: false,
    changesOrder: false,
    packingPreserved: extra.packingPreserved !== false,
    writes: 0,
    ...extra,
  };
}

function assertClosedBookingGates({ isolatedTestClosedGates = false } = {}) {
  // Production/CLI always use module gates. Isolated fake-only recovery tests may
  // pass isolatedTestClosedGates after owner Symbol auth to exercise mechanics
  // while SINGLE_ORDER is open for controlled booking.
  const singleOrderClosed = isolatedTestClosedGates === true
    ? true
    : DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED === false;
  const allEligibleClosed = isolatedTestClosedGates === true
    ? true
    : DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED === false;
  if (!singleOrderClosed) {
    return failure("SINGLE_ORDER_GATE_OPEN", "Single-order booking must stay closed during orphan recovery.");
  }
  if (!allEligibleClosed) {
    return failure("ALL_ELIGIBLE_GATE_OPEN", "All-eligible booking must stay closed during orphan recovery.");
  }
  if (DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER !== F36_ORPHAN_TARGET.orderNumber) {
    return failure("AUTHORIZED_ORDER_MISMATCH", "Authorized booking order identity is unexpected.");
  }
  if (![...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS].includes("106")) {
    return failure("BLOCKED_ORDER_LIST_INVALID", "Independent order 106 block must remain present.");
  }
  return null;
}

function assertProviderAbsence(verification) {
  if (!verification || typeof verification !== "object") {
    return failure("PROVIDER_ABSENCE_NOT_VERIFIED", "Verified provider absence evidence is required.");
  }
  if (verification.verified !== true) {
    return failure("PROVIDER_ABSENCE_NOT_VERIFIED", "Provider absence must be explicitly verified.");
  }
  if (verification.noAwbFound !== true || verification.noPackageFound !== true) {
    return failure("PROVIDER_ABSENCE_NOT_VERIFIED", "Provider verification must confirm no AWB and no package.");
  }
  if (verification.ambiguous === true) {
    return failure("PROVIDER_ABSENCE_AMBIGUOUS", "Ambiguous provider verification cannot authorize recovery.");
  }
  if (verification.awbPresent === true || verification.packagePresent === true) {
    return failure("PROVIDER_EVIDENCE_PRESENT", "Provider-side shipment evidence forbids orphan release.");
  }
  return null;
}

/**
 * Guarded one-time recovery for the F36 pre-dispatch orphan.
 *
 * @param {object} input
 * @param {symbol} input.ownerAuthorization
 * @param {object} input.providerAbsenceVerification
 * @param {number} input.adminId
 * @param {function} input.runTransaction - (work) => work(queryFn)
 * @param {boolean} [input.confirmExactTarget]
 */
export async function runPreDispatchOrphanRecoveryF36(input = {}) {
  const target = F36_ORPHAN_TARGET;
  if (input.ownerAuthorization !== F36_OWNER_RECOVERY_AUTHORIZATION) {
    return failure("OWNER_AUTHORIZATION_REQUIRED", "Explicit owner recovery authorization is required.");
  }
  if (input.confirmExactTarget !== true) {
    return failure("TARGET_CONFIRMATION_REQUIRED", "Exact orphan target confirmation is required.");
  }

  const adminId = Number(input.adminId);
  if (!Number.isFinite(adminId) || adminId <= 0) {
    return failure("OWNER_REQUIRED", "Recovery admin identity is required.");
  }

  const gateBlock = assertClosedBookingGates({
    isolatedTestClosedGates: input.isolatedTestClosedGates === true,
  });
  if (gateBlock) return gateBlock;

  const providerBlock = assertProviderAbsence(input.providerAbsenceVerification);
  if (providerBlock) return providerBlock;

  if (typeof input.runTransaction !== "function") {
    return failure("RESERVATION_REPOSITORY_REQUIRED", "The trusted reservation repository is required.");
  }

  try {
    const finished = await input.runTransaction(async (query) => {
      const packingRows = await query(
        `SELECT id, order_id, order_number, booking_reference, booking_status, awb_number, parcel_reference
           FROM delhivery_shipments WHERE id = ? FOR UPDATE`,
        [target.packingShipmentId]
      );
      const packing = packingRows?.[0];
      if (
        !packing
        || Number(packing.id) !== target.packingShipmentId
        || Number(packing.order_id) !== target.orderId
        || clean(packing.order_number) !== target.orderNumber
        || clean(packing.booking_reference) !== target.packingBookingReference
        || clean(packing.booking_status) !== target.packingStatus
      ) {
        const error = new Error("Original packing shipment identity is invalid.");
        error.code = "PACKING_IDENTITY_MISMATCH";
        throw error;
      }
      if (clean(packing.awb_number)) {
        const error = new Error("Packing shipment must not carry an AWB.");
        error.code = "PACKING_AWB_PRESENT";
        throw error;
      }

      const shipmentRows = await query(
        `SELECT id, order_id, order_number, booking_reference, parcel_reference, booking_status,
                awb_number, shipment_type, cod_amount, created_by, created_at, provider_status
           FROM delhivery_shipments WHERE id = ? FOR UPDATE`,
        [target.shipmentId]
      );
      const shipment = shipmentRows?.[0];
      if (!shipment) {
        const error = new Error("Orphan shipment was not found.");
        error.code = "SHIPMENT_MISSING";
        throw error;
      }

      if (
        clean(shipment.booking_status) === target.shipmentTerminalStatus
        && clean(shipment.booking_reference) === target.abandonedBookingReference
      ) {
        const error = new Error("This orphan reservation was already recovered.");
        error.code = "ORPHAN_ALREADY_RECOVERED";
        throw error;
      }

      if (Number(shipment.id) !== target.shipmentId) {
        const error = new Error("Shipment id mismatch.");
        error.code = "SHIPMENT_IDENTITY_MISMATCH";
        throw error;
      }
      if (Number(shipment.order_id) !== target.orderId || clean(shipment.order_number) !== target.orderNumber) {
        const error = new Error("Order identity mismatch.");
        error.code = "ORDER_IDENTITY_MISMATCH";
        throw error;
      }
      if (clean(shipment.booking_reference) !== target.bookingReference) {
        const error = new Error("Booking reference mismatch.");
        error.code = "BOOKING_REFERENCE_MISMATCH";
        throw error;
      }
      if (clean(shipment.parcel_reference) !== target.parcelReference) {
        const error = new Error("Parcel reference mismatch.");
        error.code = "PARCEL_REFERENCE_MISMATCH";
        throw error;
      }
      if (clean(shipment.booking_status) !== target.shipmentStatus) {
        const error = new Error("Shipment status is not the expected booking_pending orphan.");
        error.code = "SHIPMENT_STATUS_UNEXPECTED";
        throw error;
      }
      if (clean(shipment.shipment_type) !== target.shipmentType) {
        const error = new Error("Shipment type mismatch.");
        error.code = "SHIPMENT_TYPE_MISMATCH";
        throw error;
      }
      if (money(shipment.cod_amount) !== target.codAmount) {
        const error = new Error("COD amount mismatch.");
        error.code = "COD_AMOUNT_MISMATCH";
        throw error;
      }
      if (clean(shipment.awb_number)) {
        const error = new Error("AWB is present; orphan release is forbidden.");
        error.code = "AWB_PRESENT";
        throw error;
      }
      if (clean(shipment.provider_status)) {
        const error = new Error("Provider status is present; orphan release is forbidden.");
        error.code = "PROVIDER_STATUS_PRESENT";
        throw error;
      }
      if (!createdAtMatches(shipment.created_at, target.createdAtPrefix)) {
        const error = new Error("Shipment created_at does not match the confirmed orphan window.");
        error.code = "CREATED_AT_MISMATCH";
        throw error;
      }

      const attemptRows = await query(
        `SELECT id, shipment_id, attempt_status, provider_reference, error_code, created_by, created_at
           FROM delhivery_booking_attempts WHERE shipment_id = ? ORDER BY id FOR UPDATE`,
        [target.shipmentId]
      );
      const attempts = Array.isArray(attemptRows) ? attemptRows : [];
      const attempt = attempts.find((row) => Number(row.id) === target.attemptId);
      if (!attempt) {
        const error = new Error("Exact orphan attempt was not found.");
        error.code = "ATTEMPT_MISSING";
        throw error;
      }
      if (Number(attempt.shipment_id) !== target.shipmentId) {
        const error = new Error("Attempt shipment binding mismatch.");
        error.code = "ATTEMPT_IDENTITY_MISMATCH";
        throw error;
      }
      if (clean(attempt.attempt_status) !== target.attemptStatus) {
        const error = new Error("Attempt status is not the expected in_flight orphan.");
        error.code = "ATTEMPT_STATUS_UNEXPECTED";
        throw error;
      }
      if (clean(attempt.provider_reference)) {
        const error = new Error("Provider reference is present; orphan release is forbidden.");
        error.code = "PROVIDER_REFERENCE_PRESENT";
        throw error;
      }
      if (attempts.some((row) => clean(row.attempt_status) === "dispatch_granted")) {
        const error = new Error("Dispatch grant evidence is present; orphan release is forbidden.");
        error.code = "DISPATCH_GRANT_PRESENT";
        throw error;
      }
      if (attempts.some((row) => ["booked", "reconciliation_required"].includes(clean(row.attempt_status)))) {
        const error = new Error("Ambiguous or terminal booking attempt evidence forbids orphan release.");
        error.code = "ATTEMPT_STATE_AMBIGUOUS";
        throw error;
      }

      // Audit original booking reference before renaming the shipment reference.
      const auditInsert = await query(
        `INSERT INTO delhivery_booking_attempts (shipment_id, attempt_status, error_code, created_by)
          VALUES (?, ?, ?, ?)`,
        [target.shipmentId, target.auditAttemptStatus, target.releaseErrorCode, adminId]
      );
      if (readAffectedRows(auditInsert) !== 1 || !auditInsert?.insertId) {
        const error = new Error("Audit attempt insert failed.");
        error.code = "AUDIT_INSERT_FAILED";
        throw error;
      }
      const auditAttemptId = Number(auditInsert.insertId);

      const attemptUpdate = await query(
        `UPDATE delhivery_booking_attempts
            SET attempt_status = ?, error_code = ?
          WHERE id = ? AND shipment_id = ? AND attempt_status = 'in_flight'
            AND (provider_reference IS NULL OR provider_reference = '')`,
        [
          target.attemptTerminalStatus,
          clean(attempt.error_code) || "RESERVATION_REPOSITORY_REQUIRED",
          target.attemptId,
          target.shipmentId,
        ]
      );
      if (readAffectedRows(attemptUpdate) !== 1) {
        const error = new Error("Orphan attempt could not be closed.");
        error.code = "ATTEMPT_UPDATE_FAILED";
        throw error;
      }

      const shipmentUpdate = await query(
        `UPDATE delhivery_shipments
            SET booking_status = ?, booking_reference = ?, updated_by = ?
          WHERE id = ?
            AND order_id = ?
            AND booking_reference = ?
            AND booking_status = 'booking_pending'
            AND (awb_number IS NULL OR awb_number = '')
            AND parcel_reference = ?`,
        [
          target.shipmentTerminalStatus,
          target.abandonedBookingReference,
          adminId,
          target.shipmentId,
          target.orderId,
          target.bookingReference,
          target.parcelReference,
        ]
      );
      if (readAffectedRows(shipmentUpdate) !== 1) {
        const error = new Error("Orphan shipment could not be released.");
        error.code = "SHIPMENT_UPDATE_FAILED";
        throw error;
      }

      const packingAfter = await query(
        `SELECT id, booking_status, booking_reference, awb_number
           FROM delhivery_shipments WHERE id = ?`,
        [target.packingShipmentId]
      );
      const packingCheck = packingAfter?.[0];
      if (
        !packingCheck
        || Number(packingCheck.id) !== target.packingShipmentId
        || clean(packingCheck.booking_status) !== target.packingStatus
        || clean(packingCheck.booking_reference) !== target.packingBookingReference
        || clean(packingCheck.awb_number)
      ) {
        const error = new Error("Packing shipment was altered during recovery.");
        error.code = "PACKING_PRESERVATION_FAILED";
        throw error;
      }

      return {
        auditAttemptId,
        originalBookingReference: target.bookingReference,
        abandonedBookingReference: target.abandonedBookingReference,
        packingShipmentId: target.packingShipmentId,
      };
    });

    return {
      ok: true,
      code: "",
      message: "Pre-dispatch orphan reservation recovered.",
      recovered: true,
      providerRequest: false,
      changesOrder: false,
      packingPreserved: true,
      shipmentId: target.shipmentId,
      attemptId: target.attemptId,
      auditAttemptId: finished.auditAttemptId,
      originalBookingReference: finished.originalBookingReference,
      abandonedBookingReference: finished.abandonedBookingReference,
      packingShipmentId: finished.packingShipmentId,
      bookingStatus: target.shipmentTerminalStatus,
      attemptStatus: target.attemptTerminalStatus,
      writes: 3,
    };
  } catch (error) {
    const code = clean(error?.code) || "ORPHAN_RECOVERY_FAILED";
    return failure(code, clean(error?.message) || "Orphan recovery failed.", {
      packingPreserved: code !== "PACKING_PRESERVATION_FAILED",
    });
  }
}

/** Production schema limits from delhivery-shipment-migration.sql. */
export const F36_SCHEMA_LIMITS = Object.freeze({
  bookingReferenceMax: 80,
  attemptStatusMax: 40,
  errorCodeMax: 80,
  bookingStatusMax: 40,
  activeParcelKeyMax: 120,
  activeBookingStatuses: Object.freeze(["booking_pending", "booked", "reconciliation_required"]),
  unresolvedAttemptStatuses: Object.freeze(["reconciliation_required", "in_flight"]),
});

/**
 * Static production schema compatibility for the F36 recovery shape.
 * Read-only; does not open a database connection.
 */
export function assertF36SchemaCompatibility() {
  const target = F36_ORPHAN_TARGET;
  const issues = [];
  if (target.abandonedBookingReference.length > F36_SCHEMA_LIMITS.bookingReferenceMax) {
    issues.push("abandonedBookingReference exceeds VARCHAR(80)");
  }
  if (target.bookingReference.length > F36_SCHEMA_LIMITS.bookingReferenceMax) {
    issues.push("original bookingReference exceeds VARCHAR(80)");
  }
  if (target.releaseErrorCode.length > F36_SCHEMA_LIMITS.errorCodeMax) {
    issues.push("releaseErrorCode exceeds VARCHAR(80)");
  }
  if (target.shipmentTerminalStatus.length > F36_SCHEMA_LIMITS.bookingStatusMax) {
    issues.push("shipmentTerminalStatus exceeds VARCHAR(40)");
  }
  if (target.attemptTerminalStatus.length > F36_SCHEMA_LIMITS.attemptStatusMax) {
    issues.push("attemptTerminalStatus exceeds VARCHAR(40)");
  }
  if (target.auditAttemptStatus.length > F36_SCHEMA_LIMITS.attemptStatusMax) {
    issues.push("auditAttemptStatus exceeds VARCHAR(40)");
  }
  if (F36_SCHEMA_LIMITS.activeBookingStatuses.includes(target.shipmentTerminalStatus)) {
    issues.push("shipment terminal status must clear active_parcel_key");
  }
  if (F36_SCHEMA_LIMITS.unresolvedAttemptStatuses.includes(target.attemptTerminalStatus)) {
    issues.push("attempt terminal status must not remain unresolved");
  }
  if (F36_SCHEMA_LIMITS.unresolvedAttemptStatuses.includes(target.auditAttemptStatus)) {
    issues.push("audit attempt status must not remain unresolved");
  }
  if (target.abandonedBookingReference === target.bookingReference) {
    issues.push("abandoned reference must differ from original booking reference");
  }
  const activeKey = `${target.orderId}:${target.parcelReference}`;
  if (activeKey.length > F36_SCHEMA_LIMITS.activeParcelKeyMax) {
    issues.push("active parcel key exceeds VARCHAR(120)");
  }
  if (issues.length) {
    return { ok: false, code: "SCHEMA_COMPATIBILITY_FAILED", issues };
  }
  return {
    ok: true,
    code: "",
    activeParcelKeyExample: activeKey,
    abandonedBookingReference: target.abandonedBookingReference,
    shipmentTerminalStatus: target.shipmentTerminalStatus,
    attemptTerminalStatus: target.attemptTerminalStatus,
    releaseErrorCodeLength: target.releaseErrorCode.length,
  };
}

/**
 * Confirms recovered rows no longer block a future authorized booking
 * via active parcel key, unresolved attempts, or booking_reference uniqueness.
 */
export function assertF36RecoveredStateClearsRebookingBlocks({
  shipment,
  attempt,
  auditAttempt,
  packing,
} = {}) {
  const target = F36_ORPHAN_TARGET;
  if (!shipment || !attempt) {
    return { ok: false, code: "RECOVERED_STATE_MISSING" };
  }
  if (clean(shipment.booking_status) !== target.shipmentTerminalStatus) {
    return { ok: false, code: "SHIPMENT_NOT_TERMINAL" };
  }
  if (clean(shipment.booking_reference) !== target.abandonedBookingReference) {
    return { ok: false, code: "BOOKING_REFERENCE_NOT_ABANDONED" };
  }
  if (F36_SCHEMA_LIMITS.activeBookingStatuses.includes(clean(shipment.booking_status))) {
    return { ok: false, code: "ACTIVE_PARCEL_KEY_STILL_HELD" };
  }
  if (clean(shipment.booking_reference) === target.bookingReference) {
    return { ok: false, code: "ORIGINAL_BOOKING_REFERENCE_STILL_HELD" };
  }
  if (F36_SCHEMA_LIMITS.unresolvedAttemptStatuses.includes(clean(attempt.attempt_status))) {
    return { ok: false, code: "ATTEMPT_STILL_UNRESOLVED" };
  }
  if (auditAttempt && F36_SCHEMA_LIMITS.unresolvedAttemptStatuses.includes(clean(auditAttempt.attempt_status))) {
    return { ok: false, code: "AUDIT_ATTEMPT_UNRESOLVED" };
  }
  if (packing) {
    if (Number(packing.id) !== target.packingShipmentId || clean(packing.booking_status) !== target.packingStatus) {
      return { ok: false, code: "PACKING_NOT_PRESERVED" };
    }
  }
  return {
    ok: true,
    code: "",
    activeParcelKeyHeld: false,
    originalBookingReferenceFree: true,
    attemptUnresolved: false,
    packingPreserved: Boolean(packing),
  };
}

/**
 * Read-only dry-run inspection. Uses SELECT only; never mutates rows.
 */
export async function inspectPreDispatchOrphanRecoveryF36(input = {}) {
  const target = F36_ORPHAN_TARGET;
  const schema = assertF36SchemaCompatibility();
  if (!schema.ok) return { ...failure(schema.code, "Schema compatibility failed."), schema, dryRun: true };

  // Dry-run may inspect while the single-order booking gate is open. Execute still
  // requires closed gates via assertClosedBookingGates.
  const gatesClosed = DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED === false
    && DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED === false;

  if (typeof input.query !== "function") {
    return {
      ...failure("QUERY_REQUIRED", "A read-only query function is required for dry-run inspection."),
      dryRun: true,
      gatesClosed,
      schema,
    };
  }

  try {
    const packingRows = await input.query(
      `SELECT id, order_id, order_number, booking_reference, booking_status, awb_number, parcel_reference
         FROM delhivery_shipments WHERE id = ? LIMIT 1`,
      [target.packingShipmentId]
    );
    const shipmentRows = await input.query(
      `SELECT id, order_id, order_number, booking_reference, parcel_reference, booking_status,
              awb_number, shipment_type, cod_amount, created_at, provider_status
         FROM delhivery_shipments WHERE id = ? LIMIT 1`,
      [target.shipmentId]
    );
    const attemptRows = await input.query(
      `SELECT id, shipment_id, attempt_status, provider_reference, error_code
         FROM delhivery_booking_attempts WHERE shipment_id = ? ORDER BY id`,
      [target.shipmentId]
    );

    const packing = packingRows?.[0] || null;
    const shipment = shipmentRows?.[0] || null;
    const attempts = Array.isArray(attemptRows) ? attemptRows : [];
    const attempt = attempts.find((row) => Number(row.id) === target.attemptId) || null;

    const identityOk = Boolean(
      packing
      && Number(packing.id) === target.packingShipmentId
      && clean(packing.booking_status) === target.packingStatus
      && clean(packing.booking_reference) === target.packingBookingReference
      && shipment
      && Number(shipment.id) === target.shipmentId
      && clean(shipment.booking_reference) === target.bookingReference
      && clean(shipment.booking_status) === target.shipmentStatus
      && !clean(shipment.awb_number)
      && attempt
      && clean(attempt.attempt_status) === target.attemptStatus
      && !clean(attempt.provider_reference)
      && !attempts.some((row) => clean(row.attempt_status) === "dispatch_granted")
    );

    return {
      ok: identityOk,
      code: identityOk ? "" : "DRY_RUN_TARGET_MISMATCH",
      message: identityOk
        ? "Dry-run matched the exact pre-dispatch orphan target. No rows were written."
        : "Dry-run did not match the exact orphan target.",
      dryRun: true,
      recovered: false,
      providerRequest: false,
      changesOrder: false,
      writes: 0,
      packingPreserved: Boolean(packing && clean(packing.booking_status) === target.packingStatus),
      schema,
      gatesClosed,
      target,
      observed: {
        packingStatus: packing ? clean(packing.booking_status) : null,
        packingReference: packing ? clean(packing.booking_reference) : null,
        shipmentStatus: shipment ? clean(shipment.booking_status) : null,
        bookingReference: shipment ? clean(shipment.booking_reference) : null,
        awbNumber: shipment ? clean(shipment.awb_number) || null : null,
        attemptStatus: attempt ? clean(attempt.attempt_status) : null,
        providerReference: attempt ? clean(attempt.provider_reference) || null : null,
      },
    };
  } catch (error) {
    return {
      ...failure(clean(error?.code) || "DRY_RUN_FAILED", clean(error?.message) || "Dry-run inspection failed."),
      dryRun: true,
      schema,
    };
  }
}
