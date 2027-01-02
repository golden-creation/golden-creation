import { delhiveryRequest, readDelhiveryConfig } from "./delhivery-client.js";
import { normalizeIndianPin } from "./delhivery-serviceability.js";
import { calculateParcelWeight, readVolumetricDivisor } from "./shipping-weight.js";

export const SHIPPING_CHARGE_PATH = "/api/kinko/v1/invoice/charges/.json";

const MODES = { surface: "S", express: "E" };
const SHIPMENT_STATUS = { forward: "Delivered", rto: "RTO", reverse: "DTO" };
const PAYMENT_TYPE = { prepaid: "Pre-paid", cod: "COD", "partial-cod": "COD" };

function clean(value) {
  return String(value ?? "").trim();
}

function parcelHasDimensions(parcel) {
  const dims = parcel?.packedDimensions;
  const length = Number(parcel?.lengthCm ?? dims?.length);
  const width = Number(parcel?.widthCm ?? dims?.width);
  const height = Number(parcel?.heightCm ?? dims?.height);
  return length > 0 && width > 0 && height > 0;
}

function amount(value) {
  if (value === undefined || value === null || value === "") return "unknown";
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return null;
  return Math.round(number * 100) / 100;
}

function classified(record, key) {
  if (!record || !Object.prototype.hasOwnProperty.call(record, key) || record[key] === null || record[key] === "") {
    return { state: "missing", amount: "unknown" };
  }
  const parsed = amount(record[key]);
  if (parsed === null || parsed === "unknown") return { state: "invalid", amount: null };
  return { state: parsed === 0 ? "zero" : "present", amount: parsed };
}

function field(record, keys) {
  for (const key of keys) {
    if (record && Object.prototype.hasOwnProperty.call(record, key)) return classified(record, key).amount;
  }
  return "unknown";
}

function taxAmount(record) {
  if (!record || !Object.prototype.hasOwnProperty.call(record, "tax_data") || record.tax_data === null || record.tax_data === undefined) {
    return { state: "missing", amount: "unknown" };
  }
  const tax = record.tax_data;
  if (typeof tax !== "object") return { state: "invalid", amount: null };
  const values = Object.values(tax);
  if (!values.length) return { state: "missing", amount: "unknown" };
  const numbers = values.map(Number);
  if (numbers.some((value) => !Number.isFinite(value) || value < 0)) return { state: "invalid", amount: null };
  const amount = Math.round(numbers.reduce((sum, value) => sum + value, 0) * 100) / 100;
  return { state: amount === 0 ? "zero" : "present", amount };
}

function failedQuote(input, code) {
  return {
    ok: false,
    errorCode: code,
    totalAmount: null,
    customerShippingCharge: input.customerShippingCharge ?? null,
    difference: null,
    authorizesShipment: false,
    environment: input.environment || "unset",
  };
}

export const KNOWN_CHARGE_KEYS = Object.freeze([
  "charge_DL",
  "charge_COD",
  "charge_CCOD",
  "charge_RTO",
  "charge_DTO",
  "charge_FSC",
  "charge_LM",
  "charge_PEAK",
  "charge_DPH",
]);

const CHARGE_KEYS = KNOWN_CHARGE_KEYS;

/**
 * Return charge_* keys present on a provider record that are not in the known allow-list.
 * Does not invent amounts or labels for those keys.
 */
export function listUnmappedChargeKeys(record) {
  if (!record || typeof record !== "object") return [];
  return Object.keys(record)
    .filter((key) => /^charge_/i.test(key) && !KNOWN_CHARGE_KEYS.includes(key))
    .sort();
}

