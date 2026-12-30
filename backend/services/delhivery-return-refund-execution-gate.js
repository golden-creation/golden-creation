/**
 * Return refund execution gate.
 * Source readiness can be prepared while the runtime flag stays default OFF.
 * Effective refunds require source + runtime + a clear kill-switch.
 * Request bodies cannot open this gate.
 */

/** Durable source readiness. Prepared for later activation. Not sufficient alone. */
export const DELHIVERY_RETURN_REFUND_EXECUTION_ENABLED = true;

/** Runtime refund gate. Default OFF until owner approval sets it true. */
export const DELHIVERY_RETURN_REFUND_RUNTIME_ENABLED_ENV = "DELHIVERY_RETURN_REFUND_RUNTIME_ENABLED";

/** Emergency kill-switch. When true/1/yes/on, refunds stay closed without a redeploy. */
export const DELHIVERY_RETURN_REFUND_GATE_CLOSED_ENV = "DELHIVERY_RETURN_REFUND_GATE_CLOSED";

function envFlagTrue(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

export function isReturnRefundRuntimeEnabled(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_RETURN_REFUND_RUNTIME_ENABLED_ENV]);
}

export function isReturnRefundGateClosed(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_RETURN_REFUND_GATE_CLOSED_ENV]);
}

export function evaluateReturnRefundExecutionGates({
  sourceEnabled = DELHIVERY_RETURN_REFUND_EXECUTION_ENABLED === true,
  env = process.env,
} = {}) {
  const runtimeEnabled = isReturnRefundRuntimeEnabled(env);
  const killSwitchClosed = isReturnRefundGateClosed(env);
  return Object.freeze({
    sourceEnabled: sourceEnabled === true,
    runtimeEnabled,
    killSwitchClosed,
    refundExecutionEnabled: sourceEnabled === true && runtimeEnabled === true && killSwitchClosed !== true,
  });
}

export function isReturnRefundExecutionEnabled(env = process.env) {
  return evaluateReturnRefundExecutionGates({ env }).refundExecutionEnabled === true;
}

export function describeControlledReturnRefundGateClosure() {
  return Object.freeze({
    immediate: `Set ${DELHIVERY_RETURN_REFUND_GATE_CLOSED_ENV}=true or ${DELHIVERY_RETURN_REFUND_RUNTIME_ENABLED_ENV}=false on the production host/process and restart Node workers. No code redeploy required.`,
    durable: "Set DELHIVERY_RETURN_REFUND_EXECUTION_ENABLED = false in backend/services/delhivery-return-refund-execution-gate.js, commit, push, and redeploy.",
    action: `Immediate: set ${DELHIVERY_RETURN_REFUND_GATE_CLOSED_ENV}=true and restart workers. Durable: set DELHIVERY_RETURN_REFUND_EXECUTION_ENABLED=false, commit, push, redeploy.`,
    reopenRequiresOwnerApproval: true,
    independentOfStockRestoration: true,
    requiresInspection: true,
  });
}
