/**
 * Authorized Delhivery shipment cancellation operations.
 * Reuses durable reservation, acknowledgement classification, and tracking.
 * Acknowledgement is not terminal cancellation. Refunds and stock stay OFF.
 */

import {
  evaluateCancellationPrerequisites,
  inspectCancellationRecovery,
  interpretCancellationResponse,
  reconcileReservedCancellationAfterRestart,
  runDurableProviderCancellation,
} from "./delhivery-shipment-lifecycle.js";
import { classifyProviderTrackingStatus } from "./delhivery-tracking-classification.js";
import {
  describeControlledCancellationGateClosure,
  evaluateCancellationExecutionGates,
  isCancellationExecutionEnabled,
} from "./delhivery-cancellation-execution-gate.js";
import { createServerOwnedProductionFetch } from "./delhivery-admin-booking-flow.js";

function clean(value) {
  return String(value ?? "").trim();
}

function isMissingSchema(error) {
  const code = clean(error?.code);
  return code === "ER_NO_SUCH_TABLE" || code === "ER_BAD_FIELD_ERROR";
}

export function cancellationSafetyFlags() {
  return {
    cancelled: false,
    confirmed: false,
    terminalTracking: false,
    refundsPayment: false,
    restoresStock: false,
    changesOrder: false,
    paymentChanged: false,
    notificationSent: false,
  };
}

export function reconcileCancellationTracking({
  acknowledged = false,
  rawStatus = "",
  statusType = "",
} = {}) {
  const tracking = classifyProviderTrackingStatus(statusType, rawStatus);
  const stillManifested = clean(rawStatus).toLowerCase() === "manifested";
  return {
    acknowledged: acknowledged === true,
    cancelled: false,
    confirmed: false,
    terminalTracking: false,
    trackingClassification: tracking.classification,
    trackingTerminal: tracking.terminal === true,
    stillManifested,
    reconciliationRequired: acknowledged === true,
    refundsPayment: false,
    restoresStock: false,
    note: stillManifested
      ? "Provider acknowledgement is not terminal cancellation. Manifested tracking remains uncancelled."
      : "Cancellation acknowledgement stays distinct from tracking. Refunds and stock restoration stay OFF.",
  };
}

export function createCancellationPersistence(db) {
  return {
    getConnection(callback) {
      return db.getConnection(callback);
    },
    async read(sql, params = []) {
      return new Promise((resolve, reject) => {
        db.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)));
      });
    },
  };
}

