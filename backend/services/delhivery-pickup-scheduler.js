/**
 * Automatic pickup scheduler for future eligible packed shipments.
 * Reuses the existing guarded pickup flow. Default OFF until both
 * DELHIVERY_AUTOMATIC_PICKUP_RUNTIME_ENABLED and DELHIVERY_PICKUP_RUNTIME_ENABLED are ON.
 * Never retries, releases, or modifies held order 108 / request PU-1797419946890-1.
 * Order 106 stays blocked.
 */

import {
  DELHIVERY_AUTOMATIC_PICKUP_ENABLED,
  DELHIVERY_BLOCKED_PICKUP_ORDER_NUMBERS,
  DELHIVERY_HELD_PICKUP_AWBS,
  DELHIVERY_HELD_PICKUP_ORDER_NUMBERS,
  DELHIVERY_PICKUP_LATER_DATE_WHILE_UNRESOLVED_VERIFIED,
  addIstCalendarDays,
  assertPickupDateWindow,
  isAutomaticPickupEnabled,
  isAutomaticPickupRuntimeEnabled,
  istPickupCalendarDate,
} from "./delhivery-pickup.js";
import {
  buildProductionPickupRequestDeps,
  runAdminDelhiveryPickup,
} from "./delhivery-admin-pickup-flow.js";
import { loadPickupEligibility } from "./delhivery-pickup-eligibility.js";

function clean(value) {
  return String(value ?? "").trim();
}

export const DELHIVERY_AUTOMATIC_PICKUP_INTERVAL_MS = 15 * 60 * 1000;
export const DELHIVERY_AUTOMATIC_PICKUP_TIME = "13:00:00";

export function describeAutomaticPickupGate(env = process.env) {
  return Object.freeze({
    automaticPickupSourceEnabled: DELHIVERY_AUTOMATIC_PICKUP_ENABLED === true,
    automaticPickupRuntimeEnabled: isAutomaticPickupRuntimeEnabled(env) === true,
    automaticPickupEnabled: isAutomaticPickupEnabled(env) === true,
    laterDateWhileUnresolvedVerified: DELHIVERY_PICKUP_LATER_DATE_WHILE_UNRESOLVED_VERIFIED === true,
    executionRequired: true,
  });
}

export function isEligibleAutomaticPickupShipment(shipment = {}) {
  const orderNumber = clean(shipment.orderNumber || shipment.order_number);
  const awb = clean(shipment.awbNumber || shipment.awb_number);
  if (DELHIVERY_BLOCKED_PICKUP_ORDER_NUMBERS.includes(orderNumber)) return false;
  if (DELHIVERY_HELD_PICKUP_ORDER_NUMBERS.includes(orderNumber) || DELHIVERY_HELD_PICKUP_AWBS.includes(awb)) return false;
  if (clean(shipment.bookingStatus || shipment.booking_status) !== "booked") return false;
  if (!awb || awb.startsWith("MOCK-")) return false;
  if (shipment.packed !== true && shipment.packingSaved !== true && shipment.packing_saved !== true
    && !(Number(shipment.packedWeightGrams || shipment.packed_weight_grams) > 0)) return false;
  if (!clean(shipment.manifestReference || shipment.manifest_reference)) return false;
  return true;
}

// mysql2 returns DATE columns as local-midnight Date objects.
function occupiedDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const pad = (part) => String(part).padStart(2, "0");
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  return clean(value).slice(0, 10);
}

function istClock(now) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).format(now instanceof Date ? now : new Date(now));
}

export function nextAutomaticPickupDate({ now = new Date(), occupiedDates = [], pickupTime = DELHIVERY_AUTOMATIC_PICKUP_TIME } = {}) {
  const today = istPickupCalendarDate(now);
  const occupied = new Set((Array.isArray(occupiedDates) ? occupiedDates : []).map(occupiedDate));
  const firstOffset = istClock(now) >= pickupTime ? 1 : 0;
  for (let offset = firstOffset; offset <= 7; offset += 1) {
    const candidate = addIstCalendarDays(today, offset);
    const window = assertPickupDateWindow(candidate, { now });
    if (window.ok && !occupied.has(candidate)) return candidate;
  }
  return "";
}

