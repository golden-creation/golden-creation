/**
 * Pure Delhivery Annexure IV contract rate calculator.
 * No database, network, or checkout flag changes.
 */

import { applyShippingContribution } from "./delhivery-shipping-policy.js";
import {
  AGREEMENT_SOURCE,
  COD_MINIMUM_PAISE,
  COD_PERCENT,
  EXPRESS_DTO_PAISE,
  EXPRESS_FORWARD_PAISE,
  EXPRESS_RTO_PAISE,
  EXPRESS_ZONES,
  FUEL_BASE_RATE_PAISE,
  FUEL_HIKE_FREIGHT_PERCENT_PER_POINT,
  FUEL_HIKE_THRESHOLD_PERCENT,
  LM_SURCHARGE_EXPRESS_PAISE,
  LM_SURCHARGE_SURFACE_PAISE,
  SURFACE_DTO_PAISE,
  SURFACE_FORWARD_PAISE,
  SURFACE_ZONES,
  VOLUMETRIC_DIVISOR_EXPRESS,
  VOLUMETRIC_DIVISOR_SURFACE,
} from "./delhivery-contract-rates.js";

function fail(code, message) {
  return { ok: false, errorCode: code, message, authorizesCheckout: false, agreement: AGREEMENT_SOURCE };
}

function clean(value) {
  return String(value ?? "").trim();
}

function rupeesToPaise(value) {
  const text = clean(value);
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  return Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
}

function paiseToRupees(paise) {
  return (Number(paise) / 100).toFixed(2);
}

function positiveGrams(value) {
  const grams = Number(value);
  if (!Number.isFinite(grams) || grams <= 0 || !Number.isInteger(grams)) return null;
  return grams;
}

function ceilBlocks(remaining, block) {
  if (remaining <= 0) return 0;
  return Math.ceil(remaining / block);
}

function ladder500(grams, upto500, add500) {
  if (grams <= 500) return upto500;
  return upto500 + ceilBlocks(grams - 500, 500) * add500;
}

/**
 * Surface / Standard DL and DTO freight from Annexure IV weight slabs.
 * Progressive bands (not a global min across unrelated heavier flat slabs):
 * - ≤500 g: Upto 500gms
 * - <2 kg: 500 g ladder
 * - =2 kg: Upto 2kgs
 * - <5 kg: Upto 2kgs + every additional 1 kg above 2 kg
 * - =5 kg: Upto 5kgs
 * - <10 kg: Upto 5kgs + every additional 1 kg above 5 kg
 * - =10 kg: Upto 10kgs
 * - >10 kg: Upto 10kgs + every additional 1 kg above 10 kg
 */
export function surfaceSlabFreightPaise(grams, rates) {
  if (grams <= 500) return rates.upto500;
  if (grams < 2000) return ladder500(grams, rates.upto500, rates.add500);
  if (grams === 2000) return rates.upto2kg;
  if (grams < 5000) return rates.upto2kg + ceilBlocks(grams - 2000, 1000) * rates.add1kgAbove2;
  if (grams === 5000) return rates.upto5kg;
  if (grams < 10000) return rates.upto5kg + ceilBlocks(grams - 5000, 1000) * rates.add1kgAbove5;
  if (grams === 10000) return rates.upto10kg;
  return rates.upto10kg + ceilBlocks(grams - 10000, 1000) * rates.add1kgAbove10;
}

export function expressLadderFreightPaise(grams, rates) {
  return ladder500(grams, rates.upto500, rates.add500);
}

export function chargeableWeightGrams({
  actualWeightGrams,
  lengthCm,
  widthCm,
  heightCm,
  mode = "surface",
} = {}) {
  const actual = positiveGrams(actualWeightGrams);
  if (actual == null) {
    return { ok: false, errorCode: "WEIGHT_INVALID", chargeableWeightGrams: null };
  }
  const divisor = mode === "express" ? VOLUMETRIC_DIVISOR_EXPRESS : VOLUMETRIC_DIVISOR_SURFACE;
  const length = Number(lengthCm);
  const width = Number(widthCm);
  const height = Number(heightCm);
  const hasDims = [length, width, height].every((value) => Number.isFinite(value) && value > 0);
  if (!hasDims) {
    return {
      ok: true,
      actualWeightGrams: actual,
      volumetricWeightGrams: null,
      chargeableWeightGrams: actual,
      divisor,
      dimensionsUsed: false,
    };
  }
  const volumetric = Math.ceil((length * width * height * 1000) / divisor);
  return {
    ok: true,
    actualWeightGrams: actual,
    volumetricWeightGrams: volumetric,
    chargeableWeightGrams: Math.max(actual, volumetric),
    divisor,
    dimensionsUsed: true,
  };
}

