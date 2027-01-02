/**
 * Local Delhivery commercial shipping quote for checkout.
 * Requires an injectable quoteProvider or fetchImpl — never uses global fetch.
 * Behind DELHIVERY_CHECKOUT_ENABLED; flags stay off in durable config.
 */

import { checkoutDestinationState, normalizeIndianPin } from "./delhivery-serviceability.js";
import { evaluateCheckoutDeliveryPolicy } from "./checkout-pin-serviceability.js";
import { normalizeCommercialProviderQuote } from "./delhivery-quote-reconciliation.js";
import { quoteDelhiveryShipping } from "./delhivery-shipping-cost.js";
import { calculateParcelWeight, readVolumetricDivisor } from "./shipping-weight.js";
import {
  applyShippingContribution,
  checkoutEnabled,
  quoteFingerprint,
  acceptQuote,
  SHIPPING_VERIFICATION_MESSAGE,
} from "./delhivery-shipping-policy.js";
import {
  assessProviderQuotedAt,
  assessServiceabilityEvidence,
  getSurfaceCheckoutRegistration,
} from "./delhivery-surface-checkout-provider.js";

export const CHECKOUT_ORIGIN_PIN = "122011";
export const CHECKOUT_QUOTE_TTL_MS = 15 * 60 * 1000;

function clean(value) {
  return String(value ?? "").trim();
}

function moneyText(value) {
  return Number(Number(value || 0).toFixed(2)).toFixed(2);
}

function normalizeMode(value) {
  const mode = clean(value).toLowerCase();
  if (!mode || mode === "standard" || mode === "s" || mode === "surface") return "surface";
  if (mode === "express" || mode === "e") return "express";
  return "";
}

function failed(status, reason, extra = {}) {
  return {
    ok: false,
    shippingQuoteRequired: true,
    shippingVerified: false,
    shippingServiceable: status !== "unserviceable" ? extra.shippingServiceable : false,
    shippingStatus: status,
    shippingVerificationMessage: SHIPPING_VERIFICATION_MESSAGE,
    reason,
    courierCharge: null,
    gcContribution: null,
    customerShipping: null,
    shippingFee: 0,
    booksShipment: false,
    ...extra,
  };
}

const CLIENT_SHIPPING_CLAIM_KEYS = [
  "shippingFee",
  "courierCharge",
  "customerShipping",
  "gcContribution",
  "providerTotal",
  "quoteSnapshot",
  "shippingSnapshot",
  "orderQuoteSnapshot",
  "clientSnapshot",
  "packedDimensions",
  "chargeableWeightGrams",
  "actualWeightGrams",
  "volumetricWeightGrams",
  "shippingFingerprint",
  "shippingMode",
  "delhiveryMode",
  "packagingId",
  "measurementVersion",
  "serviceabilityEvidence",
  "serviceability",
  "destinationEvidence",
  "deliveryPolicy",
  "routeVerified",
  "covidZone",
  "pinEligible",
  "codAllowed",
  "clientCodAllowed",
  "paymentEligible",
  "pilotProductId",
  "pilotSku",
  "checkoutShippingPilot",
];

/**
 * Website checkout always prices Surface. A client mode, fee, or snapshot is not authoritative.
 */
export function serverCheckoutSurfaceMode() {
  return "surface";
}

export function discardClientShippingClaims(payload = {}) {
  const next = { ...payload };
  for (const key of CLIENT_SHIPPING_CLAIM_KEYS) delete next[key];
  if (next.customer && typeof next.customer === "object") {
    next.customer = { ...next.customer };
    for (const key of CLIENT_SHIPPING_CLAIM_KEYS) delete next.customer[key];
  }
  return next;
}

/**
 * Accept only an explicitly injected provider or fetch. Never reads global fetch.
 * liveRequestAuthorized stays false: this helper does not authorize a production call.
 */
export function resolveCheckoutQuoteTransport(options = {}) {
  return {
    quoteProvider: typeof options.quoteProvider === "function" ? options.quoteProvider : null,
    fetchImpl: typeof options.fetchImpl === "function" ? options.fetchImpl : null,
    usesGlobalFetch: false,
    liveRequestAuthorized: false,
  };
}

let injectedCheckoutTransport = null;

export function setCheckoutQuoteTransportForTests(transport = null) {
  injectedCheckoutTransport = transport;
}

export function resetCheckoutQuoteTransportForTests() {
  injectedCheckoutTransport = null;
}

export function readCheckoutQuoteTransport() {
  const startup = getSurfaceCheckoutRegistration();
  if (startup?.quoteProvider) {
    return {
      quoteProvider: startup.quoteProvider,
      fetchImpl: null,
      usesGlobalFetch: false,
      liveRequestAuthorized: false,
      env: startup.env,
      now: startup.now,
      packagingRepository: null,
      volumetricDivisor: null,
      packagingTrustMode: null,
      trustedPackaging: null,
    };
  }
  const source = injectedCheckoutTransport || {};
  return {
    ...resolveCheckoutQuoteTransport(source),
    env: source.env,
    packagingRepository: source.packagingRepository,
    now: source.now,
    volumetricDivisor: source.volumetricDivisor,
    packagingTrustMode: source.packagingTrustMode,
    trustedPackaging: source.trustedPackaging,
  };
}

export function resolveCheckoutOriginPin(env = process.env) {
  const configured = clean(env.DELHIVERY_ORIGIN_PIN);
  const pin = configured || CHECKOUT_ORIGIN_PIN;
  const normalized = normalizeIndianPin(pin);
  if (normalized.error) return { ok: false, pin: "", error: normalized.error };
  return { ok: true, pin: normalized.pin };
}

export function buildCheckoutCartFingerprint(items = []) {
  const rows = (Array.isArray(items) ? items : []).map((item) => ({
    productId: Number(item.productId || item.product_id || 0) || 0,
    variantId: Number(item.variantId || item.variant_id || 0) || 0,
    bundleId: Number(item.bundleId || item.bundle_id || 0) || 0,
    quantity: String(item.quantity ?? "").trim(),
    itemType: String(item.itemType || item.item_type || "product").toLowerCase(),
  }));
  rows.sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
  return JSON.stringify(rows);
}