export function normalizeShippingCharge(record, input) {
  const total = amount(record?.total_amount);
  const gross = classified(record, "gross_amount");
  const tax = taxAmount(record);
  if (total === null || total === "unknown") return failedQuote(input, "DELHIVERY_AMOUNT_INVALID");
  const gst = tax.amount;
  const inconsistent = gross.amount !== "unknown" && gst !== "unknown" && gst !== null && Math.abs((gross.amount + gst) - total) > 0.05;
  const charges = Object.fromEntries(CHARGE_KEYS.map((key) => [key, classified(record, key)]));
  const returnedCharges = Object.values(charges).filter((entry) => entry.state !== "missing");
  const placeholder = input.environment === "staging"
    && total > 0
    && gross.state === "zero"
    && returnedCharges.length > 0
    && returnedCharges.every((entry) => entry.state === "zero")
    && (tax.state === "zero" || tax.state === "missing");
  const providerDivisor = classified(record, "divisor");
  const configuredDivisor = Number(input.configuredDivisor);
  const divisorMismatch = providerDivisor.state === "present" && Number.isFinite(configuredDivisor) && configuredDivisor > 0 && providerDivisor.amount !== configuredDivisor;
  const customer = amount(input.customerShippingCharge);
  const commercial = !placeholder && !inconsistent && !divisorMismatch && input.environment === "production";
  return {
    ok: true,
    errorCode: "",
    baseCharge: charges.charge_DL.amount,
    codCharge: charges.charge_COD.amount,
    codChargeState: charges.charge_COD.state,
    ccodCharge: charges.charge_CCOD.amount,
    ccodChargeState: charges.charge_CCOD.state,
    rtoCharge: charges.charge_RTO.amount,
    rtoChargeState: charges.charge_RTO.state,
    dtoCharge: charges.charge_DTO.amount,
    dtoChargeState: charges.charge_DTO.state,
    fuelSurcharge: charges.charge_FSC.amount,
    lmSurcharge: charges.charge_LM.amount,
    peakSurcharge: charges.charge_PEAK.amount,
    dphCharge: charges.charge_DPH.amount,
    dphChargeState: charges.charge_DPH.state,
    otherCharges: "unknown",
    gst,
    gstState: tax.state,
    grossAmount: gross.amount,
    grossState: gross.state,
    totalAmount: total,
    providerTotal: total,
    chargedWeightGrams: field(record, ["charged_weight"]),
    providerDivisor: providerDivisor.amount,
    providerDivisorState: providerDivisor.state,
    configuredDivisor: Number.isFinite(configuredDivisor) ? configuredDivisor : null,
    divisorMismatch,
    zone: clean(record?.zone) || "unknown",
    providerStatus: clean(record?.status) || "unknown",
    weightRule: clean(record?.wt_sop_type) || "unknown",
    weightRuleId: record?.wt_rule_id === undefined ? "unknown" : record.wt_rule_id,
    state: clean(input.destinationState) || "unknown",
    mode: input.mode,
    shipmentType: input.shipmentType,
    paymentMode: input.paymentMode,
    codDue: input.paymentMode === "partial-cod" ? Number(input.codDue) : input.paymentMode === "cod" ? Number(input.codDue ?? input.codAmount ?? 0) : 0,
    originPin: input.originPin,
    destinationPin: input.destinationPin,
    environment: input.environment,
    quotedAt: input.quotedAt,
    requestedChargeableWeightGrams: input.chargeableWeightGrams,
    inconsistent,
    nonCommercial: placeholder,
    commercial,
    customerShippingCharge: customer === null ? null : customer,
    difference: !commercial || customer === "unknown" || customer === null ? null : Math.round((total - customer) * 100) / 100,
    authorizesCustomerCharge: commercial,
    authorizesShipment: false,
  };
}

