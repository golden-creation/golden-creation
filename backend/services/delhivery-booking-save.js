import db from "../config/db.js";
import { classifyBookingResponse } from "./delhivery-booking.js";
import { shipmentEligibility } from "./shipment-eligibility.js";
import {
  finalizeShipmentBookingWithGuards,
  runMysqlStyleTransaction,
} from "./delhivery-admin-booking-flow.js";

function query(connection, sql, params = []) {
  return new Promise((resolve, reject) => {
    connection.query(sql, params, (error, rows) => (error ? reject(error) : resolve(rows)));
  });
}

function createQueryRunner(connection) {
  return (sql, params = []) => query(connection, sql, params);
}

function readAffectedRows(result) {
  if (result == null || typeof result !== "object") return null;
  if (Object.prototype.hasOwnProperty.call(result, "affectedRows")) {
    const value = Number(result.affectedRows);
    return Number.isFinite(value) ? value : null;
  }
  if (Object.prototype.hasOwnProperty.call(result, "affected_rows")) {
    const value = Number(result.affected_rows);
    return Number.isFinite(value) ? value : null;
  }
  return null;
}

/**
 * Production transaction path delegates to the pure runMysqlStyleTransaction control function.
 */
function transaction(work) {
  return runMysqlStyleTransaction((callback) => db.getConnection(callback), async (connection) => (
    work(createQueryRunner(connection))
  ));
}

export function classifyMockBooking(mock) {
  if (mock?.error === "timeout") return { outcome: "reconciliation_required", awbs: [], errorCode: "DELHIVERY_TIMEOUT" };
  const classified = classifyBookingResponse(mock?.body);
  if (classified.outcome === "booked" && !classified.awbs.every((awb) => awb.startsWith("MOCK-"))) {
    return { outcome: "reconciliation_required", awbs: [], errorCode: "MOCK_AWB_REQUIRED" };
  }
  return classified;
}