export function buildCheckoutParcelFingerprint({
  chargeableWeightGrams,
  actualWeightGrams,
  volumetricWeightGrams,
  packagingWeight,
  packedDimensions,
  divisor,
  packagingId,
  measurementVersion,
} = {}) {
  return JSON.stringify({
    chargeableWeightGrams: chargeableWeightGrams == null ? "" : String(chargeableWeightGrams),
    actualWeightGrams: actualWeightGrams == null ? "" : String(actualWeightGrams),
    volumetricWeightGrams: volumetricWeightGrams == null ? "" : String(volumetricWeightGrams),
    packagingWeight: packagingWeight == null ? "" : String(packagingWeight),
    length: packedDimensions?.length ?? "",
    width: packedDimensions?.width ?? "",
    height: packedDimensions?.height ?? "",
    unit: packedDimensions?.unit || "cm",
    divisor: divisor == null ? "" : String(divisor),
    packagingId: packagingId || "",
    measurementVersion: measurementVersion == null ? "" : String(measurementVersion),
  });
}

function fingerprintPaymentMode(value) {
  const mode = clean(value).toLowerCase();
  if (mode === "cod" || mode === "full cod" || mode === "full_cod") return "cod";
  if (mode === "partial-cod" || mode === "partial cod" || mode === "partial_cod") return "partial-cod";
  return "prepaid";
}

/** Delhivery invoices Full COD and Partial COD with the same COD commercial rate. */
export function providerCheckoutPaymentMode(value) {
  const mode = fingerprintPaymentMode(value);
  return mode === "prepaid" ? "prepaid" : "cod";
}

export function buildCheckoutShippingFingerprintInput({
  items,
  merchandise,
  discountAmount,
  destinationPin,
  mode,
  chargeableWeightGrams,
  actualWeightGrams,
  volumetricWeightGrams,
  packagingWeight,
  packedDimensions,
  divisor,
  packagingId,
  measurementVersion,
  providerTotal,
  customerCharge,
  paymentMode,
  expiresAt,
} = {}) {
  return {
    cart: buildCheckoutCartFingerprint(items),
    merchandise: moneyText(merchandise),
    discount: moneyText(discountAmount),
    pin: clean(destinationPin),
    parcels: buildCheckoutParcelFingerprint({
      chargeableWeightGrams,
      actualWeightGrams,
      volumetricWeightGrams,
      packagingWeight,
      packedDimensions,
      divisor,
      packagingId,
      measurementVersion,
    }),
    paymentMode: fingerprintPaymentMode(paymentMode),
    mode: normalizeMode(mode) || "surface",
    customerCharge: moneyText(customerCharge),
    providerTotal: moneyText(providerTotal),
    expiresAt: clean(expiresAt),
  };
}

/**
 * Injectable commercial charge record provider.
 * Tests pass quoteProvider returning { ok, record, prepaidServiceable, quotedAt }.
 * Optional fetchImpl is only used when quoteProvider is absent — never global fetch.
 */
