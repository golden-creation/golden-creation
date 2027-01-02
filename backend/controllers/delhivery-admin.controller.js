import db from "../config/db.js";
import multer from "multer";
import { beginTransaction, commit, connectionQuery, rollback } from "../services/commerce.service.js";
import { approvedDelhiveryUrl, DELHIVERY_PRODUCTION_ORIGIN, DELHIVERY_STAGING_ORIGIN, describeDelhiveryConfig, readDelhiveryConfig } from "../services/delhivery-client.js";
import { checkDelhiveryServiceability, clearDelhiveryServiceabilityCache, registeredPickupFacilityMatches } from "../services/delhivery-serviceability.js";
import { packedCartonChargeableWeight, quoteDelhiveryShipping, shippingQuoteMatches } from "../services/delhivery-shipping-cost.js";
import { calculateParcelWeight, readVolumetricDivisor } from "../services/shipping-weight.js";
import { auditCsv, buildAuditRows, filterAuditRows } from "../services/shipping-data-audit.js";
import { shipmentEligibility } from "../services/shipment-eligibility.js";
import { buildInternalManifest, renderTestLabel } from "../services/delhivery-label.js";
import {
  buildPickupRequest,
  DELHIVERY_AUTOMATIC_PICKUP_ENABLED,
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
  DELHIVERY_PICKUP_LATER_DATE_WHILE_UNRESOLVED_VERIFIED,
  evaluatePickupExecutionGates,
  isAutomaticPickupEnabled,
  isPickupExecutionEnabled,
  isPickupGateClosed,
  isPickupRuntimeEnabled,
  describeControlledPickupGateClosure,
} from "../services/delhivery-pickup.js";
import {
  buildProductionPickupRequestDeps,
  previewAdminDelhiveryPickup,
  runAdminDelhiveryPickup,
} from "../services/delhivery-admin-pickup-flow.js";
import {
  DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED,
  assertAuthorizedPickupReconciliationScope,
  describeDelhiveryOnePortalReconciliationWorkflow,
  describePickupReconciliationGates,
  evidenceRequiredToResolveAuthorizedPickupClaim,
  evidenceRequiredToResolvePickupRequestOne,
  listPickupRequestsForReconciliation,
  loadPickupRequestForReconciliation,
  persistPickupReconciliation,
  previewPickupReconciliation,
} from "../services/delhivery-pickup-reconciliation.js";
import {
  consolidateReturnsPreview,
  describeControlledNdrGateClosure,
  describeControlledReverseGateClosure,
  describeReturnsLifecycleGates,
  evaluateNdrExecutionGates,
  isNdrExecutionEnabled,
  isNdrGateClosed,
  isNdrRuntimeEnabled,
  isReverseExecutionEnabled,
  isReverseGateClosed,
  isReverseRuntimeEnabled,
} from "../services/delhivery-returns-operations-f80.js";
import {
  executeAuthorizedNdrAction,
  listNdrAuditHistory,
  loadNdrShipment,
  reconcileAuthorizedNdrAction,
} from "../services/delhivery-ndr-operations.js";
import {
  approveReturnOrReplacement,
  executeAuthorizedReturnRefund,
  listReturnOperationHistory,
  persistItemWiseInspection,
  reconcileAuthorizedReturnRefund,
  reconcileRtoFromStoredTracking,
  recordCodRefundPayout,
  recordPhysicalReturnReceipt,
  restoreInspectedSellableStock,
} from "../services/delhivery-return-operations.js";
import {
  executeAuthorizedReverseBooking,
  previewAuthorizedReverseBooking,
} from "../services/delhivery-reverse-booking.js";
import {
  buildProductionManualTrackingDeps,
  buildStoredTrackingResponse,
  runManualLiveTracking,
} from "../services/delhivery-admin-tracking-flow.js";
import { applyTrackingEvents, normalizeStatusType, runTrackingCycle, selectDueTrackingShipments } from "../services/delhivery-tracking.js";
import { classifyRto, returnExpense, reverseEligibility } from "../services/delhivery-returns.js";
import {
  codReceivable,
  courierExpense,
  previewCodReconciliation,
  previewFinancePosting,
  previewSettlementImport,
  settlementCsv,
  DELHIVERY_ACCOUNTS_POSTING_ENABLED,
  DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED,
} from "../services/delhivery-accounts.js";
import {
  exportWalletCsv,
  listWalletTransactions,
  persistWalletImport,
  previewWalletImport,
  previewOfficialWalletReportUpload,
  WALLET_REPORT_MAX_BYTES,
} from "../services/delhivery-wallet-reconciliation.js";
import {
  exportCodReceivablesCsv,
  listCodReceivables,
  listSettlementDiscrepancies,
  persistCodSettlementImport,
  previewCodSettlementImport,
  deriveCodLifecycle,
} from "../services/delhivery-cod-settlement.js";
import {
  persistInvoiceImport,
  previewInvoiceImport,
} from "../services/delhivery-invoice-import.js";
import {
  DELHIVERY_PROTECTED_LIVE_AWB,
  DELHIVERY_PROTECTED_LIVE_ORDER_NUMBER,
  describeFinanceImportGates,
} from "../services/delhivery-finance-guards.js";
import {
  describeControlledFinanceImportGateClosure,
  evaluateFinanceImportExecutionGates,
} from "../services/delhivery-finance-execution-gate.js";
import { describeOfficialFinancePilotGates } from "../services/delhivery-official-finance-pilot.js";
import {
  buildFinanceDashboard,
  previewBankCreditMatch,
  sweepFinanceDiscrepancies,
} from "../services/delhivery-finance-dashboard.js";
import { FINANCE_FILE_MAX_BYTES } from "../services/delhivery-finance-files.js";
import { previewOfficialBankReconciliation, previewOfficialFinanceDocument } from "../services/delhivery-finance-official.js";
import {
  createOfficialFinanceContext,
  exportOfficialFinanceRowsCsv,
  listOfficialFinanceDiscrepancies,
  listOfficialFinanceImports,
  loadOfficialFinanceTotals,
  persistOfficialFinanceDocument,
  previewOfficialWalletReportDocument,
  resolveOfficialWalletOverlap,
} from "../services/delhivery-finance-official-store.js";
import { exportOfficialLedgerCsv, loadOfficialLedger, summarizeOfficialLedger } from "../services/delhivery-finance-official-ledger.js";
import { enqueueShipmentNotification, lifecyclePreview, notificationPreview } from "../services/delhivery-lifecycle.js";
import {
  describeNotificationEffectiveGates,
  describeNotificationGateClosure,
  enqueueVerifiedShipmentNotifications,
} from "../services/delhivery-notification-integration.js";
import { createNotificationOutboxRepository } from "../services/delhivery-notification-outbox.js";
import { createShipmentNotificationAdapters } from "../services/delhivery-notification-adapters.js";
import { checkoutEnabled, customerShippingOffer, describeCheckoutShippingReadiness, stateExpenseReport } from "../services/delhivery-shipping-policy.js";
import { evaluateDispatchPreparation } from "../services/delhivery-dispatch-prep.js";
import { buildReleaseCandidateReport, describeReleaseCandidateGates } from "../services/delhivery-release-candidate.js";
import { finishShipmentBooking, reserveShipmentBooking } from "../services/delhivery-booking-save.js";
import mysql from "mysql2";
import {
  buildServerMockServiceabilityEvidence,
  finalizeShipmentBookingWithGuards,
  resolveLiveServerServiceability,
  runAdminDelhiveryBooking,
  runMysqlStyleTransaction,
  assertServerOwnedServiceability,
  createProductionOnlyTransport,
  createServerOwnedProductionFetch,
  createStagingOnlyTransport,
  evaluateProductionPilotServiceability,
  evaluateDocumentedPinServiceability,
  mapDelhiveryServiceabilityRowToEvidence,
} from "../services/delhivery-admin-booking-flow.js";
import {
  attemptDelhiveryBooking,
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_BOOKING_GATE_CLOSED_ENV,
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
  DELHIVERY_PRODUCTION_PILOT_ENABLED,
  DELHIVERY_STAGING_BOOKING_ENABLED,
  PRODUCTION_PILOT_ORDER_NUMBER,
  assertProductionPilotApproved,
  describeAllEligibleBookingGateClosure,
  dispatchPreparedProductionPilot,
  dispatchPreparedStagingBooking,
  isAllEligibleOrdersBookingEnabled,
  isBookingGateClosed,
  isProductionBookingPathOpen,
} from "../services/delhivery-live-booking-adapter.js";
import {
  cancelShipment,
  reviewReconciliation,
  saveMockTracking,
  evaluateLabelPrerequisites,
  requestProviderPdfLabel,
  evaluateTrackingPrerequisites,
  requestProviderTracking,
  evaluateCancellationPrerequisites,
  requestProviderCancellation,
  DELHIVERY_LABEL_EXECUTION_ENABLED,
  DELHIVERY_TRACKING_EXECUTION_ENABLED,
  DELHIVERY_CANCELLATION_CONTRACT_VERIFIED,
  DELHIVERY_CANCELLATION_REQUEST_CONTRACT_VERIFIED,
  DELHIVERY_CANCELLATION_RESPONSE_CONTRACT_VERIFIED,
  describeDocumentedTrackingStatus,
  describeAdminShipmentWorkflow,
} from "../services/delhivery-shipment-lifecycle.js";
import {
  describeControlledCancellationGateClosure,
  evaluateCancellationExecutionGates,
  isCancellationExecutionEnabled,
  isCancellationGateClosed,
  isCancellationRuntimeEnabled,
} from "../services/delhivery-cancellation-execution-gate.js";
import {
  createCancellationPersistence,
  executeAuthorizedShipmentCancellation,
  listCancellationAuditHistory,
  loadCancellationShipment,
} from "../services/delhivery-cancellation-operations.js";
import { mapOfficialLabelSize, renderMockLabelPdf, safeOfficialLabelFilename } from "../services/delhivery-label.js";
import { readOrderPacking, saveOrderPacking } from "../services/order-packing.js";
import { listManifests, manifestDocument, renderManifestPdf, saveInternalManifest } from "../services/delhivery-manifest.js";
import {
  filterCourierExpenses,
  insertCourierExpense,
  mapExpenseRow,
  expenseReportRows,
  updateCourierExpense,
  exportCourierExpensesCsv,
} from "../services/courier-expenses.js";
import ExcelJS from "exceljs";

const calls = new Map();

/** Accurate module readiness for admin status footer — not a capability gate. */
function describeFutureModuleStatuses(env = process.env) {
  const bookingPathOpen = isProductionBookingPathOpen(env) === true;
  // Controlled F61 pickup: active only when source gate is open AND kill-switch is clear.
  const pickupActive = isPickupExecutionEnabled(env) === true;
  return [
    { name: "AWB and shipment booking", status: bookingPathOpen ? "active" : "implemented_gated" },
    { name: "Shipping labels", status: DELHIVERY_LABEL_EXECUTION_ENABLED === true ? "active" : "implemented_gated" },
    { name: "Multiple orders single manifest", status: "implemented" },
    { name: "Pickup scheduling", status: pickupActive ? "active" : "implemented_gated" },
    { name: "Checkout shipping ₹99 / free from ₹1000", status: "policy_ready_gated" },
    { name: "PIN serviceability", status: "manual_ready" },
    { name: "Shipment tracking", status: DELHIVERY_TRACKING_EXECUTION_ENABLED === true ? "manual_ready" : "implemented_gated" },
    { name: "Customer notifications", status: "implemented_gated" },
    { name: "NDR and RTO", status: isNdrExecutionEnabled(env) ? "active" : "implemented_gated" },
    { name: "COD settlement", status: "preview_gated" },
  ];
}

function privileged(admin) {
  return ["super admin", "technical developer"].includes(String(admin?.role || "").trim().toLowerCase());
}

function shippingAdministrator(admin) {
  const permissions = Array.isArray(admin?.permissions) ? admin.permissions : [];
  return Number(admin?.id) > 0 && (privileged(admin) || permissions.includes("shipping"));
}

export function requireShippingAccess(req, res, next) {
  if (!req.admin) return res.status(401).json({ message: "Admin login required" });
  const permissions = Array.isArray(req.admin.permissions) ? req.admin.permissions : [];
  if (!privileged(req.admin) && !permissions.includes("shipping")) {
    return res.status(403).json({ message: "You do not have permission to access this module" });
  }
  const now = Date.now();
  const recent = (calls.get(req.admin.id) || []).filter((time) => now - time < 60000);
  if (recent.length >= 30) return res.status(429).json({ message: "Too many Delhivery tool requests" });
  recent.push(now);
  calls.set(req.admin.id, recent);
  return next();
}

export function requireOrderAccess(req, res, next) {
  if (!req.admin) return res.status(401).json({ message: "Admin login required" });
  const permissions = Array.isArray(req.admin.permissions) ? req.admin.permissions : [];
  if (!privileged(req.admin) && !permissions.includes("orders")) {
    return res.status(403).json({ message: "You do not have permission to update this order" });
  }
  return next();
}

export function requireFinanceAccess(req, res, next) {
  if (!req.admin) return res.status(401).json({ message: "Admin login required" });
  const permissions = Array.isArray(req.admin.permissions) ? req.admin.permissions : [];
  if (!privileged(req.admin) && !permissions.includes("reports")) {
    return res.status(403).json({ message: "You do not have permission to reconcile courier accounts" });
  }
  return next();
}

function safeStatus(env = process.env) {
  const config = readDelhiveryConfig(env);
  const described = describeDelhiveryConfig(config);
  const surface = readVolumetricDivisor(env, "surface");
  const express = readVolumetricDivisor(env, "express");
  return {
    enabled: described.enabled,
    environment: described.environment,
    tokenConfigured: described.tokenConfigured,
    pickupConfigured: described.pickupConfigured,
    pickupFacilityMatched: registeredPickupFacilityMatches(config.pickupLocation),
    volumetricDivisorConfigured: surface.ok && express.ok,
    credentialsEditable: false,
    trackingEnabled: ["1", "true", "yes", "on"].includes(String(env.DELHIVERY_TRACKING_ENABLED || "").trim().toLowerCase()),
    bookingExecutionEnabled: DELHIVERY_LIVE_BOOKING_ENABLED === true,
    singleOrderBookingEnabled: DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED === true && isBookingGateClosed(env) !== true,
    allEligibleOrdersBookingEnabled: isAllEligibleOrdersBookingEnabled(env),
    authorizedBookingOrderNumber: DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
    blockedBookingOrderNumbers: [...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS],
    // Controlled path signal: live framework + (single-order OR all-eligible) + kill-switch clear.
    // Distinct from productionBookingClosed (legacy hard-closure when live and pilot are both off).
    productionBookingPathOpen: isProductionBookingPathOpen(env),
    bookingGateClosed: isBookingGateClosed(env),
    bookingGateClosure: describeAllEligibleBookingGateClosure(),
    bookingGateClosedEnv: DELHIVERY_BOOKING_GATE_CLOSED_ENV,
    pickupExecutionEnabled: isPickupExecutionEnabled(env),
    pickupSourceGateEnabled: evaluatePickupExecutionGates({ env }).sourceEnabled,
    pickupRuntimeEnabled: isPickupRuntimeEnabled(env),
    pickupGateClosed: isPickupGateClosed(env),
    pickupGateClosure: describeControlledPickupGateClosure(),
    automaticPickupEnabled: isAutomaticPickupEnabled(env),
    automaticPickupSourceEnabled: DELHIVERY_AUTOMATIC_PICKUP_ENABLED === true,
    pickupLaterDateWhileUnresolvedVerified: DELHIVERY_PICKUP_LATER_DATE_WHILE_UNRESOLVED_VERIFIED === true,
    pickupReconciliationWriteEnabled: DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED === true,
    pickupPortalReconciliationRequired: true,
    pickupClaimUniqueness: "facility_ist_date",
    pickupClaimScopeMigrationRequired: true,
    heldPickupRequestReference: "PU-1797419946890-1",
    authorizedPickupReconciliationRequestReference: "PU-1798875745887-1",
    historicalHoldOrderNumbers: ["108"],
    releaseCandidate: buildReleaseCandidateReport(env),
    releaseCandidateGates: describeReleaseCandidateGates(env),
    checkoutShippingReadiness: describeCheckoutShippingReadiness(env),
    labelExecutionEnabled: DELHIVERY_LABEL_EXECUTION_ENABLED === true,
    trackingExecutionEnabled: DELHIVERY_TRACKING_EXECUTION_ENABLED === true,
    cancellationContractVerified: DELHIVERY_CANCELLATION_CONTRACT_VERIFIED === true,
    cancellationRequestContractVerified: DELHIVERY_CANCELLATION_REQUEST_CONTRACT_VERIFIED === true,
    cancellationResponseContractVerified: DELHIVERY_CANCELLATION_RESPONSE_CONTRACT_VERIFIED === true,
    cancellationExecutionEnabled: isCancellationExecutionEnabled(env),
    cancellationSourceGateEnabled: evaluateCancellationExecutionGates({ env }).sourceEnabled,
    cancellationRuntimeEnabled: isCancellationRuntimeEnabled(env),
    cancellationGateClosed: isCancellationGateClosed(env),
    cancellationGateClosure: describeControlledCancellationGateClosure(),
    ndrExecutionEnabled: isNdrExecutionEnabled(env),
    ndrSourceGateEnabled: evaluateNdrExecutionGates({ env }).sourceEnabled,
    ndrRuntimeEnabled: isNdrRuntimeEnabled(env),
    ndrGateClosed: isNdrGateClosed(env),
    ndrGateClosure: describeControlledNdrGateClosure(),
    ndrAcknowledgementIsNotFinalSuccess: true,
    reverseExecutionEnabled: isReverseExecutionEnabled(env),
    reverseSourceGateEnabled: describeReturnsLifecycleGates(env).reverseSourceGateEnabled,
    reverseRuntimeEnabled: isReverseRuntimeEnabled(env),
    reverseGateClosed: isReverseGateClosed(env),
    reverseGateClosure: describeControlledReverseGateClosure(),
    refundExecutionEnabled: describeReturnsLifecycleGates(env).refundExecutionEnabled,
    refundSourceGateEnabled: describeReturnsLifecycleGates(env).refundSourceGateEnabled,
    refundRuntimeEnabled: describeReturnsLifecycleGates(env).refundRuntimeEnabled,
    refundGateClosed: describeReturnsLifecycleGates(env).refundGateClosed,
    stockExecutionEnabled: describeReturnsLifecycleGates(env).stockExecutionEnabled,
    stockSourceGateEnabled: describeReturnsLifecycleGates(env).stockSourceGateEnabled,
    stockRuntimeEnabled: describeReturnsLifecycleGates(env).stockRuntimeEnabled,
    stockGateClosed: describeReturnsLifecycleGates(env).stockGateClosed,
    returnsLifecycleGates: describeReturnsLifecycleGates(env),
    financeImportGates: describeFinanceImportGates(env),
    financeImportExecutionEnabled: evaluateFinanceImportExecutionGates({ env }).financeImportPersistEnabled,
    financeImportSourceEnabled: evaluateFinanceImportExecutionGates({ env }).sourceEnabled,
    financeImportRuntimeEnabled: evaluateFinanceImportExecutionGates({ env }).runtimeEnabled,
    financeImportGateClosed: evaluateFinanceImportExecutionGates({ env }).killSwitchClosed,
    financeImportGateClosure: describeControlledFinanceImportGateClosure(),
    financeProviderFormatVerified: describeFinanceImportGates(env).providerFormatVerified,
    officialFinancePilot: describeOfficialFinancePilotGates(env),
    officialFinancePilotExecutionEnabled: describeOfficialFinancePilotGates(env).officialFinancePilotExecutionEnabled,
    officialFinancePilotRuntimeEnabled: describeOfficialFinancePilotGates(env).officialFinancePilotRuntimeEnabled,
    officialFinancePilotGateClosed: describeOfficialFinancePilotGates(env).officialFinancePilotGateClosed,
    officialFinancePilotInvoice: describeOfficialFinancePilotGates(env).officialFinancePilotInvoice,
    officialFinancePilotAdminAllowlistConfigured: describeOfficialFinancePilotGates(env).officialFinancePilotAdminAllowlistConfigured,
    officialFinancePilotManifest: describeOfficialFinancePilotGates(env).officialFinancePilotManifest,
    officialFinancePilotPreservedInvoice: describeOfficialFinancePilotGates(env).officialFinancePilotPreservedInvoice,
    officialFinancePilotPreservedBatchId: describeOfficialFinancePilotGates(env).officialFinancePilotPreservedBatchId,
    notificationGates: describeNotificationEffectiveGates(env),
    notificationGateClosure: describeNotificationGateClosure(),
    notificationAdapterReadiness: createShipmentNotificationAdapters({ env }).describeReadiness(),
    documentedPinServiceabilitySeparated: true,
    // Legacy hard-closure only. A closed single-order gate with live still true yields
    // productionBookingPathOpen=false and productionBookingClosed=false simultaneously.
    productionBookingClosed: DELHIVERY_LIVE_BOOKING_ENABLED !== true && DELHIVERY_PRODUCTION_PILOT_ENABLED !== true,
    mockControlsVisible: String(env.NODE_ENV || "").trim().toLowerCase() !== "production"
      && String(env.DELHIVERY_ENV || "").trim().toLowerCase() !== "production",
    adminWorkflow: describeAdminShipmentWorkflow({ env }),
    estimate: false,
    futureModules: describeFutureModuleStatuses(env),
  };
}

