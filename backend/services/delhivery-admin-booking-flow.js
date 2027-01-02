/**
 * Delhivery B2 admin booking orchestrator.
 * Importing this module does not open sockets, load credentials, connect to a database,
 * or call Delhivery. All I/O goes through injected dependencies.
 */

import {
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_PRODUCTION_PILOT_ENABLED,
  DELHIVERY_STAGING_BOOKING_ENABLED,
  STAGING_TEST_BOOKING_REFERENCE,
  STAGING_TEST_ORDER_NUMBER,
  attemptDelhiveryBooking,
  assertControlledProductionOrder,
  assertLiveBookingApproved,
  assertProviderRouteAuthorization,
  assertStagingBookingApproved,
  dispatchPreparedLiveBooking,
  dispatchPreparedStagingBooking,
  ISOLATED_FAKE_BOOKING,
  issueDispatchGrant,
  productionProcessRuntime,
  isAllEligibleOrdersBookingEnabled,
  isBookingGateClosed,
  isMockAwb,
  prepareLiveShipmentPayload,
  validateBookingMode,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
} from "./delhivery-live-booking-adapter.js";
import {
  approvedDelhiveryUrl,
  DELHIVERY_PRODUCTION_ORIGIN,
  DELHIVERY_STAGING_ORIGIN,
  readDelhiveryConfig,
} from "./delhivery-client.js";
import {
  checkDelhiveryServiceability,
  normalizeIndianPin,
  PINCODE_PATH,
  registeredPickupFacilityMatches,
} from "./delhivery-serviceability.js";
import { SERVICEABILITY_MAX_AGE_MS, shipmentEligibility } from "./shipment-eligibility.js";
import { packedCartonChargeableWeight, quoteDelhiveryShipping, shippingQuoteMatches } from "./delhivery-shipping-cost.js";
import { readVolumetricDivisor } from "./shipping-weight.js";
import { assertSavedManualPacking } from "./order-packing.js";
import https from "node:https";

function clean(value) {
  return String(value ?? "").trim();
}

function privileged(admin) {
  return ["super admin", "technical developer"].includes(clean(admin?.role).toLowerCase());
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

function requirePositiveId(value, code) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    const error = new Error(code);
    error.code = code;
    throw error;
  }
  return number;
}

/**
 * Cleanup a pooled connection. Uncertain transaction state prefers destroy when available
 * (same pattern used elsewhere in this codebase) so the connection is not returned as clean.
 * Does not import db. Real driver semantics remain NOT VERIFIED.
 */
function cleanupMysqlStyleConnection(connection, { uncertain = false } = {}) {
  const outcome = {
    mode: "none",
    ok: true,
    uncertainWithoutDestroy: false,
    connectionUnreleased: false,
    cleanupError: null,
  };
  try {
    if (uncertain) {
      if (typeof connection.destroy === "function") {
        connection.destroy();
        outcome.mode = "destroy";
        return outcome;
      }
      outcome.uncertainWithoutDestroy = true;
      outcome.connectionUnreleased = true;
      outcome.ok = false;
      outcome.cleanupError = new Error("Uncertain connection could not be discarded.");
      outcome.mode = "discard-unavailable";
      return outcome;
    }
    if (typeof connection.release === "function") {
      connection.release();
      outcome.mode = "release";
      return outcome;
    }
    return outcome;
  } catch (cleanupError) {
    outcome.ok = false;
    outcome.cleanupError = cleanupError instanceof Error ? cleanupError : new Error(String(cleanupError));
    if (uncertain) {
      outcome.mode = typeof connection.destroy === "function" ? "destroy" : "discard-unavailable";
      outcome.connectionUnreleased = true;
      outcome.uncertainWithoutDestroy = typeof connection.destroy !== "function";
    } else {
      outcome.mode = "release";
    }
    return outcome;
  }
}

function annotateCleanup(target, cleanup) {
  if (!target || typeof target !== "object" || !cleanup) return target;
  if (cleanup.mode && cleanup.mode !== "none") target.connectionCleanupMode = cleanup.mode;
  if (cleanup.uncertainWithoutDestroy) target.uncertainWithoutDestroy = true;
  if (cleanup.connectionUnreleased) target.connectionUnreleased = true;
  if (!cleanup.ok) {
    target.cleanupFailed = true;
    target.cleanupErrorMessage = clean(cleanup.cleanupError?.message) || "Connection cleanup failed.";
  }
  return target;
}

/**
 * Pure callback-style transaction control used by production booking-save.
 * Does not import db or env. Callers inject getConnection.
 *
 * Outcome classes:
 * - begin/connection failure before work
 * - work failure with confirmed rollback
 * - work failure with failed/unconfirmed rollback (indeterminate)
 * - commit failure / lost acknowledgement (ambiguous)
 * - confirmed commit (cleanup failure does not undo commit)
 */
export function runMysqlStyleTransaction(getConnection, work) {
  if (typeof getConnection !== "function") {
    return Promise.reject(Object.assign(new Error("Connection factory is required."), { code: "CONNECTION_FACTORY_REQUIRED" }));
  }
  if (typeof work !== "function") {
    return Promise.reject(Object.assign(new Error("Transaction work is required."), { code: "TRANSACTION_WORK_REQUIRED" }));
  }

  return new Promise((resolve, reject) => {
    getConnection((error, connection) => {
      if (error) return reject(error);
      if (!connection || typeof connection.beginTransaction !== "function") {
        return reject(Object.assign(new Error("Invalid database connection."), { code: "CONNECTION_INVALID" }));
      }
      connection.beginTransaction((beginError) => {
        if (beginError) {
          const cleanup = cleanupMysqlStyleConnection(connection, { uncertain: true });
          annotateCleanup(beginError, cleanup);
          return reject(beginError);
        }
        Promise.resolve()
          .then(() => work(connection))
          .then((result) => {
            connection.commit((commitError) => {
              if (commitError) {
                const wrapped = commitError instanceof Error ? commitError : new Error(String(commitError));
                wrapped.code = wrapped.code || "COMMIT_FAILED";
                wrapped.commitAmbiguous = true;
                wrapped.persistenceIndeterminate = true;
                const cleanup = cleanupMysqlStyleConnection(connection, { uncertain: true });
                annotateCleanup(wrapped, cleanup);
                reject(wrapped);
                return;
              }
              const cleanup = cleanupMysqlStyleConnection(connection, { uncertain: false });
              if (result != null && typeof result === "object") {
                annotateCleanup(result, cleanup);
                resolve(result);
                return;
              }
              if (!cleanup.ok) {
                const envelope = {
                  value: result,
                  commitConfirmed: true,
                  cleanupFailed: true,
                  cleanupErrorMessage: clean(cleanup.cleanupError?.message) || "Connection cleanup failed.",
                  connectionCleanupMode: cleanup.mode,
                };
                resolve(envelope);
                return;
              }
              resolve(result);
            });
          })
          .catch((workError) => {
            const original = workError && typeof workError === "object"
              ? workError
              : Object.assign(new Error(String(workError)), { code: "TRANSACTION_WORK_FAILED" });
            connection.rollback((rollbackError) => {
              if (rollbackError) {
                original.rollbackFailed = true;
                original.rollbackConfirmed = false;
                original.persistenceIndeterminate = true;
                original.code = original.code || "ROLLBACK_FAILED";
                const cleanup = cleanupMysqlStyleConnection(connection, { uncertain: true });
                annotateCleanup(original, cleanup);
                reject(original);
                return;
              }
              original.rollbackFailed = false;
              original.rollbackConfirmed = true;
              const cleanup = cleanupMysqlStyleConnection(connection, { uncertain: false });
              annotateCleanup(original, cleanup);
              reject(original);
            });
          });
      });
    });
  });
}

function isIndeterminatePersistenceError(error) {
  if (!error || typeof error !== "object") return false;
  if (error.commitAmbiguous === true) return true;
  if (error.rollbackFailed === true) return true;
  if (error.persistenceIndeterminate === true) return true;
  const code = clean(error.code);
  return code === "COMMIT_FAILED" || code === "ROLLBACK_FAILED" || code === "COMMIT_AMBIGUOUS" || code === "PERSISTENCE_INDETERMINATE";
}

function indeterminatePersistenceResult({ mockBooking, message, code = "PERSISTENCE_INDETERMINATE", reconciliationPersistFailed = false }) {
  return {
    ok: false,
    httpStatus: 409,
    bookingStatus: null,
    awbNumber: null,
    providerRequest: false,
    code,
    message: message || "Booking persistence outcome is indeterminate.",
    duplicateProtectionRetained: true,
    retried: false,
    mock: Boolean(mockBooking),
    persistenceOutcome: "indeterminate",
    reconciliationPersistFailed: Boolean(reconciliationPersistFailed),
  };
}

export function evaluateAdminShippingAccess(admin) {
  if (!admin) {
    return { ok: false, httpStatus: 401, message: "Admin login required" };
  }
  const permissions = Array.isArray(admin.permissions) ? admin.permissions : [];
  if (!privileged(admin) && !permissions.includes("shipping")) {
    return { ok: false, httpStatus: 403, message: "You do not have permission to access this module" };
  }
  return { ok: true, httpStatus: 200, message: "" };
}

export function resolveBookingModeFromAdminBody(body = {}) {
  if (body?.mock != null && typeof body.mock === "object") {
    if (body.live === true || body.liveEnabled === true || body.activate === true || body.forceLive === true || body.bookingMode === "live") {
      return { ok: false, mode: "", code: "BOOKING_MODE_AMBIGUOUS", message: "Mock and live booking requests cannot be combined." };
    }
    return { ok: true, mode: "mock", code: "", message: "" };
  }
  if (body?.bookingMode != null) {
    return validateBookingMode(body.bookingMode);
  }
  if (body?.live === true || body?.liveEnabled === true || body?.activate === true || body?.forceLive === true || body?.liveRequested === true) {
    return { ok: true, mode: "live", code: "", message: "" };
  }
  if (body && (Object.prototype.hasOwnProperty.call(body, "orderNumber") || Object.prototype.hasOwnProperty.call(body, "mode"))) {
    return { ok: true, mode: "live", code: "", message: "" };
  }
  return { ok: false, mode: "", code: "BOOKING_MODE_MISSING", message: "Booking mode is required." };
}

export function buildServerMockServiceabilityEvidence({ nowMs = Date.now(), destinationPin = "", originPin = "" } = {}) {
  return Object.freeze({
    serverOwned: true,
    mock: true,
    ok: true,
    prepaid: true,
    cod: true,
    embargo: false,
    temporaryRestriction: false,
    checkedAt: new Date(nowMs).toISOString(),
    destinationPin: clean(destinationPin),
    originPin: clean(originPin),
    source: "server-mock",
  });
}

/**
 * Accept only injected server-owned evidence. Client body serviceability is never authoritative.
 */
export function assertServerOwnedServiceability(evidence, context = {}) {
  const bookingMode = clean(context.bookingMode).toLowerCase();
  const nowMs = Number(context.nowMs);
  if (!Number.isFinite(nowMs)) {
    return { ok: false, code: "SERVICEABILITY_CLOCK_INVALID", message: "A valid serviceability clock is required." };
  }
  if (!evidence || typeof evidence !== "object") {
    return { ok: false, code: "SERVICEABILITY_UNAVAILABLE", message: "Server-owned serviceability evidence is required." };
  }
  if (evidence.serverOwned !== true) {
    return { ok: false, code: "SERVICEABILITY_UNTRUSTED", message: "Client-provided serviceability cannot authorize booking." };
  }
  if (bookingMode === "live" && evidence.mock === true) {
    return { ok: false, code: "SERVICEABILITY_MOCK_FORBIDDEN", message: "Mock serviceability cannot authorize live booking." };
  }
  if (bookingMode === "mock" && evidence.mock !== true) {
    return { ok: false, code: "SERVICEABILITY_UNAVAILABLE", message: "Mock booking requires server-owned mock serviceability evidence." };
  }
  if (evidence.checkedAt == null || clean(evidence.checkedAt) === "") {
    return { ok: false, code: "SERVICEABILITY_TIMESTAMP_MISSING", message: "Serviceability timestamp is required." };
  }
  const checkedAt = Date.parse(evidence.checkedAt);
  if (!Number.isFinite(checkedAt)) {
    return { ok: false, code: "SERVICEABILITY_TIMESTAMP_INVALID", message: "Serviceability timestamp is invalid." };
  }
  const age = nowMs - checkedAt;
  if (age < 0) {
    return { ok: false, code: "SERVICEABILITY_FUTURE", message: "Future serviceability evidence is not accepted." };
  }
  if (age > SERVICEABILITY_MAX_AGE_MS) {
    return { ok: false, code: "SERVICEABILITY_STALE", message: "Serviceability evidence is stale." };
  }
  if (evidence.ok !== true) {
    return { ok: false, code: "SERVICEABILITY_UNAVAILABLE", message: "A fresh Delhivery serviceability result is required." };
  }

  const expectedDest = normalizeIndianPin(context.destinationPin);
  const expectedOrigin = normalizeIndianPin(context.originPin);
  if (expectedDest.error) {
    return { ok: false, code: "SERVICEABILITY_DEST_PIN_REQUIRED", message: "A valid destination PIN is required for serviceability binding." };
  }
  if (expectedOrigin.error) {
    return { ok: false, code: "SERVICEABILITY_ORIGIN_PIN_REQUIRED", message: "A valid origin PIN is required for serviceability binding." };
  }
  const evidenceDest = normalizeIndianPin(evidence.destinationPin);
  const evidenceOrigin = normalizeIndianPin(evidence.originPin);
  if (evidenceDest.error) {
    return { ok: false, code: "SERVICEABILITY_DEST_PIN_MISSING", message: "Serviceability destination PIN evidence is required." };
  }
  if (evidenceOrigin.error) {
    return { ok: false, code: "SERVICEABILITY_ORIGIN_PIN_MISSING", message: "Serviceability origin PIN evidence is required." };
  }
  if (evidenceDest.pin !== expectedDest.pin || evidenceOrigin.pin !== expectedOrigin.pin) {
    return { ok: false, code: "SERVICEABILITY_MISMATCH", message: "Serviceability PIN evidence does not match the shipment." };
  }
  return { ok: true, code: "", message: "" };
}