export async function resolveCheckoutCommercialShipping(input = {}, deps = {}) {
  const env = deps.env || process.env;
  const nowMs = typeof deps.now === "function" ? deps.now() : Date.now();
  const mode = normalizeMode(input.mode || input.shippingMode || "surface");
  if (!mode) return failed("pending_verification", "mode_invalid");

  const origin = resolveCheckoutOriginPin(env);
  if (!origin.ok || origin.pin !== CHECKOUT_ORIGIN_PIN) {
    return failed("pending_verification", "origin_pin_invalid", { originPin: origin.pin || "" });
  }

  const destination = normalizeIndianPin(input.destinationPin || input.pin || "");
  if (destination.error) {
    return failed("unserviceable", "destination_pin_invalid", { shippingServiceable: false });
  }

  const parcel = input.parcel || input.shippingParcel || {};
  const items = Array.isArray(input.weightItems) ? input.weightItems : input.items || [];
  const divisorResult = readVolumetricDivisor(
    {
      DELHIVERY_ENV: env.DELHIVERY_ENV || "production",
      DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR:
        env.DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR || "",
      DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR:
        env.DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR || "",
      DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR: env.DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR,
      DELHIVERY_STAGING_EXPRESS_VOLUMETRIC_DIVISOR: env.DELHIVERY_STAGING_EXPRESS_VOLUMETRIC_DIVISOR,
    },
    mode
  );

  let chargeableWeightGrams = null;
  let actualWeightGrams = null;
  let volumetricWeightGrams = null;
  let resolvedDivisor = divisorResult.ok ? divisorResult.divisor : parcel.divisor;

  if (input.chargeableWeightGrams != null) {
    chargeableWeightGrams = Math.ceil(Number(input.chargeableWeightGrams));
    actualWeightGrams = input.actualWeightGrams ?? null;
    volumetricWeightGrams = input.volumetricWeightGrams ?? null;
    if (!Number.isSafeInteger(chargeableWeightGrams) || chargeableWeightGrams < 1) {
      return failed("pending_measurement", "chargeable_weight_invalid");
    }
  } else {
    const hasDims =
      Number(parcel.packedDimensions?.length || parcel.lengthCm) > 0 &&
      Number(parcel.packedDimensions?.width || parcel.widthCm) > 0 &&
      Number(parcel.packedDimensions?.height || parcel.heightCm) > 0;

    if (hasDims && !resolvedDivisor) {
      return failed("pending_measurement", "volumetric_divisor_invalid");
    }

    const weight = calculateParcelWeight({
      items: items.length
        ? items
        : Array.isArray(parcel.items)
          ? parcel.items
          : [],
      packagingWeight: parcel.packagingWeight,
      packagingWeightUnit: parcel.packagingWeightUnit || "g",
      packedDimensions: parcel.packedDimensions || {
        length: parcel.lengthCm,
        width: parcel.widthCm,
        height: parcel.heightCm,
        unit: parcel.dimensionUnit || "cm",
      },
      divisor: resolvedDivisor || "",
    });

    if (!weight.ok || !weight.chargeableWeightGrams) {
      return failed("pending_measurement", "packaging_or_weight_incomplete", {
        weightErrors: weight.errors || [],
      });
    }

    chargeableWeightGrams = Math.ceil(Number(weight.chargeableWeightGrams));
    actualWeightGrams = weight.actualWeightGrams;
    volumetricWeightGrams = weight.volumetricWeightGrams;
    if (!Number.isSafeInteger(chargeableWeightGrams) || chargeableWeightGrams < 1) {
      return failed("pending_measurement", "chargeable_weight_invalid");
    }
  }

  const merchandise = moneyText(input.merchandiseAfterDiscount ?? input.merchandise ?? 0);
  const discountAmount = moneyText(input.discountAmount || 0);
  const quotePaymentMode = fingerprintPaymentMode(input.paymentMode || "prepaid");
  const providerPaymentMode = providerCheckoutPaymentMode(quotePaymentMode);

  let providerPayload;
  if (typeof deps.quoteProvider === "function") {
    providerPayload = await deps.quoteProvider({
      mode,
      originPin: origin.pin,
      destinationPin: destination.pin,
      chargeableWeightGrams,
      paymentMode: providerPaymentMode,
      merchandise,
      shipmentType: "forward",
    });
  } else if (typeof deps.fetchImpl === "function") {
    const quoted = await quoteDelhiveryShipping(
      {
        mode,
        shipmentType: "forward",
        paymentMode: providerPaymentMode,
        destinationPin: destination.pin,
        chargeableWeightGrams,
        parcel: {
          packagingWeight: parcel.packagingWeight,
          packagingWeightUnit: parcel.packagingWeightUnit || "g",
          packedDimensions: parcel.packedDimensions,
        },
      },
      { env, fetchImpl: deps.fetchImpl, now: () => new Date(nowMs) }
    );
    if (!quoted.ok) {
      return failed(
        quoted.errorCode === "DELHIVERY_PIN_INVALID" ? "unserviceable" : "pending_verification",
        quoted.errorCode || "provider_quote_failed",
        { shippingServiceable: quoted.errorCode === "DELHIVERY_PIN_INVALID" ? false : undefined }
      );
    }
    providerPayload = {
      ok: true,
      prepaidServiceable: true,
      record: {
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
      },
      quotedAt: quoted.quotedAt,
    };
  } else {
    // No injectable transport — fail closed (never global fetch / live Delhivery).
    return failed("pending_verification", "quote_provider_required");
  }

  if (!providerPayload || providerPayload.ok === false) {
    const unserviceable = providerPayload?.prepaidServiceable === false;
    return failed(unserviceable ? "unserviceable" : "pending_verification", providerPayload?.reason || "provider_rejected", {
      shippingServiceable: unserviceable ? false : providerPayload?.prepaidServiceable,
      commercialRateReceived: providerPayload?.commercialRateReceived === true,
      providerQuotedAt: providerPayload?.preserveQuotedAt ? providerPayload.quotedAt || null : null,
      serviceabilityEvidence: providerPayload?.serviceabilityEvidence || null,
      surfaceCheckoutProvider: providerPayload?.surfaceCheckoutProvider === true,
    });
  }

  if (providerPayload.prepaidServiceable === false) {
    return failed("unserviceable", "not_prepaid_serviceable", { shippingServiceable: false });
  }

  const commercial = normalizeCommercialProviderQuote({
    record: providerPayload.record,
    mode,
    originPin: origin.pin,
    destinationPin: destination.pin,
    chargeableWeightGrams,
    paymentMode: providerPaymentMode,
    shipmentType: "forward",
    environment: clean(env.DELHIVERY_ENV) === "staging" ? "staging" : "production",
    quotedAt: providerPayload.preserveQuotedAt
      ? providerPayload.quotedAt
      : providerPayload.quotedAt || new Date(nowMs).toISOString(),
    requireTax: true,
  });

  if (!commercial.ok || !commercial.amounts?.total) {
    return failed("pending_verification", commercial.errorCode || "commercial_normalize_failed", {
      discrepancies: commercial.discrepancies || [],
    });
  }
  if (commercial.commercial === false || commercial.nonCommercial === true || commercial.inconsistent === true) {
    return failed("pending_verification", "unreliable_quote", {
      discrepancies: commercial.discrepancies || [],
    });
  }

  const courierCharge = commercial.amounts.total;
  // Express customer pricing requires a verified Surface quote as well. Website checkout is Surface-only.
  if (mode === "express" && (input.surfaceCost == null || input.surfaceCost === "")) {
    return failed("pending_verification", "express_requires_verified_surface_quote", {
      shippingServiceable: true,
    });
  }
  const contribution = applyShippingContribution({
    merchandise,
    courierCharge,
    couponShippingOff: false,
    mode,
    surfaceCost: mode === "express" ? input.surfaceCost : courierCharge,
    expressCost: mode === "express" ? courierCharge : input.expressCost,
    settings: input.shippingSettings,
  });

  const expiresAt = new Date(nowMs + (deps.ttlMs || CHECKOUT_QUOTE_TTL_MS)).toISOString();
  const packedDimensions = parcel.packedDimensions || {
    length: parcel.lengthCm,
    width: parcel.widthCm,
    height: parcel.heightCm,
    unit: parcel.dimensionUnit || "cm",
  };
  const fingerprintInput = buildCheckoutShippingFingerprintInput({
    items: input.cartItems || input.items || [],
    merchandise,
    discountAmount,
    destinationPin: destination.pin,
    mode,
    chargeableWeightGrams,
    actualWeightGrams,
    volumetricWeightGrams,
    packagingWeight: parcel.packagingWeight,
    packedDimensions,
    divisor: resolvedDivisor || parcel.divisor,
    packagingId: parcel.packagingId || input.packagingId || null,
    measurementVersion: parcel.measurementVersion ?? input.measurementVersion ?? null,
    providerTotal: courierCharge,
    customerCharge: contribution.customerShipping,
    paymentMode: quotePaymentMode,
    expiresAt,
  });
  const fingerprint = quoteFingerprint(fingerprintInput);

  return {
    ok: true,
    shippingQuoteRequired: false,
    shippingVerified: true,
    shippingServiceable: true,
    shippingStatus: "verified",
    shippingVerificationMessage: null,
    reason: "",
    mode,
    originPin: origin.pin,
    destinationPin: destination.pin,
    chargeableWeightGrams,
    actualWeightGrams,
    volumetricWeightGrams,
    volumetricDivisor: resolvedDivisor || parcel.divisor || null,
    packagingId: parcel.packagingId || input.packagingId || null,
    measurementVersion: parcel.measurementVersion ?? input.measurementVersion ?? null,
    packagingWeight: parcel.packagingWeight,
    packedDimensions,
    courierCharge: contribution.courierCharge,
    gcContribution: contribution.gcContribution,
    customerShipping: contribution.customerShipping,
    standardCharge: contribution.standardCharge ?? null,
    expressSurcharge: contribution.expressSurcharge ?? null,
    shippingFee: Number(contribution.customerShipping),
    providerTotal: courierCharge,
    surfaceCost: mode === "express" ? input.surfaceCost : courierCharge,
    expressCost: mode === "express" ? courierCharge : null,
    booksShipment: false,
    shippingQuoteExpiresAt: expiresAt,
    shippingFingerprint: fingerprint,
    shippingFingerprintAccepted: true,
    shippingFingerprintCart: fingerprintInput.cart,
    shippingFingerprintPin: fingerprintInput.pin,
    shippingFingerprintParcels: fingerprintInput.parcels,
    shippingFingerprintPaymentMode: fingerprintInput.paymentMode,
    shippingFingerprintMode: fingerprintInput.mode,
    shippingFingerprintCustomerCharge: fingerprintInput.customerCharge,
    shippingFingerprintMerchandise: fingerprintInput.merchandise,
    shippingFingerprintDiscount: fingerprintInput.discount,
    shippingFingerprintProviderTotal: fingerprintInput.providerTotal,
    shippingFingerprintExpiresAt: fingerprintInput.expiresAt,
    storedShippingFingerprint: fingerprint,
    fingerprintInput,
    paymentMode: quotePaymentMode,
    chargeComponents: {
      freight: commercial.amounts?.freight ?? null,
      fuel: commercial.amounts?.fuel ?? null,
      lastMile: commercial.amounts?.lastMile ?? null,
      peak: commercial.amounts?.peak ?? null,
      dph: commercial.amounts?.dph ?? null,
      codFee: commercial.amounts?.codFee ?? null,
      gst: commercial.amounts?.gst ?? null,
      total: commercial.amounts?.total ?? null,
    },
    contributionIncludesCodHandlingAndGst: true,
    codHandlingIncludedInCourierTotal: true,
    courierTaxIncludedInCourierTotal: true,
    providerQuotedAt: providerPayload.preserveQuotedAt
      ? providerPayload.quotedAt
      : commercial.quotedAt || providerPayload.quotedAt || new Date(nowMs).toISOString(),
    surfaceCheckoutProvider: providerPayload.surfaceCheckoutProvider === true,
    commercialRateReceived: providerPayload.commercialRateReceived === true,
    serviceabilityEvidence: providerPayload.serviceabilityEvidence || null,
    serviceability: providerPayload.serviceabilityEvidence || {
      provider: "delhivery",
      mode,
      originPin: origin.pin,
      destinationPin: destination.pin,
      prepaid: true,
      quotedAt: commercial.quotedAt || providerPayload.quotedAt || null,
    },
  };
}

