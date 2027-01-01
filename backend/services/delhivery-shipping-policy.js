import {
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_RESTRICTION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_PRODUCT_ID,
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_RESTRICTION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_PILOT_SKU,
  readApprovedCheckoutShippingPilotCustomerId,
} from "./delhivery-checkout-shipping-pilot-scope.js";

/** Confirmed Golden Creation shipping contribution settings. */
export const DEFAULT_SHIPPING_CONTRIBUTION = {
  enabled: true,
  minimumOrderValue: "1000.00",
  maximumContribution: "99.00",
  surfaceEnabled: true,
  expressEnabled: true,
};

/** Hard ceiling. Golden Creation never contributes more than this amount. */
export const APPROVED_MAX_CONTRIBUTION_RUPEES = "99.00";
export const APPROVED_CONTRIBUTION_THRESHOLD_RUPEES = "1000.00";
/** Closed-gate legacy Standard charge retained only while live checkout shipping stays OFF. */
export const APPROVED_STANDARD_SHIPPING_RUPEES = "99.00";
export const APPROVED_FREE_SHIPPING_THRESHOLD_RUPEES = "1000.00";

export function resolveShippingSettings(override = {}) {
  const merged = { ...DEFAULT_SHIPPING_CONTRIBUTION, ...override };
  const configuredMax = moneySafe(merged.maximumContribution);
  const hardCap = moneySafe(APPROVED_MAX_CONTRIBUTION_RUPEES);
  const capped = configuredMax == null ? hardCap : Math.min(configuredMax, hardCap);
  return {
    ...merged,
    minimumOrderValue: APPROVED_CONTRIBUTION_THRESHOLD_RUPEES,
    maximumContribution: rupeesSafe(capped),
  };
}

function moneySafe(value) {
  try {
    return money(value);
  } catch {
    return null;
  }
}

function rupeesSafe(paise) {
  return (Number(paise) / 100).toFixed(2);
}

const money = (value) => {
  const text = String(value ?? "").trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) throw Object.assign(new Error("Amounts must be exact decimal values."), { code: "AMOUNT" });
  const negative = text.startsWith("-");
  const [whole, fraction = ""] = text.replace("-", "").split(".");
  return (negative ? -1 : 1) * (Number(whole) * 100 + Number(fraction.padEnd(2, "0")));
};
const rupees = (paise) => (paise / 100).toFixed(2);

/**
 * Closed-gate Standard charge used only while live checkout shipping stays OFF.
 * Merchandise below ₹1000 → ₹99; ₹1000 and above → ₹0.
 */
export function closedGateStandardCustomerShipping(merchandise = 0) {
  return money(merchandise) < money(APPROVED_FREE_SHIPPING_THRESHOLD_RUPEES)
    ? APPROVED_STANDARD_SHIPPING_RUPEES
    : "0.00";
}

/**
 * Confirmed contribution split for a verified applicable courier charge.
 * The applicable charge is the Delhivery commercial total and already includes
 * courier shipping, COD handling and GST exactly once.
 * Merchandise <= ₹1000: customer pays the full applicable charge; GC contribution = 0.
 * Merchandise > ₹1000: GC contribution = min(99, applicable charge); customer = charge − contribution.
 * Shipping coupons cannot bypass this split. COD handling is not added again.
 */
export function splitConfirmedShippingContribution({
  merchandise = 0,
  shippingCharge = 0,
  settings = DEFAULT_SHIPPING_CONTRIBUTION,
} = {}) {
  const resolved = resolveShippingSettings(settings);
  const charge = money(shippingCharge);
  if (charge < 0) throw Object.assign(new Error("Courier charge cannot be negative."), { code: "COURIER_CHARGE_INVALID" });
  const merch = money(merchandise);
  const threshold = money(resolved.minimumOrderValue);
  const maxContribution = resolved.enabled === false ? 0 : money(resolved.maximumContribution);
  const contribution = merch <= threshold ? 0 : Math.min(maxContribution, charge);
  return {
    shippingCharge: rupees(charge),
    customerShipping: rupees(charge - contribution),
    gcContribution: rupees(contribution),
    contributionApplied: contribution > 0,
    merchandiseAtOrBelowThreshold: merch <= threshold,
  };
}

/**
 * Authoritative customer charge for a verified applicable shipping amount.
 * Coupon flags are ignored. A missing charge returns null so callers can fail closed.
 */
export function approvedStandardCustomerShipping(merchandise = 0, { courierCharge = null, shippingCharge = null, settings } = {}) {
  const charge = shippingCharge ?? courierCharge;
  if (charge == null || charge === "") return null;
  return splitConfirmedShippingContribution({ merchandise, shippingCharge: charge, settings }).customerShipping;
}

function verifiedApplicableCharge(input = {}, mode = "surface") {
  if (mode === "express") return input.expressCost ?? input.courierCharge ?? null;
  return input.surfaceCost ?? input.courierCharge ?? input.shippingCharge ?? null;
}

