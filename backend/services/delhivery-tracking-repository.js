/**
 * B109 — DB-backed due-shipment repository for the tracking scheduler.
 * Uses the authoritative delhivery_shipments / delhivery_tracking_events schema.
 * Callers inject query. Importing this module does not open sockets or load credentials.
 */

import {
  applyTrackingEvents,
  compareTrackingTimestamps,
  laterTrackingTimestamp,
  MAX_WAYBILLS_PER_REQUEST,
  selectDueTrackingShipments,
} from "./delhivery-tracking.js";
import { classifyProviderTrackingStatus } from "./delhivery-tracking-classification.js";

const DUE_SHIPMENT_SQL = `
  SELECT
    s.id,
    s.awb_number,
    s.booking_status,
    s.provider_status,
    s.order_id,
    s.order_number,
    s.shipment_type,
    s.updated_at,
    (
      SELECT MAX(e.scanned_at)
        FROM delhivery_tracking_events e
       WHERE e.awb_number = s.awb_number
    ) AS last_tracked_at,
    (
      SELECT e.raw_status
        FROM delhivery_tracking_events e
       WHERE e.awb_number = s.awb_number
       ORDER BY e.scanned_at DESC, e.id DESC
       LIMIT 1
    ) AS latest_raw_status,
    (
      SELECT e.status_type
        FROM delhivery_tracking_events e
       WHERE e.awb_number = s.awb_number
       ORDER BY e.scanned_at DESC, e.id DESC
       LIMIT 1
    ) AS latest_status_type
  FROM delhivery_shipments s
  WHERE s.booking_status = 'booked'
    AND s.awb_number IS NOT NULL
    AND TRIM(s.awb_number) <> ''
    AND UPPER(s.awb_number) NOT LIKE 'MOCK-%'
  ORDER BY s.updated_at ASC, s.id ASC
  LIMIT ?
`;

const EXISTING_EVENTS_SQL = `
  SELECT
    awb_number AS awb,
    raw_status AS rawStatus,
    status_type AS statusType,
    scanned_at AS scannedAt,
    location
  FROM delhivery_tracking_events
  WHERE awb_number = ?
  ORDER BY scanned_at ASC
`;

const INSERT_EVENT_SQL = `
  INSERT INTO delhivery_tracking_events
    (awb_number, raw_status, status_type, scanned_at, location)
  VALUES (?, ?, ?, ?, ?)
`;

const UPDATE_PROVIDER_STATUS_SQL = `
  UPDATE delhivery_shipments
     SET provider_status = ?
   WHERE awb_number = ?
     AND booking_status = 'booked'
`;

const ORDER_BY_AWB_SQL = `
  SELECT
    o.id,
    o.order_number AS orderNumber,
    o.order_status AS orderStatus,
    o.delivery_method AS deliveryMethod,
    o.cod_due AS codDue
  FROM delhivery_shipments s
  JOIN orders o ON o.id = s.order_id
  WHERE s.awb_number = ?
  LIMIT 1
`;

const ORDER_PARCELS_SQL = `
  SELECT
    s.awb_number,
    s.provider_status,
    s.shipment_type
  FROM delhivery_shipments s
  WHERE s.order_id = ?
    AND s.booking_status = 'booked'
    AND s.awb_number IS NOT NULL
    AND TRIM(s.awb_number) <> ''
`;

const UPDATE_ORDER_STATUS_SQL = `
  UPDATE orders
     SET order_status = ?
   WHERE id = ?
     AND order_status <> 'Cancelled'
`;

function clean(value) {
  return String(value ?? "").trim();
}

/**
 * Maps a stored provider_status text into a pollable status type when possible.
 */
export function inferStatusTypeFromProviderStatus(providerStatus = "") {
  const raw = clean(providerStatus).toUpperCase();
  if (!raw) return "UD";
  if (raw === "DL" || raw === "DELIVERED") return "DL";
  const classified = classifyProviderTrackingStatus("", providerStatus);
  if (classified.customerDelivered) return "DL";
  if (classified.classification === "rto") return "RTO";
  if (raw === "RT" || raw === "RTO") return raw;
  if (raw === "PP" || classified.classification === "booked" || classified.classification === "picked_up") return "PP";
  if (raw === "UD" || classified.classification === "in_transit" || classified.classification === "out_for_delivery") return "UD";
  if (classified.classification === "ndr" || classified.exception) return "UD";
  return "UD";
}

/**
 * Creates a tracking repository bound to an injected query function.
 * query(sql, params) must return rows (array) or { affectedRows }.
 */
