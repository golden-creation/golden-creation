/**
 * Prepaid PIN evidence for checkout. A commercial rate is not serviceability.
 * This module does not call Delhivery unless a caller invokes the provider
 * with an explicit fetch. Booking, pickup, and waybill paths are refused.
 */

import { PINCODE_PATH, checkDelhiveryServiceability, checkoutDestinationState } from "./delhivery-serviceability.js";
import { eligiblePinSet, pinIsCodEligible } from "./ncr-pins.js";
import {
  assessServiceabilityEvidence,
  buildServiceabilityEvidence,
} from "./delhivery-surface-checkout-provider.js";

const BLOCKED_PATH = /\/api\/cmu\/create\.json|\/fm\/request\/new|\/api\/p\/update|\/waybill\//i;

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function restrictionState(value) {
  if (value === false) return false;
  if (value === true) return true;
  const text = String(value ?? "").trim().toLowerCase();
  if (text === "n" || text === "none" || text === "green" || text === "no") return false;
  if (text === "y" || text === "red" || text === "yes") return true;
  return null;
}

function embargoState(value) {
  if (value === false) return false;
  if (value === true) return true;
  return null;
}

/**
 * Map one PIN-client row into checkout evidence. Unknown embargo or
 * temporary restriction stays unverified and fails closed.
 */
export function mapPinCheckToCheckoutEvidence(result, { originPin, destinationPin, ttlMs = 15 * 60 * 1000 } = {}) {
  if (!result || result.ok !== true || result.found !== true) {
    return { ok: false, reason: "serviceability_missing", evidence: null };
  }
  if (String(result.pin || "") !== String(destinationPin || "")) {
    return { ok: false, reason: "serviceability_pin_mismatch", evidence: null };
  }
  const checkedAt = result.checkedAt || null;
  const checkedMs = Date.parse(checkedAt);
  const documentedPinDecision = result.documentedPinDecision
    || (result.remarksState === "blank" && result.remarksIndicateServiceable === true ? "serviceable" : "");
  const covidZone = result.covidZone ?? (typeof result.temporaryRestriction === "string" ? result.temporaryRestriction : null);
  const embargoMissing = result.embargo === "unknown" || result.embargoState === "missing" || result.embargo == null;
  const embargo = embargoState(result.embargo) === true
    ? true
    : embargoState(result.embargo) === false
      ? false
      : documentedPinDecision === "serviceable" && embargoMissing && result.remarksIndicateEmbargo !== true
        ? false
        : null;
  const covid = String(covidZone ?? "").trim().toUpperCase();
  const temporaryRestriction = restrictionState(result.temporaryRestriction) === true || covid === "Y" || covid === "RED" || covid === "CONTAINMENT"
    ? true
    : restrictionState(result.temporaryRestriction) === false
      ? false
      : documentedPinDecision === "serviceable" && covid === "G"
        ? false
        : restrictionState(result.temporaryRestriction);
  const evidence = {
    ...buildServiceabilityEvidence({
      source: "delhivery-pin",
      checkedAt,
      originPin,
      destinationPin,
      paymentMode: "prepaid",
      expiresAt: Number.isFinite(checkedMs) ? new Date(checkedMs + ttlMs).toISOString() : null,
      prepaid: result.prepaid === true,
      embargo,
      temporaryRestriction,
    }),
    found: true,
    cod: result.cod === true,
    documentedPinDecision,
    remarksIndicateEmbargo: result.remarksIndicateEmbargo === true,
    covidZone: covidZone ?? null,
    covidZoneDocumented: false,
    covidZoneUnrestricted: false,
    restrictionMetadataUnresolved: result.restrictionMetadataUnresolved === true || covid === "G",
  };
  return { ok: true, reason: "", evidence };
}

export function evaluateCheckoutDeliveryPolicy({ pin = "", eligiblePins = null, evidence = null, shippingQuoteAvailable = false } = {}) {
  const ncrCodEligible = pinIsCodEligible(pin, eligiblePinSet(eligiblePins));
  const destination = checkoutDestinationState(evidence);
  const routeVerified = evidence?.routeVerified === true;
  const deliveryAvailable = destination.state === "serviceable" && routeVerified && shippingQuoteAvailable === true;
  const providerCodServiceable = evidence?.cod === true;
  const codAllowed = deliveryAvailable && ncrCodEligible && providerCodServiceable;
  return {
    geographicPayment: {
      ncrCodEligible,
      fullCodAllowed: ncrCodEligible,
      partialCodAllowed: ncrCodEligible,
      outsideNcr: ncrCodEligible ? "cod-eligible" : "prepaid-only",
    },
    providerDestinationServiceability: destination,
    providerCodServiceability: { verified: providerCodServiceable },
    routeEligibility: { verified: routeVerified, eligible: routeVerified && destination.state === "serviceable" },
    shippingRate: { available: shippingQuoteAvailable === true, provesServiceability: false },
    deliveryAvailable,
    prepaidAllowed: deliveryAvailable,
    fullCodAllowed: codAllowed,
    partialCodAllowed: codAllowed,
    covidZoneUnrestricted: false,
  };
}

function guardPinFetch(fetchImpl) {
  return async (url, init) => {
    const href = String(url?.href || url || "");
    if (BLOCKED_PATH.test(href) || !href.includes(PINCODE_PATH)) {
      throw failure("CHECKOUT_TRANSPORT_FORBIDDEN", "Checkout serviceability cannot book, pick up, or cancel.");
    }
    return fetchImpl(url, init);
  };
}

/**
 * Returns a provider function. It does not perform a request until called.
 * checkPins is the test seam. Without it, an explicit non-global fetch is required.
 */
export function createGuardedPinServiceabilityProvider(deps = {}) {
  if (deps.fetchImpl === globalThis.fetch) {
    throw failure("CHECKOUT_GLOBAL_FETCH_FORBIDDEN", "Checkout serviceability cannot use unrestricted global fetch.");
  }
  const injected = typeof deps.checkPins === "function";
  if (!injected && typeof deps.fetchImpl !== "function") {
    return { ok: false, provider: null, reason: "serviceability_transport_required" };
  }
  const checkPins = injected
    ? deps.checkPins
    : (pins, options) => checkDelhiveryServiceability(pins, { ...options, fetchImpl: guardPinFetch(deps.fetchImpl) });

  const provider = async ({ originPin, destinationPin, nowMs = Date.now() } = {}) => {
    const payload = await checkPins([destinationPin], {
      env: deps.env,
      fetchImpl: deps.fetchImpl,
      fresh: true,
      now: () => nowMs,
    });
    const rows = Array.isArray(payload) ? payload : payload?.results;
    const row = Array.isArray(rows) ? rows[0] : payload;
    const mapped = mapPinCheckToCheckoutEvidence(row, {
      originPin,
      destinationPin,
      ttlMs: deps.ttlMs,
    });
    if (!mapped.ok) return mapped;
    const assessed = assessServiceabilityEvidence(mapped.evidence, {
      originPin,
      destinationPin,
      nowMs,
      ttlMs: deps.ttlMs,
    });
    if (!assessed.ok) return { ok: false, reason: assessed.reason, evidence: assessed.evidence };
    return { ok: true, reason: "", evidence: assessed.evidence };
  };

  return { ok: true, provider, reason: "" };
}
