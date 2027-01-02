/**
 * Forward pickup execution gate.
 * Source readiness can be prepared while the runtime flag stays default OFF.
 * Effective pickup requires source + runtime + a clear kill-switch.
 * Request bodies cannot open this gate.
 */

/** Durable source readiness. Prepared for later activation. Not sufficient alone. */
export const DELHIVERY_PICKUP_EXECUTION_ENABLED = true;

/** Runtime pickup gate. Default OFF until owner approval sets it true. */
export const DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV = "DELHIVERY_PICKUP_RUNTIME_ENABLED";

/**
 * Independent runtime gate for the automatic pickup scheduler. Default OFF.
 * The manual pickup runtime flag above never opens this gate.
 */
export const DELHIVERY_AUTOMATIC_PICKUP_RUNTIME_ENABLED_ENV = "DELHIVERY_AUTOMATIC_PICKUP_RUNTIME_ENABLED";

/** Emergency kill-switch. When true/1/yes/on, pickup stays closed without a redeploy. */
export const DELHIVERY_PICKUP_GATE_CLOSED_ENV = "DELHIVERY_PICKUP_GATE_CLOSED";

function envFlagTrue(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

export function isPickupRuntimeEnabled(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV]);
}

export function isAutomaticPickupRuntimeEnabled(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_AUTOMATIC_PICKUP_RUNTIME_ENABLED_ENV]);
}

export function isPickupGateClosed(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_PICKUP_GATE_CLOSED_ENV]);
}

export function evaluatePickupExecutionGates({
  sourceEnabled = DELHIVERY_PICKUP_EXECUTION_ENABLED === true,
  env = process.env,
} = {}) {
  const runtimeEnabled = isPickupRuntimeEnabled(env);
  const killSwitchClosed = isPickupGateClosed(env);
  return Object.freeze({
    sourceEnabled: sourceEnabled === true,
    runtimeEnabled,
    killSwitchClosed,
    pickupExecutionEnabled: sourceEnabled === true && runtimeEnabled === true && killSwitchClosed !== true,
  });
}

export function isPickupExecutionEnabled(env = process.env) {
  return evaluatePickupExecutionGates({ env }).pickupExecutionEnabled === true;
}

export function describeControlledPickupGateClosure() {
  return Object.freeze({
    immediate: `Set ${DELHIVERY_PICKUP_GATE_CLOSED_ENV}=true or ${DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV}=false on the production host/process and restart Node workers. No code redeploy required.`,
    durable: "Set DELHIVERY_PICKUP_EXECUTION_ENABLED = false in backend/services/delhivery-pickup-execution-gate.js, commit, push, and redeploy.",
    action: `Immediate: set ${DELHIVERY_PICKUP_GATE_CLOSED_ENV}=true and restart workers. Durable: set DELHIVERY_PICKUP_EXECUTION_ENABLED=false, commit, push, redeploy.`,
    keepHistoricalHolds: true,
    reopenRequiresOwnerApproval: true,
    afterOutcome: "Close immediately whether an attempt returns requested, duplicate, ambiguous/reconciliation, or failure.",
  });
}