function rejectInjectedUrl(body) {
  return body && (Object.prototype.hasOwnProperty.call(body, "url") || Object.prototype.hasOwnProperty.call(body, "baseUrl"));
}

function defaultQuery(sql, params) {
  return new Promise((resolve, reject) => {
    db.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)));
  });
}

async function withAdminTransaction(work) {
  const connection = await new Promise((resolve, reject) => {
    db.getConnection((error, conn) => (error ? reject(error) : resolve(conn)));
  });
  try {
    await beginTransaction(connection);
    const result = await work((sql, params) => connectionQuery(connection, sql, params));
    if (result && result.ok === false) {
      await rollback(connection);
      return result;
    }
    await commit(connection);
    return result;
  } catch (error) {
    await rollback(connection);
    throw error;
  } finally {
    connection.release();
  }
}

async function loadShipmentIdentity(query, shipmentId) {
  const rows = await query(
    `SELECT s.id, s.order_id AS orderId, s.order_number AS orderNumber, s.awb_number AS awbNumber,
            s.booking_reference AS bookingReference, s.booking_status AS bookingStatus,
            s.provider_status AS providerStatus, s.provider_status AS rawStatus,
            s.shipment_type AS shipmentType, s.updated_at AS lastUpdate
       FROM delhivery_shipments s WHERE s.id = ? LIMIT 1`,
    [shipmentId]
  );
  return rows[0] || null;
}

function cancellationClosedResponse(result, env = process.env) {
  const gates = evaluateCancellationExecutionGates({ env });
  return {
    ...result,
    cancellationRequestContractVerified: DELHIVERY_CANCELLATION_REQUEST_CONTRACT_VERIFIED === true,
    cancellationResponseContractVerified: false,
    cancellationExecutionEnabled: gates.cancellationExecutionEnabled,
    cancellationSourceGateEnabled: gates.sourceEnabled,
    cancellationRuntimeEnabled: gates.runtimeEnabled,
    cancellationGateClosed: gates.killSwitchClosed,
    reservationWritten: result?.reservationWritten === true,
    credentialResolved: false,
    providerRequest: result?.providerRequest === true,
    cancelled: false,
    retried: false,
    paymentChanged: false,
    refundsPayment: false,
    restoresStock: false,
    busyChanged: false,
    notificationSent: false,
  };
}

function cancellationStatusCode(result) {
  if (result?.code === "CANCELLATION_EXECUTION_DISABLED") return 409;
  if (result?.code === "CANCELLATION_SCHEMA_MISSING") return 503;
  if (result?.code === "CANCELLATION_RESERVATION_CONFLICT" || result?.code === "CANCELLATION_OPERATION_EXISTS") return 409;
  if (result?.code === "CANCELLATION_RECONCILIATION_REQUIRED" || result?.code === "CANCELLATION_RESPONSE_CONTRACT_UNVERIFIED") return 409;
  if (result?.code === "CANCELLATION_PERSISTENCE_INDETERMINATE") return 503;
  if (result?.code === "SHIPMENT_NOT_FOUND") return 404;
  return result?.ok ? 200 : 409;
}

export const DELHIVERY_STAGING_CONNECTION_VERIFY_ENABLED = false;
export const DELHIVERY_STAGING_PACKING_ENABLED = false;
export const DELHIVERY_STAGING_READONLY_EXECUTION_ENABLED = false;
export const STAGING_DATABASE_HOST = "127.0.0.1";
export const STAGING_DATABASE_PORT = 3306;
export const STAGING_DATABASE_NAME = "goldencreation_delhivery_staging";
export const STAGING_DATABASE_USER = "gc_delhivery_staging_user";
export const STAGING_DATABASE_AUTHENTICATED_USER = "gc_delhivery_staging_user@127.0.0.1";
export const STAGING_DATABASE_PASSWORD_ENV = "DELHIVERY_STAGING_DB_PASSWORD";

function stagingPassword(provider) {
  if (typeof provider === "function") return String(provider() || "");
  return "";
}

function openStagingConnection(passwordProvider) {
  const password = stagingPassword(passwordProvider);
  if (!password) {
    const error = new Error("Staging database password is required.");
    error.code = "STAGING_DB_PASSWORD_REQUIRED";
    return Promise.reject(error);
  }
  return new Promise((resolve, reject) => {
    const connection = mysql.createConnection({ allowPublicKeyRetrieval: true,
      host: STAGING_DATABASE_HOST,
      port: STAGING_DATABASE_PORT,
      database: STAGING_DATABASE_NAME,
      user: STAGING_DATABASE_USER,
      password,
    });
    connection.connect((error) => {
      if (error) {
        connection.destroy();
        reject(error);
        return;
      }
      resolve(connection);
    });
  });
}

function queryStaging(connection, sql, params = []) {
  return new Promise((resolve, reject) => {
    connection.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)));
  });
}

export async function verifyStagingDatabaseIdentity(connection, config = {}) {
  if (!connection || typeof connection.query !== "function") {
    return { ok: false, code: "STAGING_DATABASE_IDENTITY_REQUIRED", verified: false };
  }
  if (
    config.host !== STAGING_DATABASE_HOST
    || Number(config.port) !== STAGING_DATABASE_PORT
    || config.database !== STAGING_DATABASE_NAME
    || config.user !== STAGING_DATABASE_USER
  ) {
    return { ok: false, code: "STAGING_DATABASE_IDENTITY_MISMATCH", verified: false };
  }
  const rows = await queryStaging(
    connection,
    "SELECT DATABASE() AS databaseName, CURRENT_USER() AS authenticatedUser, @@port AS serverPort"
  );
  const row = rows?.[0] || {};
  const identity = {
    verified: true,
    databaseName: row.databaseName,
    authenticatedUser: row.authenticatedUser,
    host: config.host,
    port: Number(config.port),
    serverPort: Number(row.serverPort),
    connectionId: String(connection.threadId || ""),
    production: false,
  };
  if (
    identity.databaseName !== STAGING_DATABASE_NAME
    || identity.authenticatedUser !== STAGING_DATABASE_AUTHENTICATED_USER
    || identity.serverPort !== STAGING_DATABASE_PORT
    || !identity.connectionId
  ) {
    return { ok: false, code: "STAGING_DATABASE_IDENTITY_MISMATCH", verified: false };
  }
  return { ok: true, ...identity };
}

function stagingConnectionConfig() {
  return {
    host: STAGING_DATABASE_HOST,
    port: STAGING_DATABASE_PORT,
    database: STAGING_DATABASE_NAME,
    user: STAGING_DATABASE_USER,
  };
}

async function stagingTransaction(work, connection, expectedConnectionId) {
  if (DELHIVERY_STAGING_BOOKING_ENABLED !== true) {
    const error = new Error("Staging booking connection is closed.");
    error.code = "DELHIVERY_STAGING_BOOKING_DISABLED";
    throw error;
  }
  if (!connection || typeof work !== "function") {
    const error = new Error("Staging booking requires the verified staging transaction connection.");
    error.code = "STAGING_TRANSACTION_REQUIRED";
    throw error;
  }
  const before = await verifyStagingDatabaseIdentity(connection, stagingConnectionConfig());
  if (!before.ok || (expectedConnectionId && before.connectionId !== expectedConnectionId)) {
    const error = new Error("Staging database identity was rejected.");
    error.code = before.ok ? "STAGING_DATABASE_IDENTITY_DETACHED" : before.code;
    throw error;
  }
  return runMysqlStyleTransaction(
    (callback) => callback(null, connection),
    async (activeConnection) => {
      const during = await verifyStagingDatabaseIdentity(activeConnection, stagingConnectionConfig());
      if (!during.ok || during.connectionId !== before.connectionId) {
        const error = new Error("Staging database identity was rejected.");
        error.code = during.ok ? "STAGING_DATABASE_IDENTITY_DETACHED" : during.code;
        throw error;
      }
      return work((sql, params) => queryStaging(activeConnection, sql, params));
    }
  );
}

function stagingBookingQuery(connection) {
  return {
    loadOrder: async (orderNumber) => {
      const orders = await queryStaging(
        connection,
        `SELECT id, order_number, customer_name, customer_phone, customer_email, street_address, city, state, zip_code,
                payment_method, payment_status, amount_paid, cod_due, order_status, delivery_method, subtotal, total_amount
           FROM orders WHERE order_number = ? LIMIT 1`,
        [String(orderNumber || "")]
      );
      const order = orders[0];
      if (!order) return null;
      const items = await queryStaging(
        connection,
        "SELECT product_name, quantity FROM order_items WHERE order_id = ?",
        [order.id]
      );
      return { ...order, items: Array.isArray(items) ? items : [] };
    },
    loadPacking: async (orderId) => {
      const packing = await queryStaging(
        connection,
        "SELECT packed_weight_grams, length_cm, width_cm, height_cm FROM delhivery_shipments WHERE order_id = ? AND booking_status = 'packing_saved' LIMIT 1",
        [orderId]
      );
      return packing[0] || null;
    },
    loadBookings: async (orderId) => queryStaging(
      connection,
      "SELECT parcel_reference, booking_status FROM delhivery_shipments WHERE order_id = ? AND booking_status <> 'packing_saved'",
      [orderId]
    ),
    loadAttempts: async (orderId) => queryStaging(
      connection,
      "SELECT a.attempt_status FROM delhivery_booking_attempts a JOIN delhivery_shipments s ON s.id = a.shipment_id WHERE s.order_id = ? AND a.attempt_status IN ('reconciliation_required','in_flight')",
      [orderId]
    ),
    loadEligiblePins: async () => {
      const settings = await queryStaging(connection, "SELECT eligible_pins FROM payment_settings WHERE id = 1");
      return settings[0]?.eligible_pins;
    },
  };
}

export async function verifyIsolatedStagingConnection({ passwordProvider } = {}) {
  if (DELHIVERY_STAGING_CONNECTION_VERIFY_ENABLED !== true) {
    return { ok: false, code: "STAGING_CONNECTION_VERIFY_DISABLED", connected: false };
  }
  const connection = await openStagingConnection(passwordProvider);
  try {
    return await verifyStagingDatabaseIdentity(connection, {
      host: STAGING_DATABASE_HOST,
      port: STAGING_DATABASE_PORT,
      database: STAGING_DATABASE_NAME,
      user: STAGING_DATABASE_USER,
    });
  } finally {
    connection.end();
  }
}

const STAGING_PACKING_INPUT = Object.freeze({
  packedWeightGrams: 500,
  lengthCm: 40,
  widthCm: 30,
  heightCm: 20,
});

function stagingPackingFailure(code, extra = {}) {
  return {
    ok: false,
    code,
    reservationCreated: false,
    bookingAttemptCreated: false,
    providerRequest: false,
    awbNumber: null,
    retried: false,
    ...extra,
  };
}

function sameMoney(value, expected) {
  return Number(value) === expected;
}

async function readStagingPackingFixture(query, { lock = false } = {}) {
  const lockSql = lock ? " FOR UPDATE" : "";
  const orders = await query(
    `SELECT id, order_number, payment_method, payment_status, amount_paid, cod_due, total_amount FROM orders WHERE id = ? AND order_number = ? LIMIT 1${lockSql}`,
    [3, "GC-STG-B33-001"]
  );
  const items = await query(
    `SELECT id, order_id FROM order_items WHERE order_id = ?${lockSql}`,
    [3]
  );
  const shipments = await query(
    `SELECT id, order_id, order_number, booking_reference, booking_status, packed_weight_grams, length_cm, width_cm, height_cm, awb_number FROM delhivery_shipments WHERE order_id = ?${lockSql}`,
    [3]
  );
  const attempts = await query(
    `SELECT a.id FROM delhivery_booking_attempts a JOIN delhivery_shipments s ON s.id = a.shipment_id WHERE s.order_id = ?${lockSql}`,
    [3]
  );
  const settings = await query(
    `SELECT full_online_enabled FROM payment_settings WHERE id = 1${lockSql}`
  );
  return {
    order: orders[0] || null,
    items: Array.isArray(items) ? items : [],
    shipments: Array.isArray(shipments) ? shipments : [],
    attempts: Array.isArray(attempts) ? attempts : [],
    fullOnlineEnabled: settings[0]?.full_online_enabled,
  };
}

function assertStagingPackingFixture(fixture, { requireEmptyShipments }) {
  const order = fixture.order;
  if (!order || Number(order.id) !== 3 || order.order_number !== "GC-STG-B33-001") {
    return stagingPackingFailure("STAGING_ORDER_NOT_APPROVED");
  }
  if (order.payment_method !== "Full Online" || order.payment_status !== "Paid") {
    return stagingPackingFailure("STAGING_PAYMENT_MISMATCH");
  }
  if (!sameMoney(order.total_amount, 500) || !sameMoney(order.amount_paid, 500) || !sameMoney(order.cod_due, 0)) {
    return stagingPackingFailure("STAGING_PAYMENT_MISMATCH");
  }
  if (fixture.items.length !== 1 || !fixture.items[0]?.id) {
    return stagingPackingFailure("STAGING_ORDER_ITEM_MISMATCH");
  }
  if (requireEmptyShipments && fixture.shipments.length !== 0) {
    return stagingPackingFailure("STAGING_SHIPMENT_STATE_MISMATCH");
  }
  if (fixture.attempts.length !== 0) {
    return stagingPackingFailure("STAGING_BOOKING_ATTEMPT_MISMATCH");
  }
  if (Number(fixture.fullOnlineEnabled) !== 0) {
    return stagingPackingFailure("STAGING_PAYMENT_SETTING_MISMATCH");
  }
  const blocked = fixture.shipments.filter((row) => ["booking_pending", "booked", "reconciliation_required"].includes(String(row.booking_status)));
  if (blocked.length) {
    return stagingPackingFailure("STAGING_PACKING_BLOCKED_BY_BOOKING");
  }
  return { ok: true, orderItemId: Number(fixture.items[0].id) };
}

function assertPersistedStagingPacking(fixture, orderItemId) {
  const base = assertStagingPackingFixture(fixture, { requireEmptyShipments: false });
  if (!base.ok) return base;
  if (base.orderItemId !== orderItemId) return stagingPackingFailure("STAGING_ORDER_ITEM_MISMATCH");
  const packingRows = fixture.shipments.filter((row) => row.booking_status === "packing_saved");
  if (fixture.shipments.length !== 1 || packingRows.length !== 1) {
    return stagingPackingFailure("STAGING_PACKING_PERSISTENCE_MISMATCH");
  }
  const row = packingRows[0];
  if (
    Number(row.order_id) !== 3
    || row.order_number !== "GC-STG-B33-001"
    || row.booking_reference !== "packing-3"
    || Number(row.packed_weight_grams) !== 500
    || Number(row.length_cm) !== 40
    || Number(row.width_cm) !== 30
    || Number(row.height_cm) !== 20
    || row.awb_number
  ) {
    return stagingPackingFailure("STAGING_PACKING_PERSISTENCE_MISMATCH");
  }
  return {
    ok: true,
    packingRecordId: Number(row.id),
    packingStatus: "packing_saved",
    orderItemId,
    packedWeightGrams: 500,
    lengthCm: 40,
    widthCm: 30,
    heightCm: 20,
    shipmentRows: fixture.shipments.length,
    packingRows: packingRows.length,
    bookingAttempts: fixture.attempts.length,
    awbNumber: null,
    reservationCreated: false,
    providerBookingReference: null,
    packingOnly: true,
  };
}

export async function saveIsolatedStagingPacking({
  passwordProvider,
  orderId,
  orderNumber,
  packing,
  adminId,
  connectionFactory,
  injectedTestExecution = false,
} = {}) {
  const injected = injectedTestExecution === true && typeof connectionFactory === "function";
  if (!injected && (DELHIVERY_STAGING_PACKING_ENABLED !== true || DELHIVERY_STAGING_BOOKING_ENABLED === true)) {
    return stagingPackingFailure("STAGING_PACKING_DISABLED");
  }
  if (injected && DELHIVERY_STAGING_BOOKING_ENABLED === true) {
    return stagingPackingFailure("STAGING_PACKING_DISABLED");
  }
  if (Number(orderId) !== 3 || String(orderNumber) !== "GC-STG-B33-001") {
    return stagingPackingFailure("STAGING_ORDER_NOT_APPROVED");
  }
  if (packing && (
    Number(packing.packedWeightGrams ?? packing.packed_weight_grams) !== 500
    || Number(packing.lengthCm ?? packing.length_cm) !== 40
    || Number(packing.widthCm ?? packing.width_cm) !== 30
    || Number(packing.heightCm ?? packing.height_cm) !== 20
  )) {
    return stagingPackingFailure("STAGING_PACKING_MISMATCH");
  }

  let connection = null;
  let closed = false;
  const closeConnection = () => {
    if (!connection || closed) return;
    closed = true;
    if (typeof connection.end === "function") connection.end();
    else if (typeof connection.destroy === "function") connection.destroy();
  };

  try {
    connection = injected
      ? await connectionFactory()
      : await openStagingConnection(passwordProvider);
    const identity = await verifyStagingDatabaseIdentity(connection, stagingConnectionConfig());
    if (!identity.ok) return stagingPackingFailure(identity.code, { connectionClosed: false });

    const committed = await runMysqlStyleTransaction(
      (callback) => callback(null, connection),
      async (activeConnection) => {
        const during = await verifyStagingDatabaseIdentity(activeConnection, stagingConnectionConfig());
        if (!during.ok || during.connectionId !== identity.connectionId) {
          const error = new Error("Staging database identity was rejected.");
          error.code = during.ok ? "STAGING_DATABASE_IDENTITY_DETACHED" : during.code;
          throw error;
        }
        const query = (sql, params) => queryStaging(activeConnection, sql, params);
        const before = await readStagingPackingFixture(query, { lock: true });
        const prerequisite = assertStagingPackingFixture(before, { requireEmptyShipments: true });
        if (!prerequisite.ok) {
          const error = new Error("Staging packing prerequisite failed.");
          error.code = prerequisite.code;
          error.packingBlocked = true;
          throw error;
        }
        const bookings = await query(
          "SELECT id, booking_status FROM delhivery_shipments WHERE order_id = ? AND booking_status IN ('booking_pending', 'booked', 'reconciliation_required') FOR UPDATE",
          [3]
        );
        if (bookings.length) {
          const error = new Error("Staging packing is blocked by an existing booking.");
          error.code = "STAGING_PACKING_BLOCKED_BY_BOOKING";
          throw error;
        }
        const saved = await saveOrderPacking(query, 3, STAGING_PACKING_INPUT, adminId);
        if (saved?.status !== 200) {
          const error = new Error("Staging packing save failed.");
          error.code = "STAGING_PACKING_SAVE_FAILED";
          throw error;
        }
        const after = await readStagingPackingFixture(query, { lock: false });
        const persisted = assertPersistedStagingPacking(after, prerequisite.orderItemId);
        if (!persisted.ok) {
          const error = new Error("Staging packing persistence verification failed.");
          error.code = persisted.code;
          throw error;
        }
        return {
          ok: true,
          status: 200,
          orderId: 3,
          orderNumber: "GC-STG-B33-001",
          orderItemId: persisted.orderItemId,
          packingRecordId: persisted.packingRecordId,
          packingStatus: persisted.packingStatus,
          packing: {
            packedWeightGrams: persisted.packedWeightGrams,
            lengthCm: persisted.lengthCm,
            widthCm: persisted.widthCm,
            heightCm: persisted.heightCm,
          },
          shipmentRows: persisted.shipmentRows,
          packingRows: persisted.packingRows,
          bookingAttempts: 0,
          fullOnlineEnabled: 0,
          paymentUnchanged: true,
          reservationCreated: false,
          bookingAttemptCreated: false,
          providerRequest: false,
          providerBookingReference: null,
          packingOnly: true,
          awbNumber: null,
          retried: false,
          connectionId: identity.connectionId,
          databaseName: identity.databaseName,
          authenticatedUser: identity.authenticatedUser,
          host: identity.host,
          port: identity.port,
          serverPort: identity.serverPort,
        };
      }
    );
    return { ...committed, connectionClosed: true };
  } catch (error) {
    if (error?.commitAmbiguous === true || error?.persistenceIndeterminate === true) {
      return stagingPackingFailure(error.commitAmbiguous === true ? "COMMIT_AMBIGUOUS" : "PERSISTENCE_INDETERMINATE", {
        persistenceUncertain: true,
        connectionClosed: true,
      });
    }
    return stagingPackingFailure(error?.code || "STAGING_PACKING_FAILED", {
      rollbackConfirmed: error?.rollbackConfirmed === true,
      connectionClosed: true,
    });
  } finally {
    closeConnection();
  }
}

function readonlyFailure(code, extra = {}) {
  return {
    ok: false,
    code,
    writes: 0,
    providerRequest: false,
    reservationCreated: false,
    bookingAttemptCreated: false,
    awbNumber: null,
    authorizesShipment: false,
    routeVerified: false,
    ...extra,
  };
}

function readonlyGateOpen(injected) {
  if (injected) return true;
  if (DELHIVERY_STAGING_BOOKING_ENABLED === true || DELHIVERY_LIVE_BOOKING_ENABLED === true) return false;
  return DELHIVERY_STAGING_READONLY_EXECUTION_ENABLED === true;
}

function readOnlyConnection(connection) {
  return {
    threadId: connection.threadId,
    query: (...args) => connection.query(...args),
    beginTransaction(callback) {
      connection.query("START TRANSACTION READ ONLY", (error) => callback(error));
    },
    commit(callback) {
      connection.commit(callback);
    },
    rollback(callback) {
      connection.rollback(callback);
    },
    destroy() {
      if (typeof connection.destroy === "function") connection.destroy();
    },
  };
}

