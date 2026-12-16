/**
 * Quote-source readiness for Delhivery checkout preparation.
 * Documents only fields already handled in existing clients.
 * No network calls. No PIN→zone invention. Does not enable checkout.
 */

import { applyShippingContribution } from "./delhivery-shipping-policy.js";
import { porterAvailability, resolveCodPinEligibility } from "./payment-policy.js";

/** Fields mapped today from GET /c/api/pin-codes/json/ (delhivery-serviceability.js). */
export const SERVICEABILITY_PROVIDER_FIELDS = Object.freeze({
  path: "/c/api/pin-codes/json/",
  request: Object.freeze(["filter_codes"]),
  responsePostalCode: Object.freeze([
    "pre_paid",
    "cod",
    "pickup",
    "is_oda",
    "embargo",
    "covid_zone",
    "city",
    "district",
    "state_code",
  ]),
  providesAnnexureZone: false,
  providesFreightTotal: false,
  providesGst: false,
  notes: Object.freeze([
    "Serviceability does not return Annexure IV zone A–F codes.",
    "Provider COD/prepaid flags alone do not verify Golden Creation NCR COD or Porter allowlists.",
  ]),
});

/** Fields mapped today from GET /api/kinko/v1/invoice/charges/.json (delhivery-shipping-cost.js). */
export const QUOTE_PROVIDER_FIELDS = Object.freeze({
  path: "/api/kinko/v1/invoice/charges/.json",
  request: Object.freeze(["md", "cgm", "o_pin", "d_pin", "ss", "pt"]),
  response: Object.freeze([
    "total_amount",
    "gross_amount",
    "tax_data",
    "charge_DL",
    "charge_COD",
    "charge_CCOD",
    "charge_RTO",
    "charge_DTO",
    "charge_FSC",
    "charge_LM",
    "charge_PEAK",
    "charge_DPH",
    "zone",
    "charged_weight",
    "divisor",
    "status",
    "wt_sop_type",
    "wt_rule_id",
  ]),
  providesAnnexureZoneLabel: "zone field may be present on the charge record; mapping to Annexure slab labels is account-specific and not assumed identical to A/B/C1/C2/D1/D2/E/F without owner verification",
  notes: Object.freeze([
    "total_amount is the provider payable courier amount used by normalizeShippingCharge.",
    "tax_data values are summed for GST; missing tax_data stays unknown.",
    "Staging placeholder quotes with zeroed charge components are marked nonCommercial.",
    "authorizesCustomerCharge stays false outside production commercial quotes.",
  ]),
});

export const QUOTE_SOURCE_PRIORITY = Object.freeze([
  {
    rank: 1,
    id: "provider_kinko_quote",
    role: "primary_customer_charge",
    when: "DELHIVERY_ENABLED and injected transport / owner-approved staging or production quote",
    reason: "Account-specific final charges for origin/destination PIN, mode, weight and payment type.",
  },
  {
    rank: 2,
    id: "contract_annexure_iv",
    role: "estimator_and_reconciliation",
    when: "Verified Annexure zone + explicit GST + fuel policy inputs are present",
    reason: "Signed rate card for audit and variance checks. Not a PIN→zone authority.",
  },
  {
    rank: 3,
    id: "flat_checkout_fee",
    role: "live_checkout_until_flag_on",
    when: "DELHIVERY_CHECKOUT_ENABLED is OFF",
    reason: "Preserve existing ₹99 / free-from-₹1000 customer fee. Do not silently replace it.",
  },
]);

function clean(value) {
  return String(value ?? "").trim();
}

function moneyOrNull(value) {
  if (value === undefined || value === null || value === "" || value === "unknown") return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  return Math.round(number * 100) / 100;
}

/**
 * Assess whether inputs are sufficient for a future Delhivery-backed customer quote.
 * Pure / fail-closed. Does not authorize checkout.
 */