export function createTrackingShipmentRepository(query) {
  if (typeof query !== "function") {
    throw Object.assign(new Error("Tracking repository requires an injected query function."), {
      code: "TRACKING_QUERY_REQUIRED",
    });
  }

  return {
    /**
     * Loads candidate booked shipments then applies selectDueTrackingShipments
     * for interval / terminal / mock filtering.
     */
    async loadDueRows(options = {}) {
      const limit = Math.max(
        1,
        Math.min(Number(options.limit) || (MAX_WAYBILLS_PER_REQUEST * 4), MAX_WAYBILLS_PER_REQUEST * 4)
      );
      let rows;
      try {
        rows = await query(DUE_SHIPMENT_SQL, [limit]);
      } catch (error) {
        const wrapped = Object.assign(new Error("Tracking due-shipment query failed."), {
          code: "TRACKING_DUE_QUERY_FAILED",
          cause: error,
        });
        throw wrapped;
      }
      const normalized = (Array.isArray(rows) ? rows : []).map((row) => ({
        id: row.id,
        awb_number: row.awb_number,
        booking_status: row.booking_status,
        statusType: clean(row.latest_status_type) || inferStatusTypeFromProviderStatus(row.provider_status),
        rawStatus: clean(row.latest_raw_status) || "",
        latest_raw_status: clean(row.latest_raw_status) || "",
        latest_status_type: clean(row.latest_status_type) || "",
        provider_status: row.provider_status,
        last_tracked_at: laterTrackingTimestamp(row.last_tracked_at, row.updated_at) || null,
        order_id: row.order_id,
        order_number: row.order_number,
        shipment_type: row.shipment_type,
        shipmentType: row.shipment_type,
      }));
      return selectDueTrackingShipments(normalized, {
        nowMs: options.nowMs || Date.now(),
        maxAgeMs: options.maxAgeMs,
      });
    },

    async loadExistingEvents(awb) {
      const rows = await query(EXISTING_EVENTS_SQL, [clean(awb)]);
      return Array.isArray(rows) ? rows : [];
    },

    /**
     * Idempotent event persistence via unique key
     * (awb_number, scanned_at, raw_status, location). Duplicate inserts are ignored.
     * Does not touch inventory or accounts.
     */
    async persistEvents(payload = {}) {
      const awb = clean(payload.awb);
      const existing = await this.loadExistingEvents(awb);
      const merged = applyTrackingEvents(existing, payload.events || []);
      for (const event of merged.events) {
        const key = `${event.awb}|${event.scannedAt}|${event.rawStatus}|${event.location}`;
        const already = existing.some(
          (row) => `${row.awb}|${row.scannedAt}|${row.rawStatus}|${row.location}` === key
        );
        if (already) continue;
        try {
          await query(INSERT_EVENT_SQL, [
            event.awb,
            event.rawStatus,
            event.statusType,
            event.scannedAt,
            event.location || "",
          ]);
        } catch (error) {
          if (error?.code === "ER_DUP_ENTRY" || /duplicate/i.test(String(error?.message || ""))) {
            continue;
          }
          throw error;
        }
      }
      if (merged.current?.statusType) {
        await query(UPDATE_PROVIDER_STATUS_SQL, [merged.current.statusType, awb]);
      }
      return {
        ok: true,
        persisted: true,
        delivered: merged.delivered === true,
        changesInventory: false,
        changesAccounts: false,
      };
    },

    async loadOrderByAwb(awb) {
      const rows = await query(ORDER_BY_AWB_SQL, [clean(awb)]);
      const order = Array.isArray(rows) ? rows[0] : null;
      if (!order) return null;
      let parcels = [];
      let parcelsUnknown = false;
      try {
        const siblings = await query(ORDER_PARCELS_SQL, [order.id]);
        parcels = [];
        for (const row of Array.isArray(siblings) ? siblings : []) {
          const awbNumber = clean(row.awb_number);
          let latest = {};
          try {
            const events = await this.loadExistingEvents(awbNumber);
            latest = (Array.isArray(events) ? events : []).reduce((current, event) => {
              if (!current?.scannedAt && !current?.scanned_at) return event;
              return compareTrackingTimestamps(
                event.scannedAt || event.scanned_at,
                current.scannedAt || current.scanned_at
              ) >= 0 ? event : current;
            }, {});
          } catch {
            latest = {};
          }
          const statusType = clean(latest.statusType || latest.status_type)
            || inferStatusTypeFromProviderStatus(row.provider_status);
          const rawStatus = clean(latest.rawStatus || latest.raw_status || latest.status) || "";
          const classified = classifyProviderTrackingStatus(statusType, rawStatus, {
            shipmentType: row.shipment_type,
          });
          parcels.push({
            awb: awbNumber,
            status: classified.customerDelivered === true ? "delivered" : "in_transit",
          });
        }
      } catch {
        parcels = [];
        parcelsUnknown = true;
      }
      return {
        id: order.id,
        orderNumber: order.orderNumber,
        orderStatus: order.orderStatus,
        deliveryMethod: order.deliveryMethod,
        codDue: order.codDue,
        parcels,
        parcelsUnknown,
      };
    },

    /**
     * Guarded order status write only. Never deducts inventory or posts accounts.
     */
    async updateOrderStatus({ order, status } = {}) {
      const orderId = Number(order?.id);
      const next = clean(status);
      if (!Number.isInteger(orderId) || orderId <= 0 || !next) {
        return { ok: false, code: "ORDER_STATUS_UPDATE_INVALID" };
      }
      const result = await query(UPDATE_ORDER_STATUS_SQL, [next, orderId]);
      return {
        ok: true,
        affectedRows: Number(result?.affectedRows || 0),
        changesInventory: false,
        changesAccounts: false,
      };
    },
  };
}

export const TRACKING_REPOSITORY_SQL = Object.freeze({
  dueShipments: DUE_SHIPMENT_SQL,
  existingEvents: EXISTING_EVENTS_SQL,
  insertEvent: INSERT_EVENT_SQL,
  updateProviderStatus: UPDATE_PROVIDER_STATUS_SQL,
  orderByAwb: ORDER_BY_AWB_SQL,
  orderParcels: ORDER_PARCELS_SQL,
  updateOrderStatus: UPDATE_ORDER_STATUS_SQL,
});