async function readStagingServiceabilityFixture(query) {
  const orders = await query(
    "SELECT id, order_number, zip_code, payment_method, payment_status, amount_paid, cod_due, total_amount FROM orders WHERE id = ? AND order_number = ? LIMIT 1",
    [3, "GC-STG-B33-001"]
  );
  const items = await query("SELECT id, order_id FROM order_items WHERE order_id = ?", [3]);
  const shipments = await query(
    "SELECT id, order_id, order_number, booking_reference, booking_status, packed_weight_grams, length_cm, width_cm, height_cm, awb_number FROM delhivery_shipments WHERE order_id = ?",
    [3]
  );
  const attempts = await query(
    "SELECT a.id FROM delhivery_booking_attempts a JOIN delhivery_shipments s ON s.id = a.shipment_id WHERE s.order_id = ?",
    [3]
  );
  const settings = await query("SELECT full_online_enabled FROM payment_settings WHERE id = 1");
  return {
    order: orders[0] || null,
    items: Array.isArray(items) ? items : [],
    shipments: Array.isArray(shipments) ? shipments : [],
    attempts: Array.isArray(attempts) ? attempts : [],
    fullOnlineEnabled: settings[0]?.full_online_enabled,
  };
}

function assertStagingServiceabilityFixture(fixture) {
  const order = fixture.order;
  if (!order || Number(order.id) !== 3 || order.order_number !== "GC-STG-B33-001") {
    return readonlyFailure("STAGING_ORDER_NOT_APPROVED");
  }
  if (order.payment_method !== "Full Online" || order.payment_status !== "Paid") {
    return readonlyFailure("STAGING_PAYMENT_MISMATCH");
  }
  if (Number(order.total_amount) !== 500 || Number(order.amount_paid) !== 500 || Number(order.cod_due) !== 0) {
    return readonlyFailure("STAGING_PAYMENT_MISMATCH");
  }
  if (fixture.items.length !== 1 || Number(fixture.items[0]?.id) !== 3) {
    return readonlyFailure("STAGING_ORDER_ITEM_MISMATCH");
  }
  const destinationPin = String(order.zip_code || "").trim();
  if (!/^[1-9][0-9]{5}$/.test(destinationPin)) {
    return readonlyFailure("STAGING_DESTINATION_PIN_INVALID");
  }
  if (fixture.shipments.length !== 1) return readonlyFailure("STAGING_PACKING_FIXTURE_MISMATCH");
  const packing = fixture.shipments[0];
  if (
    Number(packing.id) !== 4
    || Number(packing.order_id) !== 3
    || packing.order_number !== "GC-STG-B33-001"
    || packing.booking_status !== "packing_saved"
    || packing.booking_reference !== "packing-3"
    || Number(packing.packed_weight_grams) !== 500
    || Number(packing.length_cm) !== 40
    || Number(packing.width_cm) !== 30
    || Number(packing.height_cm) !== 20
    || packing.awb_number
  ) {
    return readonlyFailure("STAGING_PACKING_FIXTURE_MISMATCH");
  }
  if (fixture.shipments.some((row) => ["booking_pending", "booked", "reconciliation_required"].includes(String(row.booking_status)))) {
    return readonlyFailure("STAGING_ACTIVE_RESERVATION_PRESENT");
  }
  if (fixture.attempts.length !== 0) return readonlyFailure("STAGING_BOOKING_ATTEMPT_MISMATCH");
  if (Number(fixture.fullOnlineEnabled) !== 0) return readonlyFailure("STAGING_PAYMENT_SETTING_MISMATCH");
  return {
    ok: true,
    orderId: 3,
    orderNumber: "GC-STG-B33-001",
    orderItemId: 3,
    packingRecordId: 4,
    packingStatus: "packing_saved",
    packingReference: "packing-3",
    destinationPin,
    packedWeightGrams: 500,
    lengthCm: 40,
    widthCm: 30,
    heightCm: 20,
    shipmentRows: 1,
    bookingAttempts: 0,
    awbNumber: null,
    activeReservation: false,
    fullOnlineEnabled: 0,
    paymentMethod: "Full Online",
    paymentStatus: "Paid",
    amountPaid: 500,
    codDue: 0,
    totalAmount: 500,
  };
}

export async function readIsolatedStagingFixture({
  passwordProvider,
  connectionFactory,
  injectedTestExecution = false,
} = {}) {
  const injected = injectedTestExecution === true && typeof connectionFactory === "function";
  if (!readonlyGateOpen(injected)) {
    return readonlyFailure("STAGING_READONLY_DISABLED", { connected: false });
  }
  let connection = null;
  let closed = false;
  const closeConnection = () => {
    if (!connection || closed) return;
    closed = true;
    if (typeof connection.end === "function") connection.end();
    else if (typeof connection.destroy === "function") connection.destroy();
  };
  try {
    connection = injected ? await connectionFactory() : await openStagingConnection(passwordProvider);
    const identity = await verifyStagingDatabaseIdentity(connection, stagingConnectionConfig());
    if (!identity.ok) return readonlyFailure(identity.code, { connectionClosed: true });
    const verified = await runMysqlStyleTransaction(
      (callback) => callback(null, readOnlyConnection(connection)),
      async (activeConnection) => {
        const during = await verifyStagingDatabaseIdentity(activeConnection, stagingConnectionConfig());
        if (!during.ok || during.connectionId !== identity.connectionId) {
          const error = new Error("Staging database identity was rejected.");
          error.code = during.ok ? "STAGING_DATABASE_IDENTITY_DETACHED" : during.code;
          throw error;
        }
        const fixture = await readStagingServiceabilityFixture((sql, params) => queryStaging(activeConnection, sql, params));
        const approved = assertStagingServiceabilityFixture(fixture);
        if (!approved.ok) {
          const error = new Error("Staging fixture verification failed.");
          error.code = approved.code;
          throw error;
        }
        return {
          ...approved,
          databaseName: identity.databaseName,
          authenticatedUser: identity.authenticatedUser,
          host: identity.host,
          port: identity.port,
          serverPort: identity.serverPort,
          connectionId: identity.connectionId,
          writes: 0,
        };
      }
    );
    return { ...verified, connectionClosed: true };
  } catch (error) {
    return readonlyFailure(error?.code || "STAGING_FIXTURE_READ_FAILED", {
      connectionClosed: true,
      rollbackConfirmed: error?.rollbackConfirmed === true,
    });
  } finally {
    closeConnection();
  }
}

function getOnlyStagingFetch(fetchImpl, attempts) {
  return async (url, options = {}) => {
    const method = String(options.method || "GET").toUpperCase();
    if (method !== "GET") {
      const error = new Error("Only staging serviceability GET requests are permitted.");
      error.code = "DELHIVERY_METHOD_INVALID";
      throw error;
    }
    attempts.count += 1;
    return fetchImpl(url, { ...options, method: "GET", redirect: "error" });
  };
}

export async function verifyIsolatedStagingServiceability({
  passwordProvider,
  executionConfig,
  connectionFactory,
  fetchImpl,
  injectedTestExecution = false,
  now = () => Date.now(),
} = {}) {
  const injected = injectedTestExecution === true && typeof connectionFactory === "function" && typeof fetchImpl === "function";
  if (!readonlyGateOpen(injected)) {
    return readonlyFailure("STAGING_READONLY_DISABLED", { connected: false, getAttempts: 0 });
  }
  const fixture = await readIsolatedStagingFixture({
    passwordProvider,
    connectionFactory,
    injectedTestExecution: injected,
  });
  if (!fixture.ok) return { ...fixture, getAttempts: 0 };

  const env = executionConfig && typeof executionConfig === "object" ? executionConfig : {};
  const staging = assertStagingOnlyConfig(env);
  if (!staging.ok) return readonlyFailure(staging.code, { getAttempts: 0, fixture });
  let config;
  try {
    config = readDelhiveryConfig(env);
    const origin = approvedDelhiveryUrl(config);
    if (origin.origin !== DELHIVERY_STAGING_ORIGIN) return readonlyFailure("DELHIVERY_HOST_INVALID", { getAttempts: 0, fixture });
  } catch (error) {
    return readonlyFailure(error?.code || "DELHIVERY_HOST_INVALID", { getAttempts: 0, fixture });
  }
  if (!config.enabled) return readonlyFailure("DELHIVERY_DISABLED", { getAttempts: 0, fixture });
  if (!config.originPin) return readonlyFailure("SERVICEABILITY_ORIGIN_PIN_REQUIRED", { getAttempts: 0, fixture });
  if (!config.pickupLocation) return readonlyFailure("SERVICEABILITY_PICKUP_REQUIRED", { getAttempts: 0, fixture });

  const attempts = { count: 0, status: 0 };
  const baseFetch = typeof fetchImpl === "function" ? fetchImpl : globalThis.fetch;
  const counted = getOnlyStagingFetch(async (url, options) => {
    const response = await baseFetch(url, options);
    attempts.status = Number(response?.status) || 0;
    return response;
  }, attempts);
  let transport;
  try {
    transport = createStagingOnlyTransport(counted, env);
  } catch (error) {
    return readonlyFailure(error?.code || "DELHIVERY_HOST_INVALID", { getAttempts: attempts.count, fixture });
  }

  clearDelhiveryServiceabilityCache();
  const checked = await checkDelhiveryServiceability(fixture.destinationPin, {
    env,
    fetchImpl: transport,
    fresh: true,
    now,
  });
  const row = checked?.results?.[0] || null;
  const mapped = mapDelhiveryServiceabilityRowToEvidence(row, {
    destinationPin: fixture.destinationPin,
    originPin: config.originPin,
    pickupLocation: config.pickupLocation,
    paymentMode: "prepaid",
  });
  const trusted = mapped.ok
    ? assertServerOwnedServiceability(mapped.evidence, {
      bookingMode: "live",
      nowMs: now(),
      destinationPin: fixture.destinationPin,
      originPin: config.originPin,
    })
    : { ok: false, code: mapped.code };
  const missingFields = [];
  if (!row || row.embargo === "unknown") missingFields.push("embargo");
  if (!row || row.temporaryRestriction === "unknown") missingFields.push("temporaryRestriction");
  if (!row || row.prepaid === "unknown") missingFields.push("prepaid");
  return {
    ok: trusted.ok === true && row?.fromCache !== true,
    code: trusted.ok === true && row?.fromCache !== true ? "" : (trusted.code || mapped.code || "SERVICEABILITY_UNAVAILABLE"),
    fixture,
    destinationPin: fixture.destinationPin,
    originPin: config.originPin,
    pickupConfigured: true,
    origin: staging.origin,
    getAttempts: attempts.count,
    httpStatus: attempts.status,
    returnedPin: row?.found === true ? (row.pin || "") : "",
    pinMatch: row?.found === true && row?.pin === fixture.destinationPin,
    prepaid: row?.prepaid ?? "unknown",
    cod: row?.cod ?? "unknown",
    pickup: row?.pickup ?? "unknown",
    embargo: row?.embargo ?? "unknown",
    temporaryRestriction: row?.temporaryRestriction ?? "unknown",
    checkedAt: row?.checkedAt || checked?.checkedAt || "",
    fromCache: row?.fromCache === true,
    missingFields,
    eligibilityOk: trusted.ok === true,
    eligibilityCode: trusted.ok === true ? "" : (trusted.code || mapped.code || ""),
    authorizesShipment: false,
    routeVerified: false,
    providerRequest: attempts.count > 0,
    writes: 0,
    reservationCreated: false,
    bookingAttemptCreated: false,
    awbNumber: null,
    bookingOnly: {
      surfaceVolumetricDivisorConfigured: Boolean(String(env.DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR || "").trim()),
      expressVolumetricDivisorConfigured: Boolean(String(env.DELHIVERY_STAGING_EXPRESS_VOLUMETRIC_DIVISOR || "").trim()),
    },
  };
}

function queryStagingResult(connection, sql, params = []) {
  return new Promise((resolve, reject) => {
    connection.query(sql, params, (error, result) => (error ? reject(error) : resolve(result)));
  });
}

function pilotFailure(code, extra = {}) {
  return {
    ok: false,
    code,
    providerRequest: false,
    reservationCreated: false,
    bookingAttemptCreated: false,
    awbNumber: null,
    postCount: 0,
    writes: 0,
    authorizesShipment: false,
    routeVerified: false,
    ...extra,
  };
}

function pilotGateOpen(injected) {
  if (DELHIVERY_LIVE_BOOKING_ENABLED === true || DELHIVERY_STAGING_BOOKING_ENABLED === true) return false;
  if (injected) return true;
  return DELHIVERY_PRODUCTION_PILOT_ENABLED === true;
}

export async function runIsolatedProductionPilot({
  orderNumber,
  orderId,
  orderItemId,
  adminId,
  shippingMode = "surface",
  sender,
  recipient,
  passwordProvider,
  executionConfig,
  connectionFactory,
  fetchImpl,
  injectedTestExecution = false,
  now = () => Date.now(),
} = {}) {
  const injected = injectedTestExecution === true
    && typeof connectionFactory === "function"
    && typeof fetchImpl === "function"
    && fetchImpl !== globalThis.fetch;
  if (!pilotGateOpen(injected)) {
    return pilotFailure("DELHIVERY_PRODUCTION_PILOT_DISABLED", { connected: false });
  }
  const gate = assertProductionPilotApproved({
    pilotEnabled: executionConfig?.DELHIVERY_PRODUCTION_PILOT_ENABLED,
    liveEnabled: executionConfig?.DELHIVERY_LIVE_BOOKING_ENABLED,
    env: executionConfig,
  });
  if (!gate.approved && !injected) return pilotFailure(gate.code, { connected: false });
  if (String(orderNumber || "") !== PRODUCTION_PILOT_ORDER_NUMBER || String(orderNumber || "") === "GC-STG-B33-001") {
    return pilotFailure("PRODUCTION_PILOT_ORDER_NOT_APPROVED", { connected: false });
  }
  if (!Number.isInteger(Number(orderId)) || Number(orderId) <= 0 || !Number.isInteger(Number(orderItemId)) || Number(orderItemId) <= 0) {
    return pilotFailure("PRODUCTION_PILOT_ORDER_IDENTITY_REQUIRED", { connected: false });
  }
  if (adminId == null || !Number.isFinite(Number(adminId)) || Number(adminId) <= 0) {
    return pilotFailure("OWNER_REQUIRED", { connected: false });
  }
  if (!sender || typeof sender !== "object" || !recipient || typeof recipient !== "object") {
    return pilotFailure("PRODUCTION_PILOT_PARTY_REQUIRED", { connected: false });
  }
  if (![sender.name, sender.phone, sender.address, sender.pin].every((value) => String(value || "").trim())) {
    return pilotFailure("PRODUCTION_PILOT_SENDER_REQUIRED", { connected: false });
  }
  if (shippingMode !== "surface" && shippingMode !== "express") {
    return pilotFailure("MODE_INVALID", { connected: false });
  }
  const earlyEnv = executionConfig && typeof executionConfig === "object" ? executionConfig : {};
  const earlyOrigin = String(earlyEnv.DELHIVERY_ORIGIN_PIN || "").trim();
  const earlyPickup = String(earlyEnv.DELHIVERY_PICKUP_LOCATION || "").trim();
  if (!/^[1-9][0-9]{5}$/.test(earlyOrigin) || !earlyPickup) {
    return pilotFailure("PRODUCTION_PILOT_PICKUP_REQUIRED", { connected: false });
  }
  if (!registeredPickupFacilityMatches(earlyPickup)) {
    return pilotFailure("PRODUCTION_PILOT_PICKUP_MISMATCH", { connected: false });
  }

  let connection = null;
  let closed = false;
  const closeConnection = () => {
    if (!connection || closed) return;
    closed = true;
    if (typeof connection.end === "function") connection.end();
    else if (typeof connection.destroy === "function") connection.destroy();
  };
  try {
    connection = injected ? await connectionFactory() : await openStagingConnection(passwordProvider);
    const identity = await verifyStagingDatabaseIdentity(connection, stagingConnectionConfig());
    if (!identity.ok) return pilotFailure(identity.code, { connectionClosed: true });

    const orders = await queryStaging(
      connection,
      `SELECT id, order_number, customer_name, customer_phone, customer_email, street_address, city, state, zip_code,
              payment_method, payment_status, amount_paid, cod_due, order_status, delivery_method, subtotal, total_amount
         FROM orders WHERE id = ? AND order_number = ? LIMIT 1`,
      [Number(orderId), PRODUCTION_PILOT_ORDER_NUMBER]
    );
    const order = orders[0];
    if (!order || Number(order.id) !== Number(orderId) || order.order_number !== PRODUCTION_PILOT_ORDER_NUMBER) {
      return pilotFailure("PRODUCTION_PILOT_ORDER_NOT_APPROVED", { connectionClosed: true });
    }
    if (
      String(recipient.name || "") !== String(order.customer_name || "")
      || String(recipient.phone || "") !== String(order.customer_phone || "")
      || String(recipient.address || "") !== String(order.street_address || "")
      || String(recipient.city || "") !== String(order.city || "")
      || String(recipient.state || "") !== String(order.state || "")
      || String(recipient.pin || "") !== String(order.zip_code || "")
    ) {
      return pilotFailure("PRODUCTION_PILOT_RECIPIENT_MISMATCH", { connectionClosed: true });
    }
    const items = await queryStaging(connection, "SELECT id, order_id, product_name, quantity FROM order_items WHERE order_id = ?", [order.id]);
    if (!Array.isArray(items) || items.length !== 1 || Number(items[0].id) !== Number(orderItemId)) {
      return pilotFailure("PRODUCTION_PILOT_ORDER_ITEM_MISMATCH", { connectionClosed: true });
    }
    const packingRows = await queryStaging(
      connection,
      "SELECT id, order_id, booking_status, packed_weight_grams, length_cm, width_cm, height_cm, awb_number FROM delhivery_shipments WHERE order_id = ? AND booking_status = 'packing_saved'",
      [order.id]
    );
    if (!Array.isArray(packingRows) || packingRows.length !== 1) {
      return pilotFailure("PRODUCTION_PILOT_PACKING_REQUIRED", { connectionClosed: true });
    }
    const packing = packingRows[0];
    const existing = await queryStaging(
      connection,
      "SELECT id, booking_reference, booking_status, awb_number, created_by FROM delhivery_shipments WHERE order_id = ? AND booking_status <> 'packing_saved'",
      [order.id]
    );
    if (existing.some((row) => row.booking_status === "booked" && row.awb_number)) {
      return {
        ok: true,
        code: "",
        idempotent: true,
        providerRequest: false,
        reservationCreated: false,
        bookingAttemptCreated: false,
        awbNumber: existing.find((row) => row.booking_status === "booked").awb_number,
        postCount: 0,
        writes: 0,
        authorizesShipment: false,
        connectionClosed: true,
      };
    }
    if (existing.length > 0) return pilotFailure("DUPLICATE_BOOKING", { connectionClosed: true });

    const env = executionConfig && typeof executionConfig === "object" ? { ...executionConfig } : {};
    const originPin = String(env.DELHIVERY_ORIGIN_PIN || "").trim();
    const pickupLocation = String(env.DELHIVERY_PICKUP_LOCATION || "").trim();
    if (!/^[1-9][0-9]{5}$/.test(originPin) || !pickupLocation) {
      return pilotFailure("PRODUCTION_PILOT_PICKUP_REQUIRED", { connectionClosed: true });
    }
    if (!registeredPickupFacilityMatches(pickupLocation)) {
      return pilotFailure("PRODUCTION_PILOT_PICKUP_MISMATCH", { connectionClosed: true });
    }
    const surfaceDivisor = readVolumetricDivisor({ ...env, DELHIVERY_ENV: "production" }, "surface");
    const expressDivisor = readVolumetricDivisor({ ...env, DELHIVERY_ENV: "production" }, "express");
    if (!surfaceDivisor.ok || surfaceDivisor.divisor !== 5000 || !expressDivisor.ok || expressDivisor.divisor !== 5000) {
      return pilotFailure("VOLUMETRIC_DIVISOR_INVALID", { connectionClosed: true });
    }

    let transport;
    try {
      const pilotFetch = injected
        ? fetchImpl
        : (DELHIVERY_PRODUCTION_PILOT_ENABLED === true
          ? (url, options) => globalThis.fetch(url, options)
          : null);
      transport = createProductionOnlyTransport(pilotFetch, env);
    } catch (error) {
      return pilotFailure(error?.code || "DELHIVERY_HOST_INVALID", { connectionClosed: true });
    }
    clearDelhiveryServiceabilityCache();
    const checked = await checkDelhiveryServiceability(order.zip_code, {
      env,
      fetchImpl: transport,
      fresh: true,
      now,
    });
    const row = checked?.results?.[0] || null;
    const paymentMode = String(order.payment_method) === "Full Online" ? "prepaid" : "";
    const eligibility = evaluateProductionPilotServiceability(row, {
      destinationPin: order.zip_code,
      originPin,
      pickupLocation,
      paymentMode,
      nowMs: now(),
    });
    if (!eligibility.ok) {
      return pilotFailure(eligibility.code || "SERVICEABILITY_UNAVAILABLE", {
        connectionClosed: true,
        remarksState: row?.remarksState || "missing",
        temporaryRestriction: row?.temporaryRestriction ?? "unknown",
        embargo: row?.embargo ?? "unknown",
        providerRequest: checked?.results?.length ? true : false,
      });
    }

    const runTransaction = (work) => runMysqlStyleTransaction(
      (callback) => callback(null, connection),
      async (active) => work((sql, params = []) => queryStagingResult(active, sql, params))
    );
    const reserved = await reserveShipmentBooking({
      order: {
        ...order,
        items,
        requestedMode: shippingMode,
        serviceability: eligibility.evidence,
        eligiblePins: "",
      },
      packing,
      bookings: [],
      attempts: [],
      pickupLocation,
      originPin,
      adminId,
      runTransaction,
    });
    if (reserved.status !== 201) {
      return pilotFailure(reserved.code || "RESERVATION_FAILED", { connectionClosed: true, reservationCreated: false });
    }

    let postCount = 0;
    const countedFetch = async (url, options = {}) => {
      const method = String(options.method || "GET").toUpperCase();
      if (method !== "POST") {
        const error = new Error("Production pilot shipment dispatch permits one POST.");
        error.code = "DELHIVERY_METHOD_INVALID";
        throw error;
      }
      postCount += 1;
      if (postCount > 1) {
        const error = new Error("Production pilot refuses a second shipment POST.");
        error.code = "PRODUCTION_PILOT_POST_LIMIT";
        throw error;
      }
      return transport(url, { ...options, method: "POST", redirect: "error" });
    };
    const dispatched = await dispatchPreparedProductionPilot({
      injectedTestDispatch: injected || DELHIVERY_PRODUCTION_PILOT_ENABLED === true,
      fetchImpl: countedFetch,
      env,
      credentialLoader: typeof passwordProvider === "function" ? () => env.DELHIVERY_PRODUCTION_API_TOKEN : undefined,
      mappingInput: {
        order: { ...order, items },
        packing,
        pickupLocation,
        shippingMode,
        eligibility: { paymentMode: reserved.decision?.paymentMode, codAmount: reserved.decision?.codAmount },
        bookingReference: reserved.bookingReference,
      },
    });
    const classified = {
      outcome: dispatched.outcome || "reconciliation_required",
      awbs: Array.isArray(dispatched.awbs) ? [...dispatched.awbs] : [],
      errorCode: dispatched.errorCode || dispatched.code || "",
    };
    const finished = await finalizeShipmentBookingWithGuards({
      shipmentId: reserved.shipmentId,
      classified,
      adminId,
      expectedOwnerId: reserved.ownerId,
      expectedOrderId: reserved.orderId,
      expectedOrderNumber: reserved.orderNumber,
      expectedBookingReference: reserved.bookingReference,
      expectedAttemptId: reserved.attemptId,
      mockBooking: false,
      dispatchOccurred: postCount === 1,
      runTransaction,
    });
    return {
      ok: finished?.ok === true && finished?.bookingStatus === "booked" && finished?.awbNumber && !String(finished.awbNumber).startsWith("MOCK-"),
      code: finished?.code || dispatched.code || "",
      shipmentId: reserved.shipmentId,
      attemptId: reserved.attemptId,
      bookingReference: reserved.bookingReference,
      ownerId: reserved.ownerId,
      orderId: reserved.orderId,
      orderNumber: reserved.orderNumber,
      bookingStatus: finished?.bookingStatus || "",
      awbNumber: finished?.awbNumber || null,
      persistenceOutcome: finished?.persistenceOutcome || "",
      reservationCreated: true,
      bookingAttemptCreated: true,
      providerRequest: postCount > 0,
      postCount,
      retried: false,
      writes: 1,
      authorizesShipment: false,
      routeVerified: false,
      connectionClosed: true,
      databaseName: identity.databaseName,
      authenticatedUser: identity.authenticatedUser,
      recipientBound: Boolean(recipient.name && recipient.phone && recipient.address),
      senderBound: Boolean(sender.name && sender.phone && sender.address),
    };
  } catch (error) {
    return pilotFailure(error?.code || "PRODUCTION_PILOT_FAILED", {
      connectionClosed: true,
      persistenceIndeterminate: error?.persistenceIndeterminate === true || error?.commitAmbiguous === true,
      rollbackConfirmed: error?.rollbackConfirmed === true,
    });
  } finally {
    closeConnection();
  }
}