export async function loadOccupiedPickupDates(query, pickupLocation) {
  if (typeof query !== "function" || !clean(pickupLocation)) return [];
  const rows = await query(
    `SELECT pickup_date AS pickupDate
       FROM delhivery_pickup_requests
      WHERE pickup_location = ?
        AND request_status IN ('requested', 'reconciliation_required')`,
    [clean(pickupLocation)]
  );
  return (Array.isArray(rows) ? rows : [])
    .map((row) => occupiedDate(row.pickupDate || row.pickup_date))
    .filter(Boolean);
}

export async function loadEligibleAutomaticPickupShipments(query, { verifyEligibility = false } = {}) {
  if (typeof query !== "function") return [];
  const rows = await query(
    `SELECT s.id, s.order_id AS orderId, s.order_number AS orderNumber, s.awb_number AS awbNumber,
            s.booking_status AS bookingStatus, s.pickup_location AS pickupLocation,
            s.packed_weight_grams AS packedWeightGrams
       FROM delhivery_shipments s
      WHERE s.booking_status = 'booked'
        AND s.awb_number IS NOT NULL
        AND s.awb_number <> ''
        AND s.packed_weight_grams IS NOT NULL
        AND s.packed_weight_grams > 0
        AND NOT EXISTS (
          SELECT 1
            FROM delhivery_pickup_shipments ps
            JOIN delhivery_pickup_requests pr ON pr.id = ps.pickup_request_id
           WHERE ps.shipment_id = s.id
             AND pr.request_status IN ('requested', 'reconciliation_required')
        )
      ORDER BY s.id ASC`
  );
  const linked = [];
  for (const row of Array.isArray(rows) ? rows : []) {
    const manifests = await query(
      `SELECT man.manifest_reference AS manifestReference
         FROM delhivery_manifest_entries e
         JOIN delhivery_manifests man ON man.id = e.manifest_id
        WHERE e.shipment_id = ?
          AND e.entry_status = 'active'
        ORDER BY man.id DESC
        LIMIT 1`,
      [Number(row.id)]
    );
    const manifestReference = clean(manifests?.[0]?.manifestReference || row.manifestReference);
    const shipment = { ...row, manifestReference, packingSaved: Number(row.packedWeightGrams) > 0 };
    if (!isEligibleAutomaticPickupShipment(shipment)) continue;
    if (verifyEligibility) {
      // One ineligible shipment must not stall the whole batch.
      const decision = await loadPickupEligibility(query, { shipments: [shipment], manifestReference, pickupLocation: shipment.pickupLocation });
      if (!decision.ok) continue;
    }
    linked.push(shipment);
  }
  return linked;
}

export async function runAutomaticPickupCycle(deps = {}) {
  const env = deps.env || process.env;
  const isolated = deps.isolatedFake === true;
  if (!isolated && !isAutomaticPickupEnabled(env)) {
    return {
      started: false,
      skipped: true,
      code: "AUTOMATIC_PICKUP_DISABLED",
      providerRequest: false,
      retriedHeldPickup: false,
      modifiedOrder108: false,
      modifiedOrder106: false,
    };
  }
  if (DELHIVERY_PICKUP_LATER_DATE_WHILE_UNRESOLVED_VERIFIED !== true && deps.heldPickupOpen !== false) {
    return {
      started: false,
      skipped: true,
      code: "PICKUP_LATER_DATE_UNVERIFIED",
      providerRequest: false,
      retriedHeldPickup: false,
      modifiedOrder108: false,
      modifiedOrder106: false,
    };
  }
  if (typeof deps.loadEligibleShipments !== "function" || typeof deps.requestPickup !== "function") {
    return {
      started: false,
      skipped: true,
      code: "AUTOMATIC_PICKUP_DEPS_REQUIRED",
      providerRequest: false,
    };
  }

  const loaded = await deps.loadEligibleShipments();
  const eligible = (Array.isArray(loaded) ? loaded : []).filter(isEligibleAutomaticPickupShipment);
  if (!eligible.length) {
    return {
      started: true,
      scheduled: 0,
      skipped: true,
      code: "NO_ELIGIBLE_PACKED_SHIPMENTS",
      providerRequest: false,
      retriedHeldPickup: false,
    };
  }

  const occupiedDates = Array.isArray(deps.occupiedDates)
    ? deps.occupiedDates
    : (typeof deps.loadOccupiedDates === "function" ? await deps.loadOccupiedDates() : []);
  const pickupDate = nextAutomaticPickupDate({
    now: deps.now,
    occupiedDates,
    pickupTime: clean(deps.pickupTime) || DELHIVERY_AUTOMATIC_PICKUP_TIME,
  });
  if (!pickupDate) {
    return {
      started: true,
      scheduled: 0,
      skipped: true,
      code: "PICKUP_DATE_UNAVAILABLE",
      providerRequest: false,
    };
  }

  const sameDate = eligible.filter((row) => clean(row.manifestReference || row.manifest_reference));
  const manifestReference = clean(sameDate[0]?.manifestReference || sameDate[0]?.manifest_reference);
  const batch = sameDate.filter((row) => clean(row.manifestReference || row.manifest_reference) === manifestReference).slice(0, 50);
  const result = await deps.requestPickup({
    pickupDate,
    pickupTime: clean(deps.pickupTime) || DELHIVERY_AUTOMATIC_PICKUP_TIME,
    shipments: batch,
    shipmentIds: batch.map((row) => Number(row.id)).filter((id) => Number.isInteger(id) && id > 0),
    manifestReference,
    pickupLocation: clean(deps.pickupLocation || batch[0]?.pickupLocation || batch[0]?.pickup_location),
  });

  return {
    started: true,
    scheduled: result?.ok === true || result?.httpStatus === 201 ? 1 : 0,
    pickupDate,
    result,
    providerRequest: result?.providerRequest === true || result?.body?.providerRequest === true,
    retriedHeldPickup: false,
    modifiedOrder108: false,
    modifiedOrder106: false,
  };
}

