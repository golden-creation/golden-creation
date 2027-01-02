/**
 * Pure Delhivery commercial quote normalization and Annexure IV reconciliation.
 * No network, DB, or checkout flag changes. Never replaces provider totals with estimates.
 */

import { listUnmappedChargeKeys, normalizeShippingCharge } from "./delhivery-shipping-cost.js";
import { calculateDelhiveryContractRate, dryRunCustomerShippingPayment } from "./delhivery-contract-rate.js";
import { EXPRESS_ZONES, SURFACE_ZONES } from "./delhivery-contract-rates.js";
import { applyShippingContribution } from "./delhivery-shipping-policy.js";
import {
  cartPaymentBand,
  resolveCodPinEligibility,
  rupeesToPaise as policyRupeesToPaise,
} from "./payment-policy.js";

export const DISCREPANCY = Object.freeze({
  PROVIDER_PLACEHOLDER: "PROVIDER_PLACEHOLDER",
  PROVIDER_TOTAL_MISSING: "PROVIDER_TOTAL_MISSING",
  PROVIDER_TOTAL_INVALID: "PROVIDER_TOTAL_INVALID",
  PROVIDER_INCONSISTENT: "PROVIDER_INCONSISTENT",
  PROVIDER_TAX_UNKNOWN: "PROVIDER_TAX_UNKNOWN",
  PROVIDER_FREIGHT_UNKNOWN: "PROVIDER_FREIGHT_UNKNOWN",
  PROVIDER_COMPONENT_GAP: "PROVIDER_COMPONENT_GAP",
  ZONE_UNVERIFIED: "ZONE_UNVERIFIED",
  ZONE_MISMATCH: "ZONE_MISMATCH",
  WEIGHT_MISMATCH: "WEIGHT_MISMATCH",
  FREIGHT_VARIANCE: "FREIGHT_VARIANCE",
  COD_FEE_VARIANCE: "COD_FEE_VARIANCE",
  GST_VARIANCE: "GST_VARIANCE",
  SURCHARGE_VARIANCE: "SURCHARGE_VARIANCE",
  TOTAL_VARIANCE: "TOTAL_VARIANCE",
  RTO_DTO_IN_FORWARD: "RTO_DTO_IN_FORWARD",
  CONTRACT_UNAVAILABLE: "CONTRACT_UNAVAILABLE",
  COD_ALLOCATION_REJECTED: "COD_ALLOCATION_REJECTED",
});

function clean(value) {
  return String(value ?? "").trim();
}

