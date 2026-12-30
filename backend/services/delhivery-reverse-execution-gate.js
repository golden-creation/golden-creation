/**
 * Reverse booking execution gate.
 * Source readiness can be prepared while the runtime flag stays default OFF.
 * Effective booking requires source + runtime + a clear kill-switch.
 * Request bodies cannot open this gate.
 */

/** Durable source readiness. Prepared for later activation. Not sufficient alone. */
export const DELHIVERY_REVERSE_EXECUTION_ENABLED = true;

/** Runtime reverse booking gate. Default OFF until owner approval sets it true. */
export const DELHIVERY_REVERSE_RUNTIME_ENABLED_ENV = "DELHIVERY_REVERSE_RUNTIME_ENABLED";

/** Emergency kill-switch. When true/1/yes/on, reverse booking stays closed without a redeploy. */
export const DELHIVERY_REVERSE_GATE_CLOSED_ENV = "DELHIVERY_REVERSE_GATE_CLOSED";

function envFlagTrue(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

export function isReverseRuntimeEnabled(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_REVERSE_RUNTIME_ENABLED_ENV]);
}

export function isReverseGateClosed(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_REVERSE_GATE_CLOSED_ENV]);
}

export function evaluateReverseExecutionGates({
  sourceEnabled = DELHIVERY_REVERSE_EXECUTION_ENABLED === true,
  env = process.env,
} = {}) {
  const runtimeEnabled = isReverseRuntimeEnabled(env);
  const killSwitchClosed = isReverseGateClosed(env);
  return Object.freeze({
    sourceEnabled: sourceEnabled === true,
    runtimeEnabled,
    killSwitchClosed,
    reverseExecutionEnabled: sourceEnabled === true && runtimeEnabled === true && killSwitchClosed !== true,
  });
}

export function isReverseExecutionEnabled(env = process.env) {
  return evaluateReverseExecutionGates({ env }).reverseExecutionEnabled === true;
}

export function describeControlledReverseGateClosure() {
  return Object.freeze({
    immediate: `Set ${DELHIVERY_REVERSE_GATE_CLOSED_ENV}=true or ${DELHIVERY_REVERSE_RUNTIME_ENABLED_ENV}=false on the production host/process and restart Node workers. No code redeploy required.`,
    durable: "Set DELHIVERY_REVERSE_EXECUTION_ENABLED = false in backend/services/delhivery-reverse-execution-gate.js, commit, push, and redeploy.",
    action: `Immediate: set ${DELHIVERY_REVERSE_GATE_CLOSED_ENV}=true and restart workers. Durable: set DELHIVERY_REVERSE_EXECUTION_ENABLED=false, commit, push, redeploy.`,
    reopenRequiresOwnerApproval: true,
    independentOfRefund: true,
    independentOfStockRestoration: true,
    independentOfPhysicalReceipt: true,
  });
}