/**
 * Single authoritative customer shipping formula for checkout / commercial / Razorpay.
 * Surface and Express both use the confirmed contribution split on the verified applicable charge.
 * A missing or unverified quote fails closed. Porter stays buyer-paid. Coupons cannot bypass the cap.
 */
export function calculateApprovedCustomerShipping(input = {}) {
  const deliveryMethod = String(input.deliveryMethod || "").trim();
  if (deliveryMethod === "Porter" || input.porter === true) {
    return {
      mode: "porter",
      standardCharge: "0.00",
      expressSurcharge: "0.00",
      customerShipping: "0.00",
      gcContribution: "0.00",
      expressAvailable: false,
      quoteRequired: false,
      codHandlingBorneByGoldenCreation: false,
      codHandlingIncludedInApplicableCharge: true,
    };
  }

  const merchandise = input.merchandise ?? input.subtotal ?? 0;
  const mode = String(input.mode || "surface").trim().toLowerCase() === "express" ? "express" : "surface";
  const settings = input.settings || DEFAULT_SHIPPING_CONTRIBUTION;

  if (mode !== "express") {
    const charge = verifiedApplicableCharge(input, "surface");
    if (charge == null || charge === "" || input.surfaceNonCommercial || input.divisorMismatch || input.unreliableQuote) {
      return {
        mode: "surface",
        standardCharge: null,
        expressSurcharge: "0.00",
        customerShipping: null,
        gcContribution: null,
        expressAvailable: false,
        quoteRequired: true,
        message: "A verified shipping quote is required.",
        codHandlingBorneByGoldenCreation: false,
        codHandlingIncludedInApplicableCharge: true,
      };
    }
    const split = splitConfirmedShippingContribution({ merchandise, shippingCharge: charge, settings });
    return {
      mode: "surface",
      standardCharge: split.customerShipping,
      expressSurcharge: "0.00",
      customerShipping: split.customerShipping,
      gcContribution: split.gcContribution,
      expressAvailable: false,
      quoteRequired: false,
      codHandlingBorneByGoldenCreation: false,
      codHandlingIncludedInApplicableCharge: true,
    };
  }

  if (input.serviceable === false || input.embargo) {
    return {
      mode: "express",
      standardCharge: null,
      expressSurcharge: null,
      customerShipping: null,
      gcContribution: null,
      expressAvailable: false,
      quoteRequired: true,
      message: "Express is unavailable for this PIN.",
      codHandlingBorneByGoldenCreation: false,
      codHandlingIncludedInApplicableCharge: true,
    };
  }
  if (input.surfaceCost == null || input.expressCost == null || input.surfaceCost === "" || input.expressCost === "") {
    return {
      mode: "express",
      standardCharge: null,
      expressSurcharge: null,
      customerShipping: null,
      gcContribution: null,
      expressAvailable: false,
      quoteRequired: true,
      message: "Express is unavailable because a verified quote is missing.",
      codHandlingBorneByGoldenCreation: false,
      codHandlingIncludedInApplicableCharge: true,
    };
  }
  if (input.surfaceNonCommercial || input.expressNonCommercial || input.divisorMismatch || input.unreliableQuote) {
    return {
      mode: "express",
      standardCharge: null,
      expressSurcharge: null,
      customerShipping: null,
      gcContribution: null,
      expressAvailable: false,
      quoteRequired: true,
      message: "Express is unavailable until the courier quotes are verified.",
      codHandlingBorneByGoldenCreation: false,
      codHandlingIncludedInApplicableCharge: true,
    };
  }
  if (input.codHandlingSeparated !== true && ["cod", "partial-cod"].includes(String(input.paymentMode || ""))) {
    return {
      mode: "express",
      standardCharge: null,
      expressSurcharge: null,
      customerShipping: null,
      gcContribution: null,
      expressAvailable: false,
      quoteRequired: true,
      message: "Express is unavailable until COD handling can be separated from the courier quote.",
      codHandlingBorneByGoldenCreation: false,
      codHandlingIncludedInApplicableCharge: true,
    };
  }

  const surcharge = Math.max(0, money(input.expressCost) - money(input.surfaceCost));
  const split = splitConfirmedShippingContribution({
    merchandise,
    shippingCharge: input.expressCost,
    settings,
  });
  return {
    mode: "express",
    standardCharge: split.customerShipping,
    expressSurcharge: rupees(surcharge),
    customerShipping: split.customerShipping,
    gcContribution: split.gcContribution,
    expressAvailable: true,
    quoteRequired: false,
    codHandlingBorneByGoldenCreation: false,
    codHandlingIncludedInApplicableCharge: true,
  };
}

/**
 * Separates a verified courier charge from the confirmed customer shipping amount.
 * GC contribution is capped and never exceeds ₹99.
 */