function amountPaise(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return null;
  return Math.round(amount * 100);
}

function reconciliationError(code) {
  const error = new Error(SHIPPING_VERIFICATION_MESSAGE);
  error.statusCode = 422;
  error.code = code;
  return error;
}

/**
 * orders.quote_snapshot is LONGTEXT JSON. These fields are additive.
 * Legacy readers keep shippingRule, paymentOption, deliveryMethod, lines, and amounts.
 * No new orders column is required.
 */
const ORDER_SNAPSHOT_CLIENT_KEYS = [
  "shippingSnapshot",
  "orderQuoteSnapshot",
  "quoteSnapshot",
  "clientSnapshot",
  "clientQuoteSnapshot",
];

/**
 * Production orders store only the snapshot rebuilt from the server quote.
 * A client snapshot on the payment payload is rejected before JSON is written.
 */
export function serverCheckoutSnapshotForOrder(quote = {}, payment = {}) {
  for (const key of ORDER_SNAPSHOT_CLIENT_KEYS) {
    if (payment?.[key] != null || quote?.[key] != null && key !== "orderQuoteSnapshot") {
      const error = new Error("A client shipping snapshot cannot be stored.");
      error.code = "CLIENT_SNAPSHOT_REJECTED";
      error.statusCode = 422;
      throw error;
    }
  }
  if (quote?.clientSnapshot != null || quote?.clientQuoteSnapshot != null) {
    const error = new Error("A client shipping snapshot cannot be stored.");
    error.code = "CLIENT_SNAPSHOT_REJECTED";
    error.statusCode = 422;
    throw error;
  }
  const snapshot = buildPersistedCheckoutSnapshot(quote, payment);
  if (quote?.commercialShippingActive === true) {
    const assessed = assessPersistedShippingSnapshot(snapshot);
    if (!assessed.ok) {
      const error = new Error("Shipping snapshot is not ready to store.");
      error.code = String(assessed.reason || "shipping_snapshot_incomplete").toUpperCase();
      error.statusCode = 422;
      throw error;
    }
    const shipping = snapshot.shippingSnapshot;
    const missing = [
      shipping.packagingId,
      shipping.measurementVersion,
      shipping.chargeableWeightGrams,
      shipping.packedDimensions,
      shipping.chargeComponents,
      shipping.gcContribution,
      shipping.serviceability,
      shipping.reconciliation?.productTax,
    ].some((value) => value == null || value === "");
    if (missing) {
      const error = new Error("Shipping snapshot is not ready to store.");
      error.code = "SHIPPING_SNAPSHOT_INCOMPLETE";
      error.statusCode = 422;
      throw error;
    }
  }
  return snapshot;
}