function explicitBooleanFlag(value) {
  if (value === true || value === false) return value;
  return null;
}

function explicitNoRestriction(value) {
  if (value === false) return true;
  const normalized = clean(value).toUpperCase();
  return normalized === "N" || normalized === "NO" || normalized === "FALSE";
}

export function classifyAuthoritativePaymentMode(order = {}) {
  const method = clean(order.payment_method || order.paymentMethod);
  const paymentStatus = clean(order.payment_status || order.paymentStatus).toLowerCase();
  if (method === "Full Online") {
    return { ok: paymentStatus === "paid", paymentMode: "prepaid", code: paymentStatus === "authorized" ? "AUTHORIZED_PAYMENT_UNCONFIRMED" : paymentStatus === "paid" ? "" : "PREPAID_UNCONFIRMED" };
  }
  if (method === "Full COD") {
    return { ok: true, paymentMode: "cod", code: "" };
  }
  if (method === "Partial COD") {
    const amountPaid = Number(order.amount_paid ?? order.amountPaid);
    const captured = Number.isFinite(amountPaid) && amountPaid > 0 && (paymentStatus === "paid" || paymentStatus === "partially paid");
    return {
      ok: captured && paymentStatus !== "authorized",
      paymentMode: "cod",
      code: paymentStatus === "authorized" ? "AUTHORIZED_ADVANCE_UNCONFIRMED" : captured ? "" : "ADVANCE_MISSING",
    };
  }
  return { ok: false, paymentMode: "", code: "PAYMENT_UNSUPPORTED" };
}

export function mapDelhiveryServiceabilityRowToEvidence(row, context = {}) {
  const destination = normalizeIndianPin(context.destinationPin);
  const origin = normalizeIndianPin(context.originPin);
  const pickupLocation = clean(context.pickupLocation);
  const paymentMode = clean(context.paymentMode).toLowerCase();
  if (destination.error) {
    return { ok: false, code: "SERVICEABILITY_DEST_PIN_REQUIRED", evidence: null };
  }
  if (origin.error || !pickupLocation) {
    return { ok: false, code: "SERVICEABILITY_ORIGIN_PIN_REQUIRED", evidence: null };
  }
  if (!row || typeof row !== "object") {
    return { ok: false, code: "SERVICEABILITY_UNAVAILABLE", evidence: null };
  }
  if (row.ok !== true) {
    return { ok: false, code: clean(row.errorCode) || "SERVICEABILITY_UNAVAILABLE", evidence: null };
  }
  if (row.found !== true || row.serviceable !== true) {
    return { ok: false, code: "SERVICEABILITY_PIN_UNSUPPORTED", evidence: null };
  }
  const rowPin = normalizeIndianPin(row.pin);
  if (rowPin.error || rowPin.pin !== destination.pin) {
    return { ok: false, code: "SERVICEABILITY_MISMATCH", evidence: null };
  }
  const prepaid = explicitBooleanFlag(row.prepaid);
  const cod = explicitBooleanFlag(row.cod);
  if (prepaid == null || cod == null) {
    return { ok: false, code: "SERVICEABILITY_FLAG_AMBIGUOUS", evidence: null };
  }
  if (paymentMode === "prepaid" && prepaid !== true) {
    return { ok: false, code: "SERVICEABILITY_PREPAID_UNSUPPORTED", evidence: null };
  }
  if (paymentMode === "cod" && cod !== true) {
    return { ok: false, code: "SERVICEABILITY_COD_UNSUPPORTED", evidence: null };
  }
  if (paymentMode !== "prepaid" && paymentMode !== "cod") {
    return { ok: false, code: "PAYMENT_UNSUPPORTED", evidence: null };
  }
  const restriction = evaluateDocumentedServiceabilityRestrictions(row);
  if (!restriction.ok) return restriction;
  const checkedAt = clean(row.checkedAt);
  if (!checkedAt || !Number.isFinite(Date.parse(checkedAt))) {
    return { ok: false, code: "SERVICEABILITY_TIMESTAMP_INVALID", evidence: null };
  }
  const evidence = Object.freeze({
    serverOwned: true,
    mock: false,
    ok: true,
    prepaid,
    cod,
    embargo: row.embargo === false ? false : row.embargo === true ? true : "missing",
    embargoState: clean(row.embargoState) || (row.embargo === false ? "explicit" : "missing"),
    remarks: clean(row.remarks),
    remarksState: clean(row.remarksState),
    remarksIndicateServiceable: row.remarksIndicateServiceable === true,
    remarksIndicateEmbargo: row.remarksIndicateEmbargo === true,
    temporaryRestriction: explicitNoRestriction(row.temporaryRestriction) ? false : (clean(row.covidZoneState) || "missing"),
    covidZone: row.covidZone ?? null,
    covidZoneDocumented: false,
    covidZoneUnrestricted: false,
    documentedPinDecision: clean(row.documentedPinDecision) || "serviceable",
    checkedAt,
    destinationPin: destination.pin,
    originPin: origin.pin,
    pickupLocation,
    paymentMode,
    source: "delhivery-pin-api",
    fromCache: row.fromCache === true,
    authorizesShipment: false,
    routeVerified: false,
    environment: clean(row.environment),
  });
  return { ok: true, code: "", evidence };
}

export const STAGING_DATABASE_HOST = "127.0.0.1";
export const STAGING_DATABASE_PORT = 3306;
export const STAGING_DATABASE_NAME = "goldencreation_delhivery_staging";
export const STAGING_DATABASE_USER = "gc_delhivery_staging_user@127.0.0.1";
export const STAGING_ORDER_ID = 3;
export const STAGING_PACKING = Object.freeze({
  packed_weight_grams: 500,
  length_cm: 40,
  width_cm: 30,
  height_cm: 20,
});

export function assertIsolatedStagingDatabaseIdentity(identity, binding = {}) {
  if (!identity || typeof identity !== "object" || identity.verified !== true) {
    return { ok: false, code: "STAGING_DATABASE_IDENTITY_REQUIRED", message: "Isolated staging database identity is required." };
  }
  const databaseName = clean(identity.databaseName);
  const authenticatedUser = clean(identity.authenticatedUser);
  const host = clean(identity.host);
  const port = Number(identity.port);
  const serverPort = Number(identity.serverPort);
  const connectionId = clean(identity.connectionId);
  if (!databaseName || !authenticatedUser || !host || !connectionId) {
    return { ok: false, code: "STAGING_DATABASE_IDENTITY_REQUIRED", message: "Isolated staging database identity is required." };
  }
  if (identity.production === true || databaseName === "goldencreation_db" || databaseName === "lekhanmart") {
    return { ok: false, code: "STAGING_DATABASE_NOT_ISOLATED", message: "Production database identity cannot authorize staging booking." };
  }
  if (
    databaseName !== STAGING_DATABASE_NAME
    || authenticatedUser !== STAGING_DATABASE_USER
    || host !== STAGING_DATABASE_HOST
    || port !== STAGING_DATABASE_PORT
    || serverPort !== STAGING_DATABASE_PORT
  ) {
    return { ok: false, code: "STAGING_DATABASE_IDENTITY_MISMATCH", message: "Staging database identity does not match the approved connection." };
  }
  if (binding.connectionId && clean(binding.connectionId) !== connectionId) {
    return { ok: false, code: "STAGING_DATABASE_IDENTITY_DETACHED", message: "Staging database identity is not bound to the active connection." };
  }
  if (identity.stale === true || identity.uncertain === true) {
    return { ok: false, code: "STAGING_DATABASE_IDENTITY_UNCERTAIN", message: "Staging database identity is uncertain." };
  }
  return { ok: true, code: "", message: "", databaseName, authenticatedUser, connectionId };
}

export function assertApprovedStagingOrder(order = {}) {
  const orderNumber = clean(order.order_number || order.orderNumber);
  const orderId = Number(order.id);
  if (orderNumber !== STAGING_TEST_ORDER_NUMBER || orderId !== STAGING_ORDER_ID) {
    return { ok: false, code: "STAGING_ORDER_NOT_APPROVED", message: "Only the approved synthetic staging order may be booked." };
  }
  return { ok: true, code: "", message: "", orderNumber, orderId, bookingReference: STAGING_TEST_BOOKING_REFERENCE };
}

export function assertApprovedStagingPacking(packing = {}) {
  const weight = Number(packing.packed_weight_grams);
  const length = Number(packing.length_cm);
  const width = Number(packing.width_cm);
  const height = Number(packing.height_cm);
  if (
    weight !== STAGING_PACKING.packed_weight_grams
    || length !== STAGING_PACKING.length_cm
    || width !== STAGING_PACKING.width_cm
    || height !== STAGING_PACKING.height_cm
  ) {
    return { ok: false, code: "STAGING_PACKING_MISMATCH", message: "Staging packing must use the approved weight and dimensions." };
  }
  return { ok: true, code: "", message: "" };
}

export function assertStagingOnlyDelhiveryConfig(env) {
  if (!env || typeof env !== "object") {
    return { ok: false, code: "DELHIVERY_ENV_INVALID", origin: "" };
  }
  const environment = clean(env.DELHIVERY_ENV).toLowerCase();
  if (environment !== "staging") {
    return { ok: false, code: environment ? "DELHIVERY_STAGING_REQUIRED" : "DELHIVERY_ENV_INVALID", origin: "" };
  }
  try {
    const config = readDelhiveryConfig(env);
    const origin = approvedDelhiveryUrl(config);
    if (origin.origin !== DELHIVERY_STAGING_ORIGIN || origin.protocol !== "https:") {
      return { ok: false, code: "DELHIVERY_HOST_INVALID", origin: origin.origin };
    }
    if (!clean(config.stagingToken)) {
      return { ok: false, code: "DELHIVERY_STAGING_TOKEN_MISSING", origin: origin.origin };
    }
    if (clean(config.stagingToken) && clean(config.productionToken) && config.stagingToken === config.productionToken) {
      return { ok: false, code: "DELHIVERY_TOKEN_DUPLICATED", origin: origin.origin };
    }
    return { ok: true, code: "", origin: origin.origin, tokenScope: "staging" };
  } catch (error) {
    return { ok: false, code: clean(error?.code) || "DELHIVERY_HOST_INVALID", origin: "" };
  }
}

export function createStagingOnlyTransport(fetchImpl, env) {
  const staging = assertStagingOnlyDelhiveryConfig(env);
  if (!staging.ok) {
    const error = new Error("Staging-only Delhivery configuration is required.");
    error.code = staging.code;
    throw error;
  }
  if (typeof fetchImpl !== "function" || fetchImpl === globalThis.fetch) {
    const error = new Error("Injected provider transport is required.");
    error.code = "TRANSPORT_INVALID";
    throw error;
  }
  return async (url, options = {}) => {
    const target = new URL(String(url));
    if (target.protocol !== "https:" || target.origin !== DELHIVERY_STAGING_ORIGIN || target.origin === DELHIVERY_PRODUCTION_ORIGIN) {
      const error = new Error("Delhivery transport destination is not the approved staging host.");
      error.code = "DELHIVERY_HOST_INVALID";
      throw error;
    }
    if (options.redirect && options.redirect !== "error") {
      const error = new Error("Cross-origin redirects are not allowed.");
      error.code = "DELHIVERY_REDIRECT_BLOCKED";
      throw error;
    }
    const response = await fetchImpl(target, { ...options, redirect: "error" });
    if (response?.url) {
      const finalUrl = new URL(String(response.url));
      if (finalUrl.origin !== DELHIVERY_STAGING_ORIGIN) {
        const error = new Error("Delhivery response left the approved staging host.");
        error.code = "DELHIVERY_REDIRECT_BLOCKED";
        throw error;
      }
    }
    return response;
  };
}

