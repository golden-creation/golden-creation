/**
 * Authoritative eligibility for forward pickup.
 * Every fact comes from database rows loaded here. Request bodies only name
 * shipment ids, a manifest reference and the requested window.
 * Importing this module opens no connection and calls no provider.
 */

import {
  DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE,
  DELHIVERY_BLOCKED_PICKUP_ORDER_NUMBERS,
  DELHIVERY_HELD_PICKUP_AWBS,
  DELHIVERY_HELD_PICKUP_ORDER_NUMBERS,
  DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE,
} from "./delhivery-pickup.js";
import { assessGenuineCustomerOrderForBooking } from "./delhivery-live-booking-adapter.js";
import { shipmentEligibility } from "./shipment-eligibility.js";
import { PACKING_STATUS, assertSavedManualPacking } from "./order-packing.js";
import { classifyProviderTrackingStatus, normalizeProviderStatusText } from "./delhivery-tracking-classification.js";

const UNRESOLVED_ATTEMPTS = new Set(["in_flight", "dispatch_granted", "reconciliation_required", "reserved", "dispatched", "booking_pending"]);
const ACTIVE_BOOKINGS = new Set(["booking_pending", "booked", "reconciliation_required"]);
const RELEASED_PICKUP_STATUSES = new Set(["failed", "resolved_absent"]);
const PRE_PICKUP_TYPES = new Set(["UD", "PP"]);
const CLOSED_PAYMENT = /fail|refund|cancel|void|chargeback|collected/;
// Serviceability and origin PIN were proven when the AWB was booked.
const BOOKING_ONLY_BLOCKS = new Set(["SERVICEABILITY_UNAVAILABLE", "ORIGIN_PIN_MISSING"]);
const HOLD_MESSAGE = "Order 108, AWB 48351010003194 and pickup request PU-1797419946890-1 remain on HOLD and cannot be retried, released, rebooked, cancelled, or modified.";

const clean = (value) => String(value ?? "").trim();
const lower = (value) => clean(value).toLowerCase();
const list = (rows) => (Array.isArray(rows) ? rows : []);
const marks = (values) => values.map(() => "?").join(",");
const paise = (value) => Math.round(Number(value) * 100);

function refuse(code, message, httpStatus = 422, extra = {}) {
  return { ok: false, code, message, httpStatus, ...extra };
}

export function pickupHoldRefusal({ orderNumber, awbNumber, manifestReference, requestReference } = {}) {
  if (DELHIVERY_BLOCKED_PICKUP_ORDER_NUMBERS.includes(clean(orderNumber))) {
    return refuse("ORDER_106_BLOCKED", "Order 106 remains independently blocked.", 403);
  }
  if (DELHIVERY_HELD_PICKUP_ORDER_NUMBERS.includes(clean(orderNumber))
    || DELHIVERY_HELD_PICKUP_AWBS.includes(clean(awbNumber))
    || clean(manifestReference) === DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE
    || clean(requestReference) === DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE) {
    return refuse("PICKUP_HISTORICAL_HOLD", HOLD_MESSAGE, 403);
  }
  return null;
}

export function isValidPickupAwb(value) {
  const awb = clean(value);
  return /^[A-Za-z0-9-]{6,40}$/.test(awb) && !/^(MOCK|TEST|FAKE|SYNTH)/i.test(awb);
}

function trackingRefusal(shipment, events) {
  const stored = clean(shipment.provider_status);
  const storedType = stored.toUpperCase();
  const storedText = normalizeProviderStatusText(stored);
  const describe = (type, raw) => {
    const state = classifyProviderTrackingStatus(type, raw, { shipmentType: "forward" });
    if (state.customerDelivered || state.terminal || state.classification === "rto" || state.classification === "cancelled"
      || normalizeProviderStatusText(raw) === "delivered") {
      return refuse("PICKUP_SHIPMENT_TERMINAL", "The shipment is delivered, cancelled, returned or in another terminal state.", 409);
    }
    return refuse("PICKUP_SHIPMENT_NOT_MANIFESTED", "Tracking shows the shipment is no longer waiting for pickup in the Manifested state.", 409);
  };
  if (stored && !PRE_PICKUP_TYPES.has(storedType) && storedText !== "manifested") return describe(storedType, stored);
  for (const event of events) {
    const type = clean(event.status_type).toUpperCase();
    if (normalizeProviderStatusText(event.raw_status) !== "manifested" || !PRE_PICKUP_TYPES.has(type)) {
      return describe(type, event.raw_status);
    }
  }
  if (!events.length) {
    return refuse("PICKUP_MANIFESTED_STATE_UNCONFIRMED", "Fetch live tracking to confirm the shipment is Manifested before requesting pickup.", 409);
  }
  return null;
}