export async function quoteDelhiveryShipping(input, { env = process.env, fetchImpl, now = () => new Date() } = {}) {
  const config = readDelhiveryConfig(env);
  const mode = MODES[clean(input.mode).toLowerCase()];
  const shipmentType = clean(input.shipmentType).toLowerCase();
  const status = SHIPMENT_STATUS[shipmentType];
  const paymentMode = clean(input.paymentMode).toLowerCase();
  const payment = PAYMENT_TYPE[paymentMode];
  const origin = normalizeIndianPin(config.originPin);
  const destination = normalizeIndianPin(input.destinationPin);
  const context = {
    ...input,
    mode: mode === "E" ? "express" : "surface",
    shipmentType,
    paymentMode,
    environment: config.environment || "unset",
    quotedAt: now().toISOString(),
  };
  if (!mode || !status || !payment) return failedQuote(context, "DELHIVERY_QUOTE_INVALID");
  if (origin.error) return failedQuote(context, "DELHIVERY_ORIGIN_PIN_INVALID");
  if (destination.error) return failedQuote(context, "DELHIVERY_PIN_INVALID");
  if (paymentMode === "partial-cod" && !(Number(input.codDue) > 0)) return failedQuote(context, "DELHIVERY_COD_DUE_INVALID");

  const configured = readVolumetricDivisor(env, context.mode);
  context.configuredDivisor = configured.ok ? configured.divisor : null;
  if (parcelHasDimensions(input.parcel) && !configured.ok) return failedQuote(context, "VOLUMETRIC_DIVISOR_INVALID");

  let chargeable = input.chargeableWeightGrams;
  if (chargeable === undefined) {
    const parcel = calculateParcelWeight({ ...(input.parcel || {}), divisor: configured.ok ? configured.divisor : "" });
    if (!parcel.ok) return { ...failedQuote(context, "DELHIVERY_WEIGHT_INVALID"), errors: parcel.errors };
    chargeable = parcel.chargeableWeightGrams;
  }
  const grams = Math.round(Number(chargeable));
  if (!Number.isSafeInteger(grams) || grams < 1) return failedQuote(context, "DELHIVERY_WEIGHT_INVALID");

  try {
    const response = await delhiveryRequest({
      env,
      config,
      path: SHIPPING_CHARGE_PATH,
      method: "GET",
      query: {
        md: mode,
        cgm: grams,
        o_pin: origin.pin,
        d_pin: destination.pin,
        ss: status,
        pt: payment,
      },
      fetchImpl,
    });
    const record = Array.isArray(response.body) ? response.body[0] : response.body;
    if (!record || typeof record !== "object") return failedQuote({ ...context, chargeableWeightGrams: grams }, "DELHIVERY_INVALID_RESPONSE");
    return normalizeShippingCharge(record, { ...context, originPin: origin.pin, destinationPin: destination.pin, chargeableWeightGrams: grams });
  } catch (error) {
    const code = error?.statusCode === 429 ? "DELHIVERY_RATE_LIMITED" : error?.statusCode === 503 ? "DELHIVERY_UNAVAILABLE" : error?.code || "DELHIVERY_REQUEST_FAILED";
    return failedQuote({ ...context, chargeableWeightGrams: grams }, code);
  }
}

/**
 * Chargeable weight for one saved carton. The stored weight is already the
 * packed weight, so it is not added to a second packaging allowance.
 * Volumetric grams use the same divisor rule as calculateParcelWeight.
 */
export function packedCartonChargeableWeight({ weightGrams, lengthCm, widthCm, heightCm, divisor } = {}) {
  const actual = Math.round(Number(weightGrams) * 1000) / 1000;
  const length = Number(lengthCm);
  const width = Number(widthCm);
  const height = Number(heightCm);
  const divisorValue = Number(divisor);
  if (!(actual > 0) || !(length > 0) || !(width > 0) || !(height > 0) || !(divisorValue > 0)) {
    return {
      ok: false,
      code: "DELHIVERY_WEIGHT_INVALID",
      actualWeightGrams: null,
      volumetricWeightGrams: null,
      chargeableWeightGrams: null,
    };
  }
  const volumetric = Math.round(((length * width * height) / divisorValue) * 1000 * 1000) / 1000;
  return {
    ok: true,
    code: "",
    actualWeightGrams: actual,
    volumetricWeightGrams: volumetric,
    chargeableWeightGrams: Math.max(actual, volumetric),
  };
}

export function shippingQuoteMatches(quote, expected = {}) {
  if (!quote || quote.ok !== true) {
    return { ok: false, code: quote?.errorCode || "DELHIVERY_QUOTE_FAILED" };
  }
  if (quote.authorizesShipment === true) {
    return { ok: false, code: "QUOTE_AUTHORIZATION_REJECTED" };
  }
  if (clean(quote.mode) !== clean(expected.mode)) return { ok: false, code: "QUOTE_MODE_MISMATCH" };
  if (clean(quote.originPin) !== clean(expected.originPin)) return { ok: false, code: "QUOTE_ORIGIN_MISMATCH" };
  if (clean(quote.destinationPin) !== clean(expected.destinationPin)) return { ok: false, code: "QUOTE_DESTINATION_MISMATCH" };
  if (clean(quote.paymentMode) !== clean(expected.paymentMode)) return { ok: false, code: "QUOTE_PAYMENT_MISMATCH" };
  if (Number(quote.requestedChargeableWeightGrams) !== Number(expected.chargeableWeightGrams)) {
    return { ok: false, code: "QUOTE_WEIGHT_MISMATCH" };
  }
  if (typeof quote.totalAmount !== "number") return { ok: false, code: "DELHIVERY_AMOUNT_INVALID" };
  return { ok: true, code: "" };
}

export async function quoteDelhiveryParcels(parcels, options) {
  const quotes = [];
  for (const parcel of parcels) quotes.push(await quoteDelhiveryShipping(parcel, options));
  return { ok: quotes.every((quote) => quote.ok), quotes, combinedChargeableWeightGrams: null, combinedTotalAmount: null };
}
