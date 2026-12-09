import db from "../config/db.js";
import { applyTrackingEvents } from "./delhivery-tracking.js";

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

const RAW_RANK = { Manifested: 1, "Picked Up": 2, "In Transit": 3, "Out for Delivery": 4, Delivered: 5, NDR: 3, Cancelled: 3, RTO: 6 };

export function classifyMockCancellation(mock) {
  if (mock?.error === "timeout" || !mock || typeof mock.success !== "boolean") return { outcome: "reconciliation_required", errorCode: "CANCELLATION_AMBIGUOUS" };
  if (mock.success === true) return { outcome: "cancelled", errorCode: "" };
  return { outcome: "failed", errorCode: "CANCELLATION_REJECTED" };
}

export function mapMockTrackingStatus(status) {
  const name = String(status || "").toLowerCase();
  const table = {
    booked: ["UD", "Manifested"],
    "picked up": ["PP", "Picked Up"],
    "in transit": ["UD", "In Transit"],
    "out for delivery": ["UD", "Out for Delivery"],
    delivered: ["DL", "Delivered"],
    cancelled: ["UD", "Cancelled"],
    ndr: ["UD", "NDR"],
    rto: ["RTO", "RTO"],
  };
  const mapped = table[name];
  if (!mapped) throw Object.assign(new Error("Tracking status is not supported."), { code: "TRACKING_STATUS_INVALID" });
  return { statusType: mapped[0], rawStatus: mapped[1] };
}

export function nextTrackingState(existing, incoming) {
  const applied = applyTrackingEvents(existing, incoming);
  const previous = applyTrackingEvents(existing, []).current;
  const next = incoming[incoming.length - 1] || applied.current;
  const previousRank = RAW_RANK[previous.rawStatus] || 0;
  const nextRank = RAW_RANK[next.rawStatus] || 0;
  if (previous.statusType === "DL" && next.statusType !== "DL") {
    return { ok: false, code: "TRACKING_REGRESSION" };
  }
  if (next.scannedAt < previous.scannedAt) return { ok: false, code: "TRACKING_REGRESSION" };
  if (previousRank && nextRank && nextRank < previousRank && next.statusType !== "RT" && next.statusType !== "RTO") {
    return { ok: false, code: "TRACKING_REGRESSION" };
  }
  return { ok: true, applied };
}

export async function cancelShipment(shipmentId, mock, adminId) {
  const classified = classifyMockCancellation(mock);
  return transaction(async (connection) => {
    const rows = await query(connection, "SELECT id, booking_status, provider_status, awb_number FROM delhivery_shipments WHERE id = ? FOR UPDATE", [shipmentId]);
    const row = rows[0];
    if (!row) return { status: 404, message: "Shipment was not found." };
    if (row.booking_status === "cancelled") return { status: 409, message: "This shipment is already cancelled." };
    if (row.booking_status !== "booked") return { status: 422, message: "Only a booked shipment can be cancelled." };
    if (String(row.provider_status || "").toUpperCase() === "DL") return { status: 422, message: "A delivered shipment cannot be cancelled." };
    await query(connection, "INSERT INTO delhivery_booking_attempts (shipment_id, attempt_status, error_code, created_by) VALUES (?, ?, ?, ?)", [shipmentId, classified.outcome, classified.errorCode, adminId]);
    if (classified.outcome === "cancelled") {
      await query(connection, "UPDATE delhivery_shipments SET booking_status = 'cancelled', updated_by = ? WHERE id = ?", [adminId, shipmentId]);
    }
    return { status: classified.outcome === "cancelled" ? 200 : 422, bookingStatus: classified.outcome === "cancelled" ? "cancelled" : row.booking_status, outcome: classified.outcome, changesOrder: false, refundsPayment: false, restoresStock: false, providerRequest: false };
  });
}

export async function reviewReconciliation(shipmentId, adminId) {
  return transaction(async (connection) => {
    const rows = await query(connection, "SELECT id, booking_status FROM delhivery_shipments WHERE id = ? FOR UPDATE", [shipmentId]);
    if (!rows[0]) return { status: 404, message: "Shipment was not found." };
    if (rows[0].booking_status !== "reconciliation_required") return { status: 422, message: "This shipment is not waiting for reconciliation." };
    await query(connection, "INSERT INTO delhivery_booking_attempts (shipment_id, attempt_status, error_code, created_by) VALUES (?, 'reviewed', 'NO_RETRY', ?)", [shipmentId, adminId]);
    return { status: 200, bookingStatus: "reconciliation_required", retried: false, providerRequest: false };
  });
}

export async function saveMockTracking(shipment, event) {
  const mapped = mapMockTrackingStatus(event.status);
  const incoming = [{ awb: shipment.awbNumber, rawStatus: mapped.rawStatus, statusType: mapped.statusType, scannedAt: event.scannedAt, location: event.location || "" }];
  const decision = nextTrackingState(shipment.events || [], incoming);
  if (!decision.ok) return { status: 422, code: decision.code, providerRequest: false };
  return { status: 200, event: incoming[0], current: decision.applied.current, providerRequest: false };
}