function assertStagingOnlyConfig(env) {
  const environment = String(env?.DELHIVERY_ENV || "").trim().toLowerCase();
  if (environment !== "staging") return { ok: false, code: environment ? "DELHIVERY_STAGING_REQUIRED" : "DELHIVERY_ENV_INVALID" };
  if (!String(env?.DELHIVERY_STAGING_API_TOKEN || "").trim()) return { ok: false, code: "DELHIVERY_STAGING_TOKEN_MISSING" };
  const baseUrl = String(env?.DELHIVERY_STAGING_BASE_URL || "").trim();
  if (baseUrl && baseUrl.replace(/\/$/, "") !== DELHIVERY_STAGING_ORIGIN) return { ok: false, code: "DELHIVERY_HOST_INVALID" };
  return { ok: true, origin: DELHIVERY_STAGING_ORIGIN };
}

export async function getOrderPacking(req, res) {
  try {
    const result = await readOrderPacking(defaultQuery, req.params.id);
    res.status(result.status).json(result);
  } catch {
    res.status(500).json({ message: "Unable to load packing details" });
  }
}

export async function putOrderPacking(req, res) {
  try {
    const result = await runMysqlStyleTransaction(
      (callback) => db.getConnection(callback),
      async (connection) => {
        const query = (sql, params = []) => new Promise((resolve, reject) => {
          connection.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)));
        });
        return saveOrderPacking(query, req.params.id, req.body || {}, req.admin?.id);
      }
    );
    res.status(result.status).json(result);
  } catch {
    res.status(500).json({ message: "Unable to save packing details" });
  }
}

async function loadCourierExpenses(filter = {}) {
  const rows = await defaultQuery(
    `SELECT id, state_name, pin, zone_code, shipping_mode, payment_mode, estimated_amount, actual_amount, cod_handling, express_recovered, rto_amount, rto_includes_forward, reverse_amount,
            weight_adjustment, fuel_amount, gst_amount, gst_included, customer_shipping, expense_date, order_number, shipment_id, parcel_reference, awb_number, expense_source, verified,
            invoice_reference, import_batch_id
       FROM delhivery_courier_expenses
      WHERE (? = '' OR state_name = ?)
        AND (? = '' OR pin = ?)
        AND (? = '' OR shipping_mode = ?)
        AND (? = '' OR order_number = ?)
        AND (? = '' OR awb_number = ?)
        AND (? IS NULL OR expense_date >= ?)
        AND (? IS NULL OR expense_date <= ?)
      ORDER BY id DESC LIMIT 500`,
    [
      filter.state || "", filter.state || "",
      filter.pin || "", filter.pin || "",
      filter.mode || "", filter.mode || "",
      filter.orderNumber || "", filter.orderNumber || "",
      filter.awb || filter.awbNumber || "", filter.awb || filter.awbNumber || "",
      filter.from || null, filter.from || null,
      filter.to || null, filter.to || null,
    ]
  );
  return filterCourierExpenses(rows.map(mapExpenseRow), filter);
}

export async function getCourierExpenses(req, res) {
  try {
    const rows = await loadCourierExpenses(req.query || {});
    res.json({ rows, report: expenseReportRows(rows), changesCheckout: false });
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Courier expense storage is not installed." });
    res.status(500).json({ message: "Unable to load courier expenses" });
  }
}

export async function putCourierExpense(req, res) {
  try {
    const result = await updateCourierExpense(defaultQuery, req.params.id, req.body || {}, req.admin?.id);
    res.status(result.status).json(result);
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Courier expense storage is not installed." });
    res.status(500).json({ message: "Unable to update courier expense" });
  }
}
export async function postCourierExpense(req, res) {
  try {
    const result = await insertCourierExpense(defaultQuery, req.body || {}, req.admin?.id);
    res.status(result.status).json(result);
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Courier expense storage is not installed." });
    res.status(500).json({ message: "Unable to save courier expense" });
  }
}

export async function postInternalManifest(req, res) {
  try {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    if (req.body?.testOnly && (String(process.env.NODE_ENV || "").toLowerCase() === "production" || String(process.env.DELHIVERY_ENV || "").toLowerCase() === "production")) {
      return res.status(403).json({ message: "Test manifests are disabled in production.", providerRequest: false });
    }
    const result = await saveInternalManifest(ids, { preparedBy: req.admin?.name || "Admin", adminId: req.admin?.id, reference: req.body?.reference || "", testOnly: req.body?.testOnly === true });
    res.status(result.status).json({ ...result, providerRequest: false, changesOrder: false, marksDispatched: false });
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Manifest storage is not installed." });
    res.status(500).json({ message: "Unable to save the manifest" });
  }
}

/**
 * Trusted MySQL transaction runner for production booking reserve/claim/finish.
 * Claim and guarded AWB persistence require this repository; they cannot fall back
 * to an unbound pool helper without RESERVATION_REPOSITORY_REQUIRED.
 */
export function createProductionBookingRunTransaction(getConnection = (cb) => db.getConnection(cb)) {
  return (work) => runMysqlStyleTransaction(
    getConnection,
    async (connection) => {
      const query = (sql, params = []) => new Promise((resolve, reject) => {
        connection.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)));
      });
      return work(query);
    }
  );
}

/**
 * Production postBookShipment dependency composition.
 * Tests must exercise this builder (with fake query/connection/transport) rather than
 * a separately constructed booking flow.
 */
export function buildProductionPostBookShipmentDeps({
  env = process.env,
  query = defaultQuery,
  getConnection = (cb) => db.getConnection(cb),
  readConfig = readDelhiveryConfig,
  providerTransport,
  resolveServerServiceability,
  controlledProductionBooking = DELHIVERY_LIVE_BOOKING_ENABLED === true,
  singleOrderBookingEnabled = DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED === true && isBookingGateClosed(env) !== true,
  allEligibleOrdersBookingEnabled = isAllEligibleOrdersBookingEnabled(env),
  authorizedBookingOrderNumber = DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  stagingBookingRequest = DELHIVERY_STAGING_BOOKING_ENABLED === true,
  liveBookingEnabled = DELHIVERY_LIVE_BOOKING_ENABLED,
  isolatedFakeBooking,
  now,
} = {}) {
  const runTransaction = createProductionBookingRunTransaction(getConnection);
  let resolvedTransport = providerTransport;
  if (resolvedTransport === undefined) {
    // Fresh pre-reservation quote requires the same server-owned production transport
    // used for live serviceability and dispatch. Missing this yields QUOTE_TRANSPORT_REQUIRED.
    try {
      resolvedTransport = createServerOwnedProductionFetch(env);
    } catch {
      resolvedTransport = undefined;
    }
  }

  const deps = {
    loadOrder: async (orderNumber) => {
      const orders = await query(
        `SELECT id, order_number, customer_name, customer_phone, customer_email, street_address, city, state, zip_code,
                payment_method, payment_status, amount_paid, cod_due, order_status, delivery_method, subtotal, total_amount, shipping_fee
           FROM orders WHERE order_number = ? LIMIT 1`,
        [String(orderNumber || "")]
      );
      const order = orders[0];
      if (!order) return null;
      const items = await query(
        "SELECT product_name, quantity FROM order_items WHERE order_id = ?",
        [order.id]
      );
      return { ...order, items: Array.isArray(items) ? items : [] };
    },
    loadPacking: async (orderId) => {
      const packing = await query(
        "SELECT packed_weight_grams, length_cm, width_cm, height_cm FROM delhivery_shipments WHERE order_id = ? AND booking_status = 'packing_saved' LIMIT 1",
        [orderId]
      );
      return packing[0] || null;
    },
    loadBookings: async (orderId) => query(
      "SELECT parcel_reference, booking_status, awb_number FROM delhivery_shipments WHERE order_id = ? AND booking_status <> 'packing_saved'",
      [orderId]
    ),
    loadAttempts: async (orderId) => query(
      "SELECT a.attempt_status FROM delhivery_booking_attempts a JOIN delhivery_shipments s ON s.id = a.shipment_id WHERE s.order_id = ? AND a.attempt_status IN ('reconciliation_required','in_flight')",
      [orderId]
    ),
    loadEligiblePins: async () => {
      const settings = await query("SELECT eligible_pins FROM payment_settings WHERE id = 1");
      return settings[0]?.eligible_pins;
    },
    readConfig,
    resolveServerServiceability: typeof resolveServerServiceability === "function"
      ? resolveServerServiceability
      : async ({ bookingMode, order, originPin, destinationPin, nowMs }) => {
        if (bookingMode === "mock") {
          return buildServerMockServiceabilityEvidence({ nowMs, destinationPin, originPin });
        }
        if (liveBookingEnabled !== true) {
          return resolveLiveServerServiceability({
            bookingMode,
            order,
            originPin,
            destinationPin,
            nowMs,
            allowInjectedServiceability: false,
          });
        }
        let fetchImpl;
        try {
          fetchImpl = createServerOwnedProductionFetch(env);
        } catch (error) {
          return {
            serverOwned: true,
            ok: false,
            code: error?.code || "DELHIVERY_PRODUCTION_TOKEN_MISSING",
            authorizesShipment: false,
            routeVerified: false,
            transportInvoked: false,
          };
        }
        return resolveLiveServerServiceability({
          bookingMode,
          order,
          originPin,
          destinationPin,
          pickupLocation: readConfig().pickupLocation,
          nowMs,
          env,
          fetchImpl,
          fresh: true,
          allowInjectedServiceability: false,
        });
      },
    reserve: (args) => reserveShipmentBooking({
      ...args,
      runTransaction: args.runTransaction || runTransaction,
    }),
    finishWithGuards: async (args) => {
      if (typeof (args?.runTransaction || runTransaction) === "function") {
        return finalizeShipmentBookingWithGuards({
          ...args,
          runTransaction: args.runTransaction || runTransaction,
        });
      }
      return finishShipmentBooking(args.shipmentId, args.classified, args.adminId, {
        expectedOwnerId: args.expectedOwnerId,
        expectedOrderId: args.expectedOrderId,
        expectedOrderNumber: args.expectedOrderNumber,
        expectedBookingReference: args.expectedBookingReference,
        expectedAttemptId: args.expectedAttemptId,
        mockBooking: args.mockBooking === true,
        dispatchOccurred: args.dispatchOccurred === true,
      });
    },
    attemptLiveBooking: attemptDelhiveryBooking,
    controlledProductionBooking,
    singleOrderBookingEnabled,
    allEligibleOrdersBookingEnabled,
    authorizedBookingOrderNumber,
    providerEnv: env,
    providerTransport: resolvedTransport,
    stagingBookingRequest,
    allowInjectedStagingDispatch: false,
    dispatchStagingBooking: dispatchPreparedStagingBooking,
    stagingDatabaseIdentity: null,
    stagingConnectionId: null,
    runTransaction,
  };
  if (isolatedFakeBooking !== undefined) deps.isolatedFakeBooking = isolatedFakeBooking;
  if (typeof now === "function") deps.now = now;
  return deps;
}

export async function postBookShipment(req, res) {
  try {
    // Production mock booking stays blocked. A future live source gate still cannot
    // authorize every order; the controlled single-order path enforces that.
    void DELHIVERY_STAGING_BOOKING_ENABLED;
    const productionRuntime = String(process.env.NODE_ENV || "").toLowerCase() === "production"
      || String(process.env.DELHIVERY_ENV || "").toLowerCase() === "production";
    const mockRequested = req.body?.mock != null && typeof req.body.mock === "object";
    if (productionRuntime && (mockRequested || DELHIVERY_LIVE_BOOKING_ENABLED !== true)) {
      return res.status(403).json({ message: "Mock booking is disabled in production.", providerRequest: false });
    }
    const bookingDeps = buildProductionPostBookShipmentDeps();
    let stagingConnection = null;
    try {
      if (bookingDeps.stagingBookingRequest === true) {
        stagingConnection = await openStagingConnection(() => process.env[STAGING_DATABASE_PASSWORD_ENV]);
        const identity = await verifyStagingDatabaseIdentity(stagingConnection, stagingConnectionConfig());
        if (!identity.ok) {
          return res.status(403).json({
            message: "Staging database identity was rejected.",
            code: identity.code,
            providerRequest: false,
            reservationCreated: false,
          });
        }
        const stagingQuery = stagingBookingQuery(stagingConnection);
        const boundTransaction = (work) => stagingTransaction(work, stagingConnection, identity.connectionId);
        Object.assign(bookingDeps, stagingQuery, {
          reserve: (args) => reserveShipmentBooking({ ...args, runTransaction: boundTransaction }),
          stagingBookingRequest: true,
          stagingDatabaseIdentity: identity,
          stagingConnectionId: identity.connectionId,
          runTransaction: boundTransaction,
        });
      }
      const result = await runAdminDelhiveryBooking(
        { body: req.body || {}, admin: req.admin, env: process.env },
        bookingDeps
      );
      // F76: notification enqueue remains gated off; failure never affects booking response.
      if (result?.body?.ok === true && result?.body?.awbNumber && !String(result.body.awbNumber).startsWith("MOCK-")) {
        try {
          result.body.notificationEnqueue = await enqueueNotificationsAfterVerifiedBooking({
            orderId: result.body.orderId,
            shipmentId: result.body.shipmentId || result.body.id,
            orderNumber: result.body.orderNumber,
            customerName: result.body.customerName,
            awb: result.body.awbNumber,
            codDue: result.body.codDue,
            verifiedLive: true,
          }, { env: process.env, query: defaultQuery });
        } catch (_error) {
          result.body.notificationEnqueue = {
            ok: false,
            queued: false,
            sent: false,
            code: "NOTIFICATION_ENQUEUE_ISOLATED_FAILURE",
          };
        }
      }
      return res.status(result.httpStatus).json(result.body);
    } finally {
      if (stagingConnection) stagingConnection.end();
    }
  } catch (error) {
    res.status(500).json({ message: "Unable to book the shipment" });
  }
}

async function handleAuthorizedCancellation(req, res, {
  query,
  env = process.env,
  fetchImpl,
  cancellationPersistence,
  cancellationTestExecution = false,
  mockPolicy = "standalone",
} = {}) {
  if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted", code: "PROVIDER_URL_REJECTED", providerRequest: false });
  const shipment = await loadCancellationShipment(query, Number(req.params.id));
  const prerequisites = evaluateCancellationPrerequisites(shipment, { confirm: req.body?.confirm === true, orderId: req.body?.orderId });
  if (!prerequisites.ok) {
    const status = prerequisites.code === "SHIPMENT_NOT_FOUND"
      ? 404
      : (mockPolicy === "standalone" && prerequisites.code === "CANCELLATION_DUPLICATE" ? 409 : 422);
    return res.status(status).json({ message: "Cancellation is unavailable for this shipment.", ...prerequisites, providerRequest: false, cancelled: false, retried: false, refundsPayment: false, restoresStock: false });
  }
  if (req.body?.mock && typeof req.body.mock === "object") {
    if (mockPolicy === "factory") {
      return res.status(403).json({ code: "MOCK_CANCELLATION_TEST_ONLY", providerRequest: false, cancelled: false, message: "Mock cancellation stays on the existing test-only route." });
    }
    if (String(env.NODE_ENV || "").toLowerCase() === "production") {
      return res.status(403).json({ message: "Mock cancellation is disabled in production.", code: "MOCK_CANCELLATION_DISABLED", providerRequest: false, cancelled: false });
    }
    const result = await cancelShipment(Number(req.params.id), req.body.mock, req.admin?.id);
    return res.status(result.status).json({ ...result, mock: true, testOnly: true });
  }
  if (!isCancellationExecutionEnabled(env) && cancellationTestExecution !== true) {
    const blocked = await requestProviderCancellation(shipment, { confirm: true, orderId: req.body?.orderId, env });
    return res.status(409).json({
      message: "Cancellation execution is disabled. Confirmation remains unavailable while the success response contract is unverified.",
      ...cancellationClosedResponse(blocked, env),
    });
  }
  const persistence = cancellationPersistence || createCancellationPersistence(db);
  const durable = await executeAuthorizedShipmentCancellation(shipment, {
    confirm: true,
    orderId: req.body?.orderId,
    adminId: req.admin?.id,
    syntheticTrustedResult: cancellationTestExecution === true ? req.body?.syntheticTrustedResult : undefined,
  }, {
    env,
    fetchImpl,
    persistence,
    injectedTestExecution: cancellationTestExecution === true,
  });
  return res.status(cancellationStatusCode(durable)).json(cancellationClosedResponse(durable, env));
}

export async function postCancelShipment(req, res) {
  try {
    return await handleAuthorizedCancellation(req, res, {
      query: defaultQuery,
      env: process.env,
      cancellationPersistence: createCancellationPersistence(db),
    });
  } catch (error) {
    res.status(500).json({ message: "Unable to cancel the shipment", providerRequest: false });
  }
}

function ndrStatusCode(result) {
  if (result?.ok === true) return 200;
  if (result?.code === "SHIPMENT_NOT_FOUND" || result?.code === "NDR_ACTION_NOT_FOUND") return 404;
  if (result?.code === "NDR_SCHEMA_MISSING") return 503;
  if (result?.code === "NDR_EXECUTION_DISABLED" || result?.code === "ADMIN_UNAUTHORIZED") return 403;
  if (result?.code === "NDR_DUPLICATE") return 409;
  return 422;
}