export function allocateShippingEconomics({
  merchandise = 0,
  courierCharge = 0,
  customerShipping = null,
  couponShippingOff = false,
  mode = "surface",
  surfaceCost,
  expressCost,
  deliveryMethod,
  settings = DEFAULT_SHIPPING_CONTRIBUTION,
} = {}) {
  void couponShippingOff; // shipping coupons cannot bypass the confirmed cap
  const charge = money(courierCharge);
  if (charge < 0) throw Object.assign(new Error("Courier charge cannot be negative."), { code: "COURIER_CHARGE_INVALID" });
  const priced = calculateApprovedCustomerShipping({
    merchandise,
    mode,
    surfaceCost: surfaceCost ?? (mode === "express" ? undefined : courierCharge),
    expressCost: expressCost ?? (mode === "express" ? courierCharge : undefined),
    courierCharge,
    deliveryMethod,
    settings,
  });
  if (priced.customerShipping == null) {
    throw Object.assign(new Error("A verified shipping quote is required."), { code: "SHIPPING_QUOTE_REQUIRED" });
  }
  const split = splitConfirmedShippingContribution({
    merchandise,
    shippingCharge: courierCharge,
    settings,
  });
  if (customerShipping != null && rupees(money(customerShipping)) !== split.customerShipping) {
    throw Object.assign(new Error("Customer shipping must follow the confirmed contribution formula."), { code: "SHIPPING_FORMULA_MISMATCH" });
  }
  const contribution = money(split.gcContribution);
  if (contribution > money(APPROVED_MAX_CONTRIBUTION_RUPEES)) {
    throw Object.assign(new Error("Golden Creation shipping contribution cannot exceed ₹99."), { code: "CONTRIBUTION_CAP" });
  }
  if (money(split.customerShipping) + contribution !== charge) {
    throw Object.assign(new Error("Customer shipping and contribution must equal the verified charge."), { code: "SHIPPING_SPLIT_MISMATCH" });
  }
  return {
    courierCharge: rupees(charge),
    customerShipping: split.customerShipping,
    gcContribution: split.gcContribution,
    standardCharge: priced.standardCharge,
    expressSurcharge: priced.expressSurcharge,
    expressAvailable: priced.expressAvailable === true,
    booksShipment: false,
  };
}

/**
 * Compatibility wrapper for callers that still import applyShippingContribution.
 * Customer payable uses the confirmed contribution formula.
 */
export function applyShippingContribution({
  merchandise = 0,
  courierCharge = 0,
  couponShippingOff = false,
  settings = DEFAULT_SHIPPING_CONTRIBUTION,
  mode = "surface",
  surfaceCost,
  expressCost,
  deliveryMethod,
} = {}) {
  return allocateShippingEconomics({
    merchandise,
    courierCharge,
    couponShippingOff,
    settings,
    mode,
    surfaceCost,
    expressCost,
    deliveryMethod,
  });
}

export function checkoutEnabled(env = process.env) {
  return ["1", "true", "yes", "on"].includes(String(env.DELHIVERY_CHECKOUT_ENABLED || "").trim().toLowerCase());
}

/** Source activation for checkout Delhivery shipping. Remains false until separate owner approval. */
export const DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED = false;

/** Production checkout shipping execution. Remains false until separate owner approval. */
export const DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED = false;

/** Runtime emergency kill-switch. Set true + restart workers to close live checkout shipping without redeploy. */
export const DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED_ENV = "DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED";

export function isCheckoutShippingGateClosed(env = {}) {
  return ["1", "true", "yes", "on"].includes(
    String(env?.[DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED_ENV] || "").trim().toLowerCase()
  );
}

/** Restricted live checkout runtime. Default OFF. Does not open global shipping. */
export const DELHIVERY_CHECKOUT_SHIPPING_PILOT_RUNTIME_ENV =
  "DELHIVERY_CHECKOUT_SHIPPING_PILOT_RUNTIME_ENABLED";

function flagOn(value) {
  return ["1", "true", "yes", "on"].includes(String(value ?? "").trim().toLowerCase());
}

/**
 * Restricted live checkout for the approved pilot customer and SKU only.
 * Requires an explicit runtime flag, configured customer ID, global checkout OFF,
 * source activation/execution OFF, and a clear kill-switch.
 */
export function checkoutShippingPilotRuntimeEnabled(env = process.env) {
  return flagOn(env?.[DELHIVERY_CHECKOUT_SHIPPING_PILOT_RUNTIME_ENV])
    && readApprovedCheckoutShippingPilotCustomerId(env) > 0
    && DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED !== true
    && DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED !== true
    && !checkoutEnabled(env)
    && !isCheckoutShippingGateClosed(env);
}

/**
 * Effective live checkout shipping integration.
 * Requires source activation + execution, env DELHIVERY_CHECKOUT_ENABLED, and a clear kill-switch.
 */