export function buildPersistedCheckoutSnapshot(quote = {}, payment = {}) {
  const legacy = {
    shippingRule: quote.shippingRule ?? null,
    paymentOption: payment.paymentOption || payment.paymentMethod || null,
    deliveryMethod: quote.deliveryMethod || "Standard",
    partialAdvancePercent: quote.paymentOptions?.partialCod?.percentage || null,
    lines: quote.paymentOptions?.lines || [],
    distance: quote.paymentOptions?.distance || null,
    amountOnline: payment.amountOnline ?? null,
    amountCod: payment.amountCod ?? null,
  };
  if (quote.commercialShippingActive !== true) return legacy;
  return {
    ...legacy,
    shippingSnapshot: {
      provider: "delhivery",
      mode: "surface",
      originPin: quote.originPin || quote.shippingServiceability?.originPin || CHECKOUT_ORIGIN_PIN,
      destinationPin: quote.destinationPin || quote.shippingServiceability?.destinationPin || null,
      packagingId: quote.packagingId || null,
      measurementVersion: quote.measurementVersion ?? null,
      actualWeightGrams: quote.actualWeightGrams ?? null,
      volumetricWeightGrams: quote.volumetricWeightGrams ?? null,
      chargeableWeightGrams: quote.chargeableWeightGrams ?? null,
      packedDimensions: quote.packedDimensions || null,
      paymentMode: quote.shippingFingerprintPaymentMode || quote.paymentMode || null,
      courierTotal: quote.courierCharge ?? null,
      chargeComponents: quote.shippingChargeComponents || null,
      gcContribution: quote.gcContribution ?? null,
      customerShipping: quote.customerShipping ?? null,
      contributionCap: "99.00",
      contributionIncludesCodHandlingAndGst: true,
      codHandlingIncludedInCourierTotal: true,
      fingerprint: quote.shippingFingerprint || null,
      quotedAt: quote.providerQuotedAt || null,
      expiresAt: quote.shippingQuoteExpiresAt || null,
      serviceability: quote.serviceabilityEvidence || quote.shippingServiceability || null,
      providerQuotedAt: quote.providerQuotedAt || null,
      reconciliation: {
        merchandise: quote.discountedSubtotal ?? null,
        productTax: quote.taxAmount ?? 0,
        customerShipping: quote.customerShipping ?? null,
        grandTotal: quote.totalAmount ?? null,
        courierTaxIncludedInCourierTotal: true,
        codHandlingIncludedInCourierTotal: true,
        contributionIncludesCodHandlingAndGst: true,
      },
      booksShipment: false,
    },
  };
}

/**
 * Future booking must see a server-built shippingSnapshot. A missing block is not bookable.
 * This does not authorize a shipment.
 */
export function assessPersistedShippingSnapshot(snapshot) {
  const shipping = snapshot?.shippingSnapshot;
  if (!shipping || typeof shipping !== "object") {
    return { ok: false, bookable: false, reason: "shipping_snapshot_missing" };
  }
  const required = ["provider", "mode", "originPin", "destinationPin", "quotedAt", "courierTotal", "customerShipping", "fingerprint"];
  if (required.some((key) => shipping[key] == null || shipping[key] === "")) {
    return { ok: false, bookable: false, reason: "shipping_snapshot_incomplete" };
  }
  if (shipping.reconciliation?.courierTaxIncludedInCourierTotal !== true) {
    return { ok: false, bookable: false, reason: "shipping_gst_not_separated" };
  }
  if (shipping.booksShipment === true) {
    return { ok: false, bookable: false, reason: "booking_not_authorized" };
  }
  return { ok: true, bookable: false, reason: "snapshot_present_not_bookable" };
}

/**
 * Payment initiation must match the server quote. Client snapshots and forged fees are rejected.
 * Courier GST and surcharges stay inside the provider total and are not added again.
 */
export function checkoutDeliveryMessage(reason = "") {
  if (reason === "invalid_pin") return "Enter a valid six-digit PIN code. Delivery is unavailable.";
  if (reason === "SERVICEABILITY_EMBARGO" || reason === "serviceability_restricted") {
    return "Delivery is unavailable for this PIN code because the destination is under embargo.";
  }
  if (reason === "PIN_NOT_SERVICEABLE" || reason === "PIN_NOT_FOUND" || reason === "unserviceable") {
    return "Delivery is unavailable for this PIN code.";
  }
  if (
    reason === "serviceability_expired" ||
    reason === "serviceability_time_future" ||
    reason === "serviceability_time_invalid" ||
    reason === "provider_quoted_at_stale" ||
    reason === "provider_quoted_at_future"
  ) {
    return "Delivery is unavailable because serviceability evidence is no longer current.";
  }
  if (reason === "route_unverified") return "Delivery is unavailable because route eligibility is not verified.";
  if (reason === "mode_unverified") return "The selected delivery mode is not verified as available.";
  if (reason === "shipping_rate_unavailable") return "Delivery is unavailable because a verified shipping rate is not available.";
  return "Delivery is unavailable because destination serviceability could not be verified.";
}

function destinationEvidenceRow(evidence = {}) {
  const documentedPinDecision = evidence.documentedPinDecision
    || (evidence.embargo === false && evidence.temporaryRestriction === false && evidence.prepaid === true ? "serviceable" : "");
  return {
    found: evidence.found === false
      ? false
      : evidence.found === true || evidence.prepaid === true || evidence.cod === true,
    embargo: evidence.embargo === true,
    remarksIndicateEmbargo: evidence.remarksIndicateEmbargo === true,
    covidZone: evidence.covidZone ?? null,
    temporaryRestriction: evidence.temporaryRestriction,
    restrictionMetadataUnresolved: evidence.restrictionMetadataUnresolved === true || evidence.covidZone === "G",
    documentedPinDecision,
    prepaid: evidence.prepaid === true,
    cod: evidence.cod === true,
    routeVerified: evidence.routeVerified === true,
  };
}