export async function postDelhiveryNdrAction(req, res) {
  try {
    if (rejectInjectedUrl(req.body) || req.body?.awb || req.body?.url) {
      return res.status(400).json({ message: "A client AWB or provider URL is not accepted.", code: "CLIENT_AWB_REJECTED", providerRequest: false });
    }
    const shipment = await loadNdrShipment(defaultQuery, Number(req.params.id));
    const result = await executeAuthorizedNdrAction(shipment, {
      action: req.body?.action,
      confirm: req.body?.confirm === true,
      adminId: req.admin?.id,
    }, {
      env: process.env,
      query: defaultQuery,
    });
    return res.status(ndrStatusCode(result)).json({
      ...result,
      finalSuccess: false,
      refunded: false,
      stockRestored: false,
      acknowledgementIsNotFinalSuccess: true,
    });
  } catch (error) {
    res.status(500).json({ message: "Unable to submit the NDR action", providerRequest: false, finalSuccess: false });
  }
}

export async function postDelhiveryNdrReconciliation(req, res) {
  try {
    if (rejectInjectedUrl(req.body)) {
      return res.status(400).json({ message: "A provider URL is not accepted.", code: "PROVIDER_URL_REJECTED", providerRequest: false });
    }
    const result = await reconcileAuthorizedNdrAction(Number(req.params.id), {
      env: process.env,
      query: defaultQuery,
      adminId: req.admin?.id,
    });
    return res.status(ndrStatusCode(result)).json({
      ...result,
      refunded: false,
      stockRestored: false,
      acknowledgementIsNotFinalSuccess: true,
    });
  } catch (error) {
    res.status(500).json({ message: "Unable to reconcile the NDR action", providerRequest: false, finalSuccess: false });
  }
}

function returnOperationStatusCode(result) {
  if (result?.ok === true) return 200;
  if (result?.code === "RETURN_NOT_FOUND" || result?.code === "INSPECTION_NOT_FOUND" || result?.code === "SHIPMENT_NOT_FOUND" || result?.code === "REFUND_NOT_FOUND" || result?.code === "ORDER_NOT_FOUND") return 404;
  if (result?.code === "RTO_SCHEMA_MISSING" || result?.code === "INSPECTION_SCHEMA_MISSING" || result?.code === "REFUND_SCHEMA_MISSING" || result?.code === "STOCK_SCHEMA_MISSING") return 503;
  if (result?.code === "ADMIN_UNAUTHORIZED" || result?.code === "REFUND_EXECUTION_DISABLED" || result?.code === "STOCK_RESTORE_EXECUTION_DISABLED" || result?.code === "STOCK_WRITE_GATE_CLOSED") return 403;
  if (result?.code === "RECEIPT_DUPLICATE" || result?.code === "INSPECTION_DUPLICATE" || result?.code === "REFUND_DUPLICATE" || result?.code === "STOCK_RESTORE_DUPLICATE") return 409;
  return 422;
}

export async function postDelhiveryRtoReconciliation(req, res) {
  try {
    const result = await reconcileRtoFromStoredTracking({ shipmentId: Number(req.params.id) }, {
      query: defaultQuery,
      adminId: req.admin?.id,
    });
    return res.status(returnOperationStatusCode(result)).json({ ...result, stockRestored: false, refunded: false });
  } catch {
    res.status(500).json({ message: "Unable to reconcile RTO tracking", stockRestored: false, refunded: false });
  }
}

export async function postReturnApproval(req, res) {
  try {
    const result = await approveReturnOrReplacement({
      returnRequestId: Number(req.params.id),
      confirm: req.body?.confirm === true,
      reason: req.body?.reason,
    }, { query: defaultQuery, adminId: req.admin?.id, adminEmail: req.admin?.email });
    return res.status(returnOperationStatusCode(result)).json(result);
  } catch {
    res.status(500).json({ message: "Unable to approve the return request", refunded: false, stockRestored: false });
  }
}

export async function postReturnPhysicalReceipt(req, res) {
  try {
    const result = await recordPhysicalReturnReceipt({
      returnRequestId: Number(req.params.id),
      confirm: req.body?.confirm === true,
      physicalReceived: req.body?.physicalReceived === true,
      restoreLocation: req.body?.restoreLocation,
      rtoRecordId: req.body?.rtoRecordId,
    }, { query: defaultQuery, adminId: req.admin?.id });
    return res.status(returnOperationStatusCode(result)).json(result);
  } catch {
    res.status(500).json({ message: "Unable to record physical receipt", refunded: false, stockRestored: false });
  }
}

export async function postRtoPhysicalReceipt(req, res) {
  try {
    const result = await recordPhysicalReturnReceipt({
      rtoRecordId: Number(req.params.id),
      confirm: req.body?.confirm === true,
      physicalReceived: req.body?.physicalReceived === true,
      restoreLocation: req.body?.restoreLocation,
    }, { query: defaultQuery, adminId: req.admin?.id });
    return res.status(returnOperationStatusCode(result)).json(result);
  } catch {
    res.status(500).json({ message: "Unable to record RTO physical receipt", refunded: false, stockRestored: false });
  }
}

export async function postReturnInspection(req, res) {
  try {
    const result = await persistItemWiseInspection({
      inspectionId: Number(req.params.id),
      confirm: req.body?.confirm === true,
      items: req.body?.items,
    }, { query: defaultQuery, withTransaction: withAdminTransaction, adminId: req.admin?.id });
    return res.status(returnOperationStatusCode(result)).json(result);
  } catch {
    res.status(500).json({ message: "Unable to save the inspection", refunded: false, stockRestored: false });
  }
}

export async function postReturnStockRestoration(req, res) {
  try {
    const result = await restoreInspectedSellableStock({
      inspectionId: Number(req.params.id),
      confirm: req.body?.confirm === true,
      restoreLocation: req.body?.restoreLocation,
    }, { query: defaultQuery, withTransaction: withAdminTransaction, env: process.env, adminId: req.admin?.id, adminEmail: req.admin?.email });
    return res.status(returnOperationStatusCode(result)).json({ ...result, refunded: false });
  } catch {
    res.status(500).json({ message: "Unable to restore inspected stock", refunded: false, stockRestored: false });
  }
}

export async function postReturnRefund(req, res) {
  try {
    const result = await executeAuthorizedReturnRefund({
      inspectionId: Number(req.params.id),
      confirm: req.body?.confirm === true,
    }, { query: defaultQuery, withTransaction: withAdminTransaction, env: process.env, adminId: req.admin?.id });
    return res.status(returnOperationStatusCode(result)).json({ ...result, stockRestored: false });
  } catch {
    res.status(500).json({ message: "Unable to start the refund", refunded: false, stockRestored: false });
  }
}

export async function postReturnRefundReconciliation(req, res) {
  try {
    const result = await reconcileAuthorizedReturnRefund(Number(req.params.id), {
      query: defaultQuery,
      env: process.env,
      adminId: req.admin?.id,
    });
    return res.status(returnOperationStatusCode(result)).json({ ...result, stockRestored: false });
  } catch {
    res.status(500).json({ message: "Unable to reconcile the refund", refunded: false, stockRestored: false });
  }
}

export async function postReturnCodPayout(req, res) {
  try {
    const result = await recordCodRefundPayout({
      operationId: Number(req.params.id),
      confirm: req.body?.confirm === true,
      payoutReference: req.body?.payoutReference || req.body?.codPayoutReference,
    }, { query: defaultQuery, env: process.env, adminId: req.admin?.id });
    return res.status(returnOperationStatusCode(result)).json({ ...result, stockRestored: false });
  } catch {
    res.status(500).json({ message: "Unable to record COD payout evidence", refunded: false, stockRestored: false });
  }
}

export async function listReturnOperations(_req, res) {
  try {
    const history = await listReturnOperationHistory(defaultQuery, { limit: _req.query?.limit });
    const status = history.schemaReady === false ? 503 : 200;
    return res.status(status).json({
      ...history,
      refunded: false,
      stockRestored: false,
      automaticRefundEnabled: false,
      automaticStockRestorationEnabled: false,
    });
  } catch {
    res.status(500).json({ message: "Unable to load return operations", refunded: false, stockRestored: false });
  }
}

export async function listDelhiveryNdrActions(req, res) {
  try {
    const history = await listNdrAuditHistory(defaultQuery, {
      shipmentId: req.query?.shipmentId,
      limit: req.query?.limit,
    });
    const status = history.schemaReady === false ? 503 : 200;
    return res.status(status).json({
      ...history,
      acknowledgementIsNotFinalSuccess: true,
      refunded: false,
      stockRestored: false,
    });
  } catch (error) {
    res.status(500).json({ message: "Unable to load NDR history", providerRequest: false });
  }
}

export async function listDelhiveryCancellations(req, res) {
  try {
    const history = await listCancellationAuditHistory(defaultQuery, {
      shipmentId: req.query?.shipmentId,
      limit: req.query?.limit,
    });
    const status = history.schemaReady === false ? 503 : 200;
    return res.status(status).json({
      ...history,
      cancelled: false,
      refundsPayment: false,
      restoresStock: false,
      acknowledgementIsNotTerminal: true,
    });
  } catch (error) {
    res.status(500).json({ message: "Unable to load cancellation history", providerRequest: false });
  }
}

export async function postMockTracking(req, res) {
  try {
    if (String(process.env.NODE_ENV || "").toLowerCase() === "production") return res.status(403).json({ message: "Mock tracking is disabled in production.", providerRequest: false });
    const rows = await defaultQuery("SELECT id, awb_number AS awbNumber, booking_status AS bookingStatus FROM delhivery_shipments WHERE id = ? LIMIT 1", [Number(req.params.id)]);
    if (!rows[0] || !String(rows[0].awbNumber || "").startsWith("MOCK-")) return res.status(422).json({ message: "Only a mock AWB can receive mock tracking.", providerRequest: false });
    let events = [];
    try {
      events = await defaultQuery("SELECT awb_number AS awb, raw_status AS rawStatus, status_type AS statusType, scanned_at AS scannedAt, location FROM delhivery_tracking_events WHERE awb_number = ? ORDER BY scanned_at", [rows[0].awbNumber]);
    } catch (error) {
      if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Tracking storage is not installed.", providerRequest: false });
      throw error;
    }
    const saved = await saveMockTracking({ ...rows[0], events }, req.body?.event || {});
    if (saved.status !== 200) return res.status(saved.status).json(saved);
    await defaultQuery("INSERT INTO delhivery_tracking_events (awb_number, raw_status, status_type, scanned_at, location) VALUES (?, ?, ?, ?, ?)", [saved.event.awb, saved.event.rawStatus, saved.event.statusType, saved.event.scannedAt, saved.event.location]);
    await defaultQuery("UPDATE delhivery_shipments SET provider_status = ? WHERE id = ?", [saved.current.statusType, rows[0].id]);
    res.json({ ...saved, changesOrder: false });
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") return res.status(409).json({ message: "This tracking event is already stored.", providerRequest: false });
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Tracking storage is not installed.", providerRequest: false });
    res.status(500).json({ message: "Unable to store tracking" });
  }
}

export async function getMockTracking(req, res) {
  try {
    if (rejectInjectedUrl(req.query) || req.query?.awb || req.query?.url) {
      return res.status(400).json({ message: "A client AWB or provider URL is not accepted.", code: "CLIENT_AWB_REJECTED", providerRequest: false });
    }
    const shipment = await loadShipmentIdentity(defaultQuery, Number(req.params.id));
    if (!shipment) return res.status(404).json({ message: "Shipment was not found.", code: "SHIPMENT_NOT_FOUND" });
    const awb = String(shipment.awbNumber || "");
    const liveFetchRequested = String(req.query?.live || "").trim() === "1"
      || String(req.query?.mode || "").trim().toLowerCase() === "live";
    if (liveFetchRequested && !awb.startsWith("MOCK-")) {
      // F72: persist + order sync follow effective lifecycle gates (kill-switch aware).
      const trackingDeps = buildProductionManualTrackingDeps({
        query: defaultQuery,
        env: process.env,
      });
      const live = await runManualLiveTracking(shipment, trackingDeps);
      return res.status(live.httpStatus || (live.ok ? 200 : 422)).json({
        ...live,
        mock: false,
        liveFetch: true,
        storedTracking: false,
      });
    }
    if (awb.startsWith("MOCK-")) {
      const events = await defaultQuery("SELECT raw_status AS status, status_type AS statusType, scanned_at AS scannedAt, location FROM delhivery_tracking_events WHERE awb_number = ? ORDER BY scanned_at", [awb]);
      const described = describeDocumentedTrackingStatus(shipment.rawStatus || "", shipment.providerStatus);
      return res.json({ orderNumber: shipment.orderNumber, awb, currentStatus: shipment.providerStatus, statusType: shipment.providerStatus, displayStatus: described.displayStatus, returnInProgress: described.returnInProgress, cancellationConfirmed: false, lastUpdate: shipment.lastUpdate, timeline: events, ndr: events.some((event) => event.status === "NDR"), rto: events.some((event) => event.statusType === "RTO"), mock: true, testOnly: true, providerRequest: false });
    }
    const prerequisites = evaluateTrackingPrerequisites(shipment, {});
    if (!prerequisites.ok) return res.status(422).json({ message: "Tracking is unavailable.", ...prerequisites, providerRequest: false, trackingAvailable: false });
    let events = [];
    try {
      events = await defaultQuery("SELECT raw_status AS status, status_type AS statusType, scanned_at AS scannedAt, location FROM delhivery_tracking_events WHERE awb_number = ? ORDER BY scanned_at", [awb]);
    } catch (error) {
      if (error?.code !== "ER_NO_SUCH_TABLE") throw error;
    }
    let orderStatus = "";
    try {
      const orderRows = await defaultQuery("SELECT order_status AS orderStatus FROM orders WHERE id = ? LIMIT 1", [shipment.orderId]);
      orderStatus = orderRows[0]?.orderStatus || "";
    } catch {
      orderStatus = "";
    }
    return res.json(buildStoredTrackingResponse({ shipment, events, orderStatus }));
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Tracking storage is not installed.", providerRequest: false });
    res.status(500).json({ message: "Unable to load tracking", providerRequest: false });
  }
}

export async function getReconciliation(req, res) {
  try {
    const rows = await defaultQuery("SELECT s.id, s.order_number AS orderNumber, s.awb_number AS awbNumber, s.booking_status AS bookingStatus, a.attempt_status AS latestAttempt FROM delhivery_shipments s LEFT JOIN delhivery_booking_attempts a ON a.id = (SELECT MAX(id) FROM delhivery_booking_attempts WHERE shipment_id = s.id) WHERE s.booking_status = 'reconciliation_required' ORDER BY s.id DESC LIMIT 50");
    const ids = rows.map((row) => row.id);
    const attempts = ids.length ? await defaultQuery(`SELECT shipment_id AS shipmentId, attempt_status AS attemptStatus, error_code AS errorCode FROM delhivery_booking_attempts WHERE shipment_id IN (${ids.map(() => "?").join(",")}) ORDER BY id`, ids) : [];
    res.json({ rows: rows.map((row) => ({ ...row, attempts: attempts.filter((attempt) => attempt.shipmentId === row.id) })), providerRequest: false, retriesBooking: false });
  } catch (error) {
    res.status(500).json({ message: "Unable to load reconciliation" });
  }
}

export async function postReviewReconciliation(req, res) {
  try {
    const result = await reviewReconciliation(Number(req.params.id), req.admin?.id);
    res.status(result.status).json(result);
  } catch (error) {
    res.status(500).json({ message: "Unable to review reconciliation" });
  }
}

export async function getDelhiveryPickupRequests(req, res) {
  try {
    const rows = await listPickupRequestsForReconciliation(defaultQuery, {
      status: req.query?.status || "reconciliation_required",
    });
    res.json({
      rows,
      gates: describePickupReconciliationGates(),
      portalWorkflow: describeDelhiveryOnePortalReconciliationWorkflow(),
      protectedRequestEvidence: evidenceRequiredToResolvePickupRequestOne(),
      authorizedRequestEvidence: evidenceRequiredToResolveAuthorizedPickupClaim(),
      providerRequest: false,
      pickedUp: false,
      changesOrder: false,
    });
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.code === "ER_BAD_FIELD_ERROR") {
      return res.status(503).json({
        message: "Pickup reconciliation storage is not installed. Apply F79 migration.",
        code: error.code,
        providerRequest: false,
      });
    }
    res.status(500).json({ message: "Unable to load pickup requests", providerRequest: false });
  }
}

export async function previewDelhiveryPickupReconciliation(req, res) {
  try {
    const requestId = req.body?.pickupRequestId || req.body?.id;
    const row = await loadPickupRequestForReconciliation(defaultQuery, requestId);
    if (!row) {
      return res.json({
        ok: false,
        code: requestId ? "PICKUP_REQUEST_NOT_FOUND" : "PICKUP_REQUEST_ID_REQUIRED",
        message: "Preview loads the stored pickup request. Client status or AWB is not trusted.",
        portalWorkflow: describeDelhiveryOnePortalReconciliationWorkflow(),
        wouldWrite: false,
        providerRequest: false,
        pickedUp: false,
        changesOrder: false,
      });
    }
    const scoped = assertAuthorizedPickupReconciliationScope(row);
    const preview = scoped.ok
      ? previewPickupReconciliation(row, req.body || {}, { enforceAuthorizedScope: true })
      : {
        ok: false,
        code: scoped.code,
        message: scoped.message,
        requestStatus: row.requestStatus,
        requestReference: row.requestReference,
        wouldWrite: false,
      };
    res.json({
      ...preview,
      pickupRequestId: row.id,
      requestReference: row.requestReference,
      portalWorkflow: describeDelhiveryOnePortalReconciliationWorkflow(),
      providerRequest: false,
      pickedUp: false,
      changesOrder: false,
    });
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.code === "ER_BAD_FIELD_ERROR") {
      return res.status(503).json({
        message: "Pickup reconciliation storage is not installed. Apply F79 migration.",
        code: error.code,
        providerRequest: false,
      });
    }
    res.status(422).json({ message: error.message, code: error.code, providerRequest: false });
  }
}

export async function postDelhiveryPickupReconciliation(req, res) {
  try {
    // Ignore client write-gate / isolatedFake flags — server-owned only.
    // authorizedReviewConfirmed is accepted only from an authenticated shipping admin body checkbox.
    const result = await persistPickupReconciliation(
      defaultQuery,
      req.params?.id || req.body?.pickupRequestId,
      {
        ...(req.body || {}),
        authorizedReviewConfirmed: req.body?.authorizedReviewConfirmed === true && Number(req.admin?.id) > 0,
      },
      { adminId: req.admin?.id }
    );
    const status = result.ok ? 200 : (result.code === "PICKUP_RECONCILIATION_WRITE_DISABLED" ? 403 : 409);
    res.status(status).json(result);
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.code === "ER_BAD_FIELD_ERROR") {
      return res.status(503).json({
        message: "Pickup reconciliation storage is not installed. Apply F79 migration.",
        code: error.code,
        providerRequest: false,
      });
    }
    res.status(500).json({ message: "Unable to persist pickup reconciliation", providerRequest: false });
  }
}

const labelDownloads = new Set();

function sanitizedLabelMessage(code) {
  const messages = {
    LABEL_EXECUTION_DISABLED: "Provider label execution is disabled.",
    LABEL_PDF_CONTRACT_UNVERIFIED: "The official PDF response contract is not verified.",
    LABEL_STORAGE_HOST_UNVERIFIED: "The official PDF storage host is not verified.",
    LABEL_SIZE_INVALID: "Label size must be A4 or Thermal 4R.",
    LABEL_PDF_URL_MISSING: "The provider PDF link is missing.",
    LABEL_INVALID: "The provider label response is invalid.",
    LABEL_AWB_MISMATCH: "The provider label does not match the stored AWB.",
    LABEL_URL_REJECTED: "The provider PDF destination is not approved.",
    LABEL_REDIRECT_REJECTED: "The provider PDF redirect was rejected.",
    LABEL_PDF_INVALID: "The provider PDF response is invalid.",
    LABEL_CONTENT_TYPE_MISMATCH: "The provider PDF content type is not approved.",
    LABEL_SIGNATURE_MISMATCH: "The provider PDF signature is invalid.",
    LABEL_PDF_ENGINE_INVALID: "The provider PDF could not be validated.",
    LABEL_PDF_PARSER_UNAVAILABLE: "The provider PDF parser is unavailable.",
    LABEL_TOO_LARGE: "The provider PDF is too large.",
    LABEL_DOWNLOAD_TIMEOUT: "The provider PDF download timed out.",
    LABEL_DOWNLOAD_FAILED: "The provider PDF could not be downloaded.",
    MOCK_AWB_REAL_LABEL_REJECTED: "A mock AWB cannot use the official Delhivery label path.",
    SHIPMENT_ORDER_MISMATCH: "The shipment does not belong to the requested order.",
    LABEL_BOOKING_REQUIRED: "A confirmed booking is required.",
    AWB_MISSING: "A confirmed AWB is required.",
    AWB_MALFORMED: "The stored AWB is invalid.",
    TRANSPORT_INVALID: "Provider label transport is unavailable.",
    LABEL_STORAGE_DNS_FAILED: "The provider PDF host could not be resolved.",
    LABEL_STORAGE_DOWNLOAD_DISABLED: "Official PDF storage download is disabled.",
    LABEL_REMOTE_ADDRESS_MISMATCH: "The provider PDF connection was rejected.",
    LABEL_PDF_INCOMPLETE: "The provider PDF response was incomplete.",
    LABEL_URL_AMBIGUOUS: "The provider PDF response was ambiguous.",
    LABEL_PACKAGES_AMBIGUOUS: "The provider PDF response was ambiguous.",
    LABEL_HTTP_ERROR: "The provider label response is invalid.",
    LABEL_UNAVAILABLE: "The shipping label is unavailable.",
  };
  return messages[code] || "The shipping label is unavailable.";
}