export function assertProductionOnlyDelhiveryConfig(env) {
  const config = readDelhiveryConfig(env);
  if (clean(config.environment).toLowerCase() !== "production") {
    return { ok: false, code: "DELHIVERY_PRODUCTION_REQUIRED", origin: "" };
  }
  try {
    const origin = approvedDelhiveryUrl(config);
    if (origin.origin !== DELHIVERY_PRODUCTION_ORIGIN || origin.protocol !== "https:") {
      return { ok: false, code: "DELHIVERY_HOST_INVALID", origin: origin.origin };
    }
    if (!clean(config.productionToken)) {
      return { ok: false, code: "DELHIVERY_PRODUCTION_TOKEN_MISSING", origin: origin.origin };
    }
    if (clean(config.stagingToken) && clean(config.productionToken) && config.stagingToken === config.productionToken) {
      return { ok: false, code: "DELHIVERY_TOKEN_DUPLICATED", origin: origin.origin };
    }
    return { ok: true, code: "", origin: origin.origin, tokenScope: "production" };
  } catch (error) {
    return { ok: false, code: clean(error?.code) || "DELHIVERY_HOST_INVALID", origin: "" };
  }
}

export function createProductionOnlyTransport(fetchImpl, env) {
  const production = assertProductionOnlyDelhiveryConfig(env);
  if (!production.ok) {
    const error = new Error("Production-only Delhivery configuration is required.");
    error.code = production.code;
    throw error;
  }
  if (typeof fetchImpl !== "function" || fetchImpl === globalThis.fetch) {
    const error = new Error("Injected provider transport is required.");
    error.code = "TRANSPORT_INVALID";
    throw error;
  }
  return async (url, options = {}) => {
    const target = new URL(String(url));
    if (target.protocol !== "https:" || target.origin !== DELHIVERY_PRODUCTION_ORIGIN || target.origin === DELHIVERY_STAGING_ORIGIN) {
      const error = new Error("Delhivery transport destination is not the approved production host.");
      error.code = "DELHIVERY_HOST_INVALID";
      throw error;
    }
    if (options.redirect && options.redirect !== "error") {
      const error = new Error("Cross-origin redirects are not allowed.");
      error.code = "DELHIVERY_REDIRECT_BLOCKED";
      throw error;
    }
    const response = await fetchImpl(target, { ...options, redirect: "error" });
    if (response?.url) {
      const finalUrl = new URL(String(response.url));
      if (finalUrl.origin !== DELHIVERY_PRODUCTION_ORIGIN) {
        const error = new Error("Delhivery response left the approved production host.");
        error.code = "DELHIVERY_REDIRECT_BLOCKED";
        throw error;
      }
    }
    return response;
  };
}

export function createServerOwnedProductionFetch(env) {
  const production = assertProductionOnlyDelhiveryConfig(env);
  if (!production.ok) {
    const error = new Error("Production Delhivery configuration is required.");
    error.code = production.code;
    throw error;
  }
  const timeoutMs = readDelhiveryConfig(env).timeoutMs;
  return function serverOwnedProductionFetch(url, options = {}) {
    const target = new URL(String(url));
    if (target.protocol !== "https:" || target.origin !== DELHIVERY_PRODUCTION_ORIGIN) {
      const error = new Error("Delhivery transport destination is not the approved production host.");
      error.code = "DELHIVERY_HOST_INVALID";
      throw error;
    }
    if (clean(options.redirect) && clean(options.redirect) !== "error") {
      const error = new Error("Redirects are not allowed.");
      error.code = "DELHIVERY_REDIRECT_BLOCKED";
      throw error;
    }
    return new Promise((resolve, reject) => {
      const request = https.request({
        protocol: "https:",
        hostname: target.hostname,
        port: 443,
        path: `${target.pathname}${target.search}`,
        method: options.method || "GET",
        headers: options.headers,
        timeout: timeoutMs,
      }, (response) => {
        if (response.statusCode >= 300 && response.statusCode < 400) {
          response.resume();
          const error = new Error("Redirects are not allowed.");
          error.code = "DELHIVERY_REDIRECT_BLOCKED";
          reject(error);
          return;
        }
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          resolve({
            ok: response.statusCode >= 200 && response.statusCode < 300,
            status: response.statusCode,
            url: target.origin + target.pathname + target.search,
            text: async () => text,
          });
        });
      });
      request.on("timeout", () => {
        request.destroy();
        const error = new Error("Delhivery request timed out.");
        error.code = "DELHIVERY_TIMEOUT";
        reject(error);
      });
      request.on("error", (error) => reject(error));
      if (options.body) request.write(options.body);
      request.end();
    });
  };
}

export function evaluateDocumentedPinServiceability(row = {}, context = {}) {
  const destination = normalizeIndianPin(context.destinationPin || row.pin);
  if (!row || typeof row !== "object" || row.ok !== true) {
    return { ok: false, documentedPinServiceable: false, code: clean(row?.errorCode) || "SERVICEABILITY_UNAVAILABLE", authorizesShipment: false, routeVerified: false };
  }
  if (row.found !== true) {
    return { ok: false, documentedPinServiceable: false, code: "SERVICEABILITY_NSZ", authorizesShipment: false, routeVerified: false, paymentModeSupported: false };
  }
  const rowPin = normalizeIndianPin(row.pin);
  if (destination.error || rowPin.error || rowPin.pin !== destination.pin) {
    return { ok: false, documentedPinServiceable: false, code: "SERVICEABILITY_MISMATCH", authorizesShipment: false, routeVerified: false };
  }
  const remarksState = clean(row.remarksState);
  if (remarksState === "missing" || !remarksState) {
    return { ok: false, documentedPinServiceable: false, code: "SERVICEABILITY_REMARKS_MISSING", authorizesShipment: false, routeVerified: false };
  }
  if (remarksState === "null") {
    return { ok: false, documentedPinServiceable: false, code: "SERVICEABILITY_REMARKS_NULL", authorizesShipment: false, routeVerified: false };
  }
  if (remarksState === "malformed") {
    return { ok: false, documentedPinServiceable: false, code: "SERVICEABILITY_REMARKS_MALFORMED", authorizesShipment: false, routeVerified: false };
  }
  if (row.remarksIndicateEmbargo === true || /embargo/i.test(clean(row.remarks))) {
    return { ok: false, documentedPinServiceable: false, code: "SERVICEABILITY_EMBARGO", authorizesShipment: false, routeVerified: false };
  }
  if (remarksState !== "blank" || row.remarksIndicateServiceable !== true) {
    return { ok: false, documentedPinServiceable: false, code: "SERVICEABILITY_REMARKS_NONBLANK", authorizesShipment: false, routeVerified: false };
  }
  const paymentMode = clean(context.paymentMode).toLowerCase();
  const prepaid = explicitBooleanFlag(row.prepaid);
  const cod = explicitBooleanFlag(row.cod);
  if (paymentMode === "prepaid" && prepaid !== true) {
    return { ok: false, documentedPinServiceable: true, paymentModeSupported: false, code: "SERVICEABILITY_PREPAID_UNSUPPORTED", authorizesShipment: false, routeVerified: false };
  }
  if (paymentMode === "cod" && cod !== true) {
    return { ok: false, documentedPinServiceable: true, paymentModeSupported: false, code: "SERVICEABILITY_COD_UNSUPPORTED", authorizesShipment: false, routeVerified: false };
  }
  const covidValue = row.covidZone == null ? row.temporaryRestriction : row.covidZone;
  const covidState = clean(row.covidZoneState);
  const restrictionMetadataUnresolved = covidValue === "G"
    || row.temporaryRestriction === "G"
    || ((covidState === "explicit" || covidState === "unknown" || covidState === "blank" || covidState === "malformed")
      && !explicitNoRestriction(covidValue)
      && covidValue !== false);
  return {
    ok: true,
    code: "",
    documentedPinServiceable: true,
    paymentModeSupported: paymentMode === "prepaid" || paymentMode === "cod" ? true : "unknown",
    restrictionMetadataUnresolved: Boolean(restrictionMetadataUnresolved),
    covidZone: row.covidZone ?? null,
    covidZoneDocumented: false,
    embargo: row.embargo,
    embargoState: row.embargoState,
    routeVerified: false,
    authorizesShipment: false,
    bookingAuthorized: false,
  };
}

export function evaluateDocumentedServiceabilityRestrictions(row = {}) {
  const remarksState = clean(row.remarksState);
  if (remarksState === "missing" || !remarksState) return { ok: false, code: "SERVICEABILITY_REMARKS_MISSING", evidence: null };
  if (remarksState === "null") return { ok: false, code: "SERVICEABILITY_REMARKS_NULL", evidence: null };
  if (remarksState === "malformed") return { ok: false, code: "SERVICEABILITY_REMARKS_MALFORMED", evidence: null };
  if (row.remarksIndicateEmbargo === true || /embargo/i.test(clean(row.remarks))) {
    return { ok: false, code: "SERVICEABILITY_EMBARGO", evidence: null };
  }
  if (remarksState !== "blank" || row.remarksIndicateServiceable !== true) {
    return { ok: false, code: "SERVICEABILITY_REMARKS_NONBLANK", evidence: null };
  }
  if (row.embargo === true) {
    return { ok: false, code: "SERVICEABILITY_EMBARGO", evidence: null };
  }
  const embargoState = clean(row.embargoState);
  const embargoOptional = row.embargo === false
    || row.embargo === "unknown" && (embargoState === "" || embargoState === "missing" || embargoState === "null");
  if (row.embargo !== false && !embargoOptional) {
    return { ok: false, code: "SERVICEABILITY_FLAG_AMBIGUOUS", evidence: null };
  }
  if (row.temporaryRestriction === true) {
    return { ok: false, code: "SERVICEABILITY_RESTRICTION", evidence: null };
  }
  if (explicitNoRestriction(row.temporaryRestriction)) {
    return { ok: true, code: "", evidence: null };
  }
  const covidState = clean(row.covidZoneState);
  const covidOptional = row.temporaryRestriction === "unknown"
    && (covidState === "" || covidState === "missing" || covidState === "null");
  if (covidOptional) return { ok: true, code: "", evidence: null };
  const covidValue = clean(row.covidZone == null ? row.temporaryRestriction : row.covidZone).toUpperCase();
  const documentedRemarksServiceable = clean(row.remarksState) === "blank"
    && row.remarksIndicateServiceable === true
    && row.remarksIndicateEmbargo !== true;
  // Observed production value G is preserved and is not treated as unrestricted.
  // Documented blank remarks remain the serviceability decision.
  if (covidValue === "G" && documentedRemarksServiceable && row.embargo !== true) {
    return { ok: true, code: "", covidZoneUnrestricted: false, covidZoneDocumented: false, evidence: null };
  }
  return { ok: false, code: "SERVICEABILITY_RESTRICTION_UNRESOLVED", evidence: null };
}

export function evaluateProductionPilotServiceability(row, context = {}) {
  void DELHIVERY_PRODUCTION_PILOT_ENABLED;
  if (!row || typeof row !== "object" || row.ok !== true || row.found !== true) {
    return { ok: false, code: "SERVICEABILITY_UNAVAILABLE", evidence: null };
  }
  if (row.fromCache === true) {
    return { ok: false, code: "SERVICEABILITY_CACHE_REJECTED", evidence: null };
  }
  const restriction = evaluateDocumentedServiceabilityRestrictions(row);
  if (!restriction.ok) return restriction;
  const mapped = mapDelhiveryServiceabilityRowToEvidence(row, context);
  if (!mapped.ok) return mapped;
  const trusted = assertServerOwnedServiceability(mapped.evidence, {
    bookingMode: "live",
    nowMs: Number(context.nowMs),
    destinationPin: context.destinationPin,
    originPin: context.originPin,
  });
  if (!trusted.ok) return { ok: false, code: trusted.code, evidence: null };
  return { ok: true, code: "", evidence: mapped.evidence };
}

