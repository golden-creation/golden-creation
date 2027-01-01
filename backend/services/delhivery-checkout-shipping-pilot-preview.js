/**
 * Private authenticated checkout quote testing for the restricted pilot SKU.
 * Only the server-approved test customer may request Surface and Express quotes.
 * Simulated merchandise values stay separate from actual cart totals.
 * Does not change public checkout billing, create orders, or initiate payments.
 * Source checkout shipping gates stay OFF.
 */

import { buildCheckoutQuote, dbQuery, normalizeCartItems } from "./commerce.service.js";
import { composeCheckoutTotal, razorpayAmountPaise } from "./checkout-totals.js";
import { buildPaymentPlan } from "./payment-policy.js";
import { validateDiscountCart } from "./discount.service.js";
import { assertCheckoutCustomerContact } from "./checkout-contact.js";
import { resolveCheckoutDeliveryDecision } from "./delhivery-checkout-quote.js";
import { assessServiceabilityEvidence } from "./delhivery-surface-checkout-provider.js";
import {
  buildCheckoutParcelFromCatalog,
  PACKAGING_TRUST_CUSTOMER,
  PENDING_MEASUREMENT,
} from "./checkout-parcel.js";
import {
  assertCheckoutWeightLimit,
  checkoutWeightLimitPublic,
  evaluateCheckoutCartWeight,
} from "./checkout-weight-limit.js";
import {
  discardClientShippingClaims,
  resolveCheckoutCommercialShipping,
  resolveCheckoutQuoteTransport,
} from "./delhivery-checkout-quote.js";
import {
  describeCheckoutShippingPilotScope,
  evaluateCheckoutShippingPilotCustomer,
  evaluateCheckoutShippingPilotScope,
} from "./delhivery-checkout-shipping-pilot-scope.js";
import {
  checkoutShippingIntegrationEnabled,
  closedGateStandardCustomerShipping,
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  splitConfirmedShippingContribution,
} from "./delhivery-shipping-policy.js";
import { resolveServerPackagingAssignment } from "./packaging-eligibility.js";
import { createMysqlPackagingRepository } from "./packaging-master-repository.js";
import { packagingAllowsCheckoutQuote } from "./packaging-master.js";
import { readPackagingAllowanceSettings } from "./checkout-packaging-allowance.js";

export const PILOT_SIMULATED_MERCHANDISE_VALUES = Object.freeze(["999.00", "1000.00", "1001.00", "2000.00"]);

function money(value) {
  return Number(Number(value || 0).toFixed(2)).toFixed(2);
}

function fail(statusCode, message, extra = {}) {
  const error = new Error(message);
  error.statusCode = statusCode;
  Object.assign(error, extra);
  throw error;
}

function contributionTable(shippingCharge, merchandiseValues) {
  return merchandiseValues.map((merchandise) => {
    const split = splitConfirmedShippingContribution({
      merchandise,
      shippingCharge,
    });
    return {
      merchandise: money(merchandise),
      shippingCharge: split.shippingCharge,
      customerShipping: split.customerShipping,
      gcContribution: split.gcContribution,
      checkoutPayable: money(Number(merchandise) + Number(split.customerShipping)),
      simulated: true,
    };
  });
}

function publicModeQuote(quote, merchandise) {
  if (!quote?.ok) {
    return {
      ok: false,
      mode: quote?.mode || null,
      shippingStatus: quote?.shippingStatus || "pending_verification",
      reason: quote?.reason || "quote_unavailable",
      courierCharge: null,
      customerShipping: null,
      gcContribution: null,
      checkoutPayable: null,
    };
  }
  const split = splitConfirmedShippingContribution({
    merchandise,
    shippingCharge: quote.courierCharge,
  });
  return {
    ok: true,
    mode: quote.mode,
    shippingStatus: "verified",
    destinationPin: quote.destinationPin,
    originPin: quote.originPin,
    chargeableWeightGrams: quote.chargeableWeightGrams,
    actualWeightGrams: quote.actualWeightGrams,
    volumetricWeightGrams: quote.volumetricWeightGrams,
    courierCharge: split.shippingCharge,
    customerShipping: split.customerShipping,
    gcContribution: split.gcContribution,
    checkoutPayable: money(Number(merchandise) + Number(split.customerShipping)),
    providerTotal: quote.providerTotal,
    shippingQuoteExpiresAt: quote.shippingQuoteExpiresAt || null,
    booksShipment: false,
  };
}