function rejectBrowserLabelInput(req) {
  const source = { ...(req.query || {}), ...(req.body || {}) };
  return ["url", "baseUrl", "providerUrl", "pdfUrl", "awb", "awbNumber", "waybill"].some((key) => Object.prototype.hasOwnProperty.call(source, key));
}

async function downloadLabelWithQuery(query, req, res, options = {}) {
  const lockKey = `${req.admin?.id || "anon"}:${req.params.id}`;
  if (labelDownloads.has(lockKey)) {
    return res.status(429).json({ message: "A label download is already in progress.", code: "LABEL_DOWNLOAD_IN_PROGRESS", providerRequest: false });
  }
  labelDownloads.add(lockKey);
  try {
    const rows = await query(
      `SELECT s.id, s.order_id AS orderId, s.order_number AS orderNumber, s.awb_number AS awbNumber, s.booking_status AS bookingStatus, s.payment_mode AS paymentMode,
              s.cod_amount AS codAmount, s.pickup_location AS pickupLocation, s.packed_weight_grams AS packedWeightGrams,
              o.customer_name AS customerName, o.customer_phone AS mobile, o.street_address AS address, o.city, o.state, o.zip_code AS pin
         FROM delhivery_shipments s JOIN orders o ON o.id = s.order_id WHERE s.id = ? LIMIT 1`,
      [Number(req.params.id)]
    );
    if (!rows[0]) return res.status(404).json({ message: "Shipment was not found.", code: "SHIPMENT_NOT_FOUND", providerRequest: false });
    if (rejectBrowserLabelInput(req)) return res.status(400).json({ message: "A provider URL is not accepted.", code: "PROVIDER_URL_REJECTED", providerRequest: false });
    const action = String(req.query?.action || "download").trim().toLowerCase();
    if (!["download", "preview", "print", "reprint", "mock"].includes(action)) {
      return res.status(422).json({ message: "The label action is not supported.", code: "LABEL_ACTION_INVALID", providerRequest: false });
    }
    const prerequisites = evaluateLabelPrerequisites({
      id: Number(req.params.id),
      orderId: rows[0].orderId,
      bookingStatus: rows[0].bookingStatus,
      awbNumber: rows[0].awbNumber,
    }, { orderId: req.query?.orderId });
    if (!prerequisites.ok) return res.status(422).json({ message: sanitizedLabelMessage(prerequisites.code), ...prerequisites, providerRequest: false });
    if (prerequisites.mock) {
      if (action !== "mock" && (req.query?.size || req.query?.pdfSize || req.query?.action)) {
        return res.status(422).json({ message: sanitizedLabelMessage("MOCK_AWB_REAL_LABEL_REJECTED"), code: "MOCK_AWB_REAL_LABEL_REJECTED", providerRequest: false, mock: true });
      }
      const pdf = await renderMockLabelPdf(rows[0]);
      res.setHeader("Content-Type", "application/pdf");
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("Content-Disposition", `inline; filename=mock-label-${Number(req.params.id)}.pdf`);
      res.setHeader("X-Delhivery-Label", "MOCK-TEST-ONLY");
      return res.send(pdf);
    }
    const requestedSize = req.query?.size != null && String(req.query.size).trim() !== "" ? req.query.size : req.query?.pdfSize;
    if (req.query?.size != null && req.query?.pdfSize != null && String(req.query.size).trim() && String(req.query.pdfSize).trim()) {
      const sizeMapped = mapOfficialLabelSize(req.query.size);
      const pdfSizeMapped = mapOfficialLabelSize(req.query.pdfSize);
      if (!sizeMapped.ok || !pdfSizeMapped.ok || sizeMapped.pdfSize !== pdfSizeMapped.pdfSize) {
        return res.status(422).json({ message: sanitizedLabelMessage("LABEL_SIZE_INVALID"), code: "LABEL_SIZE_INVALID", providerRequest: false });
      }
    }
    const mapped = mapOfficialLabelSize(requestedSize);
    if (!mapped.ok) return res.status(422).json({ message: sanitizedLabelMessage(mapped.code), code: mapped.code, providerRequest: false });
    const official = await requestProviderPdfLabel({
      id: Number(req.params.id),
      orderId: rows[0].orderId,
      bookingStatus: rows[0].bookingStatus,
      awbNumber: rows[0].awbNumber,
    }, {
      orderId: req.query?.orderId,
      size: mapped.pdfSize,
      pdfSize: mapped.pdfSize,
      env: options.env,
      fetchImpl: options.fetchImpl,
      authorizedExecution: shippingAdministrator(req.admin) && DELHIVERY_LABEL_EXECUTION_ENABLED === true,
      injectedTestExecution: options.labelTestExecution === true,
      pdfContract: options.labelTestExecution === true ? options.labelPdfContract : null,
      storageAllowlist: options.labelTestExecution === true ? options.labelStorageAllowlist : [],
      storageHostsVerified: false,
      lookup: options.labelLookup,
      storageConnectImpl: options.labelConnectImpl,
      timeoutMs: options.labelTimeoutMs,
    });
    if (!official.ok || !official.pdf || official.pdfSize !== mapped.pdfSize) {
      const code = official.ok && official.pdfSize !== mapped.pdfSize ? "LABEL_PDF_ENGINE_INVALID" : official.code;
      const status = code === "LABEL_EXECUTION_DISABLED" ? 409 : 422;
      return res.status(status).json({
        message: sanitizedLabelMessage(code),
        code,
        providerRequest: official.providerRequest === true,
        requestCount: official.requestCount || 0,
        mock: false,
        changesOrder: false,
        bookingCreated: false,
        shipmentMutated: false,
      });
    }
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Content-Disposition", `${action === "download" ? "attachment" : "inline"}; filename=${safeOfficialLabelFilename(req.params.id, official.pdfSize)}`);
    res.setHeader("X-Delhivery-Label", "OFFICIAL-PROVIDER-PDF");
    return res.send(official.pdf);
  } catch (error) {
    res.status(422).json({ message: sanitizedLabelMessage(error?.code), code: error?.code || "LABEL_UNAVAILABLE", providerRequest: false });
  } finally {
    labelDownloads.delete(lockKey);
  }
}

export async function downloadMockLabel(req, res) {
  return downloadLabelWithQuery(defaultQuery, req, res);
}

export async function getManifestHistory(req, res) {
  try {
    res.json({ rows: await listManifests(), providerManifest: false });
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Manifest storage is not installed." });
    res.status(500).json({ message: "Unable to load manifest history" });
  }
}

export async function downloadManifest(req, res) {
  try {
    const result = await manifestDocument(Number(req.params.id), { reprint: req.query.reprint === "1", adminId: req.admin?.id });
    if (result.status !== 200) return res.status(result.status).json(result);
    const pdf = await renderManifestPdf(result.manifest);
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `inline; filename=${result.manifest.manifestReference}.pdf`);
    res.send(pdf);
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Manifest storage is not installed." });
    res.status(500).json({ message: "Unable to download the manifest" });
  }
}

export async function exportCourierExpenses(req, res) {
  try {
    const rows = await loadCourierExpenses(req.query || {});
    const format = String(req.query?.format || "xlsx").toLowerCase();
    if (format === "csv") {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", "attachment; filename=courier-expenses.csv");
      return res.send(exportCourierExpensesCsv(rows));
    }
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet("State expenses");
    sheet.addRow(["State", "PIN", "Zone", "Mode", "Estimated", "Actual", "Difference", "COD handling", "Weight adj", "Fuel", "GST", "Customer shipping", "AWB", "Net expense", "Shipping surplus"]);
    const report = expenseReportRows(rows);
    for (const row of report) {
      const detail = rows.find((item) => item.state === row.state && item.mode === row.mode) || {};
      sheet.addRow([
        row.state, row.pin, row.zone, row.mode, row.estimated, row.actual, row.estimateDifference,
        row.codHandling, detail.weightAdjustment || "0.00", detail.fuel || "0.00", row.gst, row.customerShipping,
        detail.awbNumber || "", row.netExpense, row.shippingSurplus,
      ]);
    }
    const sum = (key) => report.reduce((total, row) => total + Number(row[key] || 0), 0).toFixed(2);
    sheet.addRow(["Total", "", "", "", sum("estimated"), sum("actual"), sum("estimateDifference"), sum("codHandling"), "", "", sum("gst"), sum("customerShipping"), "", sum("netExpense"), sum("shippingSurplus")]);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", "attachment; filename=courier-expenses.xlsx");
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") return res.status(503).json({ message: "Courier expense storage is not installed." });
    res.status(500).json({ message: "Unable to export courier expenses" });
  }
}

function financeError(res, error, fallback) {
  if (error?.code === "ER_NO_SUCH_TABLE" || error?.code === "ER_BAD_FIELD_ERROR") {
    return res.status(503).json({ message: "Finance reconciliation storage is not installed. Apply F78 migration.", code: error.code });
  }
  return res.status(500).json({ message: fallback });
}

export async function previewDelhiveryWalletImport(req, res) {
  try {
    const preview = previewWalletImport(req.body?.rows || [], {
      knownAwbs: req.body?.knownAwbs || [],
      knownWalletRefs: req.body?.knownWalletRefs || [],
    });
    res.json({ ...preview, providerRequest: false, changesAccounts: false });
  } catch (error) {
    res.status(422).json({ message: error.message, code: error.code });
  }
}

export async function postDelhiveryWalletImport(req, res) {
  try {
    if (req.body?.automatic === true) {
      return res.status(403).json({ code: "AUTOMATIC_WALLET_IMPORT_DISABLED", inserted: 0 });
    }
    // Ignore client providerFormatVerified / isolatedFake — server-owned gates only.
    const result = await persistWalletImport(defaultQuery, req.body?.rows || [], {
      adminId: req.admin?.id,
      sourceFilename: req.body?.sourceFilename,
      knownAwbs: req.body?.knownAwbs || [],
      knownWalletRefs: req.body?.knownWalletRefs || [],
    });
    res.status(result.ok ? 200 : 409).json(result);
  } catch (error) {
    return financeError(res, error, "Unable to import wallet transactions");
  }
}

export async function getDelhiveryWalletTransactions(req, res) {
  try {
    const rows = await listWalletTransactions(defaultQuery, req.query || {});
    res.json({
      rows,
      unmatched: rows.filter((row) => row.unmatched),
      providerRequest: false,
    });
  } catch (error) {
    return financeError(res, error, "Unable to load wallet transactions");
  }
}

export async function exportDelhiveryWalletTransactions(req, res) {
  try {
    const rows = await listWalletTransactions(defaultQuery, req.query || {});
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", "attachment; filename=delhivery-wallet-transactions.csv");
    res.send(exportWalletCsv(rows));
  } catch (error) {
    return financeError(res, error, "Unable to export wallet transactions");
  }
}

export async function previewDelhiverySettlementImport(req, res) {
  try {
    const preview = previewCodSettlementImport(req.body?.rows || [], {
      knownAwbs: req.body?.knownAwbs || [],
      ordersByAwb: req.body?.ordersByAwb || {},
    });
    res.json({ ...preview, providerRequest: false, marksPaid: false, changesAccounts: false });
  } catch (error) {
    res.status(422).json({ message: error.message, code: error.code });
  }
}

export async function postDelhiverySettlementImport(req, res) {
  try {
    if (req.body?.automatic === true) {
      return res.status(403).json({ code: "AUTOMATIC_SETTLEMENT_IMPORT_DISABLED", inserted: 0 });
    }
    // Ignore client providerFormatVerified / isolatedFake — server-owned gates only.
    const result = await persistCodSettlementImport(defaultQuery, req.body?.rows || [], {
      adminId: req.admin?.id,
      sourceFilename: req.body?.sourceFilename,
      settlementReference: req.body?.settlementReference,
      settlementDate: req.body?.settlementDate,
      knownAwbs: req.body?.knownAwbs || [],
      ordersByAwb: req.body?.ordersByAwb || {},
    });
    res.status(result.ok ? 200 : 409).json(result);
  } catch (error) {
    return financeError(res, error, "Unable to import COD settlements");
  }
}

export async function getDelhiveryCodReceivables(req, res) {
  try {
    const rows = await listCodReceivables(defaultQuery, req.query || {});
    res.json({
      rows,
      discrepancies: rows.filter((row) => row.discrepancy),
      protectedLiveAwb: DELHIVERY_PROTECTED_LIVE_AWB,
      providerRequest: false,
      marksPaid: false,
    });
  } catch (error) {
    return financeError(res, error, "Unable to load COD receivables");
  }
}

export async function exportDelhiveryCodReceivables(req, res) {
  try {
    const rows = await listCodReceivables(defaultQuery, req.query || {});
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", "attachment; filename=delhivery-cod-receivables.csv");
    res.send(exportCodReceivablesCsv(rows));
  } catch (error) {
    return financeError(res, error, "Unable to export COD receivables");
  }
}

export async function getDelhiverySettlementDiscrepancies(req, res) {
  try {
    const [settlements, receivables, wallet, invoices] = await Promise.all([
      listSettlementDiscrepancies(defaultQuery),
      listCodReceivables(defaultQuery, req.query || {}),
      listWalletTransactions(defaultQuery, req.query || {}),
      loadInvoiceChargeLines(),
    ]);
    const sweep = sweepFinanceDiscrepancies({ receivables, settlements, wallet, invoices });
    res.json({ rows: [...settlements, ...sweep.rows], sweep, providerRequest: false });
  } catch (error) {
    return financeError(res, error, "Unable to load settlement discrepancies");
  }
}

export async function previewDelhiveryInvoiceImport(req, res) {
  try {
    const preview = previewInvoiceImport(req.body?.rows || [], {
      knownInvoiceRefs: req.body?.knownInvoiceRefs || [],
    });
    res.json({ ...preview, providerRequest: false, changesAccounts: false });
  } catch (error) {
    res.status(422).json({ message: error.message, code: error.code });
  }
}

export async function postDelhiveryInvoiceImport(req, res) {
  try {
    if (req.body?.automatic === true) {
      return res.status(403).json({ code: "AUTOMATIC_INVOICE_IMPORT_DISABLED", inserted: 0 });
    }
    // Ignore client providerFormatVerified / isolatedFake — server-owned gates only.
    const result = await persistInvoiceImport(defaultQuery, req.body?.rows || [], {
      adminId: req.admin?.id,
      sourceFilename: req.body?.sourceFilename,
      knownInvoiceRefs: req.body?.knownInvoiceRefs || [],
    });
    res.status(result.ok ? 200 : 409).json(result);
  } catch (error) {
    return financeError(res, error, "Unable to import courier invoices");
  }
}

export const walletReportUploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: WALLET_REPORT_MAX_BYTES, files: 1 },
  fileFilter: (_req, file, callback) => {
    const name = String(file?.originalname || "").toLowerCase();
    if (!name.endsWith(".xlsx")) {
      return callback(Object.assign(new Error("Only .xlsx WalletReport files are accepted."), { code: "FILE_TYPE" }));
    }
    return callback(null, true);
  },
}).single("file");

export async function previewDelhiveryWalletReportUpload(req, res) {
  try {
    if (!req.file) {
      return res.status(422).json({
        ok: false,
        code: "FILE_REQUIRED",
        persistEnabled: false,
        providerFormatVerified: false,
        posted: false,
      });
    }
    const preview = await previewOfficialWalletReportUpload(req.file, {
      knownAwbs: req.body?.knownAwbs || [],
      knownWalletRefs: req.body?.knownWalletRefs || [],
      adminId: req.admin?.id,
    });
    return res.status(preview.ok ? 200 : 422).json({
      ...preview,
      providerRequest: false,
      providerFormatVerified: false,
      persistEnabled: false,
      posted: false,
    });
  } catch (error) {
    return res.status(422).json({
      ok: false,
      code: error?.code || "WALLET_REPORT_PARSE_FAILED",
      message: error.message,
      persistEnabled: false,
      providerFormatVerified: false,
      posted: false,
    });
  }
}

async function loadInvoiceChargeLines() {
  try {
    const rows = await defaultQuery(
      `SELECT l.id, l.charge_type, l.amount, l.awb_number, i.invoice_reference, i.gst_amount
         FROM delhivery_invoice_charge_lines l
         JOIN delhivery_courier_invoices i ON i.id = l.invoice_id
        ORDER BY l.id DESC
        LIMIT 500`
    );
    return (Array.isArray(rows) ? rows : []).map((row) => ({
      invoiceReference: row.invoice_reference || "",
      chargeType: row.charge_type || "",
      amount: row.amount,
      gst: row.gst_amount,
      awbNumber: row.awb_number || "",
    }));
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.code === "ER_BAD_FIELD_ERROR") return [];
    throw error;
  }
}

async function loadFinanceDashboardData(filter = {}) {
  const [receivables, expenses, wallet, settlements, invoices, official] = await Promise.all([
    listCodReceivables(defaultQuery, filter),
    loadCourierExpenses(filter),
    listWalletTransactions(defaultQuery, filter),
    listSettlementDiscrepancies(defaultQuery),
    loadInvoiceChargeLines(),
    loadOfficialFinanceTotals(defaultQuery, filter),
  ]);
  return { receivables, expenses, wallet, settlements, invoices, official };
}

export async function getDelhiveryFinanceDashboard(req, res) {
  try {
    const data = await loadFinanceDashboardData(req.query || {});
    const dashboard = buildFinanceDashboard({ ...data, env: process.env });
    const discrepancies = sweepFinanceDiscrepancies(data);
    res.json({
      ...dashboard,
      discrepancies,
      receivables: data.receivables,
      expensesRows: data.expenses,
      walletRows: data.wallet,
      providerRequest: false,
      marksPaid: false,
    });
  } catch (error) {
    return financeError(res, error, "Unable to load finance dashboard");
  }
}

export async function exportDelhiveryFinanceDashboard(req, res) {
  try {
    const data = await loadFinanceDashboardData(req.query || {});
    const dashboard = buildFinanceDashboard({ ...data, env: process.env });
    const workbook = new ExcelJS.Workbook();
    const summary = workbook.addWorksheet("Summary");
    summary.addRow(["COD expected", dashboard.cod.expectedCollection]);
    summary.addRow(["COD collected", dashboard.cod.confirmedCollection]);
    summary.addRow(["COD settled", dashboard.cod.settledAmount]);
    summary.addRow(["COD outstanding", dashboard.cod.outstanding]);
    summary.addRow(["Actual courier expense", dashboard.expenses.actual]);
    summary.addRow(["Forward", dashboard.expenses.forward]);
    summary.addRow(["Reverse", dashboard.expenses.reverse]);
    summary.addRow(["RTO", dashboard.expenses.rto]);
    summary.addRow(["GST", dashboard.expenses.gst]);
    const cod = workbook.addWorksheet("COD");
    cod.addRow(["Order", "AWB", "Mode", "Expected", "Collected", "Settled", "Outstanding", "Collection", "Settlement"]);
    for (const row of data.receivables) {
      cod.addRow([row.orderNumber, row.awbNumber, row.paymentMode, row.expectedCollection, row.confirmedCollection, row.settledAmount, row.outstanding, row.collectionStatus, row.settlementStatus]);
    }
    const expenseSheet = workbook.addWorksheet("Expenses");
    expenseSheet.addRow(["AWB", "Order", "Estimated", "Actual", "RTO", "Reverse", "GST", "Invoice"]);
    for (const row of data.expenses) {
      expenseSheet.addRow([row.awbNumber, row.orderNumber, row.estimated, row.actual, row.rto, row.reverse, row.gst, row.invoiceReference]);
    }
    const categorySheet = workbook.addWorksheet("Categories");
    categorySheet.addRow(["Group", "Category", "Amount"]);
    const { expenses: spent, credits, walletMovements, codSettlements } = dashboard.categories;
    for (const [group, label, value] of [
      ["Expense", "Freight", spent.freight],
      ["Expense", "RTO", spent.rto],
      ["Expense", "Reverse", spent.reverse],
      ["Expense", "Other charges", spent.otherCharges],
      ["Expense", "Communication VAS", spent.communicationVas],
      ["Expense", "Protect VAS", spent.protectVas],
      ["Expense", "GST", spent.gst],
      ["Rounding (informational)", "PDF minus CSV total", spent.roundingDifference],
      ["Credit", "Short and excess adjustment", credits.shortExcessAdjustment],
      ["Credit", "Lost shipment commercial credit", credits.lostShipmentCommercial],
      ["Credit", "Unclassified credit", credits.unclassified],
      ["Wallet movement", "Deductions", walletMovements.deductions],
      ["Wallet movement", "Credits", walletMovements.credits],
      ["Wallet movement", "Recharge", walletMovements.recharge],
      ["COD settlement", "Provider remitted", codSettlements.providerRemitted],
      ["COD settlement", "Bank verified", codSettlements.bankVerified],
      ["COD settlement", "Pending reconciliation", codSettlements.pendingReconciliation],
    ]) categorySheet.addRow([group, label, value]);
    if (dashboard.categories.officialScopeNote) categorySheet.addRow(["Note", dashboard.categories.officialScopeNote, ""]);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.setHeader("Content-Disposition", "attachment; filename=delhivery-finance-dashboard.xlsx");
    await workbook.xlsx.write(res);
    res.end();
  } catch (error) {
    return financeError(res, error, "Unable to export finance dashboard");
  }
}