export function checkoutShippingIntegrationEnabled(env = process.env) {
  return DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED === true
    && DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED === true
    && checkoutEnabled(env)
    && !isCheckoutShippingGateClosed(env);
}

export function checkoutShippingLiveQuotesEnabled(env = process.env) {
  return checkoutShippingIntegrationEnabled(env) || checkoutShippingPilotRuntimeEnabled(env);
}

export function describeCheckoutShippingClosure(env = {}) {
  return {
    immediate: `Set ${DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED_ENV}=true on the production host/process and restart Node workers. Unset ${DELHIVERY_CHECKOUT_SHIPPING_PILOT_RUNTIME_ENV} to close the restricted pilot. No code redeploy required.`,
    durable: "Set DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED and DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED to false in delhivery-shipping-policy.js, commit, push, and redeploy. Keep DELHIVERY_CHECKOUT_ENABLED unset/false. Keep the restricted pilot runtime unset/false.",
    gateClosedEnv: DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED_ENV,
    pilotRuntimeEnv: DELHIVERY_CHECKOUT_SHIPPING_PILOT_RUNTIME_ENV,
    activationEnabled: DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED === true,
    executionEnabled: DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED === true,
    checkoutEnabled: checkoutEnabled(env),
    liveEnabled: checkoutShippingIntegrationEnabled(env),
    pilotRuntimeEnabled: checkoutShippingPilotRuntimeEnabled(env),
  };
}

/** Explicit fake-only marker. Request bodies cannot contain this symbol. */
export const ISOLATED_FAKE_CHECKOUT = Symbol("isolated-fake-delhivery-checkout");

function checkoutExecutionAuthorized(deps = {}) {
  if (deps.isolatedFakeCheckout === ISOLATED_FAKE_CHECKOUT) return true;
  return checkoutShippingIntegrationEnabled(deps.env || {});
}

/**
 * B112 — Checkout shipping readiness without activating checkout Delhivery shipping.
 * Confirmed contribution split applies once a verified quote exists. Porter stays buyer-paid.
 */
export function describeCheckoutShippingReadiness(env = process.env, packagingStats = {}) {
  const enabled = checkoutEnabled(env);
  const live = checkoutShippingIntegrationEnabled(env);
  const verified = Number(packagingStats.verified || 0);
  const incomplete = Number(packagingStats.incomplete || 0);
  const total = Number(packagingStats.total || verified + incomplete);
  return {
    checkoutShippingEnabled: enabled,
    checkoutShippingActivationEnabled: DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED === true,
    checkoutShippingExecutionEnabled: DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED === true,
    checkoutShippingGateClosed: isCheckoutShippingGateClosed(env),
    checkoutShippingLiveEnabled: live,
    checkoutShippingPilotRuntimeEnabled: checkoutShippingPilotRuntimeEnabled(env),
    checkoutShippingPilotLiveEnabled: checkoutShippingPilotRuntimeEnabled(env),
    activationWithheld: !live && !checkoutShippingPilotRuntimeEnabled(env),
    registeredProvider: false,
    expressCheckoutProviderRegistered: false,
    packagingMasterRequired: false,
    packagingAutoSelectionEnabled: false,
    packagingManualAssignmentRequired: false,
    packagingVerifiedCount: verified,
    packagingIncompleteCount: incomplete,
    packagingTotalCount: total,
    measurementImportApproved: false,
    checkoutShippingPilotRestrictionEnabled: DELHIVERY_CHECKOUT_SHIPPING_PILOT_RESTRICTION_ENABLED === true,
    checkoutShippingPilotProductId: DELHIVERY_CHECKOUT_SHIPPING_PILOT_PRODUCT_ID,
    checkoutShippingPilotSku: DELHIVERY_CHECKOUT_SHIPPING_PILOT_SKU,
    checkoutShippingPilotCustomerRestrictionEnabled:
      DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_RESTRICTION_ENABLED === true,
    policy: {
      merchandiseAtOrBelowThreshold: "customer_pays_full_applicable_charge",
      merchandiseAboveThreshold: "gc_contribution_min_99_including_cod_handling_and_gst",
      contributionThreshold: APPROVED_CONTRIBUTION_THRESHOLD_RUPEES,
      maximumContribution: APPROVED_MAX_CONTRIBUTION_RUPEES,
      closedGateStandardBelowThousand: "99.00",
      closedGateFreeStandardFrom: "1000.00",
      porterEligibleCharge: "0.00",
      expressApplicableCharge: "verified_express_quote",
      shippingCouponsBypassCap: false,
      applicableChargeIncludesCodHandlingAndGst: true,
      codCourierExpenseBearer: "included_in_applicable_charge",
      volumetricDivisorSurface: 5000,
      volumetricDivisorExpress: 5000,
    },
    booksShipment: false,
    automaticBooking: false,
    closure: describeCheckoutShippingClosure(env),
  };
}