export async function previewCheckoutShippingPilotQuote(payload = {}, connection = null, options = {}) {
  payload = discardClientShippingClaims(payload || {});
  if (options.authenticatedCustomer !== true) {
    fail(401, "Sign in to test the private checkout shipping pilot.");
  }

  const env = options.env || process.env;
  const access = evaluateCheckoutShippingPilotCustomer({
    customerId: options.customerId,
    env,
    approvedCustomerId: options.approvedCustomerId,
  });
  if (!access.ok) {
    fail(403, "This private checkout shipping pilot is restricted to the approved test customer account.", {
      code: access.code,
      reason: access.reason,
    });
  }

  if (checkoutShippingIntegrationEnabled(env) === true) {
    fail(409, "Private pilot quote testing stays available only while global live checkout shipping is OFF.");
  }

  const items = await normalizeCartItems(payload.items, connection || undefined);
  const scope = evaluateCheckoutShippingPilotScope(items);
  if (!scope.ok) {
    fail(403, "This private checkout shipping pilot is restricted to product 4260 / SKU 17804.", {
      code: scope.code,
      reason: scope.reason,
      scope: describeCheckoutShippingPilotScope(),
    });
  }

  const customer = payload.customer || payload;
  assertCheckoutCustomerContact(customer);
  const pin = customer.zipCode || customer.zip_code || payload.zipCode || "";
  const subtotal = money(items.reduce((sum, item) => sum + Number(item.lineTotal || 0), 0));
  const discountCode = String(payload.discountCode || payload.couponCode || "").trim();
  const discountResult = await validateDiscountCart({
    code: discountCode,
    items,
    subtotal,
    shippingFee: 0,
    taxAmount: 0,
    customer,
    paymentMethod: payload.paymentMethod || customer.paymentMethod,
    state: customer.state || payload.state,
  });
  if (!discountResult.valid && discountCode) {
    fail(400, discountResult.message || "Coupon code is invalid");
  }
  const discountAmount = money(discountResult.totals?.discountAmount || 0);
  const productDiscountAmount = money(
    discountResult.totals?.productDiscountAmount ?? discountAmount
  );
  const merchandise = money(Math.max(0, Number(subtotal) - Number(productDiscountAmount)));

  const packagingRepository =
    options.packagingRepository ||
    createMysqlPackagingRepository({
      query: (sql, values = []) => dbQuery(sql, values, connection || undefined),
    });

  const [paymentSettings] = await dbQuery("SELECT * FROM payment_settings WHERE id = 1", [], connection || undefined);
  const packagingAllowance = readPackagingAllowanceSettings(paymentSettings);
  const weightLimit = await evaluateCheckoutCartWeight({
    items,
    repository: packagingRepository,
    env,
    divisor: options.volumetricDivisor,
    packagingAllowance,
  });
  if (weightLimit?.chargeableWeightGrams == null) {
    fail(422, "Private pilot quote testing requires complete stored product and packaging measurements.", {
      code: "CHECKOUT_SHIPPING_PILOT_MEASUREMENTS_REQUIRED",
      weightLimit: checkoutWeightLimitPublic(weightLimit),
    });
  }
  assertCheckoutWeightLimit(weightLimit);

  const assignment = await resolveServerPackagingAssignment({
    items,
    repository: packagingRepository,
    customerPackagingId: payload.packagingId,
  });
  if (!assignment.ok) {
    fail(422, "Private pilot quote testing requires a suitable active packaging box with complete stored measurements.", {
      code: "CHECKOUT_SHIPPING_PILOT_PACKAGING_REQUIRED",
      reason: assignment.reason || PENDING_MEASUREMENT,
    });
  }

  const packagingGate = packagingAllowsCheckoutQuote(assignment.packaging);
  if (!packagingGate.ok) {
    fail(422, "Private pilot quote testing requires complete stored packaging measurements.", {
      code: "CHECKOUT_SHIPPING_PILOT_PACKAGING_REQUIRED",
      reason: packagingGate.reason,
    });
  }

  const checkoutParcel = buildCheckoutParcelFromCatalog({
    items,
    packagingId: assignment.packagingId,
    packagingCatalog: [assignment.packaging],
    trustMode: PACKAGING_TRUST_CUSTOMER,
    mode: "surface",
    env,
    divisor: options.volumetricDivisor,
    packagingAllowance,
  });
  if (!checkoutParcel.ok) {
    fail(422, "Private pilot quote testing cannot invent missing product or packaging measurements.", {
      code: "CHECKOUT_SHIPPING_PILOT_MEASUREMENTS_REQUIRED",
      reason: checkoutParcel.reason || PENDING_MEASUREMENT,
    });
  }

  const transport = resolveCheckoutQuoteTransport(options);
  const quoteDeps = {
    quoteProvider: transport.quoteProvider,
    fetchImpl: transport.fetchImpl,
    env,
    now: options.now,
    ttlMs: options.quoteTtlMs,
  };
  const quoteInput = {
    destinationPin: pin,
    merchandiseAfterDiscount: merchandise,
    discountAmount: productDiscountAmount,
    paymentMode: "prepaid",
    cartItems: items,
    items,
    weightItems: checkoutParcel.weightItems,
    parcel: checkoutParcel.parcel,
    chargeableWeightGrams: checkoutParcel.chargeableWeightGrams,
    actualWeightGrams: checkoutParcel.actualWeightGrams,
    volumetricWeightGrams: checkoutParcel.volumetricWeightGrams,
    packagingId: checkoutParcel.packagingId,
    measurementVersion: checkoutParcel.measurementVersion,
  };

  const surface = await resolveCheckoutCommercialShipping({ ...quoteInput, mode: "surface" }, quoteDeps);
  const express = surface.ok
    ? await resolveCheckoutCommercialShipping(
      { ...quoteInput, mode: "express", surfaceCost: surface.courierCharge },
      quoteDeps
    )
    : { ok: false, mode: "express", reason: "express_requires_verified_surface_quote" };

  return {
    privatePilotQuote: true,
    authenticated: true,
    approvedTestCustomer: true,
    booksShipment: false,
    orderCreationAllowed: false,
    paymentInitiationAllowed: false,
    checkoutBillingChanged: false,
    liveCheckoutShippingEnabled: false,
    activationEnabled: DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED === true,
    executionEnabled: DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED === true,
    scope: describeCheckoutShippingPilotScope(),
    items: items.map((item) => ({
      productId: item.productId,
      sku: item.sku,
      quantity: item.quantity,
      price: money(item.price),
      lineTotal: money(item.lineTotal),
      weight: item.weight,
      weightUnit: item.weightUnit,
      dimensions: item.dimensions,
    })),
    destinationPin: pin,
    packaging: {
      id: assignment.packagingId,
      innerLength: assignment.packaging.innerLength,
      innerWidth: assignment.packaging.innerWidth,
      innerHeight: assignment.packaging.innerHeight,
      outerLength: assignment.packaging.outerLength,
      outerWidth: assignment.packaging.outerWidth,
      outerHeight: assignment.packaging.outerHeight,
      emptyWeight: assignment.packaging.emptyWeight,
      dimensionUnit: assignment.packaging.dimensionUnit,
      weightUnit: assignment.packaging.weightUnit,
      status: assignment.packaging.status,
      measurementStatus: assignment.packaging.measurementStatus,
      measurementVersion: assignment.packaging.measurementVersion,
      storedMeasurementsUsed: true,
    },
    chargeableWeightGrams: checkoutParcel.chargeableWeightGrams,
    actualWeightGrams: checkoutParcel.actualWeightGrams,
    volumetricWeightGrams: checkoutParcel.volumetricWeightGrams,
    packagingWeightSource: checkoutParcel.packagingWeightSource,
    packagingWeightEstimate: checkoutParcel.packagingWeightEstimate,
    weightLimit: checkoutWeightLimitPublic(weightLimit),
    actualCart: {
      source: "server_catalog",
      subtotal,
      discountAmount: productDiscountAmount,
      merchandise,
      closedGateShippingFee: closedGateStandardCustomerShipping(merchandise),
      surface: publicModeQuote(surface, merchandise),
      express: publicModeQuote(express, merchandise),
    },
    simulatedMerchandise: {
      source: "policy_examples",
      values: [...PILOT_SIMULATED_MERCHANDISE_VALUES],
      surface: surface.ok ? contributionTable(surface.courierCharge, PILOT_SIMULATED_MERCHANDISE_VALUES) : [],
      express: express.ok ? contributionTable(express.courierCharge, PILOT_SIMULATED_MERCHANDISE_VALUES) : [],
    },
    shippingContributionEnabled: paymentSettings?.shipping_contribution_enabled == null
      ? true
      : Boolean(Number(paymentSettings.shipping_contribution_enabled)),
  };
}