let activeTimer = null;
let tickInFlight = false;

export function startProductionDelhiveryPickupScheduler(deps = {}) {
  const env = deps.env || process.env;
  if (!isAutomaticPickupEnabled(env) && deps.isolatedFake !== true) {
    return { started: false, reason: "disabled", providerRequest: false };
  }
  if (typeof deps.query !== "function" || typeof deps.runTransaction !== "function") {
    return { started: false, reason: "deps_required", providerRequest: false };
  }
  if (activeTimer) {
    return { started: false, reason: "already_running", providerRequest: false };
  }

  const intervalMs = Math.max(60_000, Number(deps.intervalMs) || DELHIVERY_AUTOMATIC_PICKUP_INTERVAL_MS);
  const tick = async () => {
    if (tickInFlight) return;
    tickInFlight = true;
    try {
      const pickupLocation = clean(deps.pickupLocation);
      await runAutomaticPickupCycle({
        env,
        isolatedFake: deps.isolatedFake === true,
        now: typeof deps.now === "function" ? deps.now() : deps.now,
        pickupLocation,
        pickupTime: deps.pickupTime,
        loadEligibleShipments: () => loadEligibleAutomaticPickupShipments(deps.query, { verifyEligibility: true }),
        loadOccupiedDates: () => loadOccupiedPickupDates(deps.query, pickupLocation),
        requestPickup: async (body) => {
          const pickupDeps = buildProductionPickupRequestDeps({
            env,
            query: deps.query,
            runTransaction: deps.runTransaction,
            providerTransport: deps.providerTransport,
            readConfig: deps.readConfig || (() => ({ pickupLocation })),
            isolatedFakePickup: deps.isolatedFakePickup,
            automaticPickup: true,
          });
          return runAdminDelhiveryPickup({
            admin: deps.admin || { id: 1, role: "operations", permissions: ["shipping"] },
            body,
          }, pickupDeps);
        },
      });
    } catch (error) {
      if (typeof deps.onError === "function") deps.onError(error);
    } finally {
      tickInFlight = false;
    }
  };

  activeTimer = setInterval(() => {
    void tick();
  }, intervalMs);
  if (typeof activeTimer.unref === "function") activeTimer.unref();
  return {
    started: true,
    reason: "",
    intervalMs,
    providerRequest: false,
    stop: stopProductionDelhiveryPickupScheduler,
  };
}

export function stopProductionDelhiveryPickupScheduler() {
  if (!activeTimer) return { stopped: false, reason: "not_running" };
  clearInterval(activeTimer);
  activeTimer = null;
  tickInFlight = false;
  return { stopped: true, reason: "" };
}
