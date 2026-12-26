import { dimensionToCentimetres, weightToGrams } from "./shipping-weight.js";

export const PACKING_STATUS = "packing_saved";
const ACTIVE_BOOKING = new Set(["booking_pending", "booked", "reconciliation_required"]);
const UNRESOLVED_ATTEMPT = new Set(["in_flight", "reconciliation_required"]);

export function parsePackingInput(body = {}) {
  const grams = weightToGrams(body.packedWeightGrams ?? body.packed_weight_grams, "g");
  const length = dimensionToCentimetres(body.lengthCm ?? body.length_cm, "cm");
  const width = dimensionToCentimetres(body.widthCm ?? body.width_cm, "cm");
  const height = dimensionToCentimetres(body.heightCm ?? body.height_cm, "cm");
  const problems = [];
  if (!grams || !Number.isInteger(grams)) problems.push("Packed weight must be a positive whole number of grams.");
  if (!length) problems.push("Parcel length must be a positive number of centimetres.");
  if (!width) problems.push("Parcel width must be a positive number of centimetres.");
  if (!height) problems.push("Parcel height must be a positive number of centimetres.");
  return problems.length ? { ok: false, problems } : { ok: true, grams, length, width, height };
}

export function assertSavedManualPacking(packing = null, submitted = {}) {
  const saved = parsePackingInput({
    packedWeightGrams: packing?.packed_weight_grams ?? packing?.packedWeightGrams,
    lengthCm: packing?.length_cm ?? packing?.lengthCm,
    widthCm: packing?.width_cm ?? packing?.widthCm,
    heightCm: packing?.height_cm ?? packing?.heightCm,
  });
  if (!saved.ok) {
    return { ok: false, code: "PACKED_MEASUREMENTS_MISSING", problems: saved.problems || [] };
  }
  const submittedKeys = [
    "packedWeightGrams", "packed_weight_grams",
    "lengthCm", "length_cm",
    "widthCm", "width_cm",
    "heightCm", "height_cm",
  ];
  const submittedAny = submittedKeys.some((key) => submitted?.[key] != null && submitted[key] !== "");
  if (submittedAny) {
    const body = parsePackingInput(submitted);
    const conflicts = !body.ok
      || body.grams !== saved.grams
      || body.length !== saved.length
      || body.width !== saved.width
      || body.height !== saved.height;
    if (conflicts) return { ok: false, code: "PACKING_MEASUREMENT_CONFLICT", problems: body.problems || [] };
  }
  return { ok: true, code: "", packing: saved, packagingAssignmentRequired: false };
}

function packingReference(orderId) {
  return `packing-${orderId}`;
}

function paymentMode(order) {
  return String(order.payment_method || "").toLowerCase().includes("cod") ? "cod" : "prepaid";
}

export const PACKING_FREEZE_PRECEDENCE = [
  "PACKING_RECONCILIATION_REQUIRED",
  "PACKING_AWB_PRESENT",
  "PACKING_BOOKED",
  "PACKING_RESERVATION_ACTIVE",
];

export function evaluatePackingMutation(shipments = [], attempts = []) {
  const rows = Array.isArray(shipments) ? shipments : [];
  const attemptRows = Array.isArray(attempts) ? attempts : [];
  if (rows.some((row) => String(row.booking_status || "") === "reconciliation_required")) {
    return {
      frozen: true,
      status: 409,
      code: "PACKING_RECONCILIATION_REQUIRED",
      message: "Packing cannot change while a booking outcome is unresolved or requires reconciliation.",
    };
  }
  if (attemptRows.some((row) => UNRESOLVED_ATTEMPT.has(String(row.attempt_status || "")))) {
    return {
      frozen: true,
      status: 409,
      code: "PACKING_RECONCILIATION_REQUIRED",
      message: "Packing cannot change while a booking outcome is unresolved or requires reconciliation.",
    };
  }
  if (rows.some((row) => String(row.awb_number || "").trim())) {
    return {
      frozen: true,
      status: 409,
      code: "PACKING_AWB_PRESENT",
      message: "Packing cannot change after an AWB is stored.",
    };
  }
  if (rows.some((row) => String(row.booking_status || "") === "booked")) {
    return {
      frozen: true,
      status: 409,
      code: "PACKING_BOOKED",
      message: "Packing cannot change after a booked shipment.",
    };
  }
  if (rows.some((row) => ACTIVE_BOOKING.has(String(row.booking_status || "")))) {
    return {
      frozen: true,
      status: 409,
      code: "PACKING_RESERVATION_ACTIVE",
      message: "Packing cannot change while an active booking reservation exists.",
    };
  }
  return { frozen: false, status: 200, code: "", message: "" };
}