export function codChargePaise(productBillPaise, paymentMode = "prepaid") {
  const mode = clean(paymentMode).toLowerCase();
  if (mode === "prepaid" || mode === "full-online" || mode === "online") return 0;
  if (!["cod", "full-cod", "partial-cod", "partial_cod"].includes(mode)) return null;
  if (!Number.isInteger(productBillPaise) || productBillPaise < 0) return null;
  const percent = Math.round((productBillPaise * COD_PERCENT) / 100);
  return Math.max(COD_MINIMUM_PAISE, percent);
}

export function fuelHikePercent({ dieselPricePaise = null } = {}) {
  if (dieselPricePaise == null || dieselPricePaise === "") {
    return { applied: false, percent: 0, reason: "diesel_price_not_supplied" };
  }
  const price = Number(dieselPricePaise);
  if (!Number.isInteger(price) || price <= 0) {
    return { applied: false, percent: 0, errorCode: "DIESEL_PRICE_INVALID" };
  }
  if (price <= FUEL_BASE_RATE_PAISE) {
    return { applied: false, percent: 0, reason: "negative_or_zero_hike_disabled" };
  }
  const increasePercent = ((price - FUEL_BASE_RATE_PAISE) * 100) / FUEL_BASE_RATE_PAISE;
  if (increasePercent < FUEL_HIKE_THRESHOLD_PERCENT) {
    return { applied: false, percent: 0, reason: "below_threshold", increasePercent };
  }
  const wholePoints = Math.floor(increasePercent);
  const percent = wholePoints * FUEL_HIKE_FREIGHT_PERCENT_PER_POINT;
  return { applied: true, percent, increasePercent, wholePoints };
}

export function lastMileSurchargePaise({ mode = "surface", lmCity = "OTHER", chargeableWeightGrams: grams } = {}) {
  const table = mode === "express" ? LM_SURCHARGE_EXPRESS_PAISE : LM_SURCHARGE_SURFACE_PAISE;
  const key = clean(lmCity).toUpperCase() || "OTHER";
  const bands = table[key] || table.OTHER;
  if (!Number.isInteger(grams) || grams <= 0) return null;
  if (grams < 500) return bands[0];
  if (grams < 1000) return bands[1];
  if (grams < 2000) return bands[2];
  if (grams < 3000) return bands[3];
  if (grams <= 5000) return bands[4];
  return bands[5];
}

function normalizeMode(mode) {
  const value = clean(mode).toLowerCase();
  if (value === "surface" || value === "standard") return "surface";
  if (value === "express") return "express";
  return "";
}

function normalizeZone(mode, zone) {
  const value = clean(zone).toUpperCase();
  if (mode === "surface") return SURFACE_ZONES.includes(value) ? value : "";
  if (mode === "express") return EXPRESS_ZONES.includes(value) ? value : "";
  return "";
}

/**
 * Forward checkout courier estimate from Annexure IV.
 * RTO/DTO are computed separately and never mixed into customer checkout shipping.
 */
