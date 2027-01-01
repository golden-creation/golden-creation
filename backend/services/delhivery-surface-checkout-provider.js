/**
 * Startup-only Surface checkout quote provider.
 * Not registered by server startup. Requires an injected fetch and both courier flags.
 * A commercial rate is not PIN serviceability. Booking, pickup, and cancellation paths are refused.
 */

import { quoteDelhiveryShipping, SHIPPING_CHARGE_PATH } from "./delhivery-shipping-cost.js";

const SURFACE_ORIGIN_PIN = "122011";
const SURFACE_QUOTE_TTL_MS = 15 * 60 * 1000;

const BLOCKED_PATH = /\/api\/cmu\/create\.json|\/fm\/request\/new|\/api\/p\/update|\/waybill\//i;

function flagOn(value) {
  return ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase());
}

function nowMs(now) {
  const value = typeof now === "function" ? now() : now;
  return Number.isFinite(value) ? value : Date.now();
}

export function assertCheckoutQuoteRequestAllowed(url) {
  const href = String(url?.href || url || "");
  if (BLOCKED_PATH.test(href) || !href.includes(SHIPPING_CHARGE_PATH)) {
    const error = new Error("Checkout quote transport cannot book, pick up, or cancel.");
    error.code = "CHECKOUT_TRANSPORT_FORBIDDEN";
    throw error;
  }
}

export function assessProviderQuotedAt(quotedAt, atMs = Date.now(), ttlMs = SURFACE_QUOTE_TTL_MS) {
  if (quotedAt == null || String(quotedAt).trim() === "") {
    return { ok: false, reason: "provider_quoted_at_missing", quotedAt: null };
  }
  const time = Date.parse(quotedAt);
  if (!Number.isFinite(time)) return { ok: false, reason: "provider_quoted_at_invalid", quotedAt: null };
  if (time > atMs) return { ok: false, reason: "provider_quoted_at_future", quotedAt: new Date(time).toISOString() };
  if (atMs - time > ttlMs) return { ok: false, reason: "provider_quoted_at_stale", quotedAt: new Date(time).toISOString() };
  return { ok: true, reason: "", quotedAt: new Date(time).toISOString() };
}

function hasQuotedAt(value) {
  return value != null && String(value).trim() !== "";
}

/**
 * Prefer a provider quoted_at when present. A missing timestamp on a fresh
 * successful Delhivery response may use the trusted server receipt time.
 * Cached quotes keep their original timestamp and are never refreshed.
 */
export function resolveSurfaceQuotedAt({
  providerQuotedAt,
  receivedAt,
  fromCache = false,
  successfulResponse = false,
} = {}, atMs = Date.now(), ttlMs = SURFACE_QUOTE_TTL_MS) {
  if (hasQuotedAt(providerQuotedAt)) {
    return { ...assessProviderQuotedAt(providerQuotedAt, atMs, ttlMs), source: "provider" };
  }
  if (fromCache) {
    if (!hasQuotedAt(receivedAt)) {
      return { ok: false, reason: "provider_quoted_at_missing", quotedAt: null, source: "cache" };
    }
    return { ...assessProviderQuotedAt(receivedAt, atMs, ttlMs), source: "cache" };
  }
  if (successfulResponse && hasQuotedAt(receivedAt)) {
    return { ...assessProviderQuotedAt(receivedAt, atMs, ttlMs), source: "server_receipt" };
  }
  return { ok: false, reason: "provider_quoted_at_missing", quotedAt: null, source: "missing" };
}

export function buildServiceabilityEvidence(input = {}) {
  const embargo = input.embargo === true ? true : input.embargo === false ? false : null;
  const temporaryRestriction = input.temporaryRestriction === true ? true : input.temporaryRestriction === false ? false : null;
  return {
    source: input.source || null,
    checkedAt: input.checkedAt || null,
    originPin: input.originPin || null,
    destinationPin: input.destinationPin || null,
    paymentMode: input.paymentMode || "prepaid",
    expiresAt: input.expiresAt || null,
    prepaid: input.prepaid === true,
    embargo,
    temporaryRestriction,
    embargoChecked: embargo !== null,
    restrictionChecked: temporaryRestriction !== null,
  };
}