export async function resolveLiveServerServiceability(input = {}) {
  const injected = input.allowInjectedServiceability === true;
  if (DELHIVERY_LIVE_BOOKING_ENABLED !== true && !injected) {
    return Object.freeze({
      serverOwned: true,
      mock: false,
      ok: false,
      code: "DELHIVERY_LIVE_BOOKING_DISABLED",
      authorizesShipment: false,
      credentialResolved: false,
      transportInvoked: false,
    });
  }
  if (typeof input.fetchImpl !== "function" || input.fetchImpl === globalThis.fetch || !input.env || typeof input.env !== "object") {
    return Object.freeze({
      serverOwned: true,
      mock: false,
      ok: false,
      code: "SERVICEABILITY_TRANSPORT_REQUIRED",
      authorizesShipment: false,
      credentialResolved: false,
      transportInvoked: false,
    });
  }
  const payment = classifyAuthoritativePaymentMode(input.order || {});
  if (!payment.paymentMode) {
    return Object.freeze({ serverOwned: true, mock: false, ok: false, code: payment.code || "PAYMENT_UNSUPPORTED", authorizesShipment: false });
  }
  const destinationPin = input.order?.zip_code || input.order?.zipCode || input.destinationPin;
  const mappedBase = {
    destinationPin,
    originPin: input.originPin,
    pickupLocation: input.pickupLocation,
    paymentMode: payment.paymentMode,
  };
  let transport;
  try {
    const environment = clean(input.env?.DELHIVERY_ENV).toLowerCase();
    transport = environment === "production"
      ? createProductionOnlyTransport(input.fetchImpl, input.env)
      : createStagingOnlyTransport(input.fetchImpl, input.env);
  } catch (error) {
    return Object.freeze({
      serverOwned: true,
      mock: false,
      ok: false,
      code: clean(error?.code) || "DELHIVERY_HOST_INVALID",
      authorizesShipment: false,
      credentialResolved: false,
      transportInvoked: false,
    });
  }
  const checked = await checkDelhiveryServiceability(destinationPin, {
    env: input.env,
    fetchImpl: transport,
    fresh: input.fresh === true,
    now: typeof input.now === "function" ? input.now : () => Number(input.nowMs) || Date.now(),
  });
  const row = checked?.results?.[0];
  const mapped = mapDelhiveryServiceabilityRowToEvidence(row, mappedBase);
  if (!mapped.ok) {
    return Object.freeze({
      serverOwned: true,
      mock: false,
      ok: false,
      code: mapped.code,
      checkedAt: row?.checkedAt || checked?.checkedAt || "",
      destinationPin: clean(destinationPin),
      originPin: clean(input.originPin),
      authorizesShipment: false,
      fromCache: row?.fromCache === true,
    });
  }
  return mapped.evidence;
}

function mapClassifiedToFinishInput(classified, { dispatchOccurred, mockBooking }) {
  const outcome = clean(classified?.outcome);
  const errorCode = clean(classified?.errorCode);
  const awbs = Array.isArray(classified?.awbs) ? classified.awbs.map((awb) => clean(awb)).filter(Boolean) : [];

  if (outcome === "booked") {
    return { outcome: "booked", awbs, errorCode: "", dispatchOccurred: Boolean(dispatchOccurred), mockBooking: Boolean(mockBooking) };
  }
  if (outcome === "not_sent") {
    return { outcome: "not_sent", awbs: [], errorCode: errorCode || "NOT_SENT", dispatchOccurred: false, mockBooking: Boolean(mockBooking) };
  }
  if (outcome === "failed") {
    if (dispatchOccurred && !mockBooking) {
      return {
        outcome: "reconciliation_required",
        awbs,
        errorCode: "DELHIVERY_REJECTION_UNVERIFIED",
        dispatchOccurred: true,
        mockBooking: false,
      };
    }
    return { outcome: "failed", awbs: [], errorCode: errorCode || "DELHIVERY_BOOKING_REJECTED", dispatchOccurred: Boolean(dispatchOccurred), mockBooking: Boolean(mockBooking) };
  }
  return {
    outcome: "reconciliation_required",
    awbs,
    errorCode: errorCode || "DELHIVERY_RESPONSE_AMBIGUOUS",
    dispatchOccurred: Boolean(dispatchOccurred),
    mockBooking: Boolean(mockBooking),
  };
}

const DISPATCH_GRANTED_ATTEMPT_STATUS = "dispatch_granted";

function claimFailure(code, message) {
  const ownership = code.includes("OWNER") || code.includes("MISMATCH");
  return {
    ok: false,
    grant: null,
    httpStatus: ownership ? 403 : 409,
    code,
    message,
  };
}

/**
 * Claims one provider dispatch inside the caller's transaction.
 * The conditional update is the lock: a second caller cannot observe in_flight.
 */
export async function claimReservationDispatch({
  shipmentId,
  attemptId,
  orderId,
  orderNumber,
  ownerId,
  adminId,
  bookingReference,
  runTransaction,
} = {}) {
  if (typeof runTransaction !== "function") {
    return claimFailure("RESERVATION_REPOSITORY_REQUIRED", "The trusted reservation repository is required.");
  }
  let expectedOwner;
  let expectedOrder;
  let expectedShipment;
  let expectedAttempt;
  let expectedReference;
  let expectedOrderNumber;
  try {
    expectedOwner = requirePositiveId(ownerId, "RESERVATION_OWNERSHIP_MISSING");
    const admin = requirePositiveId(adminId, "RESERVATION_OWNERSHIP_MISSING");
    if (admin !== expectedOwner) {
      return claimFailure("OWNER_MISMATCH", "Authenticated admin does not own this reservation.");
    }
    expectedOrder = requirePositiveId(orderId, "RESERVATION_OWNERSHIP_MISSING");
    expectedShipment = requirePositiveId(shipmentId, "RESERVATION_OWNERSHIP_MISSING");
    expectedAttempt = requirePositiveId(attemptId, "RESERVATION_OWNERSHIP_MISSING");
    expectedOrderNumber = clean(orderNumber);
    expectedReference = clean(bookingReference);
    if (!expectedOrderNumber || !expectedReference) {
      return claimFailure("RESERVATION_OWNERSHIP_MISSING", "Authoritative reservation identity is incomplete.");
    }
  } catch (error) {
    return claimFailure(error.code || "RESERVATION_OWNERSHIP_MISSING", "Authoritative reservation identity is incomplete.");
  }

  try {
    const claimed = await runTransaction(async (query) => {
      const rows = await query(
        "SELECT id, order_id, order_number, booking_reference, booking_status, awb_number, created_by FROM delhivery_shipments WHERE id = ? FOR UPDATE",
        [expectedShipment]
      );
      const row = rows?.[0];
      if (!row) {
        const error = new Error("Persisted shipment reservation was not found.");
        error.code = "SHIPMENT_MISSING";
        throw error;
      }
      if (row.created_by == null || !Number.isFinite(Number(row.created_by))) {
        const error = new Error("Persisted reservation owner is missing.");
        error.code = "OWNER_PERSISTED_MISSING";
        throw error;
      }
      if (Number(row.created_by) !== expectedOwner) {
        const error = new Error("Reservation ownership mismatch.");
        error.code = "RESERVATION_OWNERSHIP_MISMATCH";
        throw error;
      }
      if (Number(row.order_id) !== expectedOrder) {
        const error = new Error("Order identity mismatch.");
        error.code = "ORDER_IDENTITY_MISMATCH";
        throw error;
      }
      if (clean(row.order_number) !== expectedOrderNumber) {
        const error = new Error("Order number mismatch.");
        error.code = "ORDER_NUMBER_MISMATCH";
        throw error;
      }
      if (clean(row.booking_reference) !== expectedReference) {
        const error = new Error("Booking reference mismatch.");
        error.code = "BOOKING_REFERENCE_MISMATCH";
        throw error;
      }
      if (clean(row.booking_status) !== "booking_pending") {
        const error = new Error("Reservation is not an active pending dispatch.");
        error.code = "RESERVATION_STATE_INVALID";
        throw error;
      }
      if (clean(row.awb_number)) {
        const error = new Error("Existing AWB cannot be dispatched again.");
        error.code = "AWB_EXISTS";
        throw error;
      }
      const attempts = await query(
        "SELECT id, attempt_status, created_by FROM delhivery_booking_attempts WHERE shipment_id = ? AND id = ? FOR UPDATE",
        [expectedShipment, expectedAttempt]
      );
      const attempt = attempts?.[0];
      if (!attempt || Number(attempt.id) !== expectedAttempt) {
        const error = new Error("Exact booking attempt was not found.");
        error.code = "ATTEMPT_IDENTITY_INVALID";
        throw error;
      }
      if (attempt.created_by == null || Number(attempt.created_by) !== expectedOwner) {
        const error = new Error("Attempt ownership mismatch.");
        error.code = "ATTEMPT_OWNERSHIP_MISMATCH";
        throw error;
      }
      if (clean(attempt.attempt_status) !== "in_flight") {
        const error = new Error("Booking attempt is not eligible for a single provider dispatch.");
        error.code = "ATTEMPT_NOT_ELIGIBLE";
        throw error;
      }
      const update = await query(
        "UPDATE delhivery_booking_attempts SET attempt_status = ? WHERE id = ? AND shipment_id = ? AND attempt_status = 'in_flight' AND created_by = ?",
        [DISPATCH_GRANTED_ATTEMPT_STATUS, expectedAttempt, expectedShipment, expectedOwner]
      );
      if (readAffectedRows(update) !== 1) {
        const error = new Error("Dispatch permission was not exclusively claimed.");
        error.code = "DISPATCH_CLAIM_CONFLICT";
        throw error;
      }
      return {
        shipmentId: expectedShipment,
        attemptId: expectedAttempt,
        orderId: expectedOrder,
        orderNumber: expectedOrderNumber,
        ownerId: expectedOwner,
        bookingReference: expectedReference,
      };
    });
    return { ok: true, grant: issueDispatchGrant(claimed), httpStatus: 200, code: "", message: "" };
  } catch (error) {
    return claimFailure(clean(error?.code) || "RESERVATION_OWNERSHIP_MISSING", clean(error?.message) || "Reservation ownership was rejected.");
  }
}

function assertExactAttemptInsert(result) {
  const affected = readAffectedRows(result);
  if (affected == null) {
    const error = new Error("Attempt persistence result is missing.");
    error.code = "ATTEMPT_INSERT_RESULT_MISSING";
    throw error;
  }
  if (affected !== 1) {
    const error = new Error("Attempt persistence affected an unexpected number of rows.");
    error.code = affected === 0 ? "ATTEMPT_INSERT_ZERO_ROWS" : "ATTEMPT_INSERT_UNEXPECTED_ROWS";
    throw error;
  }
  return affected;
}

/**
 * Hardened AWB persistence against an injected transaction runner.
 */
