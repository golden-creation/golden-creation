import { dimensionToCentimetres, weightToGrams } from "./shipping-weight.js";

export const PACKING_STATUS = "packing_saved";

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

function packingReference(orderId) {
  return `packing-${orderId}`;
}

function paymentMode(order) {
  return String(order.payment_method || "").toLowerCase().includes("cod") ? "cod" : "prepaid";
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
  return {
    status: 200,
    orderId: id,
    orderNumber: orders[0].order_number,
    shipmentCreated: false,
    awbNumber: null,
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
  const orders = await query("SELECT id, order_number, payment_method FROM orders WHERE id = ? LIMIT 1", [id]);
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
      [id, orders[0].order_number, packingReference(id), paymentMode(orders[0]), parsed.grams, parsed.length, parsed.width, parsed.height, PACKING_STATUS, adminId || null, adminId || null]
    );
    // shipping_mode is a schema placeholder. Booking, quotes, labels, and manifests ignore packing_saved rows.
  }
  const saved = await readOrderPacking(query, id);
  return { ...saved, shipmentCreated: false, awbNumber: null };
}