export function assessServiceabilityEvidence(evidence, { originPin, destinationPin, nowMs: at = Date.now(), ttlMs = SURFACE_QUOTE_TTL_MS } = {}) {
  if (!evidence) return { ok: false, reason: "serviceability_missing", evidence: null };
  const contract = buildServiceabilityEvidence(evidence);
  if (contract.originPin !== originPin || contract.destinationPin !== destinationPin) {
    return { ok: false, reason: "serviceability_pin_mismatch", evidence: contract };
  }
  const checked = Date.parse(contract.checkedAt);
  if (!Number.isFinite(checked)) return { ok: false, reason: "serviceability_time_invalid", evidence: contract };
  if (checked > at) return { ok: false, reason: "serviceability_time_future", evidence: contract };
  if (at - checked > ttlMs) return { ok: false, reason: "serviceability_expired", evidence: contract };
  if (contract.expiresAt) {
    const expires = Date.parse(contract.expiresAt);
    if (!Number.isFinite(expires) || expires <= at) return { ok: false, reason: "serviceability_expired", evidence: contract };
  }
  if (contract.prepaid !== true) return { ok: false, reason: "pin_unavailable", evidence: contract };
  if (contract.embargo === true || contract.temporaryRestriction === true) {
    return { ok: false, reason: "serviceability_restricted", evidence: contract };
  }
  if (!contract.embargoChecked || !contract.restrictionChecked) {
    return { ok: false, reason: "embargo_not_confirmed", evidence: contract };
  }
  const routeVerified = contract.originPin === "122011" && contract.prepaid === true;
  return {
    ok: true,
    reason: "",
    evidence: {
      ...contract,
      found: evidence.found !== false,
      cod: evidence.cod === true,
      documentedPinDecision: evidence.documentedPinDecision || (contract.prepaid === true && contract.embargo === false && contract.temporaryRestriction === false ? "serviceable" : ""),
      remarksIndicateEmbargo: evidence.remarksIndicateEmbargo === true,
      covidZone: evidence.covidZone ?? null,
      covidZoneDocumented: false,
      covidZoneUnrestricted: false,
      restrictionMetadataUnresolved: evidence.restrictionMetadataUnresolved === true || evidence.covidZone === "G",
      routeVerified,
      surfaceAvailable: routeVerified,
      expressAvailable: false,
    },
  };
}

function providerRecord(quoted) {
  return {
    charge_DL: quoted.baseCharge,
    charge_COD: quoted.codCharge,
    charge_CCOD: quoted.ccodCharge,
    charge_RTO: quoted.rtoCharge,
    charge_DTO: quoted.dtoCharge,
    charge_FSC: quoted.fuelSurcharge,
    charge_LM: quoted.lmSurcharge,
    charge_PEAK: quoted.peakSurcharge,
    charge_DPH: quoted.dphCharge,
    gross_amount: quoted.grossAmount,
    total_amount: quoted.totalAmount,
    tax_data: quoted.gstState === "missing" ? undefined : { IGST: quoted.gst },
    zone: quoted.zone,
    charged_weight: quoted.chargedWeightGrams,
  };
}

let registration = null;

export function getSurfaceCheckoutRegistration() {
  return registration;
}

export function resetSurfaceCheckoutRegistration() {
  registration = null;
}

function surfaceQuotePaymentMode(value) {
  const mode = String(value ?? "").trim().toLowerCase();
  if (mode === "cod" || mode === "full cod" || mode === "full_cod" || mode === "partial-cod" || mode === "partial cod" || mode === "partial_cod") {
    return "cod";
  }
  return "prepaid";
}

/**
 * Build a Surface quote provider. Does not register it and does not read process credentials.
 * serviceabilityEvidence is independent of the commercial rate response.
 */