export async function loadCancellationShipment(query, shipmentId) {
  const rows = await query(
    `SELECT s.id, s.order_id AS orderId, s.order_number AS orderNumber, s.awb_number AS awbNumber,
            s.booking_reference AS bookingReference, s.booking_status AS bookingStatus,
            s.provider_status AS providerStatus, s.shipment_type AS shipmentType, s.updated_at AS lastUpdate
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
    rawStatus = clean(events[0]?.rawStatus || events[0]?.raw_status) || clean(shipment.rawStatus);
  } catch (error) {
    if (!isMissingSchema(error)) throw error;
  }
  let cancellationAcknowledged = false;
  try {
    const operations = await query(
      `SELECT id, operation_status, provider_outcome
         FROM delhivery_cancellation_operations
        WHERE shipment_id = ? AND operation_status IN ('reserved', 'confirmed', 'reconciliation_required')
        ORDER BY id DESC LIMIT 1`,
      [shipment.id]
    );
    const operationStatus = clean(operations[0]?.operation_status);
    cancellationAcknowledged = ["reserved", "confirmed", "reconciliation_required"].includes(operationStatus);
    shipment.cancellationOperationStatus = operationStatus;
    shipment.cancellationProviderOutcome = clean(operations[0]?.provider_outcome);
  } catch (error) {
    if (!isMissingSchema(error)) throw error;
    shipment.cancellationSchemaMissing = true;
  }
  return {
    ...shipment,
    rawStatus,
    cancellationAcknowledged,
  };
}

export async function listCancellationAuditHistory(query, { shipmentId = 0, limit = 50 } = {}) {
  const bounded = Math.min(Math.max(Number(limit) || 50, 1), 100);
  try {
    const rows = await query(
      `SELECT id, shipment_id, awb_number, booking_reference, owner_admin_id, operation_status,
              provider_outcome, error_code, created_at, updated_at, resolved_at
         FROM delhivery_cancellation_operations
        WHERE (? = 0 OR shipment_id = ?)
        ORDER BY id DESC
        LIMIT ?`,
      [Number(shipmentId) || 0, Number(shipmentId) || 0, bounded]
    );
    return {
      ok: true,
      schemaReady: true,
      rows: (rows || []).map((row) => ({
        operationId: Number(row.id),
        shipmentId: Number(row.shipment_id),
        awbNumber: clean(row.awb_number),
        bookingReference: clean(row.booking_reference),
        ownerAdminId: Number(row.owner_admin_id),
        operationStatus: clean(row.operation_status),
        providerOutcome: clean(row.provider_outcome),
        errorCode: clean(row.error_code),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        resolvedAt: row.resolved_at,
        cancelled: false,
        refundsPayment: false,
        restoresStock: false,
      })),
      providerRequest: false,
    };
  } catch (error) {
    if (isMissingSchema(error)) {
      return {
        ok: false,
        schemaReady: false,
        code: "CANCELLATION_SCHEMA_MISSING",
        rows: [],
        providerRequest: false,
      };
    }
    throw error;
  }
}

export async function executeAuthorizedShipmentCancellation(shipment, request = {}, deps = {}) {
  const env = deps.env || process.env;
  const gates = evaluateCancellationExecutionGates({ env });
  const safety = cancellationSafetyFlags();
  if (request.confirm !== true) {
    return { ok: false, code: "CANCELLATION_CONFIRMATION_REQUIRED", providerRequest: false, ...safety };
  }
  if (!isCancellationExecutionEnabled(env) && deps.injectedTestExecution !== true) {
    return {
      ok: false,
      code: "CANCELLATION_EXECUTION_DISABLED",
      providerRequest: false,
      executionEnabled: false,
      cancellationSourceGateEnabled: gates.sourceEnabled,
      cancellationRuntimeEnabled: gates.runtimeEnabled,
      cancellationGateClosed: gates.killSwitchClosed,
      ...safety,
    };
  }
  if (shipment?.cancellationSchemaMissing === true) {
    return { ok: false, code: "CANCELLATION_SCHEMA_MISSING", providerRequest: false, ...safety };
  }
  const prerequisites = evaluateCancellationPrerequisites(shipment, {
    confirm: true,
    orderId: request.orderId,
  });
  if (!prerequisites.ok) {
    return { ...prerequisites, providerRequest: false, ...safety };
  }
  if (!deps.persistence) {
    return { ok: false, code: "CANCELLATION_PERSISTENCE_REQUIRED", providerRequest: false, ...safety };
  }
  let fetchImpl = deps.fetchImpl;
  if (typeof fetchImpl !== "function") {
    try {
      fetchImpl = createServerOwnedProductionFetch(env);
    } catch {
      fetchImpl = undefined;
    }
  }
  const result = await runDurableProviderCancellation(shipment, {
    confirm: true,
    orderId: request.orderId,
    adminId: request.adminId,
    shipmentId: shipment.id,
    persistence: deps.persistence,
    fetchImpl,
    env,
    injectedTestExecution: deps.injectedTestExecution === true,
    syntheticTrustedResult: request.syntheticTrustedResult?.source === "fake-only" ? request.syntheticTrustedResult : undefined,
  });
  const tracking = reconcileCancellationTracking({
    acknowledged: result.acknowledged === true || result.code === "CANCELLATION_ACKNOWLEDGED" || result.providerRequest === true,
    rawStatus: shipment.rawStatus,
    statusType: shipment.providerStatus,
  });
  return {
    ...result,
    ...tracking,
    cancelled: false,
    confirmed: false,
    executionEnabled: isCancellationExecutionEnabled(env),
    cancellationSourceGateEnabled: gates.sourceEnabled,
    cancellationRuntimeEnabled: gates.runtimeEnabled,
    cancellationGateClosed: gates.killSwitchClosed,
    gateClosure: describeControlledCancellationGateClosure(),
  };
}

export {
  inspectCancellationRecovery,
  interpretCancellationResponse,
  reconcileReservedCancellationAfterRestart,
};
