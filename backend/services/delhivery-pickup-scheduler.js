/**
 * Automatic pickup scheduler for future eligible packed shipments.
 * Reuses the existing guarded pickup flow. Default OFF.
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
  istPickupCalendarDate,
} from "./delhivery-pickup.js";

function clean(value) {
  return String(value ?? "").trim();
}

export function describeAutomaticPickupGate() {
  return Object.freeze({
    automaticPickupEnabled: DELHIVERY_AUTOMATIC_PICKUP_ENABLED === true,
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
  if (shipment.packed !== true && shipment.packingSaved !== true && shipment.packing_saved !== true) return false;
  if (!clean(shipment.manifestReference || shipment.manifest_reference)) return false;
  return true;
}

export function nextAutomaticPickupDate({ now = new Date(), occupiedDates = [] } = {}) {
  const today = istPickupCalendarDate(now);
  const occupied = new Set((Array.isArray(occupiedDates) ? occupiedDates : []).map(clean));
  for (let offset = 0; offset <= 7; offset += 1) {
    const candidate = addIstCalendarDays(today, offset);
    const window = assertPickupDateWindow(candidate, { now });
    if (window.ok && !occupied.has(candidate)) return candidate;
  }
  return "";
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

  const pickupDate = nextAutomaticPickupDate({
    now: deps.now,
    occupiedDates: deps.occupiedDates,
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

  const result = await deps.requestPickup({
    pickupDate,
    pickupTime: clean(deps.pickupTime) || "13:00:00",
    shipments: eligible,
    shipmentIds: eligible.map((row) => Number(row.id)).filter((id) => Number.isInteger(id) && id > 0),
    manifestReference: clean(eligible[0].manifestReference || eligible[0].manifest_reference),
  });

  return {
    started: true,
    scheduled: result?.ok === true ? 1 : 0,
    pickupDate,
    result,
    providerRequest: result?.providerRequest === true,
    retriedHeldPickup: false,
    modifiedOrder108: false,
    modifiedOrder106: false,
  };
}

export function startProductionDelhiveryPickupScheduler(deps = {}) {
  if (!isAutomaticPickupEnabled(deps.env || process.env)) {
    return { started: false, reason: "disabled", providerRequest: false };
  }
  return { started: false, reason: "held_claim_or_migration_required", providerRequest: false };
}