export function calculateDelhiveryContractRate(input = {}) {
  const mode = normalizeMode(input.mode);
  if (!mode) return fail("MODE_INVALID", "Shipping mode must be surface/standard or express.");

  const zone = normalizeZone(mode, input.zone);
  if (!zone) {
    return fail(
      "ZONE_UNVERIFIED",
      "A verified Annexure IV zone code is required. PIN-to-zone mapping is not invented from this module."
    );
  }

  const weight = chargeableWeightGrams({
    actualWeightGrams: input.actualWeightGrams,
    lengthCm: input.lengthCm,
    widthCm: input.widthCm,
    heightCm: input.heightCm,
    mode,
  });
  if (!weight.ok) return fail(weight.errorCode, "Packed weight must be a positive whole number of grams.");

  const grams = weight.chargeableWeightGrams;
  let freightPaise;
  if (mode === "surface") {
    freightPaise = surfaceSlabFreightPaise(grams, SURFACE_FORWARD_PAISE[zone]);
  } else {
    freightPaise = expressLadderFreightPaise(grams, EXPRESS_FORWARD_PAISE[zone]);
  }

  const paymentMode = clean(input.paymentMode || "prepaid").toLowerCase() || "prepaid";
  const productBillPaise = input.productBillPaise != null
    ? Number(input.productBillPaise)
    : rupeesToPaise(input.productBill ?? input.merchandise ?? "0");
  if (productBillPaise == null || !Number.isInteger(productBillPaise) || productBillPaise < 0) {
    return fail("PRODUCT_BILL_INVALID", "Product bill value must be exact rupees with up to two decimals, as integer paise.");
  }

  const codPaise = codChargePaise(productBillPaise, paymentMode);
  if (codPaise == null) return fail("PAYMENT_MODE_INVALID", "Payment mode must be prepaid, cod, full-cod, or partial-cod.");

  const lmCity = clean(input.lmCity || "OTHER").toUpperCase() || "OTHER";
  const knownLm = mode === "express" ? LM_SURCHARGE_EXPRESS_PAISE : LM_SURCHARGE_SURFACE_PAISE;
  if (!Object.prototype.hasOwnProperty.call(knownLm, lmCity)) {
    return fail("LM_CITY_UNVERIFIED", "Last-mile city code is not on the Annexure IV LM list. Use a listed code or OTHER.");
  }
  const lastMilePaise = lastMileSurchargePaise({ mode, lmCity, chargeableWeightGrams: grams });

  // Fuel hike uses previous-month diesel averages. Do not silently assume ₹0 hike
  // on a customer quote unless the caller explicitly waives it for the billing month.
  const fuelWaived = input.confirmFuelHikeNotApplicable === true || input.fuelHikeStatus === "waived";
  const dieselMissing = input.dieselPricePaise == null || input.dieselPricePaise === "";
  if (dieselMissing && !fuelWaived) {
    return fail(
      "FUEL_HIKE_INPUT_MISSING",
      "Annexure IV fuel-hike needs a verified previous-month diesel price in paise, or confirmFuelHikeNotApplicable=true when the billing month is waived. Silent zero hike is not allowed on the quote path."
    );
  }
  const hike = fuelHikePercent({ dieselPricePaise: fuelWaived && dieselMissing ? null : input.dieselPricePaise });
  if (hike.errorCode) return fail(hike.errorCode, "Diesel price must be integer paise when supplied.");
  const fuelHikePaise = hike.applied
    ? Math.round((freightPaise * hike.percent) / 100)
    : 0;

  const taxableFreightPaise = freightPaise + fuelHikePaise;
  const preGstPaise = taxableFreightPaise + lastMilePaise + codPaise;

  let gstPaise = 0;
  let gstRatePercent = null;
  if (input.gstRatePercent === undefined || input.gstRatePercent === null || input.gstRatePercent === "") {
    return fail(
      "GST_RATE_MISSING",
      "Annexure IV sets GST as applicable by government norms. Pass gstRatePercent explicitly; it is not invented."
    );
  }
  const gstRate = Number(input.gstRatePercent);
  if (!Number.isFinite(gstRate) || gstRate < 0) {
    return fail("GST_RATE_INVALID", "gstRatePercent must be a non-negative number.");
  }
  gstRatePercent = gstRate;
  gstPaise = Math.round((preGstPaise * gstRate) / 100);

  const totalCourierPaise = preGstPaise + gstPaise;
  const merchandise = paiseToRupees(productBillPaise);
  const contribution = applyShippingContribution({
    merchandise,
    courierCharge: paiseToRupees(totalCourierPaise),
  });
  const customerPaise = rupeesToPaise(contribution.customerShipping);
  const gcPaise = rupeesToPaise(contribution.gcContribution);

  return {
    ok: true,
    errorCode: "",
    message: "",
    authorizesCheckout: false,
    agreement: AGREEMENT_SOURCE,
    mode,
    zone,
    lmCity,
    paymentMode,
    weight,
    breakdown: {
      freightPaise,
      freight: paiseToRupees(freightPaise),
      fuelHikePaise,
      fuelHike: paiseToRupees(fuelHikePaise),
      fuelHikePercent: hike.percent,
      fuelHikeApplied: hike.applied,
      lastMilePaise,
      lastMile: paiseToRupees(lastMilePaise),
      codChargePaise: codPaise,
      codCharge: paiseToRupees(codPaise),
      preGstPaise,
      preGst: paiseToRupees(preGstPaise),
      gstRatePercent,
      gstPaise,
      gst: paiseToRupees(gstPaise),
      totalCourierPaise,
      totalCourier: paiseToRupees(totalCourierPaise),
      gcContributionPaise: gcPaise,
      gcContribution: contribution.gcContribution,
      customerShippingPaise: customerPaise,
      customerShipping: contribution.customerShipping,
    },
    rtoDtoExcludedFromCheckout: true,
    notes: [
      "RTO and DTO remain separate from initial checkout shipping.",
      "Annexure IV lists No Fuel Surcharge (FSC) as a line item; monthly fuel hike still requires verified diesel input or an explicit waiver.",
      "PIN-to-zone mapping is not provided by this agreement extract and must be supplied by the caller.",
      "GST percent is caller-supplied; Annexure IV does not hardcode 18%.",
    ],
  };
}

