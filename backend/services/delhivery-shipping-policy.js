/** Historical finance settings keys retained for expense reports. Not used for customer billing. */
export const DEFAULT_SHIPPING_CONTRIBUTION = {
  enabled: true,
  minimumOrderValue: "1000.00",
  maximumContribution: "99.00",
  surfaceEnabled: true,
  expressEnabled: true,
};

/** Approved Golden Creation customer Standard shipping (authoritative). */
export const APPROVED_STANDARD_SHIPPING_RUPEES = "99.00";
export const APPROVED_FREE_SHIPPING_THRESHOLD_RUPEES = "1000.00";

export function resolveShippingSettings(override = {}) {
  return { ...DEFAULT_SHIPPING_CONTRIBUTION, ...override };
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
 * Authoritative customer Standard charge.
 * Merchandise below ₹1000 → ₹99; ₹1000 and above → ₹0.
 * Coupon free-shipping zeroes the customer charge. Porter is handled separately.
 */
export function approvedStandardCustomerShipping(merchandise = 0, { couponShippingOff = false } = {}) {
  if (couponShippingOff) return "0.00";
  return money(merchandise) < money(APPROVED_FREE_SHIPPING_THRESHOLD_RUPEES)
    ? APPROVED_STANDARD_SHIPPING_RUPEES
    : "0.00";
}

/**
 * Single authoritative customer shipping formula for checkout / commercial / Razorpay.
 * Express = Standard + max(0, verified Express − verified Surface). Never invents Express.
 * Courier totals stay separate; GC-borne expense is residual, not a billing contribution cap.
 */
export function calculateApprovedCustomerShipping(input = {}) {
  const deliveryMethod = String(input.deliveryMethod || "").trim();
  if (deliveryMethod === "Porter" || input.porter === true) {
    return {
      mode: "porter",
      standardCharge: "0.00",
      expressSurcharge: "0.00",
      customerShipping: "0.00",
      expressAvailable: false,
      codHandlingBorneByGoldenCreation: true,
    };
  }

  const merchandise = input.merchandise ?? input.subtotal ?? 0;
  const couponShippingOff = input.couponShippingOff === true || input.couponFreeShipping === true;
  const standardCharge = approvedStandardCustomerShipping(merchandise, { couponShippingOff });
  const mode = String(input.mode || "surface").trim().toLowerCase() === "express" ? "express" : "surface";

  if (mode !== "express") {
    return {
      mode: "surface",
      standardCharge,
      expressSurcharge: "0.00",
      customerShipping: standardCharge,
      expressAvailable: false,
      codHandlingBorneByGoldenCreation: true,
    };
  }

  if (input.serviceable === false || input.embargo) {
    return {
      mode: "express",
      standardCharge,
      expressSurcharge: null,
      customerShipping: standardCharge,
      expressAvailable: false,
      message: "Express is unavailable for this PIN.",
      codHandlingBorneByGoldenCreation: true,
    };
  }
  if (input.surfaceCost == null || input.expressCost == null || input.surfaceCost === "" || input.expressCost === "") {
    return {
      mode: "express",
      standardCharge,
      expressSurcharge: null,
      customerShipping: standardCharge,
      expressAvailable: false,
      message: "Express is unavailable because a verified quote is missing.",
      codHandlingBorneByGoldenCreation: true,
    };
  }
  if (input.surfaceNonCommercial || input.expressNonCommercial || input.divisorMismatch) {
    return {
      mode: "express",
      standardCharge,
      expressSurcharge: null,
      customerShipping: standardCharge,
      expressAvailable: false,
      message: "Express is unavailable until the courier quotes are verified.",
      codHandlingBorneByGoldenCreation: true,
    };
  }
  if (input.codHandlingSeparated !== true && ["cod", "partial-cod"].includes(String(input.paymentMode || ""))) {
    return {
      mode: "express",
      standardCharge,
      expressSurcharge: null,
      customerShipping: standardCharge,
      expressAvailable: false,
      message: "Express is unavailable until COD handling can be separated from the courier quote.",
      codHandlingBorneByGoldenCreation: true,
    };
  }

  const surcharge = Math.max(0, money(input.expressCost) - money(input.surfaceCost));
  return {
    mode: "express",
    standardCharge,
    expressSurcharge: rupees(surcharge),
    customerShipping: rupees(money(standardCharge) + surcharge),
    expressAvailable: true,
    codHandlingBorneByGoldenCreation: true,
  };
}

/**
 * Separates courier expense from approved customer shipping for finance/snapshot fields.
 * gcContribution here means GC-borne residual (courier − customer), not a ₹99 billing cap.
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
} = {}) {
  const charge = money(courierCharge);
  if (charge < 0) throw Object.assign(new Error("Courier charge cannot be negative."), { code: "COURIER_CHARGE_INVALID" });
  const priced = customerShipping != null
    ? { customerShipping: rupees(money(customerShipping)), expressSurcharge: "0.00", standardCharge: null, expressAvailable: false }
    : calculateApprovedCustomerShipping({
      merchandise,
      couponShippingOff,
      mode,
      surfaceCost: surfaceCost ?? (mode === "express" ? undefined : courierCharge),
      expressCost: expressCost ?? (mode === "express" ? courierCharge : undefined),
      deliveryMethod,
    });
  const customer = money(priced.customerShipping);
  // Signed residual preserves courier = customer + gcContribution.
  // Positive → GC bears courier above customer charge; negative → customer charge exceeds courier.
  return {
    courierCharge: rupees(charge),
    customerShipping: priced.customerShipping,
    gcContribution: rupees(charge - customer),
    standardCharge: priced.standardCharge,
    expressSurcharge: priced.expressSurcharge,
    expressAvailable: priced.expressAvailable === true,
    booksShipment: false,
  };
}

/**
 * Compatibility wrapper for callers that still import applyShippingContribution.
 * Customer payable uses the approved ₹99 / free / Express-Δ formula — never courier − ₹99 cap.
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
  void settings; // historical settings retained; not used for customer billing
  return allocateShippingEconomics({
    merchandise,
    courierCharge,
    couponShippingOff,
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

export function describeCheckoutShippingClosure(env = {}) {
  return {
    immediate: `Set ${DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED_ENV}=true on the production host/process and restart Node workers. No code redeploy required.`,
    durable: "Set DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED and DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED to false in delhivery-shipping-policy.js, commit, push, and redeploy. Keep DELHIVERY_CHECKOUT_ENABLED unset/false.",
    gateClosedEnv: DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED_ENV,
    activationEnabled: DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED === true,
    executionEnabled: DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED === true,
    checkoutEnabled: checkoutEnabled(env),
    liveEnabled: checkoutShippingIntegrationEnabled(env),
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
 * Preserves Standard ₹99 / free at ₹1000, Porter ₹0, and Express-as-difference policy.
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
    activationWithheld: !live,
    registeredProvider: false,
    expressCheckoutProviderRegistered: false,
    packagingMasterRequired: true,
    packagingVerifiedCount: verified,
    packagingIncompleteCount: incomplete,
    packagingTotalCount: total,
    measurementImportApproved: false,
    policy: {
      standardBelowThousand: "99.00",
      freeStandardFrom: "1000.00",
      porterEligibleCharge: "0.00",
      expressSurcharge: "positive_difference_over_surface_only",
      codCourierExpenseBearer: "golden_creation",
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
  const commercialRequired = checkoutShippingIntegrationEnabled(env)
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
    shippingVerificationMessage: SHIPPING_VERIFICATION_MESSAGE,
    paymentAllowed: false,
  };
}

export function assertCheckoutShippingPaymentAllowed(quote = {}, env = process.env, nowMs = Date.now()) {
  const status = describeCheckoutShippingVerification(quote, env, nowMs);
  if (!status.paymentAllowed) {
    const error = new Error(status.shippingVerificationMessage || SHIPPING_VERIFICATION_MESSAGE);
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
      codHandlingBorneByGoldenCreation: true,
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
      codHandlingBorneByGoldenCreation: true,
      expressAvailable: false,
      changesCheckout: false,
      automaticExpress: false,
    };
  }

  // Coupon-only probe without courier still returns null customerCharge (legacy contract).
  if (!hasCourier && input.couponFreeShipping === true && selected !== "express") {
    return {
      enabled,
      defaultMode: "surface",
      selectedMode: enabled || preview ? selected : "surface",
      standardCharge: null,
      expressSurcharge: null,
      customerCharge: null,
      gcContribution: null,
      courierCharge: null,
      surfaceCost: null,
      expressCost: null,
      codHandlingBorneByGoldenCreation: true,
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
    couponFreeShipping: input.couponFreeShipping === true,
    serviceable: input.serviceable,
    embargo: input.embargo,
    surfaceNonCommercial: input.surfaceNonCommercial,
    expressNonCommercial: input.expressNonCommercial,
    divisorMismatch: input.divisorMismatch,
    paymentMode: input.paymentMode,
    codHandlingSeparated: input.codHandlingSeparated,
  });

  const courierForExpense = selected === "express" && expressCost != null
    ? expressCost
    : (surfaceCost ?? input.courierCharge);
  const economics = courierForExpense == null
    ? null
    : allocateShippingEconomics({
      merchandise,
      courierCharge: courierForExpense,
      customerShipping: priced.customerShipping,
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
    codHandlingBorneByGoldenCreation: true,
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
    estimateDifference: rupees(row.actual - row.estimated),
    netBorne: rupees(row.actual + row.codHandling + row.rto + row.reverse + row.gst - row.customerShipping),
  }));
}

/**
 * Guarded server-side checkout shipping calculation path.
 * Authoritative customer formula: ₹99 / free-at-₹1000, Porter ₹0,
 * Express = Standard + max(0, Express − Surface). COD handling borne by GC.
 * Does not invent product measurements. Missing measurements fail closed.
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
      packagingMasterRequired: true,
      policy,
    };
  }

  const merchandise = String(input.merchandise ?? input.subtotal ?? "0");
  const customerFacingBand = approvedStandardCustomerShipping(merchandise, {
    couponShippingOff: input.couponFreeShipping === true,
  });

  if (input.courierCharge == null && input.surfaceCost == null) {
    const quote = {
      deliveryMethod,
      shippingVerified: true,
      shippingQuoteRequired: false,
      courierCharge: customerFacingBand,
      customerShipping: customerFacingBand,
      shippingFingerprintAccepted: true,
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
      courierCharge: customerFacingBand,
      gcContribution: "0.00",
      customerShipping: customerFacingBand,
      payableAmount: verification.paymentAllowed ? customerFacingBand : null,
      paymentAllowed: verification.paymentAllowed === true,
      shippingStatus: verification.shippingStatus,
      razorpayCompatible: verification.paymentAllowed === true,
      codCourierExpenseBearer: "golden_creation",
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
    couponFreeShipping: input.couponFreeShipping === true,
    porter: false,
    serviceable: input.serviceable !== false,
    preview: true,
  }, { DELHIVERY_CHECKOUT_ENABLED: "1" });

  const customerShipping = offer.customerCharge ?? customerFacingBand;
  const courierForExpense = String(input.mode || "surface").toLowerCase() === "express" && input.expressCost != null
    ? input.expressCost
    : surfaceCost;
  const economics = allocateShippingEconomics({
    merchandise,
    courierCharge: courierForExpense,
    customerShipping,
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
    codCourierExpenseBearer: "golden_creation",
    volumetricDivisorSurface: 5000,
    customerFacingBand,
    policy,
  };
}