export async function previewDelhiveryBankCreditMatch(req, res) {
  try {
    const preview = previewBankCreditMatch({
      settlements: req.body?.settlements || req.body?.rows || [],
      bankCredits: req.body?.bankCredits || [],
    });
    res.json({ ...preview, providerRequest: false, marksPaid: false });
  } catch (error) {
    res.status(422).json({ message: error.message, code: error.code });
  }
}

const officialFinanceUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: Math.max(FINANCE_FILE_MAX_BYTES, WALLET_REPORT_MAX_BYTES), files: 3, fields: 10, fieldSize: 1024 },
  fileFilter: (_req, file, callback) => {
    if (/\.(csv|pdf|zip|xlsx)$/i.test(String(file?.originalname || ""))) return callback(null, true);
    return callback(Object.assign(new Error("Only .csv, .pdf, .zip and .xlsx files are accepted."), { code: "FILE_TYPE" }));
  },
}).fields(["csv", "pdf", "file", "wallet"].map((name) => ({ name, maxCount: 1 })));

function officialFinanceFailure(code, message) {
  return { ok: false, valid: false, code, message, validationErrors: [{ code, message }], persistEnabled: false, providerFormatVerified: false, posted: false };
}

export function officialFinanceUploadMiddleware(req, res, next) {
  officialFinanceUpload(req, res, (error) => {
    if (!error) return next();
    if (error.code === "LIMIT_FILE_SIZE") return res.status(422).json(officialFinanceFailure("FILE_TOO_LARGE", "Uploaded file is too large."));
    if (error.code === "FILE_TYPE") return res.status(422).json(officialFinanceFailure("FILE_TYPE", error.message));
    return res.status(422).json(officialFinanceFailure("UPLOAD_INVALID", "Upload was not accepted."));
  });
}

export function createOfficialFinanceHandlers({ query = defaultQuery, runInTransaction } = {}) {
  const context = createOfficialFinanceContext(query);
  const persistTransaction = typeof runInTransaction === "function"
    ? runInTransaction
    : (query === defaultQuery ? withAdminTransaction : undefined);
  return {
    async preview(req, res) {
      try {
        const files = Object.fromEntries(Object.entries(req.files || {}).map(([name, list]) => [name, list[0]]));
        const body = req.body || {};
        const metadata = Object.fromEntries(
          ["remittanceId", "remittanceDate", "transactionId", "amount", "providerStatus"].map((key) => [key, body[key]])
        );
        const kind = String(body.kind || "");
        const preview = kind === "wallet_report"
          ? await previewOfficialWalletReportDocument(files, context)
          : await previewOfficialFinanceDocument(kind, files, metadata, context);
        return res.status(preview.ok ? 200 : 422).json(preview);
      } catch {
        return res.status(500).json(officialFinanceFailure("PREVIEW_FAILED", "Unable to preview this finance document."));
      }
    },
    async bankReconciliation(req, res) {
      try {
        const remittance = req.body?.remittance || {};
        let verifiedCredits = [];
        const reference = typeof remittance.remittanceId === "string" ? remittance.remittanceId.trim() : "";
        if (reference) {
          const rows = await query(
            `SELECT e.utr_reference, SUM(e.remittance_amount) AS amount, MIN(e.bank_verified) AS verified
               FROM delhivery_settlement_entries e
               JOIN delhivery_settlement_batches b ON b.id = e.batch_id
              WHERE b.settlement_reference = ?
              GROUP BY e.utr_reference`,
            [reference]
          ).catch((error) => {
            if (error?.code === "ER_NO_SUCH_TABLE" || error?.code === "ER_BAD_FIELD_ERROR") return [];
            throw error;
          });
          verifiedCredits = (rows || []).filter((row) => Number(row.verified) === 1)
            .map((row) => ({ bankReference: row.utr_reference, amount: String(row.amount), verified: true }));
        }
        return res.status(200).json(previewOfficialBankReconciliation(
          { remittance, bankCredits: req.body?.bankCredits },
          { verifiedCredits }
        ));
      } catch (error) {
        if (error?.financeFile) return res.status(422).json(officialFinanceFailure(error.code, error.message));
        return res.status(500).json(officialFinanceFailure("PREVIEW_FAILED", "Unable to check bank credit reconciliation."));
      }
    },
    async importDocument(req, res) {
      try {
        if (req.body?.automatic === true) {
          return res.status(403).json({ ok: false, code: "AUTOMATIC_FINANCE_IMPORT_DISABLED", inserted: 0, persistEnabled: false });
        }
        if (String(req.body?.confirm || "") !== "true") {
          return res.status(422).json(officialFinanceFailure("CONFIRM_REQUIRED", "Confirm import after reviewing the preview."));
        }
        if (!String(req.body?.previewFingerprint || "").trim()) {
          return res.status(422).json(officialFinanceFailure("PREVIEW_FINGERPRINT_REQUIRED", "Confirm import must include the preview fingerprint."));
        }
        const files = Object.fromEntries(Object.entries(req.files || {}).map(([name, list]) => [name, list[0]]));
        const body = req.body || {};
        const metadata = Object.fromEntries(
          ["remittanceId", "remittanceDate", "transactionId", "amount", "providerStatus"].map((key) => [key, body[key]])
        );
        const result = await persistOfficialFinanceDocument(String(body.kind || ""), files, metadata, {
          adminId: req.admin?.id,
          adminRole: req.admin?.role,
          previewFingerprint: body.previewFingerprint,
          requirePreviewFingerprint: true,
          query,
          runInTransaction: persistTransaction,
        });
        return res.status(result.ok ? 200 : 409).json({ ...result, persistEnabled: result.persistEnabled === true, posted: false, changesAccounts: false });
      } catch {
        return res.status(500).json(officialFinanceFailure("IMPORT_FAILED", "Unable to import this finance document."));
      }
    },
    async resolveOverlap(req, res) {
      try {
        const result = await resolveOfficialWalletOverlap(req.body || {}, {
          adminId: req.admin?.id,
          query,
          runInTransaction: persistTransaction,
        });
        return res.status(result.ok ? 200 : 409).json(result);
      } catch {
        return res.status(500).json(officialFinanceFailure("OVERLAP_FAILED", "Unable to resolve this wallet overlap."));
      }
    },
    async imports(req, res) {
      try {
        const listed = await listOfficialFinanceImports(query, req.query || {});
        return res.json({ ...listed, providerRequest: false, persistEnabled: false });
      } catch {
        return res.status(500).json({ message: "Unable to load official finance import history." });
      }
    },
    async exportImports(req, res) {
      try {
        const listed = await listOfficialFinanceImports(query, req.query || {});
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", "attachment; filename=delhivery-official-finance-imports.csv");
        return res.send(exportOfficialFinanceRowsCsv(listed.rows, ["id", "batch_type", "source_filename", "row_count", "accepted_count", "rejected_count", "actor_admin_id", "created_at"]));
      } catch {
        return res.status(500).json({ message: "Unable to export official finance import history." });
      }
    },
    async discrepancies(req, res) {
      try {
        const listed = await listOfficialFinanceDiscrepancies(query, req.query || {});
        return res.json({ ...listed, providerRequest: false, marksPaid: false });
      } catch {
        return res.status(500).json({ message: "Unable to load official finance discrepancies." });
      }
    },
    async exportDiscrepancies(req, res) {
      try {
        const listed = await listOfficialFinanceDiscrepancies(query, req.query || {});
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", "attachment; filename=delhivery-official-finance-discrepancies.csv");
        return res.send(exportOfficialFinanceRowsCsv(listed.rows, ["type", "reference", "awb", "detail", "amount"]));
      } catch {
        return res.status(500).json({ message: "Unable to export official finance discrepancies." });
      }
    },
    async ledger(req, res) {
      try {
        const listed = await loadOfficialLedger(query, req.query || {});
        return res.json({ ...listed, summary: summarizeOfficialLedger(listed.rows), providerRequest: false, posted: false });
      } catch {
        return res.status(500).json({ message: "Unable to load the official courier expense ledger." });
      }
    },
    async exportLedger(req, res) {
      try {
        const listed = await loadOfficialLedger(query, req.query || {});
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", "attachment; filename=delhivery-official-expense-ledger.csv");
        return res.send(exportOfficialLedgerCsv(listed.rows));
      } catch {
        return res.status(500).json({ message: "Unable to export the official courier expense ledger." });
      }
    },
  };
}

const officialFinanceHandlers = createOfficialFinanceHandlers();
export const previewDelhiveryOfficialFinance = officialFinanceHandlers.preview;
export const previewDelhiveryOfficialBankReconciliation = officialFinanceHandlers.bankReconciliation;
export const postDelhiveryOfficialFinanceImport = officialFinanceHandlers.importDocument;
export const postDelhiveryOfficialWalletOverlap = officialFinanceHandlers.resolveOverlap;
export const getDelhiveryOfficialFinanceImports = officialFinanceHandlers.imports;
export const exportDelhiveryOfficialFinanceImports = officialFinanceHandlers.exportImports;
export const getDelhiveryOfficialFinanceDiscrepancies = officialFinanceHandlers.discrepancies;
export const exportDelhiveryOfficialFinanceDiscrepancies = officialFinanceHandlers.exportDiscrepancies;
export const getDelhiveryOfficialFinanceLedger = officialFinanceHandlers.ledger;
export const exportDelhiveryOfficialFinanceLedger = officialFinanceHandlers.exportLedger;

