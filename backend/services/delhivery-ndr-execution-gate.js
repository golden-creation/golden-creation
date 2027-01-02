/**
 * NDR execution gate.
 * Source readiness can be prepared while the runtime flag stays default OFF.
 * Effective NDR requires source + runtime + a clear kill-switch.
 * Request bodies cannot open this gate.
 */

/** Durable source readiness. Prepared for later activation. Not sufficient alone. */
export const DELHIVERY_NDR_EXECUTION_ENABLED = true;

/** Runtime NDR gate. Default OFF until owner approval sets it true. */
export const DELHIVERY_NDR_RUNTIME_ENABLED_ENV = "DELHIVERY_NDR_RUNTIME_ENABLED";

/** Emergency kill-switch. When true/1/yes/on, NDR stays closed without a redeploy. */
export const DELHIVERY_NDR_GATE_CLOSED_ENV = "DELHIVERY_NDR_GATE_CLOSED";

function envFlagTrue(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

export function isNdrRuntimeEnabled(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_NDR_RUNTIME_ENABLED_ENV]);
}

export function isNdrGateClosed(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_NDR_GATE_CLOSED_ENV]);
}

export function evaluateNdrExecutionGates({
  sourceEnabled = DELHIVERY_NDR_EXECUTION_ENABLED === true,
  env = process.env,
} = {}) {
  const runtimeEnabled = isNdrRuntimeEnabled(env);
  const killSwitchClosed = isNdrGateClosed(env);
  return Object.freeze({
    sourceEnabled: sourceEnabled === true,
    runtimeEnabled,
    killSwitchClosed,
    ndrExecutionEnabled: sourceEnabled === true && runtimeEnabled === true && killSwitchClosed !== true,
  });
}

export function isNdrExecutionEnabled(env = process.env) {
  return evaluateNdrExecutionGates({ env }).ndrExecutionEnabled === true;
}

export function describeControlledNdrGateClosure() {
  return Object.freeze({
    immediate: `Set ${DELHIVERY_NDR_GATE_CLOSED_ENV}=true or ${DELHIVERY_NDR_RUNTIME_ENABLED_ENV}=false on the production host/process and restart Node workers. No code redeploy required.`,
    durable: "Set DELHIVERY_NDR_EXECUTION_ENABLED = false in backend/services/delhivery-ndr-execution-gate.js, commit, push, and redeploy.",
    action: `Immediate: set ${DELHIVERY_NDR_GATE_CLOSED_ENV}=true and restart workers. Durable: set DELHIVERY_NDR_EXECUTION_ENABLED=false, commit, push, redeploy.`,
    reopenRequiresOwnerApproval: true,
    acknowledgementIsNotFinalSuccess: true,
    independentOfRefund: true,
    independentOfStockRestoration: true,
  });
}