export const SHIPPING_VERIFICATION_MESSAGE =
  "Shipping charges are being verified. Please try again.";

export const SHIPPING_CALCULATION_ERROR =
  "Unable to calculate shipping charges. Please try again.";

/**
 * Fail-closed shipping verification for checkout payment/order creation.
 * Live commercial verification requires source activation + execution + env flag.
 * Focused tests may set DELHIVERY_CHECKOUT_SHIPPING_VERIFICATION_TEST=1 with the
 * env flag to exercise commercial fail-closed rules without opening source gates.
 */
export function describeCheckoutShippingVerification(quote = {}, env = process.env, nowMs = Date.now()) {
  const deliveryMethod = String(quote.deliveryMethod || "Standard");
  if (deliveryMethod === "Porter") {
    return {
      shippingQuoteRequired: false,
      shippingVerified: true,
      shippingStatus: "porter_buyer_pays",
      shippingVerificationMessage: null,
      paymentAllowed: true,
    };
  }

  const testCommercial = ["1", "true", "yes", "on"].includes(
    String(env.DELHIVERY_CHECKOUT_SHIPPING_VERIFICATION_TEST || "").trim().toLowerCase()
  );
  const liveCheckoutRequired = quote.commercialShippingRequired === true
    || checkoutShippingLiveQuotesEnabled(env) && quote.liveCheckoutShipping === true;
  const commercialRequired = checkoutShippingIntegrationEnabled(env)
    || quote.commercialShippingActive === true
    || liveCheckoutRequired
    || (testCommercial && checkoutEnabled(env) && !isCheckoutShippingGateClosed(env));

  if (!commercialRequired) {
    return {
      shippingQuoteRequired: false,
      shippingVerified: true,
      shippingStatus: "legacy_flat",
      shippingVerificationMessage: null,
      paymentAllowed: true,
    };
  }

  const expired =
    quote.shippingQuoteExpiresAt &&
    Number.isFinite(new Date(quote.shippingQuoteExpiresAt).getTime()) &&
    nowMs > new Date(quote.shippingQuoteExpiresAt).getTime();

  const fingerprintOk =
    !expired &&
    quote.shippingFingerprintAccepted !== false &&
    (quote.shippingFingerprint == null ||
      quote.shippingFingerprintAccepted === true ||
      (quote.storedShippingFingerprint != null &&
        acceptQuote(quote.storedShippingFingerprint, {
          cart: quote.shippingFingerprintCart || "",
          merchandise: quote.shippingFingerprintMerchandise || "",
          discount: quote.shippingFingerprintDiscount || "",
          pin: quote.shippingFingerprintPin || "",
          parcels: quote.shippingFingerprintParcels || "",
          paymentMode: quote.shippingFingerprintPaymentMode || "",
          mode: quote.shippingFingerprintMode || "surface",
          customerCharge: quote.shippingFingerprintCustomerCharge || "",
          providerTotal: quote.shippingFingerprintProviderTotal || "",
          expiresAt: quote.shippingFingerprintExpiresAt || quote.shippingQuoteExpiresAt || "",
        }).accepted));

  const serviceabilityFailed = quote.shippingServiceable === false || quote.shippingStatus === "unserviceable";
  const measurementPending = quote.shippingStatus === "pending_measurement";
  const hasVerifiedCommercial =
    quote.shippingVerified === true &&
    quote.shippingQuoteRequired !== true &&
    quote.courierCharge != null &&
    quote.customerShipping != null &&
    fingerprintOk &&
    !serviceabilityFailed &&
    !measurementPending;

  if (hasVerifiedCommercial) {
    return {
      shippingQuoteRequired: false,
      shippingVerified: true,
      shippingStatus: quote.shippingStatus || "verified",
      shippingVerificationMessage: null,
      paymentAllowed: true,
    };
  }

  let shippingStatus = "pending_verification";
  if (serviceabilityFailed) shippingStatus = "unserviceable";
  else if (measurementPending) shippingStatus = "pending_measurement";
  else if (expired || quote.shippingFingerprintAccepted === false) shippingStatus = "stale_quote";
  else if (quote.shippingQuoteRequired === true || quote.courierCharge == null) {
    shippingStatus = quote.shippingStatus || "pending_verification";
  }

  return {
    shippingQuoteRequired: true,
    shippingVerified: false,
    shippingStatus,
    shippingVerificationMessage: liveCheckoutRequired ? SHIPPING_CALCULATION_ERROR : SHIPPING_VERIFICATION_MESSAGE,
    paymentAllowed: false,
  };
}