export function assessDelhiveryQuoteReadiness(input = {}) {
  const missing = [];
  const unverified = [];
  const blocks = [];

  const serviceability = input.serviceability && typeof input.serviceability === "object"
    ? input.serviceability
    : null;
  if (!serviceability) {
    missing.push("serviceability");
    blocks.push({ code: "SERVICEABILITY_MISSING", message: "Destination serviceability has not been checked." });
  } else if (serviceability.serviceable !== true) {
    blocks.push({ code: "SERVICEABILITY_UNAVAILABLE", message: "Destination is not confirmed serviceable." });
  } else if (serviceability.embargo === true) {
    blocks.push({ code: "SERVICEABILITY_EMBARGO", message: "Destination is under embargo." });
  }

  const providerQuote = input.providerQuote && typeof input.providerQuote === "object"
    ? input.providerQuote
    : null;
  if (!providerQuote) {
    missing.push("providerQuote");
  } else {
    if (providerQuote.ok !== true) {
      blocks.push({ code: "PROVIDER_QUOTE_FAILED", message: "Provider quote is not ok." });
    }
    if (providerQuote.inconsistent === true) {
      blocks.push({ code: "PROVIDER_QUOTE_INCONSISTENT", message: "Provider gross + GST does not match total_amount." });
    }
    if (providerQuote.nonCommercial === true) {
      blocks.push({ code: "PROVIDER_QUOTE_NON_COMMERCIAL", message: "Provider quote is marked non-commercial / staging placeholder." });
    }
    if (moneyOrNull(providerQuote.totalAmount) == null) {
      missing.push("providerQuote.totalAmount");
    }
    if (providerQuote.gstState === "missing" || providerQuote.gst === "unknown" || providerQuote.gst == null) {
      missing.push("providerQuote.gst");
      blocks.push({ code: "PROVIDER_GST_UNKNOWN", message: "Provider tax_data / GST is unknown." });
    }
    if (!clean(providerQuote.zone) || clean(providerQuote.zone).toLowerCase() === "unknown") {
      unverified.push("providerQuote.zone");
    }
  }

  if (input.requireContractZone === true) {
    if (!clean(input.contractZone)) {
      missing.push("contractZone");
      blocks.push({ code: "ZONE_UNVERIFIED", message: "Annexure IV zone was required and not supplied. PIN→zone is not inferred." });
    }
  }

  if (input.requireContractGst === true) {
    if (input.gstRatePercent === undefined || input.gstRatePercent === null || input.gstRatePercent === "") {
      missing.push("gstRatePercent");
      blocks.push({ code: "GST_RATE_MISSING", message: "Contract-path GST percent was required and not supplied." });
    }
  }

  const fuelWaived = input.confirmFuelHikeNotApplicable === true || input.fuelHikeStatus === "waived";
  if (input.requireFuelPolicy === true && input.dieselPricePaise == null && !fuelWaived) {
    missing.push("dieselPricePaise");
    blocks.push({ code: "FUEL_HIKE_INPUT_MISSING", message: "Monthly diesel price or explicit fuel-hike waiver is required." });
  }

  const cod = resolveCodPinEligibility({
    pin: input.destinationPin,
    eligiblePins: input.eligiblePins,
    providerServiceability: serviceability,
  });
  const porter = porterAvailability({
    enabled: input.porterEnabled,
    pin: input.destinationPin,
    pins: input.porterPins,
  });

  const readyForProviderPrimary = blocks.length === 0 && Boolean(providerQuote);
  return {
    ok: blocks.length === 0,
    readyForProviderPrimary,
    authorizesCheckout: false,
    missing,
    unverified,
    blocks,
    codPin: {
      verifiedForCod: cod.verifiedForCod,
      providerServiceabilityAccepted: false,
      message: cod.message,
    },
    porterPin: {
      available: porter.available,
      allowlistConfigured: porter.allowlistConfigured,
      message: porter.message,
    },
    sourcePriority: QUOTE_SOURCE_PRIORITY,
    serviceabilityFields: SERVICEABILITY_PROVIDER_FIELDS,
    quoteFields: QUOTE_PROVIDER_FIELDS,
  };
}