function quoteIsFresh(expiresAt, nowMs) {
  const expiresMs = new Date(expiresAt || "").getTime();
  return Number.isFinite(expiresMs) && expiresMs > nowMs;
}

async function verifyPilotDestinationServiceability({
  pin,
  env,
  options = {},
  nowMs,
  shippingQuoteAvailable,
  eligiblePins = null,
} = {}) {
  const originPin = String(env?.DELHIVERY_ORIGIN_PIN || "122011");
  let evidence = options.serviceabilityEvidence || null;
  if (!evidence && typeof options.serviceabilityProvider === "function") {
    try {
      const produced = await options.serviceabilityProvider({
        originPin,
        destinationPin: pin,
        nowMs,
      });
      evidence = produced?.evidence ?? produced ?? null;
    } catch {
      evidence = null;
    }
  }
  const assessed = assessServiceabilityEvidence(evidence, {
    originPin,
    destinationPin: pin,
    nowMs,
  });
  if (!assessed.ok) {
    fail(422, "Delivery is unavailable because destination serviceability could not be verified.", {
      code: assessed.reason === "serviceability_expired" || assessed.reason === "serviceability_time_future"
        ? "SERVICEABILITY_STALE"
        : "SERVICEABILITY_UNRESOLVED",
      reason: assessed.reason || "serviceability_missing",
    });
  }
  const delivery = resolveCheckoutDeliveryDecision({
    pin,
    eligiblePins,
    evidence: assessed.evidence,
    shippingQuoteAvailable: shippingQuoteAvailable === true,
    shippingMode: "surface",
    originPin,
    nowMs,
  });
  if (!delivery.ok) {
    fail(422, delivery.message || "Delivery is unavailable because destination serviceability could not be verified.", {
      code: delivery.code || "SERVICEABILITY_UNRESOLVED",
      reason: delivery.reason || "serviceability_missing",
    });
  }
  return {
    destinationServiceable: true,
    serviceabilityCheckedAt: assessed.evidence?.checkedAt || evidence?.checkedAt || null,
    serviceabilityExpiresAt: assessed.evidence?.expiresAt || evidence?.expiresAt || null,
    deliveryPolicy: delivery.policy,
  };
}