export function resolveCheckoutDeliveryDecision({
  pin = "",
  eligiblePins = null,
  evidence = null,
  shippingQuoteAvailable = false,
  shippingMode = "surface",
  originPin = CHECKOUT_ORIGIN_PIN,
  nowMs = Date.now(),
} = {}) {
  const normalized = normalizeIndianPin(pin);
  const emptyPolicy = evaluateCheckoutDeliveryPolicy({
    pin: normalized.error ? "" : normalized.pin,
    eligiblePins,
    evidence: null,
    shippingQuoteAvailable: false,
  });
  if (normalized.error) {
    return {
      ok: false,
      reason: "invalid_pin",
      code: "DELIVERY_PIN_INVALID",
      message: checkoutDeliveryMessage("invalid_pin"),
      policy: emptyPolicy,
    };
  }
  if (!evidence || typeof evidence !== "object") {
    return {
      ok: false,
      reason: "serviceability_missing",
      code: "SERVICEABILITY_UNRESOLVED",
      message: checkoutDeliveryMessage("serviceability_missing"),
      policy: emptyPolicy,
    };
  }
  if (
    (evidence.destinationPin && String(evidence.destinationPin) !== normalized.pin) ||
    (evidence.originPin && String(evidence.originPin) !== String(originPin))
  ) {
    return {
      ok: false,
      reason: "serviceability_pin_mismatch",
      code: "SERVICEABILITY_CONTRADICTORY",
      message: checkoutDeliveryMessage("serviceability_pin_mismatch"),
      policy: emptyPolicy,
    };
  }
  const checked = Date.parse(evidence.checkedAt);
  if (!Number.isFinite(checked)) {
    return {
      ok: false,
      reason: "serviceability_time_invalid",
      code: "SERVICEABILITY_UNRESOLVED",
      message: checkoutDeliveryMessage("serviceability_time_invalid"),
      policy: emptyPolicy,
    };
  }
  if (checked > nowMs) {
    return {
      ok: false,
      reason: "serviceability_time_future",
      code: "SERVICEABILITY_STALE",
      message: checkoutDeliveryMessage("serviceability_time_future"),
      policy: emptyPolicy,
    };
  }
  if (nowMs - checked > CHECKOUT_QUOTE_TTL_MS) {
    return {
      ok: false,
      reason: "serviceability_expired",
      code: "SERVICEABILITY_STALE",
      message: checkoutDeliveryMessage("serviceability_expired"),
      policy: emptyPolicy,
    };
  }
  if (evidence.expiresAt) {
    const expires = Date.parse(evidence.expiresAt);
    if (!Number.isFinite(expires) || expires <= nowMs) {
      return {
        ok: false,
        reason: "serviceability_expired",
        code: "SERVICEABILITY_STALE",
        message: checkoutDeliveryMessage("serviceability_expired"),
        policy: emptyPolicy,
      };
    }
  }
  const row = destinationEvidenceRow(evidence);
  const destination = checkoutDestinationState(row);
  const policy = evaluateCheckoutDeliveryPolicy({
    pin: normalized.pin,
    eligiblePins,
    evidence: { ...row, routeVerified: evidence.routeVerified === true },
    shippingQuoteAvailable: shippingQuoteAvailable === true,
  });
  if (destination.state === "unserviceable") {
    return {
      ok: false,
      reason: destination.reason || "unserviceable",
      code: destination.reason || "DESTINATION_UNSERVICEABLE",
      message: checkoutDeliveryMessage(destination.reason || "unserviceable"),
      policy,
    };
  }
  if (destination.state !== "serviceable") {
    return {
      ok: false,
      reason: destination.reason || "SERVICEABILITY_REMARKS_UNRESOLVED",
      code: destination.reason || "SERVICEABILITY_UNRESOLVED",
      message: checkoutDeliveryMessage(destination.reason || "SERVICEABILITY_REMARKS_UNRESOLVED"),
      policy,
    };
  }
  if (
    evidence.serviceable === false ||
    evidence.prepaidServiceable === false ||
    (evidence.ok === false && evidence.reason)
  ) {
    return {
      ok: false,
      reason: "serviceability_contradictory",
      code: "SERVICEABILITY_CONTRADICTORY",
      message: checkoutDeliveryMessage("serviceability_contradictory"),
      policy,
    };
  }
  if (evidence.routeVerified !== true) {
    return {
      ok: false,
      reason: "route_unverified",
      code: "ROUTE_UNVERIFIED",
      message: checkoutDeliveryMessage("route_unverified"),
      policy,
    };
  }
  const mode = String(shippingMode || "surface").toLowerCase() === "express" ? "express" : "surface";
  if (mode === "express" ? evidence.expressAvailable !== true : evidence.surfaceAvailable !== true) {
    return {
      ok: false,
      reason: "mode_unverified",
      code: "MODE_UNVERIFIED",
      message: checkoutDeliveryMessage("mode_unverified"),
      policy,
    };
  }
  if (shippingQuoteAvailable !== true || policy.deliveryAvailable !== true) {
    return {
      ok: false,
      reason: "shipping_rate_unavailable",
      code: "SHIPPING_RATE_UNAVAILABLE",
      message: checkoutDeliveryMessage("shipping_rate_unavailable"),
      policy,
    };
  }
  return {
    ok: true,
    reason: "",
    code: "",
    message: "",
    policy,
    destination,
  };
}

export function assertCheckoutDeliveryEligible(quote = {}, nowMs = Date.now()) {
  if (String(quote.deliveryMethod || "Standard") === "Porter") {
    return { ok: true, reason: "porter" };
  }
  const decision = resolveCheckoutDeliveryDecision({
    pin: quote.destinationPin || quote.serviceabilityEvidence?.destinationPin,
    eligiblePins: quote.eligiblePins,
    evidence: quote.serviceabilityEvidence || null,
    shippingQuoteAvailable: quote.shippingRule != null || Number.isFinite(Number(quote.shippingFee)),
    shippingMode: quote.shippingMode || "surface",
    originPin: quote.originPin || CHECKOUT_ORIGIN_PIN,
    nowMs,
  });
  if (!decision.ok) return decision;
  if (quote.deliveryPolicy && quote.deliveryPolicy.deliveryAvailable !== true) {
    return {
      ok: false,
      reason: "serviceability_missing",
      code: "SERVICEABILITY_UNRESOLVED",
      message: checkoutDeliveryMessage("serviceability_missing"),
      policy: decision.policy,
    };
  }
  if (quote.covidZoneUnrestricted === true || decision.policy?.covidZoneUnrestricted === true) {
    return {
      ok: false,
      reason: "COVID_ZONE_UNDOCUMENTED",
      code: "COVID_ZONE_UNDOCUMENTED",
      message: checkoutDeliveryMessage("COVID_ZONE_UNDOCUMENTED"),
      policy: decision.policy,
    };
  }
  return decision;
}

