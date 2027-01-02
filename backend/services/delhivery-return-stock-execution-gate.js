/**
 * Return stock-restoration execution gate.
 * Source readiness can be prepared while the runtime flag stays default OFF.
 * Effective restoration requires source + runtime + a clear kill-switch.
 * Request bodies cannot open this gate. RTO or delivery status alone never restore stock.
 */

/** Durable source readiness. Prepared for later activation. Not sufficient alone. */
export const DELHIVERY_RETURN_STOCK_EXECUTION_ENABLED = true;

/** Runtime stock-restoration gate. Default OFF until owner approval sets it true. */
export const DELHIVERY_RETURN_STOCK_RUNTIME_ENABLED_ENV = "DELHIVERY_RETURN_STOCK_RUNTIME_ENABLED";

/** Emergency kill-switch. When true/1/yes/on, restoration stays closed without a redeploy. */
export const DELHIVERY_RETURN_STOCK_GATE_CLOSED_ENV = "DELHIVERY_RETURN_STOCK_GATE_CLOSED";

function envFlagTrue(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

export function isReturnStockRuntimeEnabled(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_RETURN_STOCK_RUNTIME_ENABLED_ENV]);
}

export function isReturnStockGateClosed(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_RETURN_STOCK_GATE_CLOSED_ENV]);
}

export function evaluateReturnStockExecutionGates({
  sourceEnabled = DELHIVERY_RETURN_STOCK_EXECUTION_ENABLED === true,
  env = process.env,
} = {}) {
  const runtimeEnabled = isReturnStockRuntimeEnabled(env);
  const killSwitchClosed = isReturnStockGateClosed(env);
  return Object.freeze({
    sourceEnabled: sourceEnabled === true,
    runtimeEnabled,
    killSwitchClosed,
    stockExecutionEnabled: sourceEnabled === true && runtimeEnabled === true && killSwitchClosed !== true,
  });
}

export function isReturnStockExecutionEnabled(env = process.env) {
  return evaluateReturnStockExecutionGates({ env }).stockExecutionEnabled === true;
}

export function describeControlledReturnStockGateClosure() {
  return Object.freeze({
    immediate: `Set ${DELHIVERY_RETURN_STOCK_GATE_CLOSED_ENV}=true or ${DELHIVERY_RETURN_STOCK_RUNTIME_ENABLED_ENV}=false on the production host/process and restart Node workers. No code redeploy required.`,
    durable: "Set DELHIVERY_RETURN_STOCK_EXECUTION_ENABLED = false in backend/services/delhivery-return-stock-execution-gate.js, commit, push, and redeploy.",
    action: `Immediate: set ${DELHIVERY_RETURN_STOCK_GATE_CLOSED_ENV}=true and restart workers. Durable: set DELHIVERY_RETURN_STOCK_EXECUTION_ENABLED=false, commit, push, redeploy.`,
    reopenRequiresOwnerApproval: true,
    independentOfRefund: true,
    requiresPhysicalReceiptAndInspection: true,
    rtoStatusDoesNotRestoreStock: true,
  });
}
