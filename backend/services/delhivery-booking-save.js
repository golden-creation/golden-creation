import db from "../config/db.js";
import { classifyBookingResponse } from "./delhivery-booking.js";
import { shipmentEligibility } from "./shipment-eligibility.js";

function query(connection, sql, params = []) {
  return new Promise((resolve, reject) => {
    connection.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)));
  });
}

function transaction(work) {
  return new Promise((resolve, reject) => {
    db.getConnection((error, connection) => {
      if (error) return reject(error);
      connection.beginTransaction((beginError) => {
        if (beginError) {
          connection.release();
          return reject(beginError);
        }
        work(connection).then((result) => {
          connection.commit((commitError) => {
            connection.release();
            if (commitError) reject(commitError);
            else resolve(result);
          });
        }).catch((workError) => {
          connection.rollback(() => {
            connection.release();
            reject(workError);
          });
        });
      });
    });
  });
}

export function classifyMockBooking(mock) {
  if (mock?.error === "timeout") return { outcome: "reconciliation_required", awbs: [], errorCode: "DELHIVERY_TIMEOUT" };
  const classified = classifyBookingResponse(mock?.body);
  if (classified.outcome === "booked" && !classified.awbs.every((awb) => awb.startsWith("MOCK-"))) {
    return { outcome: "reconciliation_required", awbs: [], errorCode: "MOCK_AWB_REQUIRED" };
  }
  return classified;
}

export async function reserveShipmentBooking({ order, packing, bookings, attempts, pickupLocation, originPin, adminId }) {
  const decision = shipmentEligibility({
    order,
    parcel: {
      reference: "1",
      shippingMode: order.requestedMode,
      weightGrams: packing?.packed_weight_grams,
      lengthCm: packing?.length_cm,
      widthCm: packing?.width_cm,
      heightCm: packing?.height_cm,
    },
    pickupLocation,
    originPin,
    eligiblePins: order.eligiblePins,
    serviceability: order.serviceability,
    bookings,
    attempts,
  });
  if (!decision.eligible) return { status: 422, code: decision.blocks[0]?.code, message: decision.blocks[0]?.message, pickupVerified: false };
  const reference = `${order.order_number}-1`.slice(0, 80);
  try {
    const saved = await transaction(async (connection) => {
      const inserted = await query(connection, `INSERT INTO delhivery_shipments
        (order_id, order_number, booking_reference, parcel_reference, shipping_mode, payment_mode, cod_amount, pickup_location, packed_weight_grams, length_cm, width_cm, height_cm, booking_status, created_by, updated_by)
        VALUES (?, ?, ?, '1', ?, ?, ?, ?, ?, ?, ?, ?, 'booking_pending', ?, ?)`, [
        order.id, order.order_number, reference, order.requestedMode, decision.paymentMode, decision.codAmount, pickupLocation,
        packing.packed_weight_grams, packing.length_cm, packing.width_cm, packing.height_cm, adminId, adminId,
      ]);
      await query(connection, "INSERT INTO delhivery_booking_attempts (shipment_id, attempt_status, error_code, created_by) VALUES (?, 'in_flight', '', ?)", [inserted.insertId, adminId]);
      return { shipmentId: inserted.insertId };
    });
    return { status: 201, ...saved, decision, pickupVerified: false };
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY") return { status: 409, message: "This parcel already has an active booking.", pickupVerified: false };
    throw error;
  }
}

export async function finishShipmentBooking(shipmentId, classified, adminId) {
  const status = classified.outcome === "booked" ? "booked" : classified.outcome === "failed" ? "failed" : classified.outcome === "not_sent" ? "failed" : "reconciliation_required";
  const awb = status === "booked" ? classified.awbs[0] : null;
  await transaction(async (connection) => {
    await query(connection, "UPDATE delhivery_shipments SET booking_status = ?, awb_number = ?, updated_by = ? WHERE id = ? AND booking_status = 'booking_pending'", [status, awb, adminId, shipmentId]);
    await query(connection, "INSERT INTO delhivery_booking_attempts (shipment_id, attempt_status, error_code, created_by) VALUES (?, ?, ?, ?)", [shipmentId, classified.outcome, classified.errorCode || "", adminId]);
  });
  return { bookingStatus: status, awbNumber: awb, providerRequest: false };
}