export function assertCheckoutShippingPaymentAllowed(quote = {}, env = process.env, nowMs = Date.now()) {
  const status = describeCheckoutShippingVerification(quote, env, nowMs);
  if (!status.paymentAllowed) {
    const error = new Error(
      status.shippingVerificationMessage
      || (quote.commercialShippingRequired === true ? SHIPPING_CALCULATION_ERROR : SHIPPING_VERIFICATION_MESSAGE)
    );
    error.statusCode = 422;
    error.code = "SHIPPING_QUOTE_REQUIRED";
    error.shippingStatus = status.shippingStatus;
    throw error;
  }
  return status;
}

export function attachCheckoutShippingVerification(quote = {}, env = process.env, nowMs = Date.now()) {
  const status = describeCheckoutShippingVerification(quote, env, nowMs);
  return {
    ...quote,
    shippingQuoteRequired: status.shippingQuoteRequired,
    shippingVerified: status.shippingVerified,
    shippingStatus: status.shippingStatus,
    shippingVerificationMessage: status.shippingVerificationMessage,
  };
}

export function customerShippingOffer(input = {}, env = process.env) {
  const enabled = checkoutEnabled(env);
  const preview = input.preview === true;
  const selected = input.mode === "express" ? "express" : "surface";
  const merchandise = input.subtotal ?? input.merchandise ?? 0;
  const hasCourier = input.courierCharge != null || input.surfaceCost != null || input.expressCost != null;

  if (input.porter) {
    return {
      enabled,
      defaultMode: "surface",
      selectedMode: enabled || preview ? selected : "surface",
      standardCharge: hasCourier || enabled || preview ? "0.00" : null,
      expressSurcharge: null,
      customerCharge: hasCourier || enabled || preview ? "0.00" : null,
      gcContribution: null,
      courierCharge: input.courierCharge ?? null,
      surfaceCost: input.surfaceCost ?? null,
      expressCost: input.expressCost ?? null,
      codHandlingBorneByGoldenCreation: false,
      codHandlingIncludedInApplicableCharge: true,
      expressAvailable: false,
      changesCheckout: false,
      automaticExpress: false,
      message: "Porter delivery is unchanged.",
    };
  }

  // Without a courier quote and without checkout/preview context, do not invent a charge.
  if (!hasCourier && !enabled && !preview) {
    return {
      enabled,
      defaultMode: "surface",
      selectedMode: "surface",
      standardCharge: null,
      expressSurcharge: null,
      customerCharge: null,
      gcContribution: null,
      courierCharge: null,
      surfaceCost: input.surfaceCost ?? null,
      expressCost: input.expressCost ?? null,
      codHandlingBorneByGoldenCreation: false,
      codHandlingIncludedInApplicableCharge: true,
      expressAvailable: false,
      changesCheckout: false,
      automaticExpress: false,
    };
  }

  const surfaceCost = input.surfaceCost ?? (selected === "surface" ? input.courierCharge : null);
  const expressCost = input.expressCost ?? null;
  const priced = calculateApprovedCustomerShipping({
    merchandise,
    mode: selected,
    surfaceCost,
    expressCost,
    courierCharge: input.courierCharge,
    serviceable: input.serviceable,
    embargo: input.embargo,
    surfaceNonCommercial: input.surfaceNonCommercial,
    expressNonCommercial: input.expressNonCommercial,
    divisorMismatch: input.divisorMismatch,
    paymentMode: input.paymentMode,
    codHandlingSeparated: input.codHandlingSeparated,
    settings: input.settings,
    unreliableQuote: input.unreliableQuote,
  });

  const courierForExpense = selected === "express" && expressCost != null
    ? expressCost
    : (surfaceCost ?? input.courierCharge);
  const economics = courierForExpense == null || priced.customerShipping == null
    ? null
    : allocateShippingEconomics({
      merchandise,
      courierCharge: courierForExpense,
      customerShipping: priced.customerShipping,
      mode: selected,
      surfaceCost,
      expressCost,
      settings: input.settings,
    });

  const base = {
    enabled,
    defaultMode: "surface",
    selectedMode: enabled || preview ? selected : "surface",
    standardCharge: priced.standardCharge,
    expressSurcharge: priced.expressSurcharge,
    customerCharge: priced.customerShipping,
    gcContribution: economics?.gcContribution ?? null,
    courierCharge: economics?.courierCharge ?? input.courierCharge ?? null,
    surfaceCost: input.surfaceCost ?? null,
    expressCost: input.expressCost ?? null,
    codHandlingBorneByGoldenCreation: false,
    codHandlingIncludedInApplicableCharge: true,
    expressAvailable: false,
    changesCheckout: false,
    automaticExpress: false,
  };

  if ((!enabled && !preview) || selected !== "express") return base;

  if (priced.expressAvailable !== true) {
    return {
      ...base,
      expressAvailable: false,
      message: priced.message || "Express is unavailable.",
    };
  }

  return {
    ...base,
    expressAvailable: true,
    expressSurcharge: priced.expressSurcharge,
    customerCharge: priced.customerShipping,
    changesCheckout: false,
  };
}