/**
 * Reconcile a provider kinko quote with an optional Annexure IV estimate.
 * Provider total remains the customer-charge candidate when commercial and consistent.
 */
export function reconcileDelhiveryQuotes({
  providerQuote = null,
  contractEstimate = null,
  merchandise = "0.00",
  variancePaiseTolerance = 0,
} = {}) {
  if (!providerQuote || providerQuote.ok !== true) {
    return {
      ok: false,
      errorCode: "PROVIDER_QUOTE_REQUIRED",
      authorizesCheckout: false,
      sourceOfTruth: null,
      message: "A successful provider quote is required before customer shipping can use Delhivery totals.",
    };
  }
  if (providerQuote.nonCommercial === true) {
    return {
      ok: false,
      errorCode: "PROVIDER_QUOTE_NON_COMMERCIAL",
      authorizesCheckout: false,
      sourceOfTruth: null,
      message: "Non-commercial / placeholder provider quotes cannot set customer shipping.",
    };
  }
  if (providerQuote.inconsistent === true) {
    return {
      ok: false,
      errorCode: "PROVIDER_QUOTE_INCONSISTENT",
      authorizesCheckout: false,
      sourceOfTruth: null,
      message: "Inconsistent provider totals fail closed.",
    };
  }

  const providerTotal = moneyOrNull(providerQuote.totalAmount);
  if (providerTotal == null) {
    return {
      ok: false,
      errorCode: "PROVIDER_TOTAL_MISSING",
      authorizesCheckout: false,
      sourceOfTruth: null,
      message: "Provider total_amount is missing.",
    };
  }

  let contractTotal = null;
  let variancePaise = null;
  let withinTolerance = null;
  if (contractEstimate?.ok && contractEstimate.breakdown) {
    contractTotal = moneyOrNull(contractEstimate.breakdown.totalCourier);
    if (contractTotal != null) {
      variancePaise = Math.round((providerTotal - contractTotal) * 100);
      withinTolerance = Math.abs(variancePaise) <= Number(variancePaiseTolerance || 0);
    }
  }

  const contribution = applyShippingContribution({
    merchandise,
    courierCharge: providerTotal.toFixed(2),
  });

  return {
    ok: true,
    errorCode: "",
    authorizesCheckout: false,
    sourceOfTruth: "provider_kinko_quote",
    contractRole: contractEstimate?.ok ? "reconciliation" : "unused",
    providerTotal,
    contractTotal,
    variancePaise,
    withinTolerance,
    gcContribution: contribution.gcContribution,
    customerShipping: contribution.customerShipping,
    // Customer billing uses approved ₹99 / free bands; residual is expense identity only.
    contributionCap: null,
    approvedStandardCustomerShipping: "99.00",
    freeStandardFrom: "1000.00",
    rtoDtoExcludedFromCheckout: true,
    message: withinTolerance === false
      ? "Provider and contract totals differ beyond tolerance; investigate before enabling checkout."
      : "Provider quote is the candidate source of truth; contract estimate is reconciliation only.",
  };
}

export function describeFuelGstPolicy() {
  return {
    gst: {
      providerPath: "Sum tax_data from kinko quote; fail closed when missing/unknown for customer charge.",
      contractPath: "Caller must supply gstRatePercent; Annexure IV says GST as applicable by government norms.",
      hardcodedEighteenPercent: false,
    },
    fuel: {
      fscLineItem: "Annexure IV lists No Fuel Surcharge (FSC) for Surface and Express.",
      monthlyHike: "Base ₹85.50/L; threshold 1%; +0.25% freight per whole percent diesel rise; cities Delhi/Chennai/Kolkata/Mumbai; disable negative DPH.",
      supply: "Owner must supply audited previous-billing-month average diesel price in paise, or explicitly waive fuel hike for that month.",
      audit: "Store month, source cities, average paise, computed hike percent, and operator id; never invent a silent zero hike on the quote path.",
    },
  };
}