export function assertCheckoutPaymentReconciliation(quote = {}, payment = {}, env = process.env) {
  if (
    payment.clientSnapshot != null ||
    payment.clientQuoteSnapshot != null ||
    quote.clientSnapshot != null ||
    payment.clientShippingFee != null ||
    payment.serviceabilityEvidence != null
  ) {
    throw reconciliationError("CLIENT_SNAPSHOT_REJECTED");
  }
  const liveCommercial = checkoutEnabled(env) || quote.commercialShippingActive === true;
  const courierCheckout = liveCommercial && (
    quote.surfaceCheckoutProvider === true
    || quote.serviceabilityEvidence != null
    || quote.deliveryPolicy != null
  );
  if (courierCheckout) {
    const delivery = assertCheckoutDeliveryEligible(quote, payment.nowMs ?? Date.now());
    if (!delivery.ok) {
      const missing = delivery.reason === "serviceability_missing" || quote.serviceabilityEvidence == null;
      throw reconciliationError(missing ? "SERVICEABILITY_MISSING" : String(delivery.code || delivery.reason || "SERVICEABILITY_UNRESOLVED").toUpperCase());
    }
  }
  const method = String(payment.paymentMethod || "");
  if ((method === "Full COD" || method === "COD" || method === "Cash on Delivery") && quote.paymentOptions?.fullCod?.enabled !== true) {
    throw reconciliationError("COD_ALLOWLIST_REQUIRED");
  }
  if (method === "Partial COD" && quote.paymentOptions?.partialCod?.enabled !== true) {
    throw reconciliationError("PARTIAL_COD_UNAVAILABLE");
  }
  if (courierCheckout && (method === "Full COD" || method === "COD" || method === "Cash on Delivery") && quote.deliveryPolicy && quote.deliveryPolicy.fullCodAllowed !== true) {
    throw reconciliationError("COD_ALLOWLIST_REQUIRED");
  }
  if (courierCheckout && method === "Partial COD" && quote.deliveryPolicy && quote.deliveryPolicy.partialCodAllowed !== true) {
    throw reconciliationError("PARTIAL_COD_UNAVAILABLE");
  }
  if (payment.amount != null && amountPaise(payment.amount) !== amountPaise(quote.totalAmount)) {
    throw reconciliationError("PAYMENT_AMOUNT_MISMATCH");
  }
  if (String(quote.deliveryMethod || "Standard") === "Porter") {
    return { ok: true, reason: "porter" };
  }
  if (quote.commercialShippingRequired === true && quote.commercialShippingActive !== true) {
    throw reconciliationError("QUOTE_INCOMPLETE");
  }
  if (!checkoutEnabled(env) && quote.commercialShippingActive !== true) {
    return { ok: true, reason: "legacy_flat" };
  }
  if (quote.shippingVerified !== true || quote.shippingQuoteRequired === true || quote.commercialShippingActive !== true) {
    throw reconciliationError("QUOTE_INCOMPLETE");
  }
  const customer = amountPaise(quote.customerShipping);
  const fee = amountPaise(quote.shippingFee);
  const courier = amountPaise(quote.courierCharge);
  const contribution = amountPaise(quote.gcContribution);
  const merchandise = amountPaise(quote.discountedSubtotal);
  const tax = amountPaise(quote.taxAmount || 0);
  const total = amountPaise(quote.totalAmount);
  if ([customer, fee, courier, contribution, merchandise, tax, total].some((value) => value == null || value < 0)) {
    throw reconciliationError("AMOUNT_INCOMPLETE");
  }
  if (contribution > 9900) throw reconciliationError("CONTRIBUTION_CAP");
  if (customer !== fee) throw reconciliationError("CUSTOMER_SHIPPING_MISMATCH");
  if (quote.orderQuoteSnapshot) {
    const assessed = assessPersistedShippingSnapshot(quote.orderQuoteSnapshot);
    if (!assessed.ok) throw reconciliationError(assessed.reason.toUpperCase());
    const snap = quote.orderQuoteSnapshot.shippingSnapshot;
    if (amountPaise(snap.courierTotal) !== courier || amountPaise(snap.customerShipping) !== customer) {
      throw reconciliationError("SHIPPING_SNAPSHOT_MISMATCH");
    }
    if (amountPaise(snap.reconciliation?.productTax ?? 0) !== tax) {
      throw reconciliationError("PRODUCT_TAX_MISMATCH");
    }
  }
  if (merchandise + fee + tax !== total) throw reconciliationError("GRAND_TOTAL_MISMATCH");
  if (customer + contribution !== courier) throw reconciliationError("CONTRIBUTION_MISMATCH");
  const quoteMode = String(quote.shippingMode || quote.mode || "surface").toLowerCase() === "express"
    ? "express"
    : "surface";
  const expected = applyShippingContribution({
    merchandise: (merchandise / 100).toFixed(2),
    courierCharge: (courier / 100).toFixed(2),
    mode: quoteMode,
    surfaceCost: quote.surfaceCost != null ? String(quote.surfaceCost) : (quoteMode === "surface" ? (courier / 100).toFixed(2) : undefined),
    expressCost: quote.expressCost != null ? String(quote.expressCost) : (quoteMode === "express" ? (courier / 100).toFixed(2) : undefined),
    couponShippingOff: Boolean(quote.couponFreeShipping),
  });
  if (amountPaise(expected.customerShipping) !== customer || amountPaise(expected.gcContribution) !== contribution) {
    throw reconciliationError("CUSTOMER_SHIPPING_POLICY_MISMATCH");
  }
  if (method === "Full COD" || method === "COD" || method === "Cash on Delivery") {
    if (quote.paymentOptions?.fullCod?.enabled !== true) throw reconciliationError("COD_ALLOWLIST_REQUIRED");
  }
  if (payment.clientCodAllowed === true && quote.paymentOptions?.fullCod?.enabled !== true) {
    throw reconciliationError("COD_ALLOWLIST_REQUIRED");
  }
  if (payment.amount != null && amountPaise(payment.amount) !== total) {
    throw reconciliationError("PAYMENT_AMOUNT_MISMATCH");
  }
  if (method === "Full Online" && payment.amountOnline != null && amountPaise(payment.amountOnline) !== total) {
    throw reconciliationError("PAYMENT_AMOUNT_MISMATCH");
  }
  assertSurfaceProviderEvidence(quote, payment.nowMs ?? Date.now());
  return { ok: true, customerPaise: customer, totalPaise: total, courierTaxIncludedInCourierTotal: true };
}