export async function reserveShipmentBooking({ order, packing, bookings, attempts, pickupLocation, originPin, adminId, runTransaction, nowMs } = {}) {
  if (adminId == null || !Number.isFinite(Number(adminId)) || Number(adminId) <= 0) {
    return { status: 403, code: "OWNER_REQUIRED", message: "Reservation owner identity is required.", pickupVerified: false };
  }
  const eligibilityClock = Number.isFinite(Number(nowMs)) ? Number(nowMs) : undefined;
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
    nowMs: eligibilityClock,
  });
  if (!decision.eligible) return { status: 422, code: decision.blocks[0]?.code, message: decision.blocks[0]?.message, pickupVerified: false };
  const reference = `${order.order_number}-1`.slice(0, 80);
  const runner = typeof runTransaction === "function"
    ? runTransaction
    : (work) => transaction(work);
  try {
    const saved = await runner(async (queryFn) => {
      await queryFn("SET SESSION innodb_lock_wait_timeout = 5");
      const lockedOrders = await queryFn(
        "SELECT id, order_number, payment_method, payment_status, amount_paid, cod_due, zip_code, delivery_method FROM orders WHERE id = ? LIMIT 1 FOR UPDATE",
        [order.id]
      );
      if (!lockedOrders?.[0] || String(lockedOrders[0].order_number) !== String(order.order_number)) {
        const error = new Error("The order could not be locked for booking.");
        error.code = "ORDER_LOCK_FAILED";
        error.status = 409;
        throw error;
      }
      const lockedShipments = await queryFn(
        "SELECT id, order_id, booking_reference, booking_status, awb_number, parcel_reference, packed_weight_grams, length_cm, width_cm, height_cm FROM delhivery_shipments WHERE order_id = ? ORDER BY id FOR UPDATE",
        [order.id]
      );
      const lockedAttempts = await queryFn(
        "SELECT a.id, a.shipment_id, a.attempt_status FROM delhivery_booking_attempts a INNER JOIN delhivery_shipments s ON s.id = a.shipment_id WHERE s.order_id = ? ORDER BY a.id FOR UPDATE",
        [order.id]
      );
      const packingRows = (Array.isArray(lockedShipments) ? lockedShipments : []).filter((row) => row.booking_status === "packing_saved");
      if (packingRows.length !== 1) {
        const error = new Error("Saved packing is required before booking.");
        error.code = "PACKING_REQUIRED";
        error.status = 422;
        throw error;
      }
      const latestPacking = packingRows[0];
      const lockedBookings = (Array.isArray(lockedShipments) ? lockedShipments : []).filter((row) => row.booking_status !== "packing_saved");
      const active = lockedBookings.filter((row) => ["booking_pending", "booked", "reconciliation_required"].includes(String(row.booking_status || "")));
      if (active.length) {
        const error = new Error("This parcel already has an active booking.");
        error.code = "DUPLICATE_BOOKING";
        error.status = 409;
        throw error;
      }
      const lockedDecision = shipmentEligibility({
        order: { ...order, ...lockedOrders[0], requestedMode: order.requestedMode },
        parcel: {
          reference: "1",
          shippingMode: order.requestedMode,
          weightGrams: latestPacking.packed_weight_grams,
          lengthCm: latestPacking.length_cm,
          widthCm: latestPacking.width_cm,
          heightCm: latestPacking.height_cm,
        },
        pickupLocation,
        originPin,
        eligiblePins: order.eligiblePins,
        serviceability: order.serviceability,
        bookings: lockedBookings.map((row) => ({ parcel_reference: row.parcel_reference, booking_status: row.booking_status })),
        attempts: Array.isArray(lockedAttempts) ? lockedAttempts : [],
        nowMs: eligibilityClock,
      });
      if (!lockedDecision.eligible) {
        const error = new Error(lockedDecision.blocks[0]?.message || "Shipment is not eligible");
        error.code = lockedDecision.blocks[0]?.code || "SHIPMENT_NOT_ELIGIBLE";
        error.status = 422;
        throw error;
      }
      const inserted = await queryFn(`INSERT INTO delhivery_shipments
        (order_id, order_number, booking_reference, parcel_reference, shipping_mode, payment_mode, cod_amount, pickup_location, packed_weight_grams, length_cm, width_cm, height_cm, booking_status, shipment_type, created_by, updated_by)
        VALUES (?, ?, ?, '1', ?, ?, ?, ?, ?, ?, ?, ?, 'booking_pending', 'forward', ?, ?)`, [
        order.id, order.order_number, reference, order.requestedMode, lockedDecision.paymentMode, lockedDecision.codAmount, pickupLocation,
        latestPacking.packed_weight_grams, latestPacking.length_cm, latestPacking.width_cm, latestPacking.height_cm, adminId, adminId,
      ]);
      const shipmentAffected = readAffectedRows(inserted);
      if (shipmentAffected !== 1 || !inserted?.insertId) {
        const error = new Error("Shipment reservation insert failed.");
        error.code = "RESERVATION_INSERT_FAILED";
        throw error;
      }
      const attempt = await queryFn(
        "INSERT INTO delhivery_booking_attempts (shipment_id, attempt_status, error_code, created_by) VALUES (?, 'in_flight', '', ?)",
        [inserted.insertId, adminId]
      );
      const attemptAffected = readAffectedRows(attempt);
      if (attemptAffected !== 1 || !attempt?.insertId) {
        const error = new Error("In-flight attempt insert failed.");
        error.code = "ATTEMPT_INSERT_FAILED";
        throw error;
      }
      return {
        shipmentId: inserted.insertId,
        attemptId: attempt.insertId,
        bookingReference: reference,
        orderId: order.id,
        orderNumber: order.order_number,
        ownerId: Number(adminId),
        packedWeightGrams: Number(latestPacking.packed_weight_grams),
        lengthCm: Number(latestPacking.length_cm),
        widthCm: Number(latestPacking.width_cm),
        heightCm: Number(latestPacking.height_cm),
        packingReloaded: true,
      };
    });
    return { status: 201, ...saved, decision, pickupVerified: false };
  } catch (error) {
    if (error?.code === "ER_DUP_ENTRY" || error?.code === "DUPLICATE_BOOKING") {
      return { status: 409, code: "DUPLICATE_BOOKING", message: "This parcel already has an active booking.", pickupVerified: false };
    }
    if (error?.code === "ER_LOCK_WAIT_TIMEOUT") {
      return { status: 409, code: "LOCK_WAIT_TIMEOUT", message: "Booking could not lock the order before the wait limit.", pickupVerified: false };
    }
    if (error?.status) {
      return { status: error.status, code: error.code, message: error.message, pickupVerified: false };
    }
    throw error;
  }
}

/**
 * Hardened finalizer delegates to finalizeShipmentBookingWithGuards with trusted identity.
 */
export async function finishShipmentBooking(shipmentId, classified, adminId, options = {}) {
  const runTransaction = typeof options.runTransaction === "function"
    ? options.runTransaction
    : (work) => transaction(work);

  return finalizeShipmentBookingWithGuards({
    shipmentId,
    classified,
    adminId,
    expectedOwnerId: options.expectedOwnerId,
    expectedOrderId: options.expectedOrderId,
    expectedOrderNumber: options.expectedOrderNumber,
    expectedBookingReference: options.expectedBookingReference,
    expectedAttemptId: options.expectedAttemptId,
    mockBooking: options.mockBooking === true,
    dispatchOccurred: options.dispatchOccurred === true,
    runTransaction,
  });
}