export async function finalizeShipmentBookingWithGuards({
  shipmentId,
  classified,
  adminId,
  expectedOwnerId,
  expectedOrderId,
  expectedOrderNumber,
  expectedBookingReference,
  expectedAttemptId,
  mockBooking = false,
  dispatchOccurred = false,
  estimatedCourierCost = null,
  runTransaction,
} = {}) {
  if (typeof runTransaction !== "function") {
    return {
      ok: false,
      httpStatus: 500,
      bookingStatus: "booking_pending",
      awbNumber: null,
      providerRequest: false,
      code: "TRANSACTION_RUNNER_REQUIRED",
      message: "A transaction runner is required.",
      duplicateProtectionRetained: true,
      retried: false,
      persistenceOutcome: "failed",
    };
  }

  let ownerId;
  let orderId;
  let attemptId;
  let bookingReference;
  let orderNumber;
  try {
    ownerId = requirePositiveId(expectedOwnerId, "OWNER_REQUIRED");
    requirePositiveId(adminId, "OWNER_REQUIRED");
    if (Number(adminId) !== ownerId) {
      const error = new Error("Admin identity does not match reservation owner.");
      error.code = "OWNER_MISMATCH";
      throw error;
    }
    orderId = requirePositiveId(expectedOrderId, "ORDER_IDENTITY_REQUIRED");
    attemptId = requirePositiveId(expectedAttemptId, "ATTEMPT_IDENTITY_REQUIRED");
    requirePositiveId(shipmentId, "SHIPMENT_IDENTITY_REQUIRED");
    orderNumber = clean(expectedOrderNumber);
    bookingReference = clean(expectedBookingReference);
    if (!orderNumber) {
      const error = new Error("Order number identity is required.");
      error.code = "ORDER_NUMBER_REQUIRED";
      throw error;
    }
    if (!bookingReference) {
      const error = new Error("Booking reference identity is required.");
      error.code = "BOOKING_REFERENCE_REQUIRED";
      throw error;
    }
  } catch (error) {
    return {
      ok: false,
      httpStatus: 403,
      bookingStatus: "booking_pending",
      awbNumber: null,
      providerRequest: false,
      code: error.code || "IDENTITY_REQUIRED",
      message: clean(error.message) || "Trusted reservation identity is required.",
      duplicateProtectionRetained: true,
      retried: false,
      mock: Boolean(mockBooking),
      persistenceOutcome: "failed",
    };
  }

  const planned = mapClassifiedToFinishInput(classified, { dispatchOccurred, mockBooking });
  let status =
    planned.outcome === "booked"
      ? "booked"
      : planned.outcome === "failed" || planned.outcome === "not_sent"
        ? "failed"
        : "reconciliation_required";
  let awb = null;

  if (status === "booked") {
    const candidate = planned.awbs[0] || "";
    if (!candidate) {
      status = "reconciliation_required";
    } else if (mockBooking) {
      if (!isMockAwb(candidate)) {
        status = "reconciliation_required";
        planned.errorCode = planned.errorCode || "MOCK_AWB_REQUIRED";
      } else {
        awb = candidate;
      }
    } else if (isMockAwb(candidate)) {
      status = "reconciliation_required";
      planned.errorCode = planned.errorCode || "LIVE_MOCK_AWB_FORBIDDEN";
    } else {
      awb = candidate;
    }
    if (status !== "booked") {
      planned.outcome = "reconciliation_required";
      awb = null;
    }
  }

  function bindShipmentIdentity(row) {
    if (row.created_by == null || !Number.isFinite(Number(row.created_by))) {
      const error = new Error("Persisted reservation owner is missing.");
      error.code = "OWNER_PERSISTED_MISSING";
      throw error;
    }
    if (Number(row.created_by) !== ownerId) {
      const error = new Error("Reservation ownership mismatch.");
      error.code = "RESERVATION_OWNERSHIP_MISMATCH";
      throw error;
    }
    if (Number(row.order_id) !== orderId) {
      const error = new Error("Order identity mismatch.");
      error.code = "ORDER_IDENTITY_MISMATCH";
      throw error;
    }
    if (clean(row.order_number) !== orderNumber) {
      const error = new Error("Order number mismatch.");
      error.code = "ORDER_NUMBER_MISMATCH";
      throw error;
    }
    if (clean(row.booking_reference) !== bookingReference) {
      const error = new Error("Booking reference mismatch.");
      error.code = "BOOKING_REFERENCE_MISMATCH";
      throw error;
    }
  }

  try {
    const finished = await runTransaction(async (query) => {
      const rows = await query(
        "SELECT id, order_id, order_number, booking_reference, booking_status, awb_number, created_by FROM delhivery_shipments WHERE id = ? FOR UPDATE",
        [shipmentId]
      );
      const row = rows?.[0];
      if (!row) {
        const error = new Error("Shipment was not found.");
        error.code = "SHIPMENT_MISSING";
        throw error;
      }
      bindShipmentIdentity(row);

      if (clean(row.booking_status) === "booked") {
        const existingAwb = clean(row.awb_number);
        if (status === "booked" && awb && existingAwb === awb) {
          const exactRows = await query(
            "SELECT id, attempt_status, created_by FROM delhivery_booking_attempts WHERE shipment_id = ? AND id = ? FOR UPDATE",
            [shipmentId, attemptId]
          );
          const exact = exactRows?.[0];
          if (!exact) {
            const error = new Error("Exact reservation attempt was not found for idempotent replay.");
            error.code = "ATTEMPT_IDENTITY_INVALID";
            throw error;
          }
          if (exact.created_by == null || !Number.isFinite(Number(exact.created_by))) {
            const error = new Error("Persisted attempt owner is missing.");
            error.code = "ATTEMPT_OWNER_MISSING";
            throw error;
          }
          if (Number(exact.created_by) !== ownerId) {
            const error = new Error("Attempt ownership mismatch.");
            error.code = "ATTEMPT_OWNERSHIP_MISMATCH";
            throw error;
          }
          const attemptStatus = clean(exact.attempt_status);
          if (attemptStatus !== "booked") {
            const error = new Error(
              attemptStatus === "in_flight"
                ? "Exact reservation attempt has no persisted success evidence."
                : "Attempt state cannot authorize idempotent success."
            );
            error.code = attemptStatus === "in_flight" ? "IDEMPOTENT_EVIDENCE_INSUFFICIENT" : "ATTEMPT_STATE_INVALID";
            throw error;
          }
          const siblingRows = await query(
            "SELECT id, attempt_status, created_by FROM delhivery_booking_attempts WHERE shipment_id = ?",
            [shipmentId]
          );
          const siblings = Array.isArray(siblingRows) ? siblingRows : [];
          const otherOwnedBooked = siblings.filter((item) => (
            Number(item?.id) !== attemptId
            && Number(item?.created_by) === ownerId
            && clean(item?.attempt_status) === "booked"
          ));
          if (otherOwnedBooked.length > 0) {
            const error = new Error("Exact reservation success evidence is ambiguous.");
            error.code = "IDEMPOTENT_EVIDENCE_INSUFFICIENT";
            throw error;
          }
          return {
            bookingStatus: "booked",
            awbNumber: existingAwb,
            providerRequest: false,
            idempotent: true,
            affectedRows: 0,
            persistenceOutcome: "confirmed",
          };
        }
        if (status === "booked" && awb && existingAwb && existingAwb !== awb) {
          const error = new Error("Conflicting AWB for shipment.");
          error.code = "AWB_CONFLICT";
          error.existingAwb = existingAwb;
          throw error;
        }
        const error = new Error("Shipment is already booked.");
        error.code = "ALREADY_BOOKED";
        throw error;
      }

      if (clean(row.booking_status) === "reconciliation_required") {
        const error = new Error("Shipment requires reconciliation.");
        error.code = "RECONCILIATION_REQUIRED";
        throw error;
      }

      if (clean(row.booking_status) !== "booking_pending") {
        const error = new Error("Shipment is not awaiting booking finalization.");
        error.code = "BOOKING_STATE_INVALID";
        throw error;
      }

      if (clean(row.awb_number)) {
        const error = new Error("Existing AWB cannot be overwritten.");
        error.code = "AWB_EXISTS";
        throw error;
      }

      const attempts = await query(
        "SELECT id, attempt_status, created_by FROM delhivery_booking_attempts WHERE shipment_id = ? AND id = ? FOR UPDATE",
        [shipmentId, attemptId]
      );
      const inflight = attempts?.[0];
      if (!inflight) {
        const error = new Error("Exact in-flight booking attempt was not found.");
        error.code = "ATTEMPT_IDENTITY_INVALID";
        throw error;
      }
      if (clean(inflight.attempt_status) !== "in_flight" && clean(inflight.attempt_status) !== DISPATCH_GRANTED_ATTEMPT_STATUS) {
        const error = new Error("Booking attempt is not eligible for finalization.");
        error.code = "ATTEMPT_STATE_INVALID";
        throw error;
      }
      if (inflight.created_by == null || !Number.isFinite(Number(inflight.created_by))) {
        const error = new Error("Persisted attempt owner is missing.");
        error.code = "ATTEMPT_OWNER_MISSING";
        throw error;
      }
      if (Number(inflight.created_by) !== ownerId) {
        const error = new Error("Attempt ownership mismatch.");
        error.code = "ATTEMPT_OWNERSHIP_MISMATCH";
        throw error;
      }

      const estimate = estimatedCourierCost == null || estimatedCourierCost === ""
        ? Number.NaN
        : Number(estimatedCourierCost);
      const persistEstimate = status === "booked" && Number.isFinite(estimate);
      const update = await query(
        persistEstimate
          ? "UPDATE delhivery_shipments SET booking_status = ?, awb_number = ?, updated_by = ?, estimated_courier_cost = ? WHERE id = ? AND booking_status = 'booking_pending' AND (awb_number IS NULL OR awb_number = '') AND order_id = ? AND booking_reference = ?"
          : "UPDATE delhivery_shipments SET booking_status = ?, awb_number = ?, updated_by = ? WHERE id = ? AND booking_status = 'booking_pending' AND (awb_number IS NULL OR awb_number = '') AND order_id = ? AND booking_reference = ?",
        persistEstimate
          ? [status, awb, adminId, Math.round(estimate * 100) / 100, shipmentId, orderId, bookingReference]
          : [status, awb, adminId, shipmentId, orderId, bookingReference]
      );
      const affected = readAffectedRows(update);
      if (affected !== 1) {
        const error = new Error("Booking finalization affected an unexpected number of rows.");
        error.code = affected === 0 ? "ZERO_AFFECTED_ROWS" : "UNEXPECTED_AFFECTED_ROWS";
        throw error;
      }

      if (status === "booked") {
        const attemptUpdate = await query(
          "UPDATE delhivery_booking_attempts SET attempt_status = 'booked' WHERE id = ? AND shipment_id = ? AND attempt_status IN ('in_flight', 'dispatch_granted') AND created_by = ?",
          [attemptId, shipmentId, ownerId]
        );
        const attemptAffected = readAffectedRows(attemptUpdate);
        if (attemptAffected !== 1) {
          const error = new Error("Reservation attempt finalization affected an unexpected number of rows.");
          error.code = attemptAffected === 0 ? "ATTEMPT_UPDATE_ZERO_ROWS" : "ATTEMPT_UPDATE_UNEXPECTED_ROWS";
          throw error;
        }
      }

      const historyStatus = status === "booked" ? "reviewed" : planned.outcome;
      const inserted = await query(
        "INSERT INTO delhivery_booking_attempts (shipment_id, attempt_status, error_code, created_by) VALUES (?, ?, ?, ?)",
        [shipmentId, historyStatus, planned.errorCode || "", adminId]
      );
      assertExactAttemptInsert(inserted);

      return {
        bookingStatus: status,
        awbNumber: awb,
        providerRequest: false,
        idempotent: false,
        affectedRows: affected,
        persistenceOutcome: "confirmed",
      };
    });

    return {
      ok: finished.bookingStatus === "booked" || finished.bookingStatus === "failed" || finished.bookingStatus === "reconciliation_required",
      httpStatus: finished.bookingStatus === "booked" ? 201 : finished.bookingStatus === "failed" ? 422 : 409,
      ...finished,
      code: finished.bookingStatus === "reconciliation_required" ? (planned.errorCode || "RECONCILIATION_REQUIRED") : "",
      message: "",
      duplicateProtectionRetained: finished.bookingStatus === "reconciliation_required" || finished.bookingStatus === "booking_pending",
      retried: false,
      mock: Boolean(mockBooking),
    };
  } catch (error) {
    const code = clean(error?.code) || "FINISH_FAILED";
    if (isIndeterminatePersistenceError(error)) {
      const indeterminateCode = error?.commitAmbiguous === true || code === "COMMIT_FAILED" || code === "COMMIT_AMBIGUOUS"
        ? "COMMIT_AMBIGUOUS"
        : "PERSISTENCE_INDETERMINATE";
      return indeterminatePersistenceResult({
        mockBooking,
        code: indeterminateCode,
        message: indeterminateCode === "COMMIT_AMBIGUOUS"
          ? "Booking persistence commit outcome is indeterminate."
          : "Booking persistence outcome is indeterminate after failed rollback.",
        reconciliationPersistFailed: false,
      });
    }

    const guardCodes = new Set([
      "SHIPMENT_MISSING",
      "RESERVATION_OWNERSHIP_MISMATCH",
      "ATTEMPT_OWNERSHIP_MISMATCH",
      "ATTEMPT_IDENTITY_INVALID",
      "ATTEMPT_STATE_INVALID",
      "ATTEMPT_OWNER_MISSING",
      "OWNER_PERSISTED_MISSING",
      "ORDER_IDENTITY_MISMATCH",
      "ORDER_NUMBER_MISMATCH",
      "BOOKING_REFERENCE_MISMATCH",
      "BOOKING_STATE_INVALID",
      "AWB_EXISTS",
      "ALREADY_BOOKED",
      "RECONCILIATION_REQUIRED",
      "TRANSACTION_RUNNER_REQUIRED",
      "OWNER_REQUIRED",
      "OWNER_MISMATCH",
      "ORDER_IDENTITY_REQUIRED",
      "ATTEMPT_IDENTITY_REQUIRED",
      "SHIPMENT_IDENTITY_REQUIRED",
      "ORDER_NUMBER_REQUIRED",
      "BOOKING_REFERENCE_REQUIRED",
      "IDEMPOTENT_EVIDENCE_INSUFFICIENT",
      "ATTEMPT_UPDATE_ZERO_ROWS",
      "ATTEMPT_UPDATE_UNEXPECTED_ROWS",
    ]);

    if (guardCodes.has(code)) {
      return {
        ok: false,
        httpStatus: code.includes("OWNER") || code.includes("MISMATCH") ? 403 : 422,
        bookingStatus: "booking_pending",
        awbNumber: null,
        providerRequest: false,
        code,
        message: clean(error?.message) || "Unable to finalize booking.",
        duplicateProtectionRetained: true,
        retried: false,
        mock: Boolean(mockBooking),
        persistenceOutcome: "failed",
      };
    }

    if (code === "AWB_CONFLICT") {
      try {
        await runTransaction(async (query) => {
          const update = await query(
            "UPDATE delhivery_shipments SET booking_status = 'reconciliation_required', updated_by = ? WHERE id = ? AND booking_status IN ('booking_pending', 'booked') AND order_id = ? AND booking_reference = ?",
            [adminId, shipmentId, orderId, bookingReference]
          );
          if (readAffectedRows(update) < 1) {
            const err = new Error("Unable to persist reconciliation state.");
            err.code = "RECON_PERSIST_FAILED";
            throw err;
          }
          const inserted = await query(
            "INSERT INTO delhivery_booking_attempts (shipment_id, attempt_status, error_code, created_by) VALUES (?, 'reconciliation_required', ?, ?)",
            [shipmentId, "AWB_CONFLICT", adminId]
          );
          assertExactAttemptInsert(inserted);
        });
        return {
          ok: false,
          httpStatus: 409,
          bookingStatus: "reconciliation_required",
          awbNumber: null,
          providerRequest: false,
          code: "AWB_CONFLICT",
          message: "Conflicting AWB requires reconciliation.",
          duplicateProtectionRetained: true,
          retried: false,
          mock: Boolean(mockBooking),
          persistenceOutcome: "confirmed",
        };
      } catch (reconError) {
        if (isIndeterminatePersistenceError(reconError)) {
          return indeterminatePersistenceResult({
            mockBooking,
            code: reconError?.commitAmbiguous === true ? "COMMIT_AMBIGUOUS" : "PERSISTENCE_INDETERMINATE",
            message: "Reconciliation persistence outcome is indeterminate.",
            reconciliationPersistFailed: true,
          });
        }
        return {
          ok: false,
          httpStatus: 409,
          bookingStatus: "booking_pending",
          awbNumber: null,
          providerRequest: false,
          code: "AWB_CONFLICT",
          message: "Conflicting AWB; durable reconciliation state could not be confirmed.",
          reconciliationPersistFailed: true,
          duplicateProtectionRetained: true,
          retried: false,
          mock: Boolean(mockBooking),
          persistenceOutcome: "failed",
        };
      }
    }

    if (planned.outcome === "booked" || status === "booked" || (dispatchOccurred && planned.outcome !== "not_sent")) {
      try {
        await runTransaction(async (query) => {
          const update = await query(
            "UPDATE delhivery_shipments SET booking_status = 'reconciliation_required', updated_by = ? WHERE id = ? AND booking_status = 'booking_pending' AND order_id = ? AND booking_reference = ?",
            [adminId, shipmentId, orderId, bookingReference]
          );
          if (readAffectedRows(update) !== 1) {
            const err = new Error("Unable to persist reconciliation state.");
            err.code = "RECON_PERSIST_FAILED";
            throw err;
          }
          const inserted = await query(
            "INSERT INTO delhivery_booking_attempts (shipment_id, attempt_status, error_code, created_by) VALUES (?, 'reconciliation_required', ?, ?)",
            [shipmentId, code || "PERSISTENCE_FAILED", adminId]
          );
          assertExactAttemptInsert(inserted);
        });
        return {
          ok: false,
          httpStatus: 409,
          bookingStatus: "reconciliation_required",
          awbNumber: null,
          providerRequest: false,
          code: code || "PERSISTENCE_FAILED",
          message: "Booking outcome requires reconciliation.",
          duplicateProtectionRetained: true,
          retried: false,
          mock: Boolean(mockBooking),
          persistenceOutcome: "confirmed",
        };
      } catch (reconError) {
        if (isIndeterminatePersistenceError(reconError)) {
          return indeterminatePersistenceResult({
            mockBooking,
            code: reconError?.commitAmbiguous === true ? "COMMIT_AMBIGUOUS" : "PERSISTENCE_INDETERMINATE",
            message: "Reconciliation persistence outcome is indeterminate.",
            reconciliationPersistFailed: true,
          });
        }
        return {
          ok: false,
          httpStatus: 409,
          bookingStatus: "booking_pending",
          awbNumber: null,
          providerRequest: false,
          code: "RECON_PERSIST_FAILED",
          message: "Durable reconciliation-state persistence could not be confirmed.",
          reconciliationPersistFailed: true,
          duplicateProtectionRetained: true,
          retried: false,
          mock: Boolean(mockBooking),
          persistenceOutcome: "failed",
        };
      }
    }

    return {
      ok: false,
      httpStatus: 422,
      bookingStatus: "booking_pending",
      awbNumber: null,
      providerRequest: false,
      code,
      message: clean(error?.message) || "Unable to finalize booking.",
      duplicateProtectionRetained: true,
      retried: false,
      mock: Boolean(mockBooking),
      persistenceOutcome: "failed",
    };
  }
}

