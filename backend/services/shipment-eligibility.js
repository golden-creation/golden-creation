import { pinIsCodEligible, eligiblePinSet } from "./ncr-pins.js";
import { normalizeIndianPin } from "./delhivery-serviceability.js";

const ACTIVE_BOOKING = new Set(["booking_pending", "booked", "reconciliation_required"]);
const CLOSED_ORDER = new Set(["cancelled", "canceled", "delivered"]);
export const SERVICEABILITY_MAX_AGE_MS = 5 * 60 * 1000;
const CONFIRMED_ADVANCE_STATUSES = new Set(["paid", "partially paid"]);

function clean(value) {
  return String(value ?? "").trim();
}

function money(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.round(number * 100) / 100 : null;
}

function block(code, message) {
  return { code, message };
}

export function shipmentEligibility(input = {}) {
  const blocks = [];
  const order = input.order || {};
  const parcel = input.parcel || {};
  const status = clean(order.orderStatus || order.order_status).toLowerCase();
  const method = clean(order.paymentMethod || order.payment_method);
  const paymentStatus = clean(order.paymentStatus || order.payment_status).toLowerCase();
  const delivery = clean(order.deliveryMethod || order.delivery_method);
  const normalizedPin = normalizeIndianPin(order.pin || order.zip_code || order.zipCode);
  const pin = normalizedPin.error ? "" : normalizedPin.pin;
  const storedCod = money(order.codDue ?? order.cod_due);
  const amountPaid = money(order.amountPaid ?? order.amount_paid);
  const service = input.serviceability || null;
  const bookings = Array.isArray(input.bookings) ? input.bookings : [];
  const attempts = Array.isArray(input.attempts) ? input.attempts : [];
  const nowMs = Number.isFinite(Number(input.nowMs)) ? Number(input.nowMs) : Date.now();

  if (!order.id || !clean(order.orderNumber || order.order_number)) blocks.push(block("ORDER_MISSING", "An existing order and order number are required."));
  if (!clean(parcel.reference)) blocks.push(block("PARCEL_MISSING", "A parcel reference is required."));
  if (CLOSED_ORDER.has(status)) blocks.push(block("ORDER_CLOSED", "Cancelled and delivered orders cannot be booked."));
  if (!clean(order.customerName || order.customer_name)) blocks.push(block("NAME_MISSING", "Customer name is required."));
  if (!/^[6-9][0-9]{9}$/.test(clean(order.mobile || order.customer_phone).replace(/\D/g, "").slice(-10))) blocks.push(block("MOBILE_MISSING", "A valid customer mobile number is required."));
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean(order.email || order.customer_email))) blocks.push(block("EMAIL_MISSING", "A valid customer email is required."));
  if (!clean(order.address || order.street_address) || !clean(order.city) || !clean(order.state)) blocks.push(block("ADDRESS_INCOMPLETE", "A complete delivery address is required."));
  if (!pin) blocks.push(block("PIN_INVALID", "A valid destination PIN is required."));
  if (delivery.toLowerCase() === "porter") blocks.push(block("PORTER_ORDER", "Porter orders cannot be booked through Delhivery."));

  const mode = clean(parcel.shippingMode || parcel.shipping_mode).toLowerCase();
  if (!["surface", "express"].includes(mode)) blocks.push(block("MODE_INVALID", "Shipping mode must be Surface or Express."));
  const weight = Number(parcel.weightGrams ?? parcel.packed_weight_grams);
  const length = Number(parcel.lengthCm ?? parcel.length_cm);
  const width = Number(parcel.widthCm ?? parcel.width_cm);
  const height = Number(parcel.heightCm ?? parcel.height_cm);
  if (!Number.isFinite(weight) || weight <= 0 || !Number.isFinite(length) || length <= 0 || !Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    blocks.push(block("PACKED_MEASUREMENTS_MISSING", "Packed weight and dimensions are required."));
  }
  if (!clean(input.pickupLocation)) blocks.push(block("PICKUP_MISSING", "An approved pickup location is required."));
  if (normalizeIndianPin(input.originPin).error) blocks.push(block("ORIGIN_PIN_MISSING", "The configured shipping origin PIN is required."));

  let paymentMode = "";
  let codAmount = null;
  if (method === "Full Online") {
    if (paymentStatus === "authorized") {
      blocks.push(block("AUTHORIZED_PAYMENT_UNCONFIRMED", "An authorized-only prepaid payment cannot be booked until capture is confirmed."));
    } else if (paymentStatus !== "paid" || storedCod !== 0) {
      blocks.push(block("PREPAID_UNCONFIRMED", "A fully paid online order is required for a prepaid shipment."));
    }
    paymentMode = "prepaid";
    codAmount = 0;
  } else if (method === "Full COD") {
    const allowlist = input.allowlist || eligiblePinSet(input.eligiblePins);
    if (!pin || !pinIsCodEligible(pin, allowlist)) blocks.push(block("NCR_COD_REJECTED", "Full COD remains limited to the approved NCR PIN allowlist."));
    if (storedCod == null || storedCod <= 0) blocks.push(block("COD_AMOUNT_MISSING", "The stored outstanding COD amount is required."));
    if (input.requestedCodAmount != null && money(input.requestedCodAmount) !== storedCod) blocks.push(block("COD_AMOUNT_MISMATCH", "The COD amount must match the stored outstanding amount."));
    paymentMode = "cod";
    codAmount = storedCod;
  } else if (method === "Partial COD") {
    const allowlist = input.allowlist || eligiblePinSet(input.eligiblePins);
    if (!pin || !pinIsCodEligible(pin, allowlist)) blocks.push(block("NCR_COD_REJECTED", "Partial COD remains limited to the approved NCR PIN allowlist."));
    if (paymentStatus === "authorized") {
      blocks.push(block("AUTHORIZED_ADVANCE_UNCONFIRMED", "An authorized-only Partial COD advance cannot be booked until capture is confirmed."));
    }
    const advanceConfirmed = amountPaid != null && amountPaid > 0 && CONFIRMED_ADVANCE_STATUSES.has(paymentStatus);
    if (!advanceConfirmed) blocks.push(block("ADVANCE_MISSING", "Partial COD requires a confirmed advance payment."));
    if (storedCod == null || storedCod <= 0) blocks.push(block("COD_AMOUNT_MISSING", "The stored partial COD balance is required."));
    if (input.requestedCodAmount != null && money(input.requestedCodAmount) !== storedCod) blocks.push(block("COD_AMOUNT_MISMATCH", "The COD amount must match the stored cod_due amount."));
    paymentMode = "cod";
    codAmount = storedCod;
  } else {
    blocks.push(block("PAYMENT_UNSUPPORTED", "This payment method cannot be booked."));
  }

  if (!Number.isFinite(nowMs)) {
    blocks.push(block("SERVICEABILITY_CLOCK_INVALID", "A valid serviceability clock is required."));
  }
  const checkedAt = service?.checkedAt ? Date.parse(service.checkedAt) : NaN;
  if (!service || service.ok === false) {
    blocks.push(block("SERVICEABILITY_UNAVAILABLE", "A fresh Delhivery serviceability result is required."));
  } else if (!Number.isFinite(checkedAt)) {
    blocks.push(block("SERVICEABILITY_TIMESTAMP_INVALID", "Serviceability timestamp is invalid."));
  } else if (Number.isFinite(nowMs) && nowMs - checkedAt < 0) {
    blocks.push(block("SERVICEABILITY_FUTURE", "Future serviceability evidence is not accepted."));
  } else if (Number.isFinite(nowMs) && nowMs - checkedAt > SERVICEABILITY_MAX_AGE_MS) {
    blocks.push(block("SERVICEABILITY_UNAVAILABLE", "A fresh Delhivery serviceability result is required."));
  } else {
    if (service.embargo === true || service.temporaryRestriction === true) blocks.push(block("RESTRICTION", "A confirmed embargo or blocking restriction prevents booking."));
    const flag = paymentMode === "cod" ? service.cod : service.prepaid;
    if (flag !== true) blocks.push(block("SERVICE_UNAVAILABLE", "Delhivery serviceability does not confirm this payment mode."));
  }

  const parcelReference = clean(parcel.reference);
  if (bookings.some((row) => clean(row.parcelReference || row.parcel_reference) === parcelReference && (ACTIVE_BOOKING.has(clean(row.bookingStatus || row.booking_status)) || Boolean(clean(row.awbNumber || row.awb_number))))) {
    blocks.push(block("DUPLICATE_BOOKING", "This parcel already has an active booking."));
  }
  if (attempts.some((row) => ["reconciliation_required", "in_flight"].includes(clean(row.attemptStatus || row.attempt_status)))) {
    blocks.push(block("ATTEMPT_UNRESOLVED", "An unresolved booking attempt must be reconciled first."));
  }

  return {
    eligible: blocks.length === 0,
    blocks,
    paymentMode: paymentMode || null,
    codAmount: paymentMode ? codAmount : null,
    authorizesBooking: false,
    changesOrder: false,
  };
}