async function readPackingLockState(query, orderId, { lock = false } = {}) {
  const shipments = await query(
    lock
      ? "SELECT id, booking_status, awb_number FROM delhivery_shipments WHERE order_id = ? ORDER BY id FOR UPDATE"
      : "SELECT id, booking_status, awb_number FROM delhivery_shipments WHERE order_id = ?",
    [orderId]
  );
  const attempts = await query(
    lock
      ? "SELECT a.attempt_status FROM delhivery_booking_attempts a INNER JOIN delhivery_shipments s ON s.id = a.shipment_id WHERE s.order_id = ? ORDER BY a.id FOR UPDATE"
      : "SELECT a.attempt_status FROM delhivery_booking_attempts a INNER JOIN delhivery_shipments s ON s.id = a.shipment_id WHERE s.order_id = ?",
    [orderId]
  );
  return evaluatePackingMutation(shipments, attempts);
}

export async function readOrderPacking(query, orderId) {
  const id = Number(orderId);
  if (!Number.isInteger(id) || id < 1) return { status: 400, message: "A valid order is required." };
  const orders = await query("SELECT id, order_number, payment_method FROM orders WHERE id = ? LIMIT 1", [id]);
  if (!orders[0]) return { status: 404, message: "Order was not found." };
  const rows = await query(
    "SELECT id, order_id, packed_weight_grams, length_cm, width_cm, height_cm, booking_status, awb_number FROM delhivery_shipments WHERE order_id = ? AND booking_status = ? AND booking_reference = ?",
    [id, PACKING_STATUS, packingReference(id)]
  );
  if (rows.length > 1) return { status: 409, message: "More than one packing record exists for this order." };
  const row = rows[0] || null;
  let lockState = { frozen: false, code: "", message: "" };
  try {
    lockState = await readPackingLockState(query, id, { lock: false });
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE") throw error;
  }
  return {
    status: 200,
    orderId: id,
    orderNumber: orders[0].order_number,
    shipmentCreated: false,
    awbNumber: null,
    packingFrozen: lockState.frozen === true,
    packingLockCode: lockState.code || "",
    packingLockMessage: lockState.message || "",
    packing: row ? {
      packedWeightGrams: Number(row.packed_weight_grams),
      lengthCm: Number(row.length_cm),
      widthCm: Number(row.width_cm),
      heightCm: Number(row.height_cm),
    } : null,
  };
}

export async function saveOrderPacking(query, orderId, body, adminId) {
  const parsed = parsePackingInput(body);
  if (!parsed.ok) return { status: 400, message: parsed.problems[0], problems: parsed.problems };
  const current = await readOrderPacking(query, orderId);
  if (current.status !== 200) return current;
  const id = current.orderId;
  await query("SET SESSION innodb_lock_wait_timeout = 5");
  const lockedOrders = await query("SELECT id, order_number, payment_method FROM orders WHERE id = ? LIMIT 1 FOR UPDATE", [id]);
  // Shared lock order: orders row, then shipment rows by id, then booking attempts by id.
  if (!lockedOrders[0]) return { status: 404, message: "Order was not found." };
  const lockState = await readPackingLockState(query, id, { lock: true });
  if (lockState.frozen) {
    return {
      status: 409,
      code: lockState.code,
      message: lockState.message,
      packingFrozen: true,
      orderId: id,
      orderNumber: lockedOrders[0].order_number,
    };
  }
  const existing = await query(
    "SELECT id FROM delhivery_shipments WHERE order_id = ? AND booking_status = ? AND booking_reference = ?",
    [id, PACKING_STATUS, packingReference(id)]
  );
  if (existing.length > 1) return { status: 409, message: "More than one packing record exists for this order." };
  const values = [parsed.grams, parsed.length, parsed.width, parsed.height, adminId || null];
  if (existing[0]) {
    await query(
      "UPDATE delhivery_shipments SET packed_weight_grams = ?, length_cm = ?, width_cm = ?, height_cm = ?, updated_by = ?, awb_number = NULL WHERE id = ? AND order_id = ? AND booking_status = ?",
      [...values, existing[0].id, id, PACKING_STATUS]
    );
  } else {
    await query(
      `INSERT INTO delhivery_shipments
        (order_id, order_number, booking_reference, awb_number, parcel_reference, shipping_mode, payment_mode, pickup_location, packed_weight_grams, length_cm, width_cm, height_cm, booking_status, created_by, updated_by)
       VALUES (?, ?, ?, NULL, 'packing', 'surface', ?, '', ?, ?, ?, ?, ?, ?, ?)`,
      [id, lockedOrders[0].order_number, packingReference(id), paymentMode(lockedOrders[0]), parsed.grams, parsed.length, parsed.width, parsed.height, PACKING_STATUS, adminId || null, adminId || null]
    );
    // shipping_mode is a schema placeholder. Booking, quotes, labels, and manifests ignore packing_saved rows.
  }
  const saved = await readOrderPacking(query, id);
  return { ...saved, shipmentCreated: false, awbNumber: null };
}
