export const DEFAULT_SHIPPING_CONTRIBUTION = {
  enabled: true,
  minimumOrderValue: "1000.00",
  maximumContribution: "99.00",
  surfaceEnabled: true,
  expressEnabled: true,
};

export function resolveShippingSettings(override = {}) {
  return { ...DEFAULT_SHIPPING_CONTRIBUTION, ...override };
}

export function applyShippingContribution({ merchandise = 0, courierCharge = 0, couponShippingOff = false, settings = DEFAULT_SHIPPING_CONTRIBUTION } = {}) {
  const charge = money(courierCharge);
  if (charge < 0) throw Object.assign(new Error("Courier charge cannot be negative."), { code: "COURIER_CHARGE_INVALID" });
  const active = settings.enabled !== false;
  const contribution = active && money(merchandise) >= money(settings.minimumOrderValue) ? Math.min(money(settings.maximumContribution), charge) : 0;
  const customer = couponShippingOff ? 0 : Math.max(0, charge - contribution);
  return {
    courierCharge: rupees(charge),
    gcContribution: rupees(contribution),
    customerShipping: rupees(customer),
    booksShipment: false,
  };
}

const money = (value) => {
  const text = String(value ?? "").trim();
  if (!/^-?\d+(\.\d{1,2})?$/.test(text)) throw Object.assign(new Error("Amounts must be exact decimal values."), { code: "AMOUNT" });
  const negative = text.startsWith("-");
  const [whole, fraction = ""] = text.replace("-", "").split(".");
  return (negative ? -1 : 1) * (Number(whole) * 100 + Number(fraction.padEnd(2, "0")));
};
const rupees = (paise) => (paise / 100).toFixed(2);

export function checkoutEnabled(env = process.env) {
  return ["1", "true", "yes", "on"].includes(String(env.DELHIVERY_CHECKOUT_ENABLED || "").trim().toLowerCase());
}

export const SHIPPING_VERIFICATION_MESSAGE =
  "Shipping charges are being verified. Please try again.";

/**
 * Fail-closed shipping verification for checkout payment/order creation.
 * When DELHIVERY_CHECKOUT_ENABLED is ON, missing/stale/unverified commercial
 * quotes must never become free shipping or allow payment.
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

  if (!checkoutEnabled(env)) {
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
  const subtotal = money(input.subtotal || 0);
  const offer = input.courierCharge == null ? null : applyShippingContribution({ merchandise: rupees(subtotal), courierCharge: input.courierCharge, couponShippingOff: input.couponFreeShipping, settings: resolveShippingSettings(input.settings) });
  const standard = offer ? money(offer.customerShipping) : null;
  const enabled = checkoutEnabled(env);
  const preview = input.preview === true;
  const selected = input.mode === "express" ? "express" : "surface";
  const base = {
    enabled,
    defaultMode: "surface",
    selectedMode: enabled || preview ? selected : "surface",
    standardCharge: standard == null ? null : rupees(standard),
    expressSurcharge: null,
    customerCharge: standard == null ? null : rupees(standard),
    gcContribution: offer?.gcContribution ?? null,
    courierCharge: offer?.courierCharge ?? null,
    surfaceCost: input.surfaceCost ?? null,
    expressCost: input.expressCost ?? null,
    codHandlingBorneByGoldenCreation: true,
    expressAvailable: false,
    changesCheckout: false,
    automaticExpress: false,
  };
  if ((!enabled && !preview) || selected !== "express") return base;
  if (input.porter) return { ...base, expressAvailable: false, message: "Porter delivery is unchanged." };
  if (input.serviceable === false || input.embargo) return { ...base, message: "Express is unavailable for this PIN." };
  if (!input.surfaceCost || !input.expressCost) return { ...base, message: "Express is unavailable because a verified quote is missing." };
  if (input.surfaceNonCommercial || input.expressNonCommercial || input.divisorMismatch) {
    return { ...base, message: "Express is unavailable until the courier quotes are verified." };
  }
  if (input.codHandlingSeparated !== true && ["cod", "partial-cod"].includes(String(input.paymentMode || ""))) {
    return { ...base, message: "Express is unavailable until COD handling can be separated from the courier quote." };
  }
  const surcharge = Math.max(0, money(input.expressCost) - money(input.surfaceCost));
  return {
    ...base,
    expressAvailable: true,
    expressSurcharge: rupees(surcharge),
    customerCharge: applyShippingContribution({ merchandise: rupees(subtotal), courierCharge: input.expressCost, couponShippingOff: input.couponFreeShipping, settings: resolveShippingSettings(input.settings) }).customerShipping,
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
