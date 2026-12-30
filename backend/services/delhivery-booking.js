import { delhiveryRequest } from "./delhivery-client.js";
import { readVolumetricDivisor } from "./shipping-weight.js";

export const SHIPMENT_CREATE_PATH = "/api/cmu/create.json";
export const BULK_WAYBILL_PATH = "/waybill/api/bulk/json/";

const DOCUMENTED_SHIPMENT_FIELDS = [
  "name", "order", "phone", "add", "pin", "city", "state", "payment_mode", "cod_amount",
  "total_amount", "weight", "shipment_length", "shipment_width", "shipment_height", "shipping_mode",
  "waybill", "products_desc", "quantity",
];
const REQUIRED_SHIPMENT_FIELDS = [
  "name", "order", "phone", "add", "pin", "city", "state", "payment_mode", "total_amount",
  "weight", "shipment_length", "shipment_width", "shipment_height", "shipping_mode", "products_desc", "quantity",
];

function clean(value) {
  return String(value ?? "").trim();
}

export function bookingReference(orderNumber, parcelReference) {
  const order = clean(orderNumber);
  const parcel = clean(parcelReference);
  if (!order || !parcel) throw Object.assign(new Error("Order and parcel references are required."), { code: "BOOKING_REFERENCE_INVALID" });
  return `${order}-${parcel}`.slice(0, 80);
}

export function buildShipmentPayload(input = {}) {
  const parcels = Array.isArray(input.parcels) ? input.parcels : [];
  if (parcels.length < 1) throw Object.assign(new Error("At least one parcel is required."), { code: "PARCEL_MISSING" });
  const multi = parcels.length > 1;
  const shipments = parcels.map((parcel) => {
    const waybill = clean(parcel.waybill);
    if (multi && !waybill) {
      throw Object.assign(new Error("Each box in a multi-piece shipment needs its own waybill."), { code: "MPS_WAYBILL_REQUIRED" });
    }
    const mode = clean(parcel.shippingMode).toLowerCase();
    if (mode !== "surface" && mode !== "express") {
      throw Object.assign(new Error("Shipping mode must be Surface or Express."), { code: "MODE_INVALID" });
    }
    const invoice = Number(input.order?.subtotal ?? input.invoiceValue);
    if (!Number.isFinite(invoice) || invoice <= 0) {
      throw Object.assign(new Error("The order invoice value is required."), { code: "INVOICE_VALUE_MISSING" });
    }
    const row = {
      name: clean(input.customerName),
      order: bookingReference(input.orderNumber, parcel.reference),
      phone: clean(input.mobile),
      add: clean(input.address),
      pin: clean(input.pin),
      city: clean(input.city),
      state: clean(input.state),
      payment_mode: input.paymentMode === "cod" ? "COD" : "Prepaid",
      total_amount: invoice,
      weight: Number(parcel.weightGrams),
      shipment_length: Number(parcel.lengthCm),
      shipment_width: Number(parcel.widthCm),
      shipment_height: Number(parcel.heightCm),
      shipping_mode: mode === "express" ? "Express" : "Surface",
      products_desc: clean(parcel.description),
      quantity: String(parcel.quantity || ""),
    };
    if (input.paymentMode === "cod") row.cod_amount = Number(input.codAmount);
    const missing = REQUIRED_SHIPMENT_FIELDS.filter((key) => row[key] === "" || row[key] == null || (typeof row[key] === "number" && !(row[key] > 0)));
    if (missing.length) throw Object.assign(new Error("Mandatory shipment fields are missing."), { code: "SHIPMENT_FIELD_MISSING", fields: missing });
    if (input.paymentMode === "cod" && !(Number(row.cod_amount) > 0)) {
      throw Object.assign(new Error("A COD shipment needs the stored COD amount."), { code: "COD_AMOUNT_MISSING" });
    }
    if (waybill) row.waybill = waybill;
    for (const key of Object.keys(row)) {
      if (!DOCUMENTED_SHIPMENT_FIELDS.includes(key)) delete row[key];
    }
    return row;
  });
  if (!clean(input.pickupLocation)) throw Object.assign(new Error("An approved pickup location is required."), { code: "PICKUP_LOCATION_MISSING" });
  return {
    shipments,
    pickup_location: { name: clean(input.pickupLocation) },
  };
}