function paymentRefusal(shipment, order, packing, eligiblePins) {
  const decision = shipmentEligibility({
    order,
    parcel: {
      reference: shipment.parcel_reference,
      shippingMode: shipment.shipping_mode,
      weightGrams: packing.packed_weight_grams,
      lengthCm: packing.length_cm,
      widthCm: packing.width_cm,
      heightCm: packing.height_cm,
    },
    pickupLocation: shipment.pickup_location,
    eligiblePins,
    serviceability: null,
  });
  const block = decision.blocks.find((item) => !BOOKING_ONLY_BLOCKS.has(item.code));
  if (block) return refuse(block.code, block.message);
  const paymentStatus = lower(order.payment_status);
  if (CLOSED_PAYMENT.test(paymentStatus) || order.cod_collected_at) {
    return refuse("PICKUP_PAYMENT_INELIGIBLE", "The order payment state does not allow pickup.");
  }
  if (clean(order.payment_method) === "Full COD" && paymentStatus === "paid") {
    return refuse("PICKUP_PAYMENT_INELIGIBLE", "The order payment state does not allow pickup.");
  }
  if (decision.paymentMode === "prepaid" && !(Number(order.amount_paid) > 0)) {
    return refuse("PREPAID_UNCONFIRMED", "A fully paid online order is required for a prepaid shipment.");
  }
  if (lower(shipment.payment_mode) !== decision.paymentMode || paise(shipment.cod_amount) !== paise(decision.codAmount)) {
    return refuse("PICKUP_PAYMENT_MISMATCH", "The booked payment mode or COD amount no longer matches the order.", 409);
  }
  return null;
}

/**
 * Pure decision over rows loaded by loadPickupEligibility.
 */