function classifyMockBookingLocal(mock, shipmentId) {
  if (mock?.local === true) {
    return { outcome: "booked", awbs: [`MOCK-${shipmentId}`], errorCode: "" };
  }
  if (mock?.error === "timeout") {
    return { outcome: "reconciliation_required", awbs: [], errorCode: "DELHIVERY_TIMEOUT" };
  }
  if (mock?.body && typeof mock.body === "object") {
    const packages = Array.isArray(mock.body.packages) ? mock.body.packages : [];
    const awbs = packages.map((item) => clean(item?.waybill)).filter(Boolean);
    if (mock.body.success === true && awbs.length === packages.length && awbs.length > 0) {
      if (!awbs.every((awb) => awb.startsWith("MOCK-"))) {
        return { outcome: "reconciliation_required", awbs: [], errorCode: "MOCK_AWB_REQUIRED" };
      }
      return { outcome: "booked", awbs, errorCode: "" };
    }
    if (mock.body.success === false) {
      return { outcome: "failed", awbs: [], errorCode: "DELHIVERY_BOOKING_REJECTED" };
    }
    return { outcome: "reconciliation_required", awbs, errorCode: "DELHIVERY_RESPONSE_AMBIGUOUS" };
  }
  return { outcome: "reconciliation_required", awbs: [], errorCode: "MOCK_PAYLOAD_INVALID" };
}