export function createSurfaceCheckoutQuoteProvider(deps = {}) {
  const env = deps.env || {};
  const restrictedPilot = deps.restrictedPilot === true;
  if (!flagOn(env.DELHIVERY_ENABLED) || (!restrictedPilot && !flagOn(env.DELHIVERY_CHECKOUT_ENABLED))) {
    return { ok: false, registered: false, quoteProvider: null, reason: "flags_required" };
  }
  if (restrictedPilot && flagOn(env.DELHIVERY_CHECKOUT_ENABLED)) {
    return { ok: false, registered: false, quoteProvider: null, reason: "global_checkout_must_stay_off" };
  }
  if (typeof deps.fetchImpl !== "function") {
    return { ok: false, registered: false, quoteProvider: null, reason: "fetch_required" };
  }

  const quoteProvider = async (request = {}) => {
    const capture = {
      quotedAt: null,
      receivedAt: null,
      fromCache: false,
      successful: false,
    };
    const guardedFetch = async (url, init) => {
      assertCheckoutQuoteRequestAllowed(url);
      const response = await deps.fetchImpl(url, init);
      const receivedAtMs = nowMs(deps.now);
      const text = typeof response?.text === "function" ? await response.text() : "";
      capture.successful = response?.ok !== false;
      capture.fromCache = response?.fromCache === true;
      try {
        const body = text ? JSON.parse(text) : null;
        const record = Array.isArray(body) ? body[0] : body;
        capture.quotedAt = record?.quoted_at ?? record?.quotedAt ?? null;
        capture.fromCache = capture.fromCache || record?.fromCache === true || body?.fromCache === true;
        if (capture.fromCache) {
          capture.receivedAt = record?.receivedAt ?? record?.quoted_at ?? record?.quotedAt ?? body?.receivedAt ?? null;
        } else {
          capture.receivedAt = new Date(receivedAtMs).toISOString();
        }
      } catch {
        capture.quotedAt = null;
        capture.receivedAt = capture.fromCache ? null : new Date(receivedAtMs).toISOString();
      }
      return {
        ok: response.ok !== false,
        status: response.status || 200,
        text: async () => text,
      };
    };

    const quoted = await quoteDelhiveryShipping(
      {
        mode: "surface",
        shipmentType: "forward",
        paymentMode: surfaceQuotePaymentMode(request.paymentMode),
        destinationPin: request.destinationPin,
        chargeableWeightGrams: request.chargeableWeightGrams,
      },
      { env, fetchImpl: guardedFetch, now: () => new Date(nowMs(deps.now)) }
    );
    const freshnessCheckedAt = nowMs(deps.now);
    const freshness = resolveSurfaceQuotedAt({
      providerQuotedAt: capture.quotedAt,
      receivedAt: capture.receivedAt,
      fromCache: capture.fromCache,
      successfulResponse: quoted.ok === true && capture.successful,
    }, freshnessCheckedAt);
    let evidenceInput = deps.serviceabilityEvidence;
    if (typeof deps.serviceabilityProvider === "function") {
      try {
        const produced = await deps.serviceabilityProvider({
          originPin: SURFACE_ORIGIN_PIN,
          destinationPin: request.destinationPin,
          nowMs: nowMs(deps.now),
        });
        evidenceInput = produced?.evidence ?? produced;
      } catch {
        evidenceInput = null;
      }
    }
    const evidenceCheckedAt = nowMs(deps.now);
    const evidence = assessServiceabilityEvidence(evidenceInput, {
      originPin: SURFACE_ORIGIN_PIN,
      destinationPin: request.destinationPin,
      nowMs: evidenceCheckedAt,
    });
    if (!quoted.ok) {
      return {
        ok: false,
        prepaidServiceable: false,
        commercialRateReceived: false,
        reason: quoted.errorCode || "provider_quote_failed",
        quotedAt: freshness.quotedAt,
        surfaceCheckoutProvider: true,
      };
    }
    if (!freshness.ok) {
      return {
        ok: false,
        prepaidServiceable: false,
        commercialRateReceived: true,
        reason: freshness.reason,
        quotedAt: freshness.quotedAt,
        preserveQuotedAt: true,
        surfaceCheckoutProvider: true,
        record: providerRecord(quoted),
      };
    }
    if (!evidence.ok) {
      return {
        ok: false,
        prepaidServiceable: false,
        commercialRateReceived: true,
        reason: evidence.reason,
        quotedAt: freshness.quotedAt,
        preserveQuotedAt: true,
        surfaceCheckoutProvider: true,
        serviceabilityEvidence: evidence.evidence,
        record: providerRecord(quoted),
      };
    }
    return {
      ok: true,
      prepaidServiceable: true,
      commercialRateReceived: true,
      surfaceCheckoutProvider: true,
      preserveQuotedAt: true,
      quotedAt: freshness.quotedAt,
      serviceabilityEvidence: evidence.evidence,
      record: providerRecord(quoted),
    };
  };

  return { ok: true, registered: false, quoteProvider, reason: "" };
}

/**
 * Explicit registration. activate must be true. This module does not call itself at import.
 */
export function registerSurfaceCheckoutProvider(deps = {}) {
  const prepared = createSurfaceCheckoutQuoteProvider(deps);
  if (!prepared.ok || deps.activate !== true) {
    return {
      ...prepared,
      registered: false,
      reason: prepared.ok ? "activation_withheld" : prepared.reason,
    };
  }
  registration = { quoteProvider: prepared.quoteProvider, env: deps.env, now: deps.now };
  return { ...prepared, registered: true };
}