export function classifyBookingResponse(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { outcome: "reconciliation_required", awbs: [], errorCode: "DELHIVERY_RESPONSE_MALFORMED" };
  }
  const packages = Array.isArray(body.packages) ? body.packages : [];
  const awbs = packages.map((item) => clean(item?.waybill)).filter(Boolean);
  const packageRows = packages.map((item) => ({
    waybill: clean(item?.waybill),
    status: clean(item?.status),
    payment: clean(item?.payment),
    refnum: clean(item?.refnum),
    serviceable: item?.serviceable === true,
    sortCode: item?.sort_code ?? null,
  }));
  const creationAcknowledged = body.success === true && awbs.length === packages.length && awbs.length > 0;
  const serviceable = packageRows.length > 0 && packageRows.every((item) => item.serviceable === true);
  if (creationAcknowledged) {
    return {
      outcome: "booked",
      awbs,
      errorCode: "",
      creationAcknowledged: true,
      serviceable,
      packages: packageRows,
      retrySameAwb: false,
    };
  }
  if (body.success === false) {
    return { outcome: "failed", awbs: [], errorCode: "DELHIVERY_BOOKING_REJECTED", creationAcknowledged: false, serviceable: false, retrySameAwb: false };
  }
  return { outcome: "reconciliation_required", awbs, errorCode: "DELHIVERY_RESPONSE_AMBIGUOUS", creationAcknowledged: false, retrySameAwb: false };
}

export async function createDelhiveryShipment(input, options = {}) {
  const mode = clean(input.parcels?.[0]?.shippingMode).toLowerCase();
  const divisor = readVolumetricDivisor(options.env || process.env, mode === "express" ? "express" : "surface");
  const hasDimensions = (input.parcels || []).some((parcel) => Number(parcel.lengthCm) > 0 && Number(parcel.widthCm) > 0 && Number(parcel.heightCm) > 0);
  if (hasDimensions && !divisor.ok) {
    return { outcome: "not_sent", awbs: [], errorCode: "VOLUMETRIC_DIVISOR_INVALID", requests: 0 };
  }
  const payload = buildShipmentPayload(input);
  const formBody = `format=json&data=${encodeURIComponent(JSON.stringify(payload))}`;
  let calls = 0;
  const fetchImpl = async (...args) => {
    calls += 1;
    if (!options.fetchImpl) throw Object.assign(new Error("Live Delhivery booking is not available."), { code: "DELHIVERY_LIVE_BLOCKED" });
    return options.fetchImpl(...args);
  };
  try {
    const response = await delhiveryRequest({
      env: options.env,
      path: SHIPMENT_CREATE_PATH,
      method: "POST",
      formBody,
      fetchImpl,
      retry: false,
    });
    const classified = classifyBookingResponse(response.body);
    return { ...classified, requests: calls, payload, providerResponse: undefined };
  } catch (error) {
    const code = error?.code || "DELHIVERY_REQUEST_FAILED";
    if (code === "DELHIVERY_DISABLED" || code === "DELHIVERY_TOKEN_MISSING" || code === "DELHIVERY_LIVE_BLOCKED") {
      return { outcome: "not_sent", awbs: [], errorCode: code, requests: calls, payload };
    }
    return { outcome: "reconciliation_required", awbs: [], errorCode: code, requests: calls, payload, providerResponse: undefined };
  }
}

export async function allocateDelhiveryWaybills(count, options = {}) {
  const requested = Number(count);
  if (!Number.isInteger(requested) || requested < 1 || requested > 10000) {
    throw Object.assign(new Error("Waybill count must be from 1 to 10000."), { code: "WAYBILL_COUNT_INVALID" });
  }
  const response = await delhiveryRequest({
    env: options.env,
    path: BULK_WAYBILL_PATH,
    method: "GET",
    query: { count: requested },
    fetchImpl: options.fetchImpl,
    retry: false,
  });
  const body = response.body;
  const waybills = Array.isArray(body) ? body.map((item) => clean(item)).filter(Boolean) : [];
  if (waybills.length !== requested) {
    return { outcome: "reconciliation_required", waybills, errorCode: "WAYBILL_RESPONSE_AMBIGUOUS" };
  }
  return { outcome: "allocated", waybills, errorCode: "" };
}
