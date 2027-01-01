/**
 * Private authenticated checkout quote testing for the restricted pilot SKU.
 * Only the server-approved test customer may request Surface and Express quotes.
 * Simulated merchandise values stay separate from actual cart totals.
 * Does not change public checkout billing, create orders, or initiate payments.
 * Source checkout shipping gates stay OFF.
 */

import { dbQuery, normalizeCartItems } from "./commerce.service.js";
import { validateDiscountCart } from "./discount.service.js";
import { assertCheckoutCustomerContact } from "./checkout-contact.js";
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