/**
 * Dry-run customer payment split for a contract courier quote.
 * Does not enable checkout or write orders.
 */
export function dryRunCustomerShippingPayment({
  quote,
  merchandisePaise,
  paymentBand = "online-only",
} = {}) {
  if (!quote?.ok || !quote.breakdown) {
    return { ok: false, errorCode: quote?.errorCode || "QUOTE_INVALID", authorizesCheckout: false };
  }
  const productPaise = Number(merchandisePaise);
  if (!Number.isInteger(productPaise) || productPaise < 0) {
    return { ok: false, errorCode: "PRODUCT_BILL_INVALID", authorizesCheckout: false };
  }
  const customerShippingPaise = quote.breakdown.customerShippingPaise;
  const band = clean(paymentBand).toLowerCase();
  const fullOnlinePaise = productPaise + customerShippingPaise;
  if (band === "online-only" || band === "full-online") {
    return {
      ok: true,
      authorizesCheckout: false,
      band: "online-only",
      productPaise,
      customerShippingPaise,
      amountOnlinePaise: fullOnlinePaise,
      amountCodPaise: 0,
      amountOnline: paiseToRupees(fullOnlinePaise),
      amountCod: "0.00",
      partialAdvancePercent: 0,
    };
  }
  if (band === "full-cod") {
    return {
      ok: true,
      authorizesCheckout: false,
      band: "full-cod",
      productPaise,
      customerShippingPaise,
      amountOnlinePaise: 0,
      amountCodPaise: fullOnlinePaise,
      amountOnline: "0.00",
      amountCod: paiseToRupees(fullOnlinePaise),
      partialAdvancePercent: 0,
      note: "Full COD dry-run includes customer shipping in the COD balance unless a later owner rule moves shipping online.",
    };
  }
  if (band === "partial-cod") {
    const advanceProductPaise = Math.round((productPaise * 20) / 100);
    const codProductPaise = productPaise - advanceProductPaise;
    const amountOnlinePaise = advanceProductPaise + customerShippingPaise;
    return {
      ok: true,
      authorizesCheckout: false,
      band: "partial-cod",
      productPaise,
      customerShippingPaise,
      amountOnlinePaise,
      amountCodPaise: codProductPaise,
      amountOnline: paiseToRupees(amountOnlinePaise),
      amountCod: paiseToRupees(codProductPaise),
      partialAdvancePercent: 20,
      note: "Partial COD collects customer shipping online with the 20% product advance.",
    };
  }
  return { ok: false, errorCode: "PAYMENT_BAND_INVALID", authorizesCheckout: false };
}

export function calculateSurfaceRtoPaise(grams, zone) {
  const key = normalizeZone("surface", zone);
  if (!key || !Number.isInteger(grams) || grams <= 0) return null;
  return surfaceSlabFreightPaise(grams, SURFACE_FORWARD_PAISE[key]);
}

export function calculateSurfaceDtoPaise(grams, zone) {
  const key = normalizeZone("surface", zone);
  if (!key || !Number.isInteger(grams) || grams <= 0) return null;
  return surfaceSlabFreightPaise(grams, SURFACE_DTO_PAISE[key]);
}

export function calculateExpressRtoPaise(grams, zone) {
  const key = normalizeZone("express", zone);
  if (!key || !Number.isInteger(grams) || grams <= 0) return null;
  return expressLadderFreightPaise(grams, EXPRESS_RTO_PAISE[key]);
}

export function calculateExpressDtoPaise(grams, zone) {
  const key = normalizeZone("express", zone);
  if (!key || !Number.isInteger(grams) || grams <= 0) return null;
  return expressLadderFreightPaise(grams, EXPRESS_DTO_PAISE[key]);
}