export function evaluatePickupShipment({
  shipment, order, items = [], siblings = [], attempts = [], cancellations = [],
  manifest, entries = [], events = [], pickups = [], eligiblePins, pickupLocation,
}) {
  const awb = clean(shipment.awb_number);
  const hold = pickupHoldRefusal({ orderNumber: shipment.order_number, awbNumber: awb, manifestReference: manifest?.manifest_reference })
    || pickupHoldRefusal({ orderNumber: order?.order_number });
  if (hold) return hold;
  for (const claim of pickups) {
    const held = pickupHoldRefusal({ requestReference: claim.request_reference });
    if (held) return held;
  }

  if (clean(shipment.booking_status) !== "booked" || !isValidPickupAwb(awb)) {
    return refuse("PICKUP_INELIGIBLE", "Pickup requires a booked shipment with a valid persisted AWB.");
  }
  if (lower(shipment.provider) !== "delhivery" || lower(shipment.shipment_type) !== "forward") {
    return refuse("PICKUP_SHIPMENT_TYPE_UNSUPPORTED", "Only forward Delhivery shipments can use forward pickup.");
  }
  if (clean(shipment.pickup_location) !== clean(pickupLocation)) {
    return refuse("PICKUP_LOCATION_MISMATCH", "Selected shipments must use the pickup location.");
  }

  const active = pickups.find((claim) => !RELEASED_PICKUP_STATUSES.has(clean(claim.request_status))
    || (clean(claim.request_status) === "failed" && Number(claim.provider_duplicates) > 0));
  if (active) {
    return refuse("PICKUP_SHIPMENT_ALREADY_CLAIMED", "This shipment already has an active or unresolved pickup request.", 409, {
      existingRequestReference: clean(active.request_reference) || null,
    });
  }
  if (cancellations.some((row) => clean(row.operation_status) !== "rejected")) {
    return refuse("PICKUP_CANCELLATION_ACTIVE", "A cancellation exists for this shipment.", 409);
  }
  if (attempts.some((row) => UNRESOLVED_ATTEMPTS.has(clean(row.attempt_status)))) {
    return refuse("ATTEMPT_UNRESOLVED", "An unresolved booking attempt must be reconciled first.", 409);
  }
  if (siblings.some((row) => Number(row.id) !== Number(shipment.id) && ACTIVE_BOOKINGS.has(clean(row.booking_status)))) {
    return refuse("DUPLICATE_BOOKING", "This order has another active booking.", 409);
  }

  if (!order) return refuse("ORDER_MISSING", "The order for this shipment was not found.");
  if (Number(order.id) !== Number(shipment.order_id) || clean(order.order_number) !== clean(shipment.order_number)) {
    return refuse("ORDER_IDENTITY_MISMATCH", "The shipment does not match its order.", 409);
  }
  const genuine = assessGenuineCustomerOrderForBooking({ ...order, items });
  if (!genuine.ok) return refuse(genuine.code, genuine.message);
  if (order.delivered_at || order.stock_restored_at || order.picked_up_at) {
    return refuse("PICKUP_ORDER_CLOSED", "The order is already delivered, picked up or restocked.", 409);
  }
  if (/pickup/i.test(clean(order.fulfillment_method))) {
    return refuse("PICKUP_STORE_PICKUP_ORDER", "Store pickup orders cannot use courier pickup.");
  }

  const tracked = trackingRefusal(shipment, events);
  if (tracked) return tracked;

  if (!manifest || clean(manifest.manifest_status) !== "active") {
    return refuse("PICKUP_MANIFEST_INACTIVE", "The manifest is not active.");
  }
  if (clean(manifest.pickup_location) !== clean(pickupLocation) || lower(manifest.shipping_mode) !== lower(shipment.shipping_mode)) {
    return refuse("PICKUP_MANIFEST_MISMATCH", "The manifest facility or shipping mode does not match the shipment.");
  }
  const member = entries.filter((row) => Number(row.manifest_id) === Number(manifest.id)
    && Number(row.shipment_id) === Number(shipment.id) && clean(row.entry_status) === "active");
  if (member.length !== 1) {
    return refuse("PICKUP_MANIFEST_MEMBERSHIP_INVALID", "The shipment is not an active entry on this manifest.");
  }

  const packingRows = siblings.filter((row) => clean(row.booking_status) === PACKING_STATUS);
  if (packingRows.length !== 1) return refuse("PACKING_REQUIRED", "Saved parcel packing is required before pickup.");
  const packing = assertSavedManualPacking(packingRows[0], {
    packedWeightGrams: shipment.packed_weight_grams,
    lengthCm: shipment.length_cm,
    widthCm: shipment.width_cm,
    heightCm: shipment.height_cm,
  });
  if (!packing.ok) {
    return refuse(packing.code, packing.code === "PACKING_MEASUREMENT_CONFLICT"
      ? "Booked measurements do not match the saved parcel packing."
      : "Saved packed weight and dimensions are required before pickup.");
  }

  const payment = paymentRefusal(shipment, order, packingRows[0], eligiblePins);
  if (payment) return payment;

  return {
    ok: true,
    shipment: {
      id: Number(shipment.id),
      orderId: Number(order.id),
      orderNumber: clean(order.order_number),
      awbNumber: awb,
      bookingStatus: "booked",
      pickupLocation: clean(shipment.pickup_location),
      parcelReference: clean(shipment.parcel_reference),
      paymentMode: lower(shipment.payment_mode),
      packedWeightGrams: Number(shipment.packed_weight_grams),
    },
  };
}

/**
 * Loads and evaluates every selected shipment.
 * With lock=true the caller must pass a transaction-bound query. Locks follow
 * the shared order used by booking: orders, shipments, booking attempts.
 * The first statements are locking reads, so later reads see committed claims.
 */