export async function runAdminDelhiveryBooking(request = {}, deps = {}) {
  const counters = {
    reserveCalls: 0,
    finishCalls: 0,
    adapterCalls: 0,
    providerDispatchCalls: 0,
    credentialLoaderCalls: 0,
    serviceabilityResolverCalls: 0,
    externalServiceabilityCalls: 0,
  };

  const access = evaluateAdminShippingAccess(request.admin);
  if (!access.ok) {
    return {
      httpStatus: access.httpStatus,
      body: {
        message: access.message,
        providerRequest: false,
        changesOrder: false,
        category: "BLOCKED",
      },
      counters,
    };
  }

  if (request.body?.providerUrl || request.body?.url || request.body?.baseUrl) {
    return {
      httpStatus: 400,
      body: { message: "A provider URL is not accepted", providerRequest: false, changesOrder: false, category: "BLOCKED" },
      counters,
    };
  }

  if (request.body?.awb || request.body?.awbNumber || request.body?.awb_number) {
    return {
      httpStatus: 400,
      body: {
        message: "A client-provided AWB is not accepted as booking proof.",
        providerRequest: false,
        changesOrder: false,
        code: "CLIENT_AWB_REJECTED",
        category: "BLOCKED",
      },
      counters,
    };
  }

  const productionEnv = clean(request.env?.NODE_ENV).toLowerCase() === "production"
    || clean(request.env?.DELHIVERY_ENV).toLowerCase() === "production";
  const mockRequested = request.body?.mock != null && typeof request.body.mock === "object";
  const controlledEntry = mockRequested !== true
    && deps.controlledProductionBooking === true
    && DELHIVERY_LIVE_BOOKING_ENABLED === true;
  if (productionEnv && !controlledEntry) {
    return {
      httpStatus: 403,
      body: {
        message: "Mock booking is disabled in production.",
        providerRequest: false,
        changesOrder: false,
        category: "BLOCKED",
        code: "PRODUCTION_HARD_BLOCK",
      },
      counters,
    };
  }

  const modeResolved = resolveBookingModeFromAdminBody(request.body || {});
  if (!modeResolved.ok) {
    return {
      httpStatus: 400,
      body: {
        message: modeResolved.message || "Invalid booking mode",
        code: modeResolved.code,
        providerRequest: false,
        changesOrder: false,
        category: "BLOCKED",
      },
      counters,
    };
  }

  const bookingMode = modeResolved.mode;
  const shippingMode = clean(request.body?.mode).toLowerCase();
  const nowMs = typeof deps.now === "function" ? Number(deps.now()) : Date.now();
  const stagingRequested = deps.stagingBookingRequest === true;
  const productionRuntime = productionProcessRuntime();
  const isolatedFake = deps.isolatedFakeBooking === ISOLATED_FAKE_BOOKING && !productionRuntime;
  const testOverrideRequested = deps.allowInjectedLiveDispatch === true
    || deps.isolatedFakeBooking != null
    || request.body?.injectedTestDispatch != null
    || request.body?.allowInjectedLiveDispatch != null
    || request.body?.reservationCommitted === true;
  if (productionRuntime && testOverrideRequested && bookingMode === "live" && !stagingRequested) {
    return {
      httpStatus: 403,
      body: {
        message: "Production runtime rejects test dispatch overrides.",
        code: "TEST_DISPATCH_REJECTED",
        category: "BLOCKED",
        providerRequest: false,
        changesOrder: false,
        mock: false,
        reservationCreated: false,
      },
      counters,
    };
  }

  const injectedLiveDispatch = !productionRuntime
    && !isolatedFake
    && deps.allowInjectedLiveDispatch === true
    && typeof deps.dispatchLiveBooking === "function";
  const injectedStagingDispatch = stagingRequested
    && deps.allowInjectedStagingDispatch === true
    && typeof deps.dispatchStagingBooking === "function";

  if (stagingRequested) {
    counters.adapterCalls += 1;
    const stagingGate = assertStagingBookingApproved({
      stagingEnabled: request.body?.stagingEnabled,
      activate: request.body?.activate,
      forceStaging: request.body?.forceStaging,
      env: request.body?.env,
      injectedTestDispatch: request.body?.injectedTestDispatch,
      allowInjectedLiveDispatch: request.body?.allowInjectedLiveDispatch,
    });
    void DELHIVERY_STAGING_BOOKING_ENABLED;
    if (!stagingGate.approved && !injectedStagingDispatch) {
      return {
        httpStatus: 403,
        body: {
          message: stagingGate.message || "Delhivery staging booking is disabled",
          code: "DELHIVERY_STAGING_BOOKING_DISABLED",
          category: "BLOCKED",
          providerRequest: false,
          changesOrder: false,
          mock: false,
          fellBackToMock: false,
          reservationCreated: false,
          stagingGate: false,
          liveGate: false,
        },
        counters,
      };
    }
    if (clean(request.env?.DELHIVERY_ENV).toLowerCase() !== "staging") {
      return {
        httpStatus: 403,
        body: {
          message: "Staging booking requires DELHIVERY_ENV=staging.",
          code: "DELHIVERY_STAGING_REQUIRED",
          category: "BLOCKED",
          providerRequest: false,
          changesOrder: false,
          mock: false,
          reservationCreated: false,
        },
        counters,
      };
    }
    const databaseIdentity = assertIsolatedStagingDatabaseIdentity(deps.stagingDatabaseIdentity, {
      connectionId: deps.stagingConnectionId,
    });
    if (!databaseIdentity.ok) {
      return {
        httpStatus: 403,
        body: {
          message: databaseIdentity.message,
          code: databaseIdentity.code,
          category: "BLOCKED",
          providerRequest: false,
          changesOrder: false,
          mock: false,
          reservationCreated: false,
        },
        counters,
      };
    }
  }

  if (bookingMode === "live" && !injectedLiveDispatch && !isolatedFake && !stagingRequested) {
    const liveGate = assertLiveBookingApproved({
      liveEnabled: request.body?.liveEnabled,
      activate: request.body?.activate,
      forceLive: request.body?.forceLive,
      env: request.body?.env,
      NODE_ENV: request.body?.NODE_ENV,
      processEnv: request.body?.processEnv,
    });
    if (!liveGate.approved) {
    counters.adapterCalls += 1;
    const gated = typeof deps.attemptLiveBooking === "function"
      ? deps.attemptLiveBooking({
        mode: "live",
        liveEnabled: request.body?.liveEnabled,
        activate: request.body?.activate,
        forceLive: request.body?.forceLive,
        credentialLoader: () => {
          counters.credentialLoaderCalls += 1;
          throw new Error("credential loader must not run while gated");
        },
        providerTransport: () => {
          counters.providerDispatchCalls += 1;
          throw new Error("provider transport must not run while gated");
        },
      })
      : attemptDelhiveryBooking({
        mode: "live",
        liveEnabled: request.body?.liveEnabled,
        activate: request.body?.activate,
        forceLive: request.body?.forceLive,
        credentialLoader: () => {
          counters.credentialLoaderCalls += 1;
          throw new Error("credential loader must not run while gated");
        },
        providerTransport: () => {
          counters.providerDispatchCalls += 1;
          throw new Error("provider transport must not run while gated");
        },
      });

    void assertLiveBookingApproved;
    void DELHIVERY_LIVE_BOOKING_ENABLED;

    if (gated.category === "BLOCKED" || gated.code === "DELHIVERY_LIVE_BOOKING_DISABLED") {
      return {
        httpStatus: 403,
        body: {
          message: gated.message || "Delhivery live booking is disabled",
          code: "DELHIVERY_LIVE_BOOKING_DISABLED",
          category: "BLOCKED",
          providerRequest: false,
          changesOrder: false,
          mock: false,
          fellBackToMock: false,
          reservationCreated: false,
          liveGate: false,
        },
        counters,
      };
    }

    return {
      httpStatus: 403,
      body: {
        message: "Delhivery live booking is disabled",
        code: "DELHIVERY_LIVE_BOOKING_DISABLED",
        category: "BLOCKED",
        providerRequest: false,
        changesOrder: false,
        mock: false,
        fellBackToMock: false,
        reservationCreated: false,
      },
      counters,
    };
    }
  }

  if (request.admin?.id == null || !Number.isFinite(Number(request.admin.id)) || Number(request.admin.id) <= 0) {
    return {
      httpStatus: 403,
      body: {
        message: "Authenticated admin owner identity is required.",
        code: "OWNER_REQUIRED",
        providerRequest: false,
        changesOrder: false,
        category: "BLOCKED",
      },
      counters,
    };
  }

  if (typeof deps.loadOrder !== "function") {
    return {
      httpStatus: 500,
      body: { message: "Order loader is required", providerRequest: false, category: "BLOCKED" },
      counters,
    };
  }

  const order = await deps.loadOrder(clean(request.body?.orderNumber));
  if (!order) {
    return {
      httpStatus: 404,
      body: { message: "Order not found", providerRequest: false, changesOrder: false, category: "BLOCKED", code: "ORDER_MISSING" },
      counters,
    };
  }

  const controlledLive = bookingMode === "live" && !stagingRequested && (
    deps.controlledProductionBooking === true
    || (injectedLiveDispatch !== true && assertLiveBookingApproved({}).approved)
  );
  if (controlledLive) {
    void request.body?.fetchImpl;
    void request.body?.providerTransport;
    void request.body?.authorizedOrderNumber;
    void request.body?.allEligibleOrdersEnabled;
    void request.body?.allEligibleOrdersBookingEnabled;
    void request.body?.blockedBookingOrderNumbers;
    void request.body?.clearBookingBlock;
    void request.body?.orderBookingBlocked;
    void request.body?.reservationCommitted;
    void request.body?.injectedTestDispatch;
    void request.body?.allowInjectedLiveDispatch;
    // Independent order block and genuine-order checks run inside assertControlledProductionOrder.
    // Request-body and client deps cannot clear DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS.
    const bookingEnv = request.env || process.env;
    const injectedAllEligible = Object.prototype.hasOwnProperty.call(deps, "allEligibleOrdersBookingEnabled");
    const injectedSingle = Object.prototype.hasOwnProperty.call(deps, "singleOrderBookingEnabled");
    if (isBookingGateClosed(bookingEnv) && !injectedAllEligible && !injectedSingle) {
      return {
        httpStatus: 403,
        body: {
          message: "Production booking is closed by the emergency kill-switch.",
          code: "BOOKING_GATE_CLOSED",
          providerRequest: false,
          changesOrder: false,
          category: "BLOCKED",
          mock: false,
          reservationCreated: false,
        },
        counters,
      };
    }
    const singleOrder = assertControlledProductionOrder({
      orderNumber: order.order_number || order.orderNumber,
      order,
      admin: request.admin,
      enabled: injectedSingle
        ? deps.singleOrderBookingEnabled === true
        : (!isBookingGateClosed(bookingEnv) && DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED === true),
      authorizedOrderNumber: Object.prototype.hasOwnProperty.call(deps, "authorizedBookingOrderNumber")
        ? deps.authorizedBookingOrderNumber
        : undefined,
      allEligibleOrdersEnabled: injectedAllEligible
        ? deps.allEligibleOrdersBookingEnabled === true
        : isAllEligibleOrdersBookingEnabled(bookingEnv),
    });
    if (!singleOrder.ok) {
      const authBlockedCodes = new Set([
        "ADMIN_UNAUTHORIZED",
        "ORDER_NOT_AUTHORIZED",
        "ORDER_BOOKING_BLOCKED",
        "SINGLE_ORDER_BOOKING_DISABLED",
        "SINGLE_ORDER_UNCONFIGURED",
        "BOOKING_GATE_CLOSED",
      ]);
      return {
        httpStatus: authBlockedCodes.has(singleOrder.code) ? 403 : 422,
        body: {
          message: singleOrder.message,
          code: singleOrder.code,
          providerRequest: false,
          changesOrder: false,
          category: "BLOCKED",
          mock: false,
          fellBackToMock: false,
          reservationCreated: false,
          liveGateAloneAuthorizes: false,
        },
        counters,
      };
    }
  }

  if (stagingRequested) {
    const approvedOrder = assertApprovedStagingOrder(order);
    if (!approvedOrder.ok) {
      return {
        httpStatus: 422,
        body: {
          message: approvedOrder.message,
          code: approvedOrder.code,
          providerRequest: false,
          changesOrder: false,
          category: "BLOCKED",
          mock: false,
          reservationCreated: false,
        },
        counters,
      };
    }
  }

  const config = typeof deps.readConfig === "function" ? deps.readConfig() : { pickupLocation: "", originPin: "" };
  const productionBooking = clean(request.env?.DELHIVERY_ENV).toLowerCase() === "production";
  if (bookingMode === "live" && productionBooking && !registeredPickupFacilityMatches(config.pickupLocation)) {
    return {
      httpStatus: 422,
      body: {
        message: "Production booking requires the registered Delhivery pickup facility name.",
        code: "PICKUP_FACILITY_MISMATCH",
        providerRequest: false,
        changesOrder: false,
        category: "BLOCKED",
        mock: false,
        reservationCreated: false,
      },
      counters,
    };
  }
  const packing = typeof deps.loadPacking === "function" ? await deps.loadPacking(order.id) : null;
  if (controlledLive) {
    const manualPacking = assertSavedManualPacking(packing, request.body || {});
    if (!manualPacking.ok) {
      return {
        httpStatus: 422,
        body: {
          message: manualPacking.code === "PACKING_MEASUREMENT_CONFLICT"
            ? "Submitted packing measurements conflict with the saved parcel."
            : "Saved packed weight and outer dimensions are required.",
          code: manualPacking.code,
          providerRequest: false,
          changesOrder: false,
          category: "BLOCKED",
          mock: false,
          reservationCreated: false,
          packagingAssignmentRequired: false,
        },
        counters,
      };
    }
  }
  // Reservation reloads committed packing under the shared order lock. This read is only the pre-lock preview.
  if (stagingRequested) {
    const approvedPacking = assertApprovedStagingPacking(packing || {});
    if (!approvedPacking.ok) {
      return {
        httpStatus: 422,
        body: {
          message: approvedPacking.message,
          code: approvedPacking.code,
          providerRequest: false,
          changesOrder: false,
          category: "BLOCKED",
          mock: false,
          reservationCreated: false,
        },
        counters,
      };
    }
  }
  const bookings = typeof deps.loadBookings === "function" ? await deps.loadBookings(order.id) : [];
  const attempts = typeof deps.loadAttempts === "function" ? await deps.loadAttempts(order.id) : [];
  const eligiblePins = typeof deps.loadEligiblePins === "function" ? await deps.loadEligiblePins() : "";

  counters.serviceabilityResolverCalls += 1;
  let serverEvidence = null;
  if (typeof deps.resolveServerServiceability === "function") {
    serverEvidence = await deps.resolveServerServiceability({
      bookingMode,
      order,
      originPin: config.originPin,
      destinationPin: order.zip_code || order.zipCode || order.pin,
      nowMs,
    });
  } else {
    serverEvidence = buildServerMockServiceabilityEvidence({
      nowMs,
      destinationPin: order.zip_code || order.zipCode || order.pin,
      originPin: config.originPin,
    });
  }

  void request.body?.serviceability;

  if (bookingMode === "live" && serverEvidence && serverEvidence.ok !== true) {
    return {
      httpStatus: 422,
      body: {
        message: "Server-owned live serviceability evidence is not usable.",
        code: clean(serverEvidence.code) || "SERVICEABILITY_UNAVAILABLE",
        providerRequest: false,
        changesOrder: false,
        category: "BLOCKED",
        clientServiceabilityTrusted: false,
        mock: false,
      },
      counters,
    };
  }

  const trust = assertServerOwnedServiceability(serverEvidence, {
    bookingMode,
    nowMs,
    destinationPin: order.zip_code || order.zipCode || order.pin,
    originPin: config.originPin,
  });
  if (!trust.ok) {
    return {
      httpStatus: 422,
      body: {
        message: trust.message,
        code: trust.code,
        providerRequest: false,
        changesOrder: false,
        category: "BLOCKED",
        clientServiceabilityTrusted: false,
      },
      counters,
    };
  }

  const eligibility = (typeof deps.evaluateEligibility === "function" ? deps.evaluateEligibility : shipmentEligibility)({
    order: { ...order, requestedMode: shippingMode },
    parcel: {
      reference: "1",
      shippingMode: shippingMode,
      weightGrams: packing?.packed_weight_grams,
      lengthCm: packing?.length_cm,
      widthCm: packing?.width_cm,
      heightCm: packing?.height_cm,
    },
    pickupLocation: config.pickupLocation,
    originPin: config.originPin,
    eligiblePins,
    serviceability: serverEvidence,
    bookings,
    attempts,
    nowMs,
  });

  if (!eligibility.eligible) {
    return {
      httpStatus: 422,
      body: {
        message: eligibility.blocks[0]?.message || "Shipment is not eligible",
        code: eligibility.blocks[0]?.code,
        blocks: eligibility.blocks,
        providerRequest: false,
        changesOrder: false,
        category: "BLOCKED",
        eligible: false,
      },
      counters,
    };
  }

  let estimatedCourierCost = null;
  if (controlledLive) {
    const route = assertProviderRouteAuthorization(serverEvidence);
    if (!route.ok) {
      return {
        httpStatus: 422,
        body: {
          message: route.message,
          code: route.code,
          missing: route.missing,
          routeVerified: false,
          authorizesShipment: false,
          providerRequest: false,
          changesOrder: false,
          category: "BLOCKED",
          mock: false,
          reservationCreated: false,
        },
        counters,
      };
    }
    const productionConfig = assertProductionOnlyDelhiveryConfig(deps.providerEnv || request.env || {});
    if (!productionConfig.ok) {
      return {
        httpStatus: 422,
        body: {
          message: "Production Delhivery configuration is incomplete.",
          code: productionConfig.code,
          providerRequest: false,
          changesOrder: false,
          category: "BLOCKED",
          reservationCreated: false,
        },
        counters,
      };
    }
    const quoteEnv = deps.providerEnv || request.env || {};
    const quoteDivisor = readVolumetricDivisor(quoteEnv, shippingMode);
    const quoteWeight = packedCartonChargeableWeight({
      weightGrams: packing?.packed_weight_grams,
      lengthCm: packing?.length_cm,
      widthCm: packing?.width_cm,
      heightCm: packing?.height_cm,
      divisor: quoteDivisor.ok ? quoteDivisor.divisor : null,
    });
    // Mirror dispatch: when controlled live omits an injected transport, use server-owned production fetch.
    let quoteFetch = deps.providerTransport;
    if (typeof quoteFetch !== "function" || quoteFetch === globalThis.fetch) {
      try {
        quoteFetch = createServerOwnedProductionFetch(quoteEnv);
      } catch {
        quoteFetch = undefined;
      }
    }
    if (!quoteDivisor.ok || !quoteWeight.ok || typeof quoteFetch !== "function" || quoteFetch === globalThis.fetch) {
      return {
        httpStatus: 422,
        body: {
          message: "A shipping quote could not be prepared from the saved parcel.",
          code: !quoteDivisor.ok ? quoteDivisor.code : !quoteWeight.ok ? quoteWeight.code : "QUOTE_TRANSPORT_REQUIRED",
          providerRequest: false,
          changesOrder: false,
          category: "BLOCKED",
          mock: false,
          reservationCreated: false,
          bookingAuthorized: false,
        },
        counters,
      };
    }
    const quoted = typeof deps.quoteLiveShipping === "function"
      ? await deps.quoteLiveShipping({
        mode: shippingMode,
        paymentMode: eligibility.paymentMode,
        codDue: eligibility.codAmount,
        originPin: config.originPin,
        destinationPin: order.zip_code || order.zipCode || order.pin,
        chargeableWeightGrams: quoteWeight.chargeableWeightGrams,
      })
      : await quoteDelhiveryShipping({
        mode: shippingMode,
        shipmentType: "forward",
        paymentMode: eligibility.paymentMode,
        codDue: eligibility.codAmount,
        destinationPin: order.zip_code || order.zipCode || order.pin,
        destinationState: order.state,
        customerShippingCharge: order.shipping_fee,
        chargeableWeightGrams: quoteWeight.chargeableWeightGrams,
        parcel: {
          packedDimensions: {
            length: packing?.length_cm,
            width: packing?.width_cm,
            height: packing?.height_cm,
            unit: "cm",
          },
        },
      }, { env: quoteEnv, fetchImpl: quoteFetch });
    const quoteMatch = shippingQuoteMatches(quoted, {
      mode: shippingMode,
      originPin: config.originPin,
      destinationPin: order.zip_code || order.zipCode || order.pin,
      paymentMode: eligibility.paymentMode,
      chargeableWeightGrams: quoteWeight.chargeableWeightGrams,
    });
    if (!quoteMatch.ok) {
      return {
        httpStatus: 422,
        body: {
          message: "The shipping quote does not match this parcel, so booking was not started.",
          code: quoteMatch.code,
          providerRequest: false,
          changesOrder: false,
          category: "BLOCKED",
          mock: false,
          reservationCreated: false,
          bookingAuthorized: false,
          estimatedCourierCharge: null,
        },
        counters,
      };
    }
    // Persist quote-time estimate only (separate from actual billed courier cost).
    if (typeof quoted.totalAmount === "number" && Number.isFinite(quoted.totalAmount)) {
      estimatedCourierCost = Math.round(quoted.totalAmount * 100) / 100;
    }
  }

  if (bookingMode === "live") {
    try {
      prepareLiveShipmentPayload({
        order,
        packing,
        pickupLocation: config.pickupLocation,
        shippingMode,
        eligibility,
        bookingReference: `${clean(order.order_number)}-1`,
      });
    } catch (mappingError) {
      return {
        httpStatus: 422,
        body: {
          message: clean(mappingError?.message) || "Mandatory provider shipment fields are missing.",
          code: clean(mappingError?.code) || "SHIPMENT_FIELD_MISSING",
          providerRequest: false,
          changesOrder: false,
          category: "BLOCKED",
          mock: false,
        },
        counters,
      };
    }
  }

  if (stagingRequested && typeof deps.runTransaction !== "function") {
    return {
      httpStatus: 503,
      body: {
        message: "Staging booking requires the verified staging transaction connection.",
        code: "STAGING_TRANSACTION_REQUIRED",
        providerRequest: false,
        changesOrder: false,
        category: "BLOCKED",
        mock: false,
        reservationCreated: false,
      },
      counters,
    };
  }

  // Controlled live claim/finish cannot proceed without the trusted reservation repository.
  // Fail before reserve so a booking_pending row is not left without a claimable runner.
  if (controlledLive && typeof deps.runTransaction !== "function") {
    return {
      httpStatus: 503,
      body: {
        message: "The trusted reservation repository is required.",
        code: "RESERVATION_REPOSITORY_REQUIRED",
        providerRequest: false,
        changesOrder: false,
        category: "BLOCKED",
        mock: false,
        reservationCreated: false,
      },
      counters,
    };
  }

  if (typeof deps.reserve !== "function") {
    return {
      httpStatus: 500,
      body: { message: "Reservation service is required", providerRequest: false, category: "BLOCKED" },
      counters,
    };
  }

  counters.reserveCalls += 1;
  let reserved;
  try {
    reserved = await deps.reserve({
      order: {
        ...order,
        requestedMode: shippingMode,
        eligiblePins,
        serviceability: serverEvidence,
      },
      packing,
      bookings,
      attempts,
      pickupLocation: config.pickupLocation,
      originPin: config.originPin,
      adminId: request.admin.id,
      nowMs,
    });
  } catch (reserveError) {
    if (isIndeterminatePersistenceError(reserveError)) {
      return {
        httpStatus: 409,
        body: {
          message: reserveError?.commitAmbiguous === true
            ? "Reservation persistence commit outcome is indeterminate."
            : "Reservation persistence outcome is indeterminate.",
          code: reserveError?.commitAmbiguous === true ? "COMMIT_AMBIGUOUS" : "PERSISTENCE_INDETERMINATE",
          category: "UNKNOWN_REQUIRES_RECONCILIATION",
          providerRequest: false,
          changesOrder: false,
          mock: true,
          reservationCreated: null,
          bookingStatus: null,
          persistenceOutcome: "indeterminate",
          duplicateProtectionRetained: true,
          fellBackToMock: false,
        },
        counters,
      };
    }
    throw reserveError;
  }

  if (reserved.status !== 201) {
    return {
      httpStatus: reserved.status || 422,
      body: {
        ...reserved,
        providerRequest: false,
        changesOrder: false,
        category: "BLOCKED",
        mock: true,
      },
      counters,
    };
  }

  if (!reserved.attemptId || !reserved.shipmentId || !reserved.bookingReference) {
    return {
      httpStatus: 409,
      body: {
        message: "Trusted reservation identity was incomplete after reservation.",
        code: "RESERVATION_IDENTITY_INCOMPLETE",
        category: "UNKNOWN_REQUIRES_RECONCILIATION",
        providerRequest: false,
        changesOrder: false,
        mock: true,
        reservationCreated: true,
        bookingStatus: null,
        persistenceOutcome: "indeterminate",
        duplicateProtectionRetained: true,
      },
      counters,
    };
  }

  let classified;
  let dispatchOccurred = false;
  if (reserved.bookingReference !== `${clean(order.order_number)}-1`) {
    return {
      httpStatus: 409,
      body: {
        message: "Reserved booking reference does not match the authoritative order.",
        code: "BOOKING_REFERENCE_MISMATCH",
        category: "UNKNOWN_REQUIRES_RECONCILIATION",
        providerRequest: false,
        changesOrder: false,
        mock: bookingMode !== "live",
        reservationCreated: true,
        duplicateProtectionRetained: true,
      },
      counters,
    };
  }

  if (stagingRequested && reserved.bookingReference !== STAGING_TEST_BOOKING_REFERENCE) {
    return {
      httpStatus: 409,
      body: {
        message: "Staging booking reference does not match the approved operation identity.",
        code: "STAGING_OPERATION_IDENTITY_MISMATCH",
        category: "UNKNOWN_REQUIRES_RECONCILIATION",
        providerRequest: false,
        changesOrder: false,
        mock: false,
        reservationCreated: true,
        duplicateProtectionRetained: true,
      },
      counters,
    };
  }

  if (bookingMode === "live") {
    counters.adapterCalls += 1;
    const dispatchRunner = stagingRequested ? deps.dispatchStagingBooking : deps.dispatchLiveBooking;
    let dispatchGrant = null;
    if (controlledLive) {
      if (
        reserved.orderId == null
        || reserved.ownerId == null
        || !clean(reserved.orderNumber)
        || Number(reserved.orderId) !== Number(order.id)
        || Number(reserved.ownerId) !== Number(request.admin.id)
        || clean(reserved.orderNumber) !== clean(order.order_number)
      ) {
        return {
          httpStatus: 409,
          body: {
            message: "Authoritative reservation ownership is incomplete.",
            code: "RESERVATION_OWNERSHIP_MISSING",
            category: "BLOCKED",
            providerRequest: false,
            changesOrder: false,
            mock: false,
            reservationCreated: true,
          },
          counters,
        };
      }
      const claim = await claimReservationDispatch({
        shipmentId: reserved.shipmentId,
        attemptId: reserved.attemptId,
        orderId: reserved.orderId,
        orderNumber: reserved.orderNumber,
        ownerId: reserved.ownerId,
        adminId: request.admin.id,
        bookingReference: reserved.bookingReference,
        runTransaction: deps.runTransaction,
      });
      if (!claim.ok) {
        return {
          httpStatus: claim.httpStatus,
          body: {
            message: claim.message,
            code: claim.code,
            category: "BLOCKED",
            providerRequest: false,
            changesOrder: false,
            mock: false,
            reservationCreated: true,
          },
          counters,
        };
      }
      dispatchGrant = claim.grant;
    }
    let productionFetch = deps.providerTransport;
    if (controlledLive && typeof deps.providerTransport === "function" && deps.providerTransport !== globalThis.fetch) {
      productionFetch = createProductionOnlyTransport(deps.providerTransport, deps.providerEnv || request.env || {});
    } else if (controlledLive) {
      productionFetch = createServerOwnedProductionFetch(deps.providerEnv || request.env || {});
    }
    const dispatched = controlledLive
      ? await dispatchPreparedLiveBooking({
        dispatchGrant,
        reservation: {
          shipmentId: reserved.shipmentId,
          attemptId: reserved.attemptId,
          orderId: reserved.orderId,
          orderNumber: reserved.orderNumber,
          ownerId: reserved.ownerId,
          bookingReference: reserved.bookingReference,
        },
        isolatedFakeBooking: isolatedFake ? ISOLATED_FAKE_BOOKING : undefined,
        injectedTestDispatch: false,
        fetchImpl: productionFetch,
        env: deps.providerEnv || request.env,
        credentialLoader: deps.credentialLoader,
        mappingInput: {
          order,
          packing: reserved.packingReloaded === true ? {
            ...(packing || {}),
            packed_weight_grams: reserved.packedWeightGrams,
            length_cm: reserved.lengthCm,
            width_cm: reserved.widthCm,
            height_cm: reserved.heightCm,
          } : packing,
          pickupLocation: config.pickupLocation,
          shippingMode,
          eligibility: reserved.decision || eligibility,
          bookingReference: reserved.bookingReference,
        },
      })
      : await dispatchRunner({
      injectedTestDispatch: stagingRequested ? false : true,
      mappingInput: {
        order,
        packing: reserved.packingReloaded === true ? {
          ...(packing || {}),
          packed_weight_grams: reserved.packedWeightGrams,
          length_cm: reserved.lengthCm,
          width_cm: reserved.widthCm,
          height_cm: reserved.heightCm,
        } : packing,
        pickupLocation: config.pickupLocation,
        shippingMode,
        eligibility: reserved.decision || eligibility,
        bookingReference: reserved.bookingReference,
      },
      env: deps.providerEnv,
      fetchImpl: typeof deps.providerTransport === "function" && deps.providerEnv
        ? createStagingOnlyTransport(deps.providerTransport, deps.providerEnv)
        : deps.providerTransport,
      credentialLoader: deps.credentialLoader,
    });
    dispatchOccurred = Number(dispatched?.fetchCalls) > 0;
    if (dispatchOccurred) counters.providerDispatchCalls += 1;
    classified = {
      outcome: dispatched?.outcome || "reconciliation_required",
      awbs: Array.isArray(dispatched?.awbs) ? dispatched.awbs : [],
      errorCode: dispatched?.errorCode || dispatched?.code || "DELHIVERY_RESPONSE_AMBIGUOUS",
    };
  } else {
    classified = classifyMockBookingLocal(request.body?.mock, reserved.shipmentId);
  }

  counters.finishCalls += 1;
  const finishRunner = typeof deps.finishWithGuards === "function"
    ? deps.finishWithGuards
    : finalizeShipmentBookingWithGuards;

  const finished = await finishRunner({
    shipmentId: reserved.shipmentId,
    classified,
    adminId: request.admin.id,
    expectedOwnerId: reserved.ownerId,
    expectedOrderId: reserved.orderId,
    expectedOrderNumber: reserved.orderNumber,
    expectedBookingReference: reserved.bookingReference,
    expectedAttemptId: reserved.attemptId,
    mockBooking: bookingMode !== "live",
    dispatchOccurred,
    estimatedCourierCost,
    runTransaction: deps.runTransaction,
  });

  const booked = finished.bookingStatus === "booked";
  const paymentMethod = clean(order.payment_method || order.paymentMethod || "");
  const customerName = clean(order.customer_name || order.customerName || "");
  const address = clean(order.street_address || order.address || "");
  return {
    httpStatus: finished.httpStatus || (booked ? 201 : finished.bookingStatus === "reconciliation_required" ? 409 : finished.persistenceOutcome === "indeterminate" ? 409 : 422),
    body: {
      shipmentId: reserved.shipmentId,
      id: reserved.shipmentId,
      orderNumber: reserved.orderNumber || clean(order.order_number),
      orderId: reserved.orderId || Number(order.id),
      bookingReference: reserved.bookingReference,
      attemptId: reserved.attemptId,
      bookingStatus: finished.bookingStatus,
      awbNumber: finished.awbNumber,
      paymentMode: reserved.decision?.paymentMode ?? eligibility.paymentMode,
      paymentMethod: paymentMethod || (reserved.decision?.paymentMode ?? eligibility.paymentMode),
      customerName,
      address,
      codAmount: reserved.decision?.codAmount ?? eligibility.codAmount,
      packedWeightGrams: packing?.packed_weight_grams ?? null,
      estimatedCourierCost: booked && estimatedCourierCost != null ? estimatedCourierCost : null,
      estimatedCourierCharge: booked && estimatedCourierCost != null ? estimatedCourierCost : null,
      actualCourierCost: null,
      pickupVerified: false,
      mock: bookingMode !== "live",
      changesOrder: false,
      providerRequest: dispatchOccurred,
      category: booked
        ? "BOOKED"
        : finished.persistenceOutcome === "indeterminate"
          ? "UNKNOWN_REQUIRES_RECONCILIATION"
          : finished.bookingStatus === "reconciliation_required"
            ? "UNKNOWN_REQUIRES_RECONCILIATION"
            : "REJECTED",
      code: finished.code || "",
      duplicateProtectionRetained: finished.duplicateProtectionRetained === true,
      reconciliationPersistFailed: finished.reconciliationPersistFailed === true,
      persistenceOutcome: finished.persistenceOutcome || (booked ? "confirmed" : "failed"),
      retried: false,
      clientServiceabilityTrusted: false,
    },
    counters,
  };
}

export const __testables = {
  mapClassifiedToFinishInput,
  classifyMockBookingLocal,
  SERVICEABILITY_MAX_AGE_MS,
  readAffectedRows,
  assertExactAttemptInsert,
  PINCODE_PATH,
};