function assertSurfaceProviderEvidence(quote, atMs) {
  if (quote.surfaceCheckoutProvider !== true) return;
  const freshness = assessProviderQuotedAt(quote.providerQuotedAt, atMs);
  if (!freshness.ok) throw reconciliationError(freshness.reason.toUpperCase());
  const evidence = assessServiceabilityEvidence(quote.serviceabilityEvidence, {
    originPin: quote.originPin || CHECKOUT_ORIGIN_PIN,
    destinationPin: quote.destinationPin,
    nowMs: atMs,
  });
  if (!evidence.ok) throw reconciliationError(String(evidence.reason || "serviceability_missing").toUpperCase());
}

/**
 * Recompute fingerprint / expiry at payment time. Fail closed on mismatch or expiry.
 */
export function verifyCheckoutShippingQuote(quote = {}, context = {}, env = process.env, nowMs = Date.now()) {
  if (String(quote.deliveryMethod || "Standard") === "Porter") {
    return { ok: true, accepted: true, reason: "porter_buyer_pays" };
  }
  const liveCommercial = checkoutEnabled(env) || quote.commercialShippingActive === true;
  const courierCheckout = liveCommercial && (
    quote.surfaceCheckoutProvider === true
    || quote.serviceabilityEvidence != null
    || quote.deliveryPolicy != null
  );
  if (courierCheckout) {
    const delivery = assertCheckoutDeliveryEligible(quote, nowMs);
    if (!delivery.ok) {
      return { ok: false, accepted: false, reason: delivery.reason || "unserviceable" };
    }
  }
  if (context.destinationPin && quote.destinationPin && String(context.destinationPin) !== String(quote.destinationPin)) {
    return { ok: false, accepted: false, reason: "serviceability_pin_mismatch" };
  }
  if (quote.commercialShippingRequired === true && quote.commercialShippingActive !== true) {
    return { ok: false, accepted: false, reason: "missing_verified_quote" };
  }
  if (!checkoutEnabled(env) && quote.commercialShippingActive !== true) {
    return { ok: true, accepted: true, reason: "legacy_flat" };
  }
  if (!quote.shippingVerified || quote.shippingQuoteRequired) {
    return { ok: false, accepted: false, reason: "missing_verified_quote" };
  }
  if (quote.shippingServiceable === false || quote.shippingStatus === "unserviceable") {
    return { ok: false, accepted: false, reason: "unserviceable" };
  }
  const expiresAt = quote.shippingQuoteExpiresAt || quote.shippingFingerprintExpiresAt;
  if (expiresAt && nowMs > new Date(expiresAt).getTime()) {
    return { ok: false, accepted: false, reason: "expired_quote" };
  }
  if (quote.surfaceCheckoutProvider === true) {
    const freshness = assessProviderQuotedAt(quote.providerQuotedAt, nowMs);
    if (!freshness.ok) return { ok: false, accepted: false, reason: freshness.reason };
    const evidence = assessServiceabilityEvidence(quote.serviceabilityEvidence || quote.shippingServiceability, {
      originPin: quote.originPin || CHECKOUT_ORIGIN_PIN,
      destinationPin: context.destinationPin || quote.destinationPin,
      nowMs,
    });
    if (!evidence.ok) return { ok: false, accepted: false, reason: evidence.reason };
  }

  const fingerprintInput = buildCheckoutShippingFingerprintInput({
    items: context.cartItems || context.items || quote.items || [],
    merchandise: context.merchandise ?? quote.discountedSubtotal ?? quote.subtotal,
    discountAmount: context.discountAmount ?? quote.discountAmount,
    destinationPin: context.destinationPin || context.pin || quote.destinationPin,
    mode: context.mode || quote.shippingMode || quote.shippingFingerprintMode || "surface",
    chargeableWeightGrams: context.chargeableWeightGrams ?? quote.chargeableWeightGrams,
    actualWeightGrams: context.actualWeightGrams ?? quote.actualWeightGrams,
    volumetricWeightGrams: context.volumetricWeightGrams ?? quote.volumetricWeightGrams,
    packagingWeight: context.packagingWeight ?? quote.packagingWeight,
    packedDimensions: context.packedDimensions || quote.packedDimensions,
    divisor: context.divisor ?? quote.volumetricDivisor ?? quote.parcel?.divisor,
    packagingId: context.packagingId ?? quote.packagingId,
    measurementVersion: context.measurementVersion ?? quote.measurementVersion,
    providerTotal: context.providerTotal ?? quote.providerTotal ?? quote.courierCharge,
    customerCharge: context.customerCharge ?? quote.customerShipping,
    paymentMode: context.paymentMode || quote.shippingFingerprintPaymentMode || "prepaid",
    expiresAt,
  });

  const stored = quote.storedShippingFingerprint || quote.shippingFingerprint;
  const accepted = acceptQuote(stored, fingerprintInput);
  if (!accepted.accepted) {
    return { ok: false, accepted: false, reason: "stale_or_modified", fingerprintInput };
  }
  return { ok: true, accepted: true, reason: "verified", fingerprintInput };
}

export function createMockCheckoutQuoteProvider(fixtures = {}) {
  return async function mockCheckoutQuoteProvider(request) {
    const key = `${request.mode}|${request.destinationPin}|${request.paymentMode}`;
    const fixture = fixtures[key] || fixtures[request.mode] || fixtures.default;
    if (!fixture) {
      return { ok: false, prepaidServiceable: false, reason: "fixture_missing" };
    }
    if (fixture.prepaidServiceable === false) {
      return { ok: false, prepaidServiceable: false, reason: fixture.reason || "unserviceable" };
    }
    return {
      ok: true,
      prepaidServiceable: fixture.prepaidServiceable !== false,
      record: fixture.chargeRecord || fixture.record,
      quotedAt: fixture.quotedAt || new Date().toISOString(),
    };
  };
}