export async function loadPickupEligibility(query, { shipments = [], manifestReference, pickupLocation, lock = false }) {
  const suffix = lock ? " FOR UPDATE" : "";
  const read = async (sql, params) => list(await query(sql, params));
  const ids = shipments.map((row) => Number(row.id)).sort((a, b) => a - b);
  const orderIds = [...new Set(shipments.map((row) => Number(row.orderId)))].sort((a, b) => a - b);
  if (!ids.length || orderIds.some((id) => !Number.isInteger(id) || id <= 0)) {
    return refuse("ORDER_MISSING", "The order for this shipment was not found.");
  }

  // SELECT * keeps optional fulfilment columns available without requiring them.
  const orders = await read(`SELECT * FROM orders WHERE id IN (${marks(orderIds)}) ORDER BY id${suffix}`, orderIds);
  const siblings = await read(
    `SELECT id, order_id, order_number, awb_number, parcel_reference, provider, shipping_mode, payment_mode, cod_amount,
            pickup_location, packed_weight_grams, length_cm, width_cm, height_cm, booking_status, provider_status, shipment_type
       FROM delhivery_shipments WHERE order_id IN (${marks(orderIds)}) ORDER BY id${suffix}`,
    orderIds
  );
  const attempts = await read(
    `SELECT a.id, a.shipment_id, a.attempt_status FROM delhivery_booking_attempts a
       INNER JOIN delhivery_shipments s ON s.id = a.shipment_id
      WHERE s.order_id IN (${marks(orderIds)}) ORDER BY a.id${suffix}`,
    orderIds
  );
  const cancellations = await read(
    `SELECT id, shipment_id, operation_status FROM delhivery_cancellation_operations
      WHERE shipment_id IN (${marks(ids)}) ORDER BY id${suffix}`,
    ids
  );
  const manifests = await read(
    `SELECT id, manifest_reference, pickup_location, shipping_mode, manifest_status
       FROM delhivery_manifests WHERE manifest_reference = ? LIMIT 1${suffix}`,
    [clean(manifestReference)]
  );
  const manifest = manifests[0] || null;
  if (!manifest) return refuse("MANIFEST_NOT_FOUND", "The internal manifest must be saved before pickup submission.");
  const entries = await read(
    `SELECT id, manifest_id, shipment_id, entry_status FROM delhivery_manifest_entries
      WHERE manifest_id = ? ORDER BY id${suffix}`,
    [Number(manifest.id)]
  );
  const items = await read(`SELECT order_id, product_name, quantity FROM order_items WHERE order_id IN (${marks(orderIds)})`, orderIds);
  const selected = ids.map((id) => siblings.find((row) => Number(row.id) === id));
  if (selected.some((row) => !row)) {
    return refuse("SHIPMENT_SELECTION_INVALID", "Selected booked shipments with real AWBs are required.");
  }
  const awbs = selected.map((row) => clean(row.awb_number));
  const events = await read(
    `SELECT awb_number, raw_status, status_type, scanned_at FROM delhivery_tracking_events
      WHERE awb_number IN (${marks(awbs)}) ORDER BY id`,
    awbs
  );
  const pickups = await read(
    `SELECT ps.shipment_id, pr.id, pr.request_reference, pr.request_status,
            (SELECT COUNT(*) FROM delhivery_pickup_attempts pa
              WHERE pa.pickup_request_id = pr.id AND pa.error_code = 'PICKUP_DUPLICATE') AS provider_duplicates
       FROM delhivery_pickup_shipments ps
       JOIN delhivery_pickup_requests pr ON pr.id = ps.pickup_request_id
      WHERE ps.shipment_id IN (${marks(ids)}) ORDER BY pr.id`,
    ids
  );
  let eligiblePins;
  if (orders.some((row) => /COD/.test(clean(row.payment_method)))) {
    eligiblePins = (await read("SELECT eligible_pins FROM payment_settings WHERE id = 1", []))[0]?.eligible_pins;
  }

  const eligible = [];
  for (const shipment of selected) {
    const id = Number(shipment.id);
    const orderId = Number(shipment.order_id);
    const own = siblings.filter((row) => Number(row.order_id) === orderId);
    const ownIds = new Set(own.map((row) => Number(row.id)));
    const decision = evaluatePickupShipment({
      shipment,
      order: orders.find((row) => Number(row.id) === orderId),
      items: items.filter((row) => Number(row.order_id) === orderId),
      siblings: own,
      attempts: attempts.filter((row) => ownIds.has(Number(row.shipment_id))),
      cancellations: cancellations.filter((row) => Number(row.shipment_id) === id),
      manifest,
      entries,
      events: events.filter((row) => clean(row.awb_number) === clean(shipment.awb_number)),
      pickups: pickups.filter((row) => Number(row.shipment_id) === id),
      eligiblePins,
      pickupLocation,
    });
    if (!decision.ok) return { ...decision, shipmentId: id };
    eligible.push(decision.shipment);
  }
  return { ok: true, shipments: eligible, manifestReference: clean(manifest.manifest_reference) };
}