export function createDelhiveryAdminHandlers({
  query = defaultQuery,
  fetchImpl,
  env = process.env,
  cancellationPersistence,
  cancellationTestExecution = false,
  labelTestExecution = false,
  labelPdfContract = null,
  labelStorageAllowlist = [],
  labelLookup,
  labelConnectImpl,
  labelTimeoutMs,
  serviceabilityNow,
} = {}) {
  return {
    status(req, res) {
      res.json(safeStatus(env));
    },
    async serviceability(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      try {
        const result = await checkDelhiveryServiceability(req.body?.pins ?? req.body?.pin, { env, fetchImpl });
        const rows = (result.results || []).map((row) => {
          const pin = evaluateDocumentedPinServiceability(row, { destinationPin: row.pin, paymentMode: req.body?.paymentMode || "" });
          return {
            ...row,
            documentedPinServiceable: row.documentedPinServiceable === true,
            paymentModeSupported: pin.paymentModeSupported ?? "unknown",
            restrictionMetadataUnresolved: row.restrictionMetadataUnresolved === true || row.covidZone === "G",
            routeVerified: false,
            authorizesShipment: false,
            bookingAuthorized: false,
          };
        });
        res.json({ ...result, results: rows, estimate: Boolean(rows.every((row) => row.ok)), mock: Boolean(fetchImpl), providerResponse: undefined });
      } catch (error) {
        res.status(400).json({ message: error.message || "PIN code could not be checked" });
      }
    },
    weight(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const mode = String(req.body?.mode || "surface").toLowerCase() === "express" ? "express" : "surface";
      const divisor = readVolumetricDivisor(env, mode);
      const result = calculateParcelWeight({ ...(req.body || {}), divisor: divisor.ok ? divisor.divisor : "" });
      res.json({ ...result, volumetricDivisorConfigured: divisor.ok, estimate: false });
    },
    async quote(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const quote = await quoteDelhiveryShipping(req.body || {}, { env, fetchImpl });
      const codWarning = ["cod", "partial-cod"].includes(String(req.body?.paymentMode || "").toLowerCase())
        ? "COD amount-dependent charges are not verified. The documented invoice API does not accept an outstanding COD amount."
        : "";
      const reverseWarning = String(req.body?.shipmentType || "").toLowerCase() === "reverse"
        ? "DTO means Deliver to Origin, a customer return estimate. It is not a booked reverse pickup."
        : "";
      res.json({ ...quote, estimate: quote.ok, mock: Boolean(fetchImpl), codWarning, reverseWarning, providerResponse: undefined });
    },
    async preview(req, res) {
      const orderNumber = String(req.query.orderNumber || "").trim();
      const orders = await query(
        `SELECT id, order_number, customer_name, customer_phone, customer_email, street_address, city, state, zip_code,
                payment_method, payment_status, amount_paid, cod_due, shipping_fee, order_status, delivery_method
           FROM orders WHERE order_number = ? LIMIT 1`,
        [orderNumber]
      );
      const order = orders[0];
      if (!order) return res.status(404).json({ message: "Order not found", bookingEnabled: false });
      const settings = await query("SELECT eligible_pins FROM payment_settings WHERE id = 1");
      let serviceability = { ok: false };
      const providerDisabled = readDelhiveryConfig(env).enabled !== true;
      if (providerDisabled) {
        serviceability = {
          ...buildServerMockServiceabilityEvidence({
            destinationPin: order.zip_code,
            originPin: readDelhiveryConfig(env).originPin,
          }),
          documentedPinServiceable: false,
          paymentModeSupported: false,
          restrictionMetadataUnresolved: false,
          covidZone: null,
        };
      } else {
        try {
          const checked = await checkDelhiveryServiceability(order.zip_code, { env, fetchImpl, fresh: true, now: serviceabilityNow });
          const row = checked.results?.[0];
          if (row && row.ok !== false && !row.errorCode) {
            const pinDecision = evaluateDocumentedPinServiceability(row, {
              destinationPin: order.zip_code,
              paymentMode: order.payment_method === "Full Online" ? "prepaid" : "cod",
            });
            serviceability = {
              ok: true,
              checkedAt: row.checkedAt,
              destinationPin: String(row.pin || order.zip_code || "").trim(),
              prepaid: row.prepaid === true,
              cod: row.cod === true,
              embargo: row.embargo === true,
              temporaryRestriction: row.temporaryRestriction === true,
              documentedPinServiceable: row.documentedPinServiceable === true,
              paymentModeSupported: pinDecision.paymentModeSupported === true,
              restrictionMetadataUnresolved: row.restrictionMetadataUnresolved === true || row.covidZone === "G",
              covidZone: row.covidZone,
              routeVerified: false,
              authorizesShipment: false,
            };
          }
        } catch {
          serviceability = { ok: false };
        }
      }
      const bookings = await query(
        `SELECT parcel_reference, booking_status FROM delhivery_shipments WHERE order_id = ? AND booking_status <> 'packing_saved'`,
        [order.id]
      ).catch((error) => {
        if (error?.code === "ER_NO_SUCH_TABLE") return [];
        throw error;
      });
      const attempts = await query(
        "SELECT a.attempt_status FROM delhivery_booking_attempts a JOIN delhivery_shipments s ON s.id = a.shipment_id WHERE s.order_id = ? AND a.attempt_status IN ('reconciliation_required','in_flight')",
        [order.id]
      ).catch((error) => {
        if (error?.code === "ER_NO_SUCH_TABLE") return [];
        throw error;
      });
      const packingRows = await query(
        "SELECT packed_weight_grams, length_cm, width_cm, height_cm FROM delhivery_shipments WHERE order_id = ? AND booking_status = 'packing_saved' ORDER BY id DESC LIMIT 1",
        [order.id]
      ).catch((error) => {
        if (error?.code === "ER_NO_SUCH_TABLE") return [];
        throw error;
      });
      const savedPacking = packingRows[0] || null;
      const requestedMode = String(req.query.mode || "").trim().toLowerCase();
      const parcel = {
        reference: String(req.query.parcel || "1"),
        shippingMode: requestedMode,
        weightGrams: savedPacking?.packed_weight_grams ?? null,
        lengthCm: savedPacking?.length_cm ?? null,
        widthCm: savedPacking?.width_cm ?? null,
        heightCm: savedPacking?.height_cm ?? null,
      };
      const packingChanged = savedPacking && ["weightGrams", "lengthCm", "widthCm", "heightCm"].some((key) => {
        const requested = req.query[key];
        return requested != null && requested !== "" && Number(requested) !== Number(parcel[key]);
      });
      const decision = shipmentEligibility({
        order,
        parcel,
        pickupLocation: readDelhiveryConfig(env).pickupLocation,
        originPin: readDelhiveryConfig(env).originPin,
        eligiblePins: settings[0]?.eligible_pins,
        serviceability,
        bookings,
        attempts,
        requestedCodAmount: req.query.codAmount,
        nowMs: Date.now(),
      });
      const config = readDelhiveryConfig(env);
      const divisor = readVolumetricDivisor(env, parcel.shippingMode);
      const weight = packedCartonChargeableWeight({
        weightGrams: parcel.weightGrams,
        lengthCm: parcel.lengthCm,
        widthCm: parcel.widthCm,
        heightCm: parcel.heightCm,
        divisor: divisor.ok ? divisor.divisor : null,
      });
      const destinationPin = String(order.zip_code || "").trim();
      const liveServiceability = providerDisabled !== true
        && serviceability.mock !== true
        && serviceability.ok === true
        && serviceability.documentedPinServiceable === true
        && String(serviceability.destinationPin || "") === destinationPin;
      let quote = null;
      let reviewError = "";
      if (packingChanged) {
        reviewError = "PACKING_CHANGED";
      } else if (!decision.eligible) {
        reviewError = decision.blocks[0]?.code || "REVIEW_BLOCKED";
      } else if (!liveServiceability) {
        reviewError = "SERVICEABILITY_UNAVAILABLE";
      } else if (!divisor.ok) {
        reviewError = divisor.code;
      } else if (!weight.ok) {
        reviewError = weight.code;
      } else if (typeof fetchImpl === "function" && fetchImpl === globalThis.fetch) {
        reviewError = "QUOTE_TRANSPORT_REQUIRED";
      } else {
        quote = await quoteDelhiveryShipping({
          mode: parcel.shippingMode,
          shipmentType: "forward",
          paymentMode: decision.paymentMode,
          codDue: decision.codAmount,
          destinationPin,
          destinationState: order.state,
          customerShippingCharge: order.shipping_fee,
          chargeableWeightGrams: weight.chargeableWeightGrams,
          parcel: {
            packedDimensions: {
              length: parcel.lengthCm,
              width: parcel.widthCm,
              height: parcel.heightCm,
              unit: "cm",
            },
          },
        }, { env, fetchImpl });
        const matched = shippingQuoteMatches(quote, {
          mode: parcel.shippingMode,
          originPin: config.originPin,
          destinationPin,
          paymentMode: decision.paymentMode,
          chargeableWeightGrams: weight.chargeableWeightGrams,
        });
        if (!matched.ok) reviewError = matched.code;
      }
      const reviewComplete = reviewError === "" && quote?.ok === true;
      const gstAvailable = typeof quote?.gst === "number";
      const collected = order.shipping_fee === null || order.shipping_fee === undefined || order.shipping_fee === ""
        ? null
        : Number(order.shipping_fee);
      res.json({
        orderNumber: order.order_number,
        customerName: order.customer_name,
        mobile: order.customer_phone,
        address: [order.street_address, order.city, order.state, order.zip_code].filter(Boolean).join(", "),
        paymentMode: decision.paymentMode,
        paymentMethod: order.payment_method,
        codAmount: decision.codAmount,
        parcel,
        originPin: config.originPin || null,
        destinationPin,
        shippingMode: parcel.shippingMode || null,
        actualPackedWeightGrams: weight.ok ? weight.actualWeightGrams : null,
        volumetricWeightGrams: weight.ok ? weight.volumetricWeightGrams : null,
        chargeableWeightGrams: weight.ok ? weight.chargeableWeightGrams : null,
        volumetricDivisor: divisor.ok ? divisor.divisor : null,
        serviceability: serviceability.mock === true ? "TEST ONLY" : (serviceability.ok ? "Fresh" : "Unavailable"),
        documentedPinServiceable: serviceability.documentedPinServiceable === true,
        paymentModeSupported: serviceability.paymentModeSupported === true,
        prepaidEligible: decision.paymentMode === "prepaid" && decision.eligible === true,
        codEligible: decision.paymentMode === "cod" && decision.eligible === true,
        restrictionMetadataUnresolved: serviceability.restrictionMetadataUnresolved === true,
        covidZone: serviceability.covidZone || null,
        routeVerified: false,
        deliveryPolicy: {
          geographicPayment: {
            ncrCodEligible: String(order.payment_method || "").includes("COD") ? decision.blocks.every((item) => item.code !== "NCR_COD_REJECTED") : true,
            outsideNcr: String(order.payment_method || "").includes("COD") ? "cod-eligible-only-in-ncr" : "prepaid-only-outside-ncr",
          },
          providerDestinationServiceability: serviceability.mock === true ? "TEST ONLY" : (serviceability.documentedPinServiceable === true ? "documented" : "unresolved"),
          routeEligibility: "unverified",
          shippingRateAvailability: reviewComplete
            ? "Estimated courier charge only. This is not the final billed expense and does not verify a route."
            : "A shipping quote does not prove serviceability.",
          covidZoneUnrestricted: false,
        },
        bookingAuthorized: false,
        estimatedCourierCharge: reviewComplete ? quote.totalAmount : null,
        estimatedCourierCost: reviewComplete ? quote.totalAmount : null,
        gst: gstAvailable ? quote.gst : null,
        gstState: quote?.gstState || "missing",
        customerShippingCollected: Number.isFinite(collected) ? collected : null,
        estimatedShippingExpense: reviewComplete && typeof quote.difference === "number" ? quote.difference : null,
        quotedAt: reviewComplete ? quote.quotedAt : null,
        reviewComplete,
        reviewError,
        reviewMessage: reviewComplete
          ? "Shipping review complete. This estimate is not the final billed courier expense, and booking is not confirmed."
          : (decision.blocks[0]?.message || reviewError || "Shipping review did not complete."),
        bookingReadiness: reviewComplete ? "quote-ready" : "blocked",
        blockingReasons: decision.blocks.map((item) => item.message),
        estimate: reviewComplete,
        warnings: decision.blocks.map((item) => item.message),
        eligible: decision.eligible,
        bookingEnabled: false,
        changesOrder: false,
        finalBilledExpense: null,
      });
    },
    async audit(req, res) {
      const products = await query(
        `SELECT p.id, p.name, p.sku, p.barcode, p.weight, p.weight_unit AS weightUnit, p.dimensions,
                b.name AS brand, c.name AS category
           FROM products p
           LEFT JOIN brands b ON b.id = p.brand_id
           LEFT JOIN categories c ON c.id = p.category_id
          WHERE p.deleted_at IS NULL`
      );
      const variants = await query(
        `SELECT v.id, v.product_id, v.sku, v.barcode, v.weight, v.weight_unit AS weightUnit, v.dimensions,
                p.name AS productName, b.name AS brand, c.name AS category
           FROM product_variants v
           JOIN products p ON p.id = v.product_id
           LEFT JOIN brands b ON b.id = p.brand_id
           LEFT JOIN categories c ON c.id = p.category_id`
      );
      const filtered = filterAuditRows(buildAuditRows(products, variants), { q: req.query.q, issue: req.query.issue });
      const page = Math.max(1, Number(req.query.page) || 1);
      const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 25));
      const start = (page - 1) * limit;
      if (req.query.format === "csv") {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.send(auditCsv(filtered));
        return;
      }
      res.json({ total: filtered.length, page, limit, rows: filtered.slice(start, start + limit) });
    },
    async shipments(req, res) {
      if (rejectInjectedUrl(req.query)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const rows = await query(
        `SELECT s.id, s.order_id AS orderId, s.order_number AS orderNumber, s.parcel_reference AS parcelReference, s.awb_number AS awbNumber,
                s.booking_status AS bookingStatus, s.payment_mode AS paymentMode, s.cod_amount AS codAmount,
                s.shipping_mode AS shippingMode, s.pickup_location AS pickupLocation, s.packed_weight_grams AS packedWeightGrams,
                s.length_cm AS lengthCm, s.width_cm AS widthCm, s.height_cm AS heightCm, s.provider_status AS currentStatus,
                s.updated_at AS lastUpdate, o.customer_name AS customerName, o.zip_code AS destinationPin
           FROM delhivery_shipments s
           JOIN orders o ON o.id = s.order_id
          WHERE (? = '' OR s.order_number LIKE ? OR s.awb_number LIKE ?)
            AND (? = '' OR s.booking_status = ?)
            AND s.booking_status <> 'packing_saved'
          ORDER BY s.id DESC LIMIT 50`,
        [String(req.query.q || ""), `%${req.query.q || ""}%`, `%${req.query.q || ""}%`, String(req.query.status || ""), String(req.query.status || "")]
      );
      res.json({ rows, providerEnabled: false });
    },
    async labelPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter((id) => id > 0) : [];
      const rows = ids.length ? await query(`SELECT id, order_number AS orderNumber, parcel_reference AS parcelReference, awb_number AS awbNumber, booking_status AS bookingStatus, payment_mode AS paymentMode, cod_amount AS codAmount, shipping_mode AS shippingMode, pickup_location AS pickupLocation FROM delhivery_shipments WHERE booking_status <> 'packing_saved' AND id IN (${ids.map(() => "?").join(",")})`, ids) : [];
      if (ids.length && !rows.length) return res.status(400).json({ message: "Packing details cannot generate a label or AWB." });
      res.json({ labels: rows.map((row) => renderTestLabel(row, { printSize: req.body?.printSize || "A4" })), providerRequest: false, changesOrder: false });
    },
    async manifestPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter((id) => id > 0) : [];
      const rows = ids.length ? await query(`SELECT id, order_number AS orderNumber, parcel_reference AS parcelReference, awb_number AS awbNumber, booking_status AS bookingStatus, payment_mode AS paymentMode, cod_amount AS codAmount, shipping_mode AS shippingMode, pickup_location AS pickupLocation, packed_weight_grams AS packedWeightGrams FROM delhivery_shipments WHERE booking_status <> 'packing_saved' AND id IN (${ids.map(() => "?").join(",")})`, ids) : [];
      if (ids.length && !rows.length) return res.status(400).json({ message: "Packing details cannot generate a manifest or shipment." });
      try {
        const manifest = buildInternalManifest(rows, { preparedBy: req.admin?.name || "Admin", reference: "PREVIEW" });
        res.json({ ...manifest, providerRequest: false, changesOrder: false });
      } catch (error) {
        res.status(422).json({ message: error.message, code: error.code, changesOrder: false });
      }
    },
    async pickupPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      // Read-only. Shipment facts come from the database, never from the request body.
      try {
        const result = await previewAdminDelhiveryPickup({
          admin: req.admin,
          body: req.body || {},
        }, { env, query, readConfig: () => readDelhiveryConfig(env) });
        return res.status(result.httpStatus || 500).json(result.body);
      } catch (_error) {
        return res.status(503).json({ ok: false, message: "Pickup eligibility could not be verified.", code: "PICKUP_ELIGIBILITY_UNAVAILABLE", providerRequest: false, pickedUp: false, changesOrder: false });
      }
    },
    async pickupRequest(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted", providerRequest: false, pickedUp: false });
      // Production composition: trusted transaction runner + server-owned provider transport.
      // Scope enforcement lives in runAdminDelhiveryPickup (authorized manifest/shipment/IST window).
      const deps = buildProductionPickupRequestDeps({
        env,
        query,
        runTransaction: createProductionBookingRunTransaction(),
        providerTransport: createServerOwnedProductionFetch(env),
        readConfig: () => readDelhiveryConfig(env),
        pickupExecutionEnabled: isPickupExecutionEnabled(env),
      });
      const result = await runAdminDelhiveryPickup({
        admin: req.admin,
        body: req.body || {},
      }, deps);
      return res.status(result.httpStatus || 500).json(result.body);
    },
    dispatchPrepPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const decision = evaluateDispatchPreparation(req.body || {});
      return res.status(decision.ready ? 200 : 422).json({ ...decision, providerRequest: false });
    },
    async trackingPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const events = Array.isArray(req.body?.events) ? req.body.events : [];
      const applied = applyTrackingEvents([], events.map((event) => ({ ...event, statusType: normalizeStatusType(event.statusType) })));
      const cycle = await runTrackingCycle({ env });
      res.json({ ...applied, mock: true, providerRequest: false, scheduler: cycle, changesOrder: false });
    },
    requireFinance: requireFinanceAccess,
    accountsPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      try {
        const cod = codReceivable(req.body?.cod || {});
        const expense = courierExpense(req.body?.expense || {});
        const imported = previewSettlementImport(req.body?.rows || [], req.body?.knownAwbs || []);
        const reconciliation = previewCodReconciliation(req.body?.reconciliation || req.body?.cod || {});
        const postingPreview = previewFinancePosting(req.body || {}, {
          alreadyPostedRefs: req.body?.alreadyPostedRefs || [],
        });
        const lifecycle = deriveCodLifecycle({
          deliveryStatus: req.body?.deliveryStatus || "Delivered",
          confirmedCollection: req.body?.cod?.collected || "0.00",
          settledAmount: req.body?.cod?.bankVerified === true ? (req.body?.cod?.bankReceipt || "0.00") : "0.00",
          expectedCollection: cod.expectedCollection,
          markCollectedFromDelivery: req.body?.markCollectedFromDelivery === true,
        });
        res.json({
          cod,
          expense,
          imported,
          reconciliation,
          postingPreview,
          lifecycle,
          protectedLive: {
            orderNumber: DELHIVERY_PROTECTED_LIVE_ORDER_NUMBER,
            awb: DELHIVERY_PROTECTED_LIVE_AWB,
            estimateIsNotActual: true,
            observedWalletIsNotActual: true,
          },
          gates: {
            accountsPostingEnabled: DELHIVERY_ACCOUNTS_POSTING_ENABLED === true,
            automaticSettlementImportEnabled: DELHIVERY_AUTOMATIC_SETTLEMENT_IMPORT_ENABLED === true,
          },
          mock: true,
          providerRequest: false,
          changesOrder: false,
          marksPaid: false,
          changesAccounts: false,
          changesInventory: false,
        });
      } catch (error) {
        res.status(422).json({ message: error.message, code: error.code, changesOrder: false, marksPaid: false });
      }
    },
    policyPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      const offer = customerShippingOffer(req.body || {}, env);
      res.json({
        ...offer,
        checkoutEnabled: checkoutEnabled(env),
        checkoutShippingReadiness: describeCheckoutShippingReadiness(env, req.body?.packagingStats || {}),
        providerRequest: false,
        changesOrder: false,
      });
    },
    expenseReport(req, res) {
      res.json({ rows: stateExpenseReport(req.body?.rows || []), mock: true, changesAccounting: false });
    },
    async lifecyclePreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      try {
        const lifecycle = lifecyclePreview(req.body?.lifecycle || {});
        const notification = req.body?.notification ? notificationPreview(req.body.notification) : null;
        let queuedNotification = null;
        if (req.body?.enqueueNotification === true && req.body?.notification) {
          queuedNotification = await enqueueShipmentNotification(req.body.notification, { query: undefined });
        }
        const dueTracking = Array.isArray(req.body?.trackingRows)
          ? selectDueTrackingShipments(req.body.trackingRows, { nowMs: Date.now() })
          : null;
        res.json({
          lifecycle,
          notification,
          queuedNotification,
          dueTracking,
          applied: false,
          sent: false,
          changesOrder: false,
          stockDeducted: false,
          paymentChanged: false,
        });
      } catch (error) {
        res.status(422).json({ message: error.message, code: error.code, changesOrder: false, sent: false });
      }
    },
    accountsCsv(req, res) {
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.send(settlementCsv(Array.isArray(req.body?.rows) ? req.body.rows : []));
    },
    async label(req, res) {
      return downloadLabelWithQuery(query, req, res, {
        env,
        fetchImpl,
        labelTestExecution,
        labelPdfContract,
        labelStorageAllowlist,
        labelLookup,
        labelConnectImpl,
        labelTimeoutMs,
      });
    },
    async tracking(req, res) {
      if (rejectInjectedUrl(req.query) || req.query?.awb) return res.status(400).json({ message: "A client AWB or provider URL is not accepted.", code: "CLIENT_AWB_REJECTED", providerRequest: false });
      const shipment = await loadShipmentIdentity(query, Number(req.params.id));
      if (!shipment) return res.status(404).json({ message: "Shipment was not found.", code: "SHIPMENT_NOT_FOUND", providerRequest: false });
      if (String(shipment.awbNumber || "").startsWith("MOCK-")) {
        return res.json({ orderNumber: shipment.orderNumber, awb: shipment.awbNumber, currentStatus: shipment.providerStatus, lastUpdate: shipment.lastUpdate, timeline: [], mock: true, testOnly: true, providerRequest: false });
      }
      const liveFetchRequested = String(req.query?.live || "").trim() === "1"
        || String(req.query?.mode || "").trim().toLowerCase() === "live";
      let timeline = [];
      if (typeof query === "function") {
        try {
          timeline = await query("SELECT raw_status AS status, status_type AS statusType, scanned_at AS scannedAt, location FROM delhivery_tracking_events WHERE awb_number = ? ORDER BY scanned_at", [shipment.awbNumber]);
        } catch {
          timeline = [];
        }
      }
      if (!liveFetchRequested) {
        return res.json(buildStoredTrackingResponse({ shipment, events: timeline }));
      }
      const result = await requestProviderTracking(shipment, {
        injectedTestExecution: false,
        authorizedExecution: shippingAdministrator(req.admin) && DELHIVERY_TRACKING_EXECUTION_ENABLED === true,
        fetchImpl,
        env,
        previous: { statusType: shipment.providerStatus, scannedAt: shipment.lastUpdate, currentStatus: shipment.providerStatus },
      });
      const status = result.ok ? 200 : result.code === "TRACKING_EXECUTION_DISABLED" ? 409 : 422;
      const stored = buildStoredTrackingResponse({ shipment, events: Array.isArray(result.events) && result.events.length ? result.events : timeline });
      return res.status(status).json({
        ...stored,
        ...result,
        orderNumber: shipment.orderNumber,
        awb: shipment.awbNumber,
        currentStatus: result.rawStatus || stored.currentStatus || "",
        statusType: result.statusType || stored.statusType || "",
        displayStatus: result.displayStatus || stored.displayStatus,
        cancellationConfirmed: false,
        returnCompleted: false,
        lastUpdate: result.scannedAt || stored.lastUpdate || shipment.lastUpdate || "",
        timeline: Array.isArray(result.events) && result.events.length ? result.events : stored.timeline,
        storedTracking: result.ok !== true,
        providerRefresh: result.ok === true,
        reconciliationRequired: stored.reconciliationRequired === true || result.reconciliationRequired === true,
        reviewRequired: stored.reviewRequired === true,
        reversesOrder: false,
        reversesPayment: false,
        reversesInventory: false,
      });
    },
    async cancel(req, res) {
      return handleAuthorizedCancellation(req, res, {
        query,
        env,
        fetchImpl,
        cancellationPersistence,
        cancellationTestExecution,
        mockPolicy: "factory",
      });
    },
    async cancellations(req, res) {
      try {
        const history = await listCancellationAuditHistory(query, {
          shipmentId: req.query?.shipmentId,
          limit: req.query?.limit,
        });
        const status = history.schemaReady === false ? 503 : 200;
        return res.status(status).json({
          ...history,
          cancelled: false,
          refundsPayment: false,
          restoresStock: false,
          acknowledgementIsNotTerminal: true,
        });
      } catch (error) {
        res.status(500).json({ message: "Unable to load cancellation history", providerRequest: false });
      }
    },
    async reverseBookingPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted", providerRequest: false });
      try {
        const preview = await previewAuthorizedReverseBooking({
          returnRequestId: req.body?.returnRequestId,
          orderNumber: req.body?.orderNumber,
          items: req.body?.items,
        }, { query, env, readConfig: () => readDelhiveryConfig(env) });
        return res.status(preview.ok ? 200 : 422).json({
          ...preview,
          providerRequest: false,
          authorizesBooking: false,
          refunded: false,
          stockRestored: false,
        });
      } catch (error) {
        if (error?.code === "ER_NO_SUCH_TABLE" || error?.code === "ER_BAD_FIELD_ERROR") {
          return res.status(503).json({
            message: "Reverse booking storage is not installed. Apply the additive reverse booking migration after approval.",
            code: "REVERSE_SCHEMA_MISSING",
            providerRequest: false,
            refunded: false,
            stockRestored: false,
          });
        }
        return res.status(422).json({ message: error.message, code: error.code, providerRequest: false, refunded: false, stockRestored: false });
      }
    },
    async reverseBooking(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted", providerRequest: false });
      try {
        const result = await executeAuthorizedReverseBooking({
          returnRequestId: req.body?.returnRequestId,
          orderNumber: req.body?.orderNumber,
          items: req.body?.items,
          confirm: req.body?.confirm === true,
          reason: req.body?.reason,
        }, {
          query,
          env,
          adminId: req.admin?.id,
          readConfig: () => readDelhiveryConfig(env),
          runTransaction: createProductionBookingRunTransaction(),
          providerTransport: (() => {
            try {
              return createServerOwnedProductionFetch(env);
            } catch {
              return undefined;
            }
          })(),
        });
        const status = result.ok ? 200 : (result.code === "REVERSE_EXECUTION_DISABLED" ? 403 : result.code === "REVERSE_SCHEMA_MISSING" ? 503 : 409);
        return res.status(status).json(result);
      } catch (error) {
        return res.status(422).json({
          message: error.message,
          code: error.code,
          providerRequest: false,
          refunded: false,
          stockRestored: false,
          pickupRequested: false,
        });
      }
    },
    async returnsPreview(req, res) {
      if (rejectInjectedUrl(req.body)) return res.status(400).json({ message: "A provider URL is not accepted" });
      try {
        // F80 consolidated preview — keeps legacy ndr/reverse/rto/cost keys while adding gates/sections.
        const consolidated = consolidateReturnsPreview(req.body || {});
        const legacyNdr = consolidated.ndr?.ok
          ? {
            ...(consolidated.ndr.payload || {}),
            act: consolidated.ndr.act,
            waybill: consolidated.ndr.payload?.data?.[0]?.waybill || "",
          }
          : null;
        const legacyReverse = reverseEligibility(req.body?.reverse || {});
        const legacyRto = classifyRto(req.body?.tracking || {});
        const legacyCost = returnExpense(req.body?.cost || {});
        res.json({
          ...consolidated,
          ndr: legacyNdr,
          ndrPreview: consolidated.ndr,
          reverse: { ...legacyReverse, ...(consolidated.reverse || {}) },
          rto: consolidated.rto || legacyRto,
          cost: consolidated.cost || legacyCost,
          providerRequest: false,
          stockRestored: false,
          refunded: false,
          changesOrder: false,
          changesPayment: false,
          changesAccounts: false,
        });
      } catch (error) {
        res.status(422).json({ message: error.message, code: error.code, changesOrder: false, stockRestored: false, refunded: false });
      }
    },
  };
}

const handlers = createDelhiveryAdminHandlers();
export const getDelhiveryStatus = handlers.status;
export const checkAdminServiceability = handlers.serviceability;
export const calculateAdminWeight = handlers.weight;
export const quoteAdminShipping = handlers.quote;
export const getShippingDataAudit = handlers.audit;
export const previewDelhiveryBooking = handlers.preview;
export const listDelhiveryShipments = handlers.shipments;
export const previewDelhiveryLabels = handlers.labelPreview;
export const previewDelhiveryManifest = handlers.manifestPreview;
export const previewDelhiveryPickup = handlers.pickupPreview;
export const postPickupRequest = handlers.pickupRequest;
export const previewDelhiveryDispatchPrep = handlers.dispatchPrepPreview;
export const previewDelhiveryTracking = handlers.trackingPreview;
export const previewDelhiveryReturns = handlers.returnsPreview;
export const previewDelhiveryReverseBooking = handlers.reverseBookingPreview;
export const postDelhiveryReverseBooking = handlers.reverseBooking;
export const previewDelhiveryAccounts = handlers.accountsPreview;
export const exportDelhiveryAccounts = handlers.accountsCsv;
export const previewDelhiveryLifecycle = handlers.lifecyclePreview;
export const previewDelhiveryPolicy = handlers.policyPreview;
export const reportDelhiveryExpenses = handlers.expenseReport;

/**
 * F76 — List shipment notification outbox rows (no credentials, no send).
 */
export async function listDelhiveryNotifications(req, res) {
  try {
    const repository = createNotificationOutboxRepository(defaultQuery);
    const rows = await repository.list({
      channel: req.query?.channel,
      status: req.query?.status,
      q: req.query?.q || req.query?.orderNumber,
      limit: req.query?.limit,
    });
    res.json({
      rows,
      gates: describeNotificationEffectiveGates(process.env),
      gateClosure: describeNotificationGateClosure(),
      readiness: createShipmentNotificationAdapters({ env: process.env }).describeReadiness(),
      providerAcceptanceNote: "Sent means the provider accepted the request. Delivery to the customer inbox/handset is not confirmed here.",
      credentialsExposed: false,
      providerRequest: false,
      sent: false,
    });
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") {
      return res.status(503).json({
        message: "Notification outbox storage is not installed.",
        code: "NOTIFICATION_OUTBOX_MISSING",
        providerRequest: false,
      });
    }
    res.status(500).json({ message: "Unable to load notifications", providerRequest: false });
  }
}

/**
 * F76 — Authorized manual retry. Refuses quota-blocked rows. Never sends inline.
 */
export async function postRetryDelhiveryNotification(req, res) {
  try {
    if (!shippingAdministrator(req.admin)) {
      return res.status(403).json({
        message: "Shipping administrator access is required to retry notifications.",
        code: "NOTIFICATION_RETRY_UNAUTHORIZED",
        retried: false,
        sent: false,
      });
    }
    const repository = createNotificationOutboxRepository(defaultQuery);
    const result = await repository.authorizeManualRetry(Number(req.params.id), {
      adminAuthorized: true,
      forceQuotaRetry: String(req.body?.forceQuotaRetry || "").toLowerCase() === "true",
    });
    const status = result.ok ? 200 : (result.code === "NOTIFICATION_NOT_FOUND" ? 404 : 409);
    res.status(status).json({
      ...result,
      sent: false,
      providerRequest: false,
      reversesBooking: false,
      changesOrder: false,
    });
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE") {
      return res.status(503).json({
        message: "Notification outbox storage is not installed.",
        code: "NOTIFICATION_OUTBOX_MISSING",
        retried: false,
        sent: false,
      });
    }
    res.status(500).json({ message: "Unable to retry notification", retried: false, sent: false });
  }
}

/** Dry helper for tests: booking success enqueue stays gated off. */
export async function enqueueNotificationsAfterVerifiedBooking(input = {}, deps = {}) {
  return enqueueVerifiedShipmentNotifications({
    bookingSucceeded: true,
    lifecycleEvent: "shipment_booked",
    verifiedLive: true,
    mock: false,
    ...input,
  }, deps);
}