export async function previewCheckoutShippingPilotPayment(payload = {}, connection = null, options = {}) {
  const quotePreview = await previewCheckoutShippingPilotQuote(payload, connection, options);
  const env = options.env || process.env;
  const nowMs = typeof options.now === "function" ? options.now() : Date.now();
  const customerId = Number(options.customerId) || 0;
  const surface = quotePreview.actualCart?.surface;
  if (surface?.ok !== true || surface.customerShipping == null || surface.courierCharge == null) {
    fail(422, "A verified shipping quote is required before the private payment preview.", {
      code: "SHIPPING_QUOTE_REQUIRED",
      reason: surface?.reason || "pending_verification",
    });
  }
  if (!quoteIsFresh(surface.shippingQuoteExpiresAt, nowMs)) {
    fail(422, "The private shipping quote is stale. Request a fresh quote before reviewing payment totals.", {
      code: "SHIPPING_QUOTE_STALE",
      reason: "stale_quote",
    });
  }
  const [paymentSettingsForPin] = await dbQuery("SELECT eligible_pins FROM payment_settings WHERE id = 1", [], connection || undefined);
  const destination = await verifyPilotDestinationServiceability({
    pin: quotePreview.destinationPin,
    env,
    options,
    nowMs,
    shippingQuoteAvailable: true,
    eligiblePins: paymentSettingsForPin?.eligible_pins ?? null,
  });
  const closedGateQuote = await buildCheckoutQuote(payload, connection, {
    env,
    customerId,
    packagingRepository: options.packagingRepository,
  });
  const items = await normalizeCartItems(payload.items, connection || undefined);
  const [paymentSettings] = await dbQuery("SELECT * FROM payment_settings WHERE id = 1", [], connection || undefined);
  const priced = composeCheckoutTotal({
    subtotal: closedGateQuote.subtotal,
    productDiscountAmount: closedGateQuote.productDiscountAmount,
    shippingFee: Number(surface.customerShipping),
    taxAmount: closedGateQuote.taxAmount,
  });
  const paymentPlan = buildPaymentPlan({
    lines: items.map((item) => ({
      productId: item.productId,
      name: item.productName,
      quantity: item.quantity,
      lineTotal: item.lineTotal,
    })),
    shippingFee: priced.shippingFee,
    taxAmount: priced.taxAmount,
    settings: paymentSettings || {},
    pin: quotePreview.destinationPin,
    razorpayConfigured: true,
    deliveryMethod: "Standard",
  });
  const amountOnline = Number(paymentPlan.fullOnline?.amountOnline);
  const amountPaise = razorpayAmountPaise(amountOnline);
  if (razorpayAmountPaise(priced.totalAmount) !== amountPaise) {
    fail(422, "Server checkout total and Razorpay payable amount do not match.", {
      code: "CHECKOUT_PAYMENT_TOTAL_MISMATCH",
    });
  }
  if (Number(priced.shippingFee) !== Number(surface.customerShipping)) {
    fail(422, "Customer shipping does not match the verified checkout shipping fee.", {
      code: "CHECKOUT_CUSTOMER_SHIPPING_MISMATCH",
    });
  }
  return {
    privatePilotPaymentPreview: true,
    authenticated: true,
    approvedTestCustomer: true,
    booksShipment: false,
    orderCreationAllowed: false,
    paymentInitiationAllowed: false,
    checkoutBillingChanged: false,
    liveCheckoutShippingEnabled: false,
    destinationPin: quotePreview.destinationPin,
    chargeableWeightGrams: quotePreview.chargeableWeightGrams,
    packagingWeightSource: quotePreview.packagingWeightSource,
    packagingWeightEstimate: quotePreview.packagingWeightEstimate,
    quoteFresh: true,
    shippingQuoteExpiresAt: surface.shippingQuoteExpiresAt,
    quoteTtlMs: options.quoteTtlMs || 15 * 60 * 1000,
    destinationServiceable: destination.destinationServiceable === true,
    serviceabilityCheckedAt: destination.serviceabilityCheckedAt,
    serviceabilityExpiresAt: destination.serviceabilityExpiresAt,
    merchandise: money(priced.discountedSubtotal),
    customerShipping: money(surface.customerShipping),
    courierCharge: money(surface.courierCharge),
    gcContribution: money(surface.gcContribution),
    shippingFee: money(priced.shippingFee),
    taxAmount: money(priced.taxAmount),
    totalAmount: money(priced.totalAmount),
    razorpay: {
      currency: "INR",
      amountOnline: money(amountOnline),
      amountPaise,
    },
    closedGateCheckout: {
      shippingStatus: closedGateQuote.shippingStatus,
      shippingFee: money(closedGateQuote.shippingFee),
      totalAmount: money(closedGateQuote.totalAmount),
      amountOnline: money(closedGateQuote.paymentOptions?.fullOnline?.amountOnline),
      amountPaise: razorpayAmountPaise(closedGateQuote.paymentOptions?.fullOnline?.amountOnline),
    },
    surface,
    express: quotePreview.actualCart?.express || null,
  };
}
