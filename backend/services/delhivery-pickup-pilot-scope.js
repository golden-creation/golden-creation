/**
 * Server-authorized scope for the initial live pickup pilot.
 * One order number and one IST date come only from server environment.
 * Missing or invalid configuration refuses every live pickup.
 * There is no runtime switch that lifts this restriction.
 */
import { pickupHoldRefusal } from "./delhivery-pickup-eligibility.js";

/** Lifting the pilot restriction requires a reviewed source change. */
export const DELHIVERY_PICKUP_PILOT_RESTRICTION_ENABLED = true;
export const DELHIVERY_PICKUP_PILOT_ORDER_NUMBER_ENV = "DELHIVERY_PICKUP_PILOT_ORDER_NUMBER";
export const DELHIVERY_PICKUP_PILOT_DATE_ENV = "DELHIVERY_PICKUP_PILOT_DATE";

/** Test-only marker for multi-shipment coverage. It never opens the execution gate. */
export const ISOLATED_UNRESTRICTED_PICKUP = Symbol("isolated-unrestricted-delhivery-pickup");

const clean = (value) => (typeof value === "string" ? value.trim() : "");
const refuse = (code, message, configured = true) => ({ ok: false, configured, httpStatus: 403, code, message });

function isCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

export function readPickupPilotScope(env = process.env) {
  const rawOrder = env?.[DELHIVERY_PICKUP_PILOT_ORDER_NUMBER_ENV];
  const rawDate = env?.[DELHIVERY_PICKUP_PILOT_DATE_ENV];
  const orderNumber = clean(rawOrder);
  const pickupDate = clean(rawDate);
  const unset = (value) => value == null || (typeof value === "string" && !value.trim());
  if (unset(rawOrder) && unset(rawDate)) {
    return refuse("PICKUP_PILOT_SCOPE_REQUIRED", "Live pickup needs one server-authorized pilot order and date.", false);
  }
  if (!/^[A-Za-z0-9_-]{1,40}$/.test(orderNumber) || !isCalendarDate(pickupDate) || pickupHoldRefusal({ orderNumber })) {
    return refuse("PICKUP_PILOT_SCOPE_INVALID", "The server pilot authorization must name exactly one permitted order and one valid date.");
  }
  return { ok: true, configured: true, orderNumber, pickupDate };
}

/** shipments must be the rows verified by loadPickupEligibility. */
export function evaluatePickupPilotScope({ env = process.env, shipments = [], pickupDate, automatic = false } = {}) {
  if (DELHIVERY_PICKUP_PILOT_RESTRICTION_ENABLED !== true) return { ok: true, restricted: false };
  if (automatic) return refuse("PICKUP_PILOT_MANUAL_ONLY", "Automatic pickup is not allowed during the pickup pilot.");
  const scope = readPickupPilotScope(env);
  if (!scope.ok) return scope;
  const allowed = `The pickup pilot allows only order ${scope.orderNumber} on ${scope.pickupDate}.`;
  if (!Array.isArray(shipments) || shipments.length !== 1) return refuse("PICKUP_PILOT_SINGLE_SHIPMENT_REQUIRED", allowed);
  if (clean(shipments[0]?.orderNumber) !== scope.orderNumber) return refuse("PICKUP_PILOT_ORDER_NOT_AUTHORIZED", allowed);
  if (clean(pickupDate) !== scope.pickupDate) return refuse("PICKUP_PILOT_DATE_NOT_AUTHORIZED", allowed);
  return { ok: true, restricted: true, orderNumber: scope.orderNumber, pickupDate: scope.pickupDate };
}
