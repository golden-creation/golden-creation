/**
 * Shipment cancellation execution gate.
 * Source readiness can be prepared while the runtime flag stays default OFF.
 * Effective cancellation requires source + runtime + a clear kill-switch.
 * Request bodies cannot open this gate.
 */

/** Durable source readiness. Prepared for later activation. Not sufficient alone. */
export const DELHIVERY_CANCELLATION_EXECUTION_ENABLED = true;

/** Runtime cancellation gate. Default OFF until owner approval sets it true. */
export const DELHIVERY_CANCELLATION_RUNTIME_ENABLED_ENV = "DELHIVERY_CANCELLATION_RUNTIME_ENABLED";

/** Emergency kill-switch. When true/1/yes/on, cancellation stays closed without a redeploy. */
export const DELHIVERY_CANCELLATION_GATE_CLOSED_ENV = "DELHIVERY_CANCELLATION_GATE_CLOSED";

function envFlagTrue(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

export function isCancellationRuntimeEnabled(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_CANCELLATION_RUNTIME_ENABLED_ENV]);
}

export function isCancellationGateClosed(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_CANCELLATION_GATE_CLOSED_ENV]);
}

export function evaluateCancellationExecutionGates({
  sourceEnabled = DELHIVERY_CANCELLATION_EXECUTION_ENABLED === true,
  env = process.env,
} = {}) {
  const runtimeEnabled = isCancellationRuntimeEnabled(env);
  const killSwitchClosed = isCancellationGateClosed(env);
  return Object.freeze({
    sourceEnabled: sourceEnabled === true,
    runtimeEnabled,
    killSwitchClosed,
    cancellationExecutionEnabled: sourceEnabled === true && runtimeEnabled === true && killSwitchClosed !== true,
  });
}

export function isCancellationExecutionEnabled(env = process.env) {
  return evaluateCancellationExecutionGates({ env }).cancellationExecutionEnabled === true;
}

export function describeControlledCancellationGateClosure() {
  return Object.freeze({
    immediate: `Set ${DELHIVERY_CANCELLATION_GATE_CLOSED_ENV}=true or ${DELHIVERY_CANCELLATION_RUNTIME_ENABLED_ENV}=false on the production host/process and restart Node workers. No code redeploy required.`,
    durable: "Set DELHIVERY_CANCELLATION_EXECUTION_ENABLED = false in backend/services/delhivery-cancellation-execution-gate.js, commit, push, and redeploy.",
    action: `Immediate: set ${DELHIVERY_CANCELLATION_GATE_CLOSED_ENV}=true and restart workers. Durable: set DELHIVERY_CANCELLATION_EXECUTION_ENABLED=false, commit, push, redeploy.`,
    reopenRequiresOwnerApproval: true,
    independentOfRefund: true,
    independentOfStockRestoration: true,
    acknowledgementIsNotTerminal: true,
  });
}
