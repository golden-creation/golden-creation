import { delhiveryRequest, readDelhiveryConfig } from "./delhivery-client.js";

export const TRACKING_PATH = "/api/v1/packages/json/";
export const MAX_WAYBILLS_PER_REQUEST = 50;
const DOCUMENTED_TYPES = new Set(["UD", "DL", "RT", "RTO", "PP"]);
const FORWARD_TERMINAL = new Set(["DL"]);

function clean(value) {
  return String(value ?? "").trim();
}

export function normalizeStatusType(value) {
  const type = clean(value).toUpperCase();
  return DOCUMENTED_TYPES.has(type) ? type : "unknown";
}

export function providerTimestampHasOffset(value) {
  return /(?:Z|[+-]\d{2}:\d{2})$/.test(clean(value));
}

export function validProviderTimestamp(value) {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})?$/.test(clean(value));
}

export function latestTrackingEvent(events = []) {
  const valid = events.filter((event) => validProviderTimestamp(event.scannedAt));
  if (!valid.length) return null;
  return valid.reduce((latest, event) => (event.scannedAt > latest.scannedAt ? event : latest));
}

export function parseTrackingResponse(body) {
  const rows = Array.isArray(body?.ShipmentData) ? body.ShipmentData : null;
  if (!rows) throw Object.assign(new Error("Delhivery returned an invalid tracking response."), { code: "TRACKING_INVALID" });
  return rows.map((row) => {
    const shipment = row?.Shipment || {};
    if (!shipment.Status || typeof shipment.Status !== "object" || Array.isArray(shipment.Status)) {
      throw Object.assign(new Error("Delhivery returned an invalid tracking response."), { code: "TRACKING_INVALID" });
    }
    if (!Array.isArray(shipment.Scans)) {
      throw Object.assign(new Error("Delhivery returned an invalid tracking response."), { code: "TRACKING_INVALID" });
    }
    const events = shipment.Scans.map((scan) => {
      const detail = scan?.ScanDetail || {};
      const scannedAt = clean(detail.ScanDateTime || detail.StatusDateTime);
      if (!scannedAt || !validProviderTimestamp(scannedAt)) {
        throw Object.assign(new Error("Delhivery returned an invalid tracking response."), { code: "TRACKING_TIMESTAMP_INVALID" });
      }
      return {
        awb: clean(shipment.AWB),
        rawStatus: clean(detail.Scan),
        statusType: normalizeStatusType(detail.ScanType),
        rawStatusType: clean(detail.ScanType),
        scannedAt,
        timezoneResolved: providerTimestampHasOffset(scannedAt),
        location: clean(detail.ScannedLocation),
      };
    }).filter((event) => event.awb);
    const latest = latestTrackingEvent(events);
    const statusDateTime = clean(shipment.Status?.StatusDateTime);
    if (statusDateTime && !validProviderTimestamp(statusDateTime)) {
      throw Object.assign(new Error("Delhivery returned an invalid tracking response."), { code: "TRACKING_TIMESTAMP_INVALID" });
    }
    return {
      awb: clean(shipment.AWB),
      rawStatus: clean(shipment.Status?.Status),
      statusType: normalizeStatusType(shipment.Status?.StatusType),
      rawStatusType: clean(shipment.Status?.StatusType),
      statusCode: clean(shipment.Status?.StatusCode),
      statusDateTime,
      timezoneResolved: providerTimestampHasOffset(statusDateTime),
      deliveryDate: clean(shipment.DeliveryDate),
      expectedDeliveryDate: clean(shipment.ExpectedDeliveryDate),
      promisedDeliveryDate: clean(shipment.PromisedDeliveryDate),
      pickUpDate: clean(shipment.PickUpDate),
      orderType: clean(shipment.OrderType),
      codAmount: shipment.CODAmount,
      chargedWeight: shipment.ChargedWeight,
      origin: clean(shipment.Origin),
      destination: clean(shipment.Destination),
      referenceNo: clean(shipment.ReferenceNo),
      pickupLocation: clean(shipment.PickupLocation),
      returnedDate: clean(shipment.ReturnedDate),
      latestScan: latest,
      events,
    };
  });
}