export function quoteFingerprint(input = {}) {
  return JSON.stringify({
    cart: input.cart || "",
    merchandise: input.merchandise || "",
    discount: input.discount || "",
    pin: input.pin || "",
    parcels: input.parcels || "",
    paymentMode: input.paymentMode || "",
    mode: input.mode || "surface",
    customerCharge: input.customerCharge || "",
    providerTotal: input.providerTotal || "",
    expiresAt: input.expiresAt || "",
  });
}

export function acceptQuote(stored, current) {
  if (!stored || stored !== quoteFingerprint(current)) {
    return { accepted: false, reason: "stale_or_modified", paymentCreated: false };
  }
  return { accepted: true, paymentCreated: false };
}

export function stateExpenseReport(rows = []) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.state}|${row.pin}|${row.zone}|${row.mode}`;
    const current = groups.get(key) || { state: row.state, pin: row.pin, zone: row.zone, mode: row.mode, shipments: 0, prepaid: 0, cod: 0, partialCod: 0, estimated: 0, actual: 0, codHandling: 0, expressRecovered: 0, rto: 0, reverse: 0, gst: 0, customerShipping: 0, seenOrders: new Set() };
    if (row.id && current.seenExpenses?.has(row.id)) continue;
    current.seenExpenses = current.seenExpenses || new Set();
    if (row.id) current.seenExpenses.add(row.id);
    current.shipments += 1;
    if (row.paymentMode === "prepaid") current.prepaid += 1;
    if (row.paymentMode === "cod") current.cod += 1;
    if (row.paymentMode === "partial-cod") current.partialCod += 1;
    const orderKey = row.orderNumber || "";
    if (!orderKey || !current.seenOrders.has(orderKey)) {
      current.estimated += money(row.estimated || 0);
      current.customerShipping += money(row.customerShipping || 0);
      if (orderKey) current.seenOrders.add(orderKey);
    }
    current.actual += money(row.actual || 0);
    current.codHandling += money(row.codHandling || 0);
    current.codHandlingForNet = (current.codHandlingForNet || 0) + (row.codHandlingIncluded ? 0 : money(row.codHandling || 0));
    current.expressRecovered += money(row.expressRecovered || 0);
    current.rto += row.rtoIncludesForward ? 0 : money(row.rto || 0);
    current.reverse += money(row.reverse || 0);
    current.gst += row.gstIncluded ? 0 : money(row.gst || 0);
    groups.set(key, current);
  }
  return [...groups.values()].map((row) => ({
    ...row,
    estimated: rupees(row.estimated),
    actual: rupees(row.actual),
    codHandling: rupees(row.codHandling),
    expressRecovered: rupees(row.expressRecovered),
    rto: rupees(row.rto),
    reverse: rupees(row.reverse),
    gst: rupees(row.gst),
    customerShipping: rupees(row.customerShipping),
    seenOrders: undefined,
    seenExpenses: undefined,
    codHandlingForNet: undefined,
    estimateDifference: rupees(row.actual - row.estimated),
    netBorne: rupees(row.actual + (row.codHandlingForNet || 0) + row.rto + row.reverse + row.gst - row.customerShipping),
    codHandlingIncluded: (row.codHandlingForNet || 0) === 0 && Number(row.codHandling) > 0,
  }));
}

/**
 * Guarded server-side checkout shipping calculation path.
 * Authoritative customer formula: confirmed contribution split on a verified charge,
 * Porter ₹0. COD handling borne by GC. Does not invent product measurements.
 * Missing measurements or quotes fail closed.
 * Disabled by default; isolated fake tests may authorize via ISOLATED_FAKE_CHECKOUT.
 */
export function executeGuardedCheckoutShippingCalculation(input = {}, deps = {}) {
  if (!checkoutExecutionAuthorized(deps)) {
    return {
      ok: false,
      executed: false,
      code: "CHECKOUT_SHIPPING_DISABLED",
      providerRequest: false,
      booksShipment: false,
      paymentAllowed: false,
      changesCheckout: false,
    };
  }

  const deliveryMethod = String(input.deliveryMethod || "Standard");
  const policy = describeCheckoutShippingReadiness({}, {}).policy;

  if (deliveryMethod === "Porter") {
    const verification = describeCheckoutShippingVerification(
      { deliveryMethod: "Porter" },
      { DELHIVERY_CHECKOUT_ENABLED: "1" }
    );
    return {
      ok: true,
      executed: true,
      code: "",
      providerRequest: false,
      booksShipment: false,
      deliveryMethod: "Porter",
      customerShipping: "0.00",
      courierCharge: "0.00",
      gcContribution: "0.00",
      payableAmount: "0.00",
      paymentAllowed: verification.paymentAllowed === true,
      razorpayCompatible: true,
      changesCheckout: false,
      policy,
    };
  }

  if (input.measurementMissing === true || input.shippingStatus === "pending_measurement") {
    const verification = describeCheckoutShippingVerification(
      { shippingStatus: "pending_measurement", deliveryMethod },
      { DELHIVERY_CHECKOUT_ENABLED: "1" }
    );
    return {
      ok: false,
      executed: true,
      code: "PACKAGING_MEASUREMENT_REQUIRED",
      providerRequest: false,
      booksShipment: false,
      paymentAllowed: false,
      shippingStatus: verification.shippingStatus,
      shippingVerificationMessage: verification.shippingVerificationMessage,
      changesCheckout: false,
      packagingMasterRequired: false,
      policy,
    };
  }

  const merchandise = String(input.merchandise ?? input.subtotal ?? "0");

  if (input.courierCharge == null && input.surfaceCost == null && input.expressCost == null) {
    const verification = describeCheckoutShippingVerification(
      { deliveryMethod, shippingQuoteRequired: true, shippingVerified: false, courierCharge: null },
      { DELHIVERY_CHECKOUT_ENABLED: "1" }
    );
    return {
      ok: false,
      executed: true,
      code: "SHIPPING_QUOTE_REQUIRED",
      providerRequest: false,
      booksShipment: false,
      changesCheckout: false,
      deliveryMethod,
      courierCharge: null,
      gcContribution: null,
      customerShipping: null,
      payableAmount: null,
      paymentAllowed: false,
      shippingStatus: verification.shippingStatus,
      shippingVerificationMessage: verification.shippingVerificationMessage,
      razorpayCompatible: false,
      codCourierExpenseBearer: "included_in_applicable_charge",
      volumetricDivisorSurface: 5000,
      policy,
    };
  }

  const surfaceCost = input.surfaceCost ?? input.courierCharge;
  const offer = customerShippingOffer({
    subtotal: merchandise,
    courierCharge: surfaceCost,
    surfaceCost,
    expressCost: input.expressCost,
    mode: input.mode || "surface",
    paymentMode: input.paymentMode,
    codHandlingSeparated: input.codHandlingSeparated === true,
    porter: false,
    serviceable: input.serviceable !== false,
    surfaceNonCommercial: input.surfaceNonCommercial,
    expressNonCommercial: input.expressNonCommercial,
    divisorMismatch: input.divisorMismatch,
    unreliableQuote: input.unreliableQuote,
    preview: true,
  }, { DELHIVERY_CHECKOUT_ENABLED: "1" });

  const customerShipping = offer.customerCharge;
  if (customerShipping == null) {
    return {
      ok: false,
      executed: true,
      code: "SHIPPING_QUOTE_REQUIRED",
      providerRequest: false,
      booksShipment: false,
      changesCheckout: false,
      deliveryMethod,
      courierCharge: surfaceCost ?? input.expressCost ?? null,
      gcContribution: null,
      customerShipping: null,
      payableAmount: null,
      paymentAllowed: false,
      shippingStatus: "pending_verification",
      shippingVerificationMessage: offer.message || SHIPPING_VERIFICATION_MESSAGE,
      razorpayCompatible: false,
      policy,
    };
  }
  const courierForExpense = String(input.mode || "surface").toLowerCase() === "express" && input.expressCost != null
    ? input.expressCost
    : surfaceCost;
  const economics = allocateShippingEconomics({
    merchandise,
    courierCharge: courierForExpense,
    customerShipping,
    mode: input.mode || "surface",
    surfaceCost,
    expressCost: input.expressCost,
  });
  const quote = {
    deliveryMethod,
    shippingVerified: true,
    shippingQuoteRequired: false,
    courierCharge: economics.courierCharge,
    customerShipping,
    shippingFingerprintAccepted: input.shippingFingerprintAccepted !== false,
    shippingServiceable: input.serviceable !== false,
    shippingQuoteExpiresAt: input.shippingQuoteExpiresAt || new Date(Date.now() + 15 * 60 * 1000).toISOString(),
  };
  const verification = describeCheckoutShippingVerification(quote, { DELHIVERY_CHECKOUT_ENABLED: "1" });

  return {
    ok: verification.paymentAllowed === true,
    executed: true,
    code: verification.paymentAllowed ? "" : "SHIPPING_QUOTE_REQUIRED",
    providerRequest: false,
    booksShipment: false,
    changesCheckout: false,
    deliveryMethod,
    courierCharge: economics.courierCharge,
    gcContribution: economics.gcContribution,
    customerShipping,
    expressSurcharge: offer.expressSurcharge,
    expressAvailable: offer.expressAvailable === true,
    payableAmount: verification.paymentAllowed ? customerShipping : null,
    paymentAllowed: verification.paymentAllowed === true,
    shippingStatus: verification.shippingStatus,
    razorpayCompatible: verification.paymentAllowed === true && customerShipping != null,
    codCourierExpenseBearer: "included_in_applicable_charge",
    volumetricDivisorSurface: 5000,
    policy,
  };
}