function toPaise(value) {
  if (value === undefined || value === null || value === "" || value === "unknown") return null;
  if (typeof value === "number" && Number.isInteger(value) && Math.abs(value) >= 1000 && Number.isFinite(value)) {
    // Already likely paise only when explicitly passed as integer paise fields elsewhere.
  }
  const text = clean(value);
  if (!/^\d+(\.\d{1,2})?$/.test(text) && !(typeof value === "number" && Number.isFinite(value) && value >= 0)) {
    return null;
  }
  if (typeof value === "number") {
    return Math.round(value * 100);
  }
  const [whole, fraction = ""] = text.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

function paiseToRupees(paise) {
  if (paise == null) return null;
  return (paise / 100).toFixed(2);
}

function amountState(value) {
  if (value === "unknown" || value === undefined || value === null || value === "") return "unknown";
  const paise = toPaise(value);
  if (paise == null) return "invalid";
  if (paise === 0) return "zero";
  return "present";
}

function pinOrEmpty(value) {
  const pin = clean(value);
  return /^[1-9]\d{5}$/.test(pin) ? pin : "";
}

function normalizeMode(value) {
  const mode = clean(value).toLowerCase();
  if (mode === "s" || mode === "surface" || mode === "standard") return "surface";
  if (mode === "e" || mode === "express") return "express";
  return "";
}

function annexureZoneAllowed(mode, zone) {
  const key = clean(zone).toUpperCase();
  if (mode === "surface") return SURFACE_ZONES.includes(key) ? key : "";
  if (mode === "express") return EXPRESS_ZONES.includes(key) ? key : "";
  return "";
}

/**
 * Normalize a provider kinko charge record without network I/O.
 * Rejects placeholders, missing totals, inconsistent math, and unknown mandatory tax.
 */
export function normalizeCommercialProviderQuote({
  record,
  mode,
  originPin,
  destinationPin,
  chargeableWeightGrams,
  paymentMode = "prepaid",
  shipmentType = "forward",
  environment = "production",
  quotedAt = null,
  requireTax = true,
} = {}) {
  const normalizedMode = normalizeMode(mode);
  const origin = pinOrEmpty(originPin);
  const destination = pinOrEmpty(destinationPin);
  const grams = Number(chargeableWeightGrams);
  const pay = clean(paymentMode).toLowerCase() || "prepaid";
  const shipment = clean(shipmentType).toLowerCase() || "forward";

  if (!normalizedMode) {
    return { ok: false, errorCode: "MODE_INVALID", discrepancies: [], authorizesCheckout: false };
  }
  if (!origin || !destination) {
    return { ok: false, errorCode: "PIN_INVALID", discrepancies: [], authorizesCheckout: false };
  }
  if (!Number.isInteger(grams) || grams < 1) {
    return { ok: false, errorCode: "WEIGHT_INVALID", discrepancies: [], authorizesCheckout: false };
  }

  const parsed = normalizeShippingCharge(record, {
    mode: normalizedMode,
    shipmentType: shipment,
    paymentMode: pay,
    originPin: origin,
    destinationPin: destination,
    chargeableWeightGrams: grams,
    environment,
    quotedAt,
  });

  const discrepancies = [];
  if (!parsed.ok || parsed.errorCode === "DELHIVERY_AMOUNT_INVALID") {
    discrepancies.push({ code: DISCREPANCY.PROVIDER_TOTAL_MISSING, severity: "block", detail: "Provider total_amount is missing or invalid." });
    return {
      ok: false,
      errorCode: "PROVIDER_TOTAL_MISSING",
      discrepancies,
      authorizesCheckout: false,
      sourceOfTruth: null,
    };
  }
  if (parsed.nonCommercial) {
    discrepancies.push({ code: DISCREPANCY.PROVIDER_PLACEHOLDER, severity: "block", detail: "Staging/placeholder quote rejected for commercial reconciliation." });
  }
  if (parsed.inconsistent) {
    discrepancies.push({ code: DISCREPANCY.PROVIDER_INCONSISTENT, severity: "block", detail: "gross_amount + tax_data does not match total_amount." });
  }

  const freightPaise = toPaise(parsed.baseCharge);
  const freightState = amountState(parsed.baseCharge);
  if (freightState === "unknown" || freightState === "invalid") {
    discrepancies.push({ code: DISCREPANCY.PROVIDER_FREIGHT_UNKNOWN, severity: "block", detail: "charge_DL freight is unknown or invalid." });
  }

  const gstPaise = toPaise(parsed.gst);
  if (requireTax && (parsed.gstState === "missing" || parsed.gstState === "invalid" || gstPaise == null)) {
    discrepancies.push({ code: DISCREPANCY.PROVIDER_TAX_UNKNOWN, severity: "block", detail: "Mandatory provider tax_data / GST is unknown." });
  }

  const totalPaise = toPaise(parsed.totalAmount);
  if (totalPaise == null) {
    discrepancies.push({ code: DISCREPANCY.PROVIDER_TOTAL_INVALID, severity: "block", detail: "Provider total cannot be converted to paise." });
  }

  const rtoPaise = toPaise(parsed.rtoCharge);
  const dtoPaise = toPaise(parsed.dtoCharge);
  const ccodPaise = toPaise(parsed.ccodCharge);
  const dphPaise = toPaise(parsed.dphCharge);
  if (shipment === "forward" && ((rtoPaise != null && rtoPaise > 0) || (dtoPaise != null && dtoPaise > 0))) {
    discrepancies.push({
      code: DISCREPANCY.RTO_DTO_IN_FORWARD,
      severity: "warn",
      detail: "Forward checkout shipping must exclude RTO/DTO; provider forward quote includes reverse components.",
    });
  }

  const blocked = discrepancies.some((row) => row.severity === "block");
  const providerZone = clean(parsed.zone) || "unknown";
  const unmappedChargeKeys = listUnmappedChargeKeys(record);

  return {
    ok: !blocked,
    errorCode: blocked ? discrepancies.find((row) => row.severity === "block").code : "",
    authorizesCheckout: false,
    sourceOfTruth: blocked ? null : "provider_kinko_quote",
    mode: normalizedMode,
    originPin: origin,
    destinationPin: destination,
    paymentMode: pay,
    shipmentType: shipment,
    environment,
    quotedAt: quotedAt || null,
    providerZone,
    chargeableWeightGrams: grams,
    providerChargedWeightGrams: parsed.chargedWeightGrams === "unknown" ? null : Number(parsed.chargedWeightGrams) || null,
    unmappedChargeKeys,
    amountsPaise: {
      freight: freightPaise,
      codFee: toPaise(parsed.codCharge),
      ccodFee: ccodPaise,
      fuel: toPaise(parsed.fuelSurcharge),
      lastMile: toPaise(parsed.lmSurcharge),
      peak: toPaise(parsed.peakSurcharge),
      dph: dphPaise,
      rto: rtoPaise,
      dto: dtoPaise,
      gst: gstPaise,
      gross: toPaise(parsed.grossAmount),
      total: totalPaise,
    },
    amounts: {
      freight: paiseToRupees(freightPaise),
      codFee: paiseToRupees(toPaise(parsed.codCharge)),
      ccodFee: paiseToRupees(ccodPaise),
      fuel: paiseToRupees(toPaise(parsed.fuelSurcharge)),
      lastMile: paiseToRupees(toPaise(parsed.lmSurcharge)),
      peak: paiseToRupees(toPaise(parsed.peakSurcharge)),
      dph: paiseToRupees(dphPaise),
      gst: paiseToRupees(gstPaise),
      total: paiseToRupees(totalPaise),
    },
    states: {
      freight: freightState,
      codFee: amountState(parsed.codCharge),
      ccodFee: amountState(parsed.ccodCharge),
      fuel: amountState(parsed.fuelSurcharge),
      lastMile: amountState(parsed.lmSurcharge),
      peak: amountState(parsed.peakSurcharge),
      dph: amountState(parsed.dphCharge),
      gst: parsed.gstState,
      total: amountState(parsed.totalAmount),
    },
    nonCommercial: Boolean(parsed.nonCommercial),
    inconsistent: Boolean(parsed.inconsistent),
    discrepancies,
    rawNormalized: parsed,
  };
}

function pushVariance(list, code, leftPaise, rightPaise, tolerancePaise, label) {
  if (leftPaise == null || rightPaise == null) return;
  const delta = leftPaise - rightPaise;
  if (Math.abs(delta) <= tolerancePaise) return;
  list.push({
    code,
    severity: "flag",
    detail: `${label} differs by ${paiseToRupees(Math.abs(delta))} (provider ${paiseToRupees(leftPaise)} vs contract ${paiseToRupees(rightPaise)}).`,
    providerPaise: leftPaise,
    contractPaise: rightPaise,
    deltaPaise: delta,
  });
}

function knownProviderComponentPaise(amountsPaise = {}) {
  // Forward commercial components used for gap audit. RTO/DTO stay excluded from checkout shipping.
  // dph maps 1:1 from provider charge_DPH (label preserved as DPH; no invented expansion).
  const keys = ["freight", "codFee", "ccodFee", "fuel", "lastMile", "peak", "dph", "gst"];
  let sum = 0;
  const present = [];
  for (const key of keys) {
    const value = amountsPaise[key];
    if (value == null) continue;
    sum += value;
    present.push(key);
  }
  return { sumPaise: sum, fields: present };
}

function preTaxNamedComponentPaise(amountsPaise = {}) {
  const keys = ["freight", "codFee", "ccodFee", "fuel", "lastMile", "peak", "dph"];
  let sum = 0;
  const present = [];
  for (const key of keys) {
    const value = amountsPaise[key];
    if (value == null) continue;
    sum += value;
    present.push(key);
  }
  return { sumPaise: sum, fields: present };
}

/**
 * Distinguish order-value band, available COD methods, requested mode, and allocated amounts.
 * Prepaid and outside verified NCR COD never allocate merchandise to COD.
 */
export function resolveQuotePaymentAllocation({
  merchandisePaise,
  customerShippingPaise = 0,
  requestedPaymentMode = "prepaid",
  destinationPin = "",
  eligiblePins = null,
  providerServiceability = null,
} = {}) {
  const productPaise = Number(merchandisePaise);
  if (!Number.isInteger(productPaise) || productPaise < 0) {
    return { ok: false, errorCode: "PRODUCT_BILL_INVALID", authorizesCheckout: false };
  }
  const shippingPaise = Number(customerShippingPaise);
  if (!Number.isInteger(shippingPaise) || shippingPaise < 0) {
    return { ok: false, errorCode: "CUSTOMER_SHIPPING_INVALID", authorizesCheckout: false };
  }

  const merchandiseBand = cartPaymentBand(productPaise);
  const codPin = resolveCodPinEligibility({
    pin: destinationPin,
    eligiblePins,
    providerServiceability,
  });
  const mode = clean(requestedPaymentMode).toLowerCase() || "prepaid";
  const requestedIsCod = mode === "cod" || mode === "full-cod" || mode === "partial-cod";
  const requestedPayment = requestedIsCod ? "cod" : "prepaid";

  const availableBusinessMethods = ["online"];
  if (codPin.verifiedForCod && merchandiseBand === "full-cod") availableBusinessMethods.push("full-cod");
  if (codPin.verifiedForCod && merchandiseBand === "partial-cod") availableBusinessMethods.push("partial-cod");

  let allocatedBand = "online-only";
  let codRejected = false;
  let rejectionReason = "";

  if (requestedIsCod) {
    if (!codPin.verifiedForCod) {
      codRejected = true;
      rejectionReason = codPin.message
        || "Cash on Delivery is available only for a verified Delhi-NCR COD PIN. Full online payment remains available.";
      allocatedBand = "online-only";
    } else if (merchandiseBand === "online-only") {
      codRejected = true;
      rejectionReason = "Cash on Delivery applies only when cart merchandise is ₹1,000 or more.";
      allocatedBand = "online-only";
    } else {
      allocatedBand = merchandiseBand;
    }
  }

  const dryRun = dryRunCustomerShippingPayment({
    quote: {
      ok: true,
      breakdown: { customerShippingPaise: shippingPaise },
    },
    merchandisePaise: productPaise,
    paymentBand: allocatedBand,
  });
  if (!dryRun.ok) {
    return { ...dryRun, merchandiseBand, requestedPaymentMode: requestedPayment, availableBusinessMethods };
  }

  return {
    ok: true,
    authorizesCheckout: false,
    merchandiseBand,
    requestedPaymentMode: requestedPayment,
    availableBusinessMethods,
    verifiedForCod: codPin.verifiedForCod,
    pinEligible: codPin.pinEligible,
    allocatedBand: dryRun.band,
    band: dryRun.band,
    amountOnline: dryRun.amountOnline,
    amountCod: dryRun.amountCod,
    amountOnlinePaise: dryRun.amountOnlinePaise,
    amountCodPaise: dryRun.amountCodPaise,
    customerShippingPaise: shippingPaise,
    productPaise,
    partialAdvancePercent: dryRun.partialAdvancePercent || 0,
    codRejected,
    rejectionReason,
    note: dryRun.note || "",
  };
}

/**
 * Reconcile a normalized provider quote with Annexure IV when zone mapping is verified.
 * Never replaces the provider total with the contract estimate.
 */
export function reconcileCommercialQuote({
  provider,
  merchandise = "0.00",
  verifiedAnnexureZone = null,
  zoneMappingVerified = false,
  contractInputs = null,
  variancePaiseTolerance = 0,
  eligiblePins = null,
  providerServiceability = null,
} = {}) {
  if (!provider?.ok || provider.amountsPaise?.total == null) {
    return {
      ok: false,
      errorCode: provider?.errorCode || "PROVIDER_QUOTE_REQUIRED",
      authorizesCheckout: false,
      sourceOfTruth: null,
      replacedProviderWithContract: false,
      discrepancies: provider?.discrepancies || [{ code: DISCREPANCY.PROVIDER_TOTAL_MISSING, severity: "block", detail: "Provider quote required." }],
      contribution: null,
      contract: null,
      paymentPreview: null,
    };
  }

  const discrepancies = [...(provider.discrepancies || [])];
  let contract = null;
  const annexureZone = annexureZoneAllowed(provider.mode, verifiedAnnexureZone || "");

  if (zoneMappingVerified !== true) {
    discrepancies.push({
      code: DISCREPANCY.ZONE_UNVERIFIED,
      severity: "flag",
      detail: "Annexure comparison skipped until operator marks PIN/provider zone mapping verified.",
    });
  } else if (!annexureZone) {
    discrepancies.push({
      code: DISCREPANCY.ZONE_UNVERIFIED,
      severity: "flag",
      detail: "Verified Annexure zone code is missing or not on the Surface/Express zone list.",
    });
  } else {
    if (provider.providerZone && provider.providerZone !== "unknown") {
      const providerAsAnnexure = annexureZoneAllowed(provider.mode, provider.providerZone);
      if (providerAsAnnexure && providerAsAnnexure !== annexureZone) {
        discrepancies.push({
          code: DISCREPANCY.ZONE_MISMATCH,
          severity: "flag",
          detail: `Provider zone ${provider.providerZone} differs from verified Annexure zone ${annexureZone}.`,
        });
      }
    }

    const inputs = {
      lmCity: "OTHER",
      confirmFuelHikeNotApplicable: true,
      ...(contractInputs || {}),
      mode: provider.mode,
      zone: annexureZone,
      actualWeightGrams: provider.chargeableWeightGrams,
      productBill: merchandise,
      paymentMode: provider.paymentMode,
    };
    contract = calculateDelhiveryContractRate(inputs);
    if (!contract.ok) {
      discrepancies.push({
        code: DISCREPANCY.CONTRACT_UNAVAILABLE,
        severity: "flag",
        detail: `Contract estimate unavailable (${contract.errorCode}). Provider quote was not replaced.`,
      });
    } else {
      if (
        provider.providerChargedWeightGrams != null
        && Number(provider.providerChargedWeightGrams) !== provider.chargeableWeightGrams
      ) {
        discrepancies.push({
          code: DISCREPANCY.WEIGHT_MISMATCH,
          severity: "flag",
          detail: `Provider charged weight ${provider.providerChargedWeightGrams} g differs from requested ${provider.chargeableWeightGrams} g.`,
        });
      }
      const tol = Number(variancePaiseTolerance) || 0;
      pushVariance(discrepancies, DISCREPANCY.FREIGHT_VARIANCE, provider.amountsPaise.freight, contract.breakdown.freightPaise, tol, "Freight");
      pushVariance(discrepancies, DISCREPANCY.COD_FEE_VARIANCE, provider.amountsPaise.codFee, contract.breakdown.codChargePaise, tol, "COD fee");
      const contractSurcharge = contract.breakdown.lastMilePaise + contract.breakdown.fuelHikePaise;
      const providerSurcharge = (provider.amountsPaise.lastMile || 0) + (provider.amountsPaise.fuel || 0) + (provider.amountsPaise.peak || 0);
      if (provider.amountsPaise.lastMile != null || provider.amountsPaise.fuel != null || provider.amountsPaise.peak != null) {
        pushVariance(discrepancies, DISCREPANCY.SURCHARGE_VARIANCE, providerSurcharge, contractSurcharge, tol, "Surcharges");
      }
      pushVariance(discrepancies, DISCREPANCY.GST_VARIANCE, provider.amountsPaise.gst, contract.breakdown.gstPaise, tol, "GST");
      pushVariance(discrepancies, DISCREPANCY.TOTAL_VARIANCE, provider.amountsPaise.total, contract.breakdown.totalCourierPaise, tol, "Total");
    }
  }

  const contribution = applyShippingContribution({
    merchandise,
    courierCharge: provider.amounts.total,
  });
  const merchandisePaise = policyRupeesToPaise(merchandise);
  const customerShippingPaise = policyRupeesToPaise(contribution.customerShipping);
  const paymentPreview = resolveQuotePaymentAllocation({
    merchandisePaise,
    customerShippingPaise,
    requestedPaymentMode: provider.paymentMode || "prepaid",
    destinationPin: provider.destinationPin || "",
    eligiblePins,
    providerServiceability,
  });
  if (paymentPreview.codRejected) {
    discrepancies.push({
      code: DISCREPANCY.COD_ALLOCATION_REJECTED,
      severity: "flag",
      detail: paymentPreview.rejectionReason || "Requested COD was not allocated under Golden Creation payment policy.",
    });
  }

  const components = knownProviderComponentPaise(provider.amountsPaise || {});
  const preTax = preTaxNamedComponentPaise(provider.amountsPaise || {});
  const totalPaise = provider.amountsPaise?.total;
  const grossPaise = provider.amountsPaise?.gross;
  const gstPaise = provider.amountsPaise?.gst;
  let providerChargeReconciliation = null;
  if (totalPaise != null && components.fields.length) {
    const gapPaise = totalPaise - components.sumPaise;
    const grossMinusNamedPaise = grossPaise == null ? null : grossPaise - preTax.sumPaise;
    const taxConsistent = grossPaise != null && gstPaise != null && grossPaise + gstPaise === totalPaise;
    const unmappedChargeKeys = Array.isArray(provider.unmappedChargeKeys) ? [...provider.unmappedChargeKeys] : [];
    providerChargeReconciliation = {
      knownComponentFields: components.fields,
      knownComponentsTotal: paiseToRupees(components.sumPaise),
      preTaxNamedFields: preTax.fields,
      preTaxNamedTotal: paiseToRupees(preTax.sumPaise),
      grossAmount: paiseToRupees(grossPaise),
      gstAmount: paiseToRupees(gstPaise),
      grossMinusNamedCharges: paiseToRupees(grossMinusNamedPaise),
      grossMinusNamedChargesPaise: grossMinusNamedPaise,
      taxConsistentWithGrossAndTotal: taxConsistent,
      unmappedChargeKeys,
      providerTotal: paiseToRupees(totalPaise),
      unexplainedGap: paiseToRupees(gapPaise),
      unexplainedGapPaise: gapPaise,
      inventedChargeLabel: null,
    };
    if (gapPaise !== 0) {
      const residualNote = taxConsistent && grossMinusNamedPaise != null
        ? ` Gap equals pre-tax gross residual (${paiseToRupees(grossMinusNamedPaise)}) after mapped charge_* fields; not labeled as fuel/last-mile/peak without a provider field.`
        : "";
      const unmappedNote = unmappedChargeKeys.length
        ? ` Unmapped charge_* keys present: ${unmappedChargeKeys.join(", ")}.`
        : " No extra charge_* keys beyond the known allow-list were present on the record.";
      discrepancies.push({
        code: DISCREPANCY.PROVIDER_COMPONENT_GAP,
        severity: "flag",
        detail: `Known provider charge fields (${components.fields.join(", ")}) sum to ${paiseToRupees(components.sumPaise)} vs total_amount ${paiseToRupees(totalPaise)} (gap ${paiseToRupees(gapPaise)}). Commercial total was not altered.${residualNote}${unmappedNote}`,
        knownComponentFields: components.fields,
        gapPaise,
        grossMinusNamedChargesPaise: grossMinusNamedPaise,
        unmappedChargeKeys,
      });
    }
  }

  const blocked = discrepancies.some((row) => row.severity === "block");
  return {
    ok: !blocked,
    errorCode: blocked ? discrepancies.find((row) => row.severity === "block").code : "",
    authorizesCheckout: false,
    sourceOfTruth: "provider_kinko_quote",
    replacedProviderWithContract: false,
    provider,
    contract: contract?.ok
      ? {
        ok: true,
        zone: annexureZone,
        total: contract.breakdown.totalCourier,
        totalPaise: contract.breakdown.totalCourierPaise,
        freight: contract.breakdown.freight,
        gst: contract.breakdown.gst,
        codCharge: contract.breakdown.codCharge,
      }
      : { ok: false, errorCode: contract?.errorCode || "ZONE_UNVERIFIED" },
    contribution: {
      merchandise,
      courierTotal: provider.amounts.total,
      gcContribution: contribution.gcContribution,
      customerShipping: contribution.customerShipping,
      cap: "99.00",
    },
    paymentPreview,
    providerChargeReconciliation,
    discrepancies,
    rtoDtoExcludedFromCheckout: true,
  };
}

/**
 * Operator-readable report with no tokens or customer PII.
 */
export function buildOperatorReconciliationReport(result = {}) {
  const provider = result.provider || {};
  const payment = result.paymentPreview || {};
  return {
    title: "Delhivery commercial quote reconciliation",
    authorizesCheckout: false,
    sourceOfTruth: result.sourceOfTruth || null,
    replacedProviderWithContract: false,
    mode: provider.mode || null,
    originPin: provider.originPin || null,
    destinationPin: provider.destinationPin || null,
    chargeableWeightGrams: provider.chargeableWeightGrams || null,
    providerZone: provider.providerZone || null,
    annexureZone: result.contract?.zone || null,
    providerTotal: provider.amounts?.total || null,
    contractTotal: result.contract?.total || null,
    gcContribution: result.contribution?.gcContribution || null,
    customerShipping: result.contribution?.customerShipping || null,
    merchandiseBand: payment.merchandiseBand || null,
    requestedPaymentMode: payment.requestedPaymentMode || provider.paymentMode || null,
    availableBusinessMethods: payment.availableBusinessMethods || null,
    verifiedForCod: payment.verifiedForCod ?? null,
    paymentBand: payment.allocatedBand || payment.band || null,
    amountOnline: payment.amountOnline || null,
    amountCod: payment.amountCod || null,
    codRejected: payment.codRejected === true,
    codRejectionReason: payment.rejectionReason || null,
    providerChargeReconciliation: result.providerChargeReconciliation || null,
    providerChargeComponents: provider.amounts
      ? {
        freight: provider.amounts.freight ?? null,
        lastMile: provider.amounts.lastMile ?? null,
        fuel: provider.amounts.fuel ?? null,
        peak: provider.amounts.peak ?? null,
        dph: provider.amounts.dph ?? null,
        codFee: provider.amounts.codFee ?? null,
        ccodFee: provider.amounts.ccodFee ?? null,
        gst: provider.amounts.gst ?? null,
        total: provider.amounts.total ?? null,
      }
      : null,
    discrepancies: (result.discrepancies || []).map((row) => ({
      code: row.code,
      severity: row.severity,
      detail: row.detail,
    })),
    notes: [
      "Provider commercial total is never replaced by the Annexure estimate.",
      "RTO/DTO remain outside initial checkout shipping.",
      "Payment allocation follows requested mode and verified Delhi-NCR COD allowlist; provider COD serviceability never enables GC COD.",
      "Credentials and customer personal data are excluded from this report.",
    ],
  };
}