export function applyTrackingEvents(existing = [], incoming = []) {
  const seen = new Set(existing.map((event) => `${event.awb}|${event.scannedAt}|${event.rawStatus}|${event.location}`));
  const merged = [...existing];
  for (const event of incoming) {
    const key = `${event.awb}|${event.scannedAt}|${event.rawStatus}|${event.location}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(event);
  }
  merged.sort((left, right) => left.scannedAt.localeCompare(right.scannedAt));
  let current = { statusType: "unknown", rawStatus: "", scannedAt: "" };
  for (const event of merged) {
    if (event.statusType === "unknown") continue;
    if (!current.scannedAt || event.scannedAt >= current.scannedAt) current = event;
  }
  const returnLane = current.statusType === "RT" || current.statusType === "RTO";
  const returnCompleted = returnLane && Boolean(current.returnedDate);
  return {
    events: merged,
    current,
    delivered: current.statusType === "DL",
    returnLane,
    returnCompleted,
    returned: returnCompleted,
  };
}

export function shouldPoll(statusType, returnedDate = "") {
  const type = clean(statusType).toUpperCase();
  if (FORWARD_TERMINAL.has(type)) return false;
  if ((type === "RT" || type === "RTO") && clean(returnedDate)) return false;
  return true;
}

/**
 * B109 — Selects due shipments for a future tracking cycle without calling Delhivery.
 * Mock AWBs are excluded. Scheduler mounting remains separate and disabled by default.
 */
export function selectDueTrackingShipments(rows = [], { nowMs = Date.now(), maxAgeMs = 15 * 60 * 1000 } = {}) {
  const due = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const awb = clean(row.awbNumber || row.awb_number || row.awb);
    if (!awb || awb.toUpperCase().startsWith("MOCK-")) continue;
    if (clean(row.bookingStatus || row.booking_status).toLowerCase() !== "booked") continue;
    if (!shouldPoll(row.statusType || row.provider_status_type || row.providerStatus, row.returnedDate || row.returned_date)) continue;
    const checkedAt = Date.parse(row.lastTrackedAt || row.last_tracked_at || row.updated_at || 0);
    if (Number.isFinite(checkedAt) && nowMs - checkedAt < maxAgeMs) continue;
    due.push(Object.freeze({
      awb,
      shipmentId: Number(row.id || row.shipmentId || 0) || null,
      statusType: clean(row.statusType || row.provider_status_type || ""),
      returnedDate: clean(row.returnedDate || row.returned_date || ""),
    }));
  }
  return Object.freeze(due.slice());
}

export async function acquireTrackingLock(query, owner, now = Date.now(), ttlMs = 120000) {
  const expires = new Date(now + ttlMs).toISOString().slice(0, 19).replace("T", " ");
  const current = new Date(now).toISOString().slice(0, 19).replace("T", " ");
  await query(
    `INSERT INTO delhivery_scheduler_lock (lock_name, owner_id, expires_at)
     VALUES ('delhivery-tracking', ?, ?)
     ON DUPLICATE KEY UPDATE
       owner_id = IF(expires_at <= ?, VALUES(owner_id), owner_id),
       expires_at = IF(expires_at <= ?, VALUES(expires_at), expires_at)`,
    [owner, expires, current, current]
  );
  const rows = await query("SELECT owner_id AS ownerId, expires_at AS expiresAt FROM delhivery_scheduler_lock WHERE lock_name = 'delhivery-tracking'");
  return rows[0]?.ownerId === owner;
}

export async function trackWaybills(waybills, options = {}) {
  const values = [...new Set((Array.isArray(waybills) ? waybills : []).map(clean).filter(Boolean))];
  if (values.length < 1 || values.length > MAX_WAYBILLS_PER_REQUEST) {
    throw Object.assign(new Error("Track between 1 and 50 confirmed AWBs."), { code: "TRACKING_LIMIT" });
  }
  const response = await delhiveryRequest({
    env: options.env,
    path: TRACKING_PATH,
    method: "GET",
    query: { waybill: values.join(",") },
    fetchImpl: options.fetchImpl,
  });
  return parseTrackingResponse(response.body);
}

export async function runTrackingCycle({ env = process.env, now = Date.now(), fetchImpl, query, due = [] } = {}) {
  const config = readDelhiveryConfig(env);
  const enabled = ["1", "true", "yes", "on"].includes(clean(env.DELHIVERY_TRACKING_ENABLED).toLowerCase());
  if (!enabled || !config.enabled || clean(env.NODE_ENV).toLowerCase() === "test" && env.DELHIVERY_TRACKING_TEST !== "1") {
    return { ran: false, reason: "disabled", rows: [] };
  }
  if (typeof query !== "function") return { ran: false, reason: "lock-required", rows: [] };
  const owner = clean(env.DELHIVERY_TRACKING_OWNER) || String(process.pid);
  const acquired = await acquireTrackingLock(query, owner, now);
  if (!acquired) return { ran: false, reason: "overlap", rows: [] };
  try {
    const batch = due.filter((item) => shouldPoll(item.statusType, item.returnedDate)).slice(0, Number(env.DELHIVERY_TRACKING_BATCH) || MAX_WAYBILLS_PER_REQUEST);
    if (!batch.length) return { ran: true, tracked: 0, rows: [], changesOrder: false };
    const rows = await trackWaybills(batch.map((item) => item.awb || item), { env, fetchImpl });
    return { ran: true, tracked: rows.length, rows, changesOrder: false };
  } finally {
    await releaseTrackingLock(query, owner);
  }
}

export async function releaseTrackingLock(query, owner) {
  const result = await query(
    "UPDATE delhivery_scheduler_lock SET expires_at = '1970-01-01 00:00:00' WHERE lock_name = 'delhivery-tracking' AND owner_id = ?",
    [owner]
  );
  return Number(result?.affectedRows || 0) === 1;
}
