/**
 * Courier finance import execution gate.
 * Source persist stays OFF. Runtime stays default OFF.
 * Effective persist requires source + runtime + clear kill-switch + verified provider formats.
 * Request bodies cannot open this gate.
 */

import {
  DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED,
  DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED,
} from "./delhivery-finance-guards.js";

export const DELHIVERY_FINANCE_IMPORT_RUNTIME_ENABLED_ENV = "DELHIVERY_FINANCE_IMPORT_RUNTIME_ENABLED";
export const DELHIVERY_FINANCE_IMPORT_GATE_CLOSED_ENV = "DELHIVERY_FINANCE_IMPORT_GATE_CLOSED";

function envFlagTrue(value) {
  const normalized = String(value ?? "").trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes" || normalized === "on";
}

export function isFinanceImportRuntimeEnabled(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_FINANCE_IMPORT_RUNTIME_ENABLED_ENV]);
}

export function isFinanceImportGateClosed(env = process.env) {
  return envFlagTrue(env?.[DELHIVERY_FINANCE_IMPORT_GATE_CLOSED_ENV]);
}

export function evaluateFinanceImportExecutionGates({
  sourceEnabled = DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED === true,
  env = process.env,
} = {}) {
  const runtimeEnabled = isFinanceImportRuntimeEnabled(env);
  const killSwitchClosed = isFinanceImportGateClosed(env);
  const providerFormatVerified = DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED === true;
  return Object.freeze({
    sourceEnabled: sourceEnabled === true,
    runtimeEnabled,
    killSwitchClosed,
    providerFormatVerified,
    financeImportPersistEnabled: sourceEnabled === true
      && runtimeEnabled === true
      && killSwitchClosed !== true
      && providerFormatVerified === true,
  });
}

export function isFinanceImportExecutionEnabled(env = process.env) {
  return evaluateFinanceImportExecutionGates({ env }).financeImportPersistEnabled === true;
}

export function describeControlledFinanceImportGateClosure() {
  return Object.freeze({
    immediate: `Set ${DELHIVERY_FINANCE_IMPORT_GATE_CLOSED_ENV}=true or ${DELHIVERY_FINANCE_IMPORT_RUNTIME_ENABLED_ENV}=false on the production host/process and restart Node workers. No code redeploy required.`,
    durable: "Keep DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED = false and DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED = false until official invoice, wallet, and COD samples are approved.",
    action: `Immediate: set ${DELHIVERY_FINANCE_IMPORT_GATE_CLOSED_ENV}=true and restart workers. Durable: keep source persist and provider-format flags false.`,
    reopenRequiresOwnerApproval: true,
    independentOfAccountsPosting: true,
    invoiceAndCodFormatsRequired: true,
  });
}
