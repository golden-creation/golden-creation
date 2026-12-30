import { delhiveryRequest, sanitizeProviderDetail } from "./delhivery-client.js";
import { labelEligibility } from "./delhivery-label.js";
import {
  DELHIVERY_AUTOMATIC_PICKUP_RUNTIME_ENABLED_ENV,
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
  DELHIVERY_PICKUP_GATE_CLOSED_ENV,
  DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV,
  describeControlledPickupGateClosure,
  evaluatePickupExecutionGates,
  isAutomaticPickupRuntimeEnabled,
  isPickupExecutionEnabled,
  isPickupGateClosed,
  isPickupRuntimeEnabled,
} from "./delhivery-pickup-execution-gate.js";

export const PICKUP_REQUEST_PATH = "/fm/request/new/";

export {
  DELHIVERY_AUTOMATIC_PICKUP_RUNTIME_ENABLED_ENV,
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
  DELHIVERY_PICKUP_GATE_CLOSED_ENV,
  DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV,
  describeControlledPickupGateClosure,
  evaluatePickupExecutionGates,
  isAutomaticPickupRuntimeEnabled,
  isPickupExecutionEnabled,
  isPickupGateClosed,
  isPickupRuntimeEnabled,
};

/** Historical production pickup attempt now on owner HOLD. */
export const DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE = "GC-MF-20261216T09250";
export const DELHIVERY_AUTHORIZED_PICKUP_SHIPMENT_ID = 4;
export const DELHIVERY_AUTHORIZED_PICKUP_ORDER_NUMBER = "108";
export const DELHIVERY_AUTHORIZED_PICKUP_AWB = "48351010003194";
export const DELHIVERY_AUTHORIZED_PICKUP_DATE = "2026-12-17";
export const DELHIVERY_AUTHORIZED_PICKUP_TIME = "12:00:00";
export const DELHIVERY_AUTHORIZED_PICKUP_PACKAGE_COUNT = 1;
export const DELHIVERY_AUTHORIZED_PICKUP_TIMEZONE = "Asia/Kolkata";
export const DELHIVERY_HELD_PICKUP_REQUEST_ID = 1;
export const DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE = "PU-1797419946890-1";
export const DELHIVERY_BLOCKED_PICKUP_ORDER_NUMBERS = Object.freeze(["106"]);
export const DELHIVERY_HELD_PICKUP_ORDER_NUMBERS = Object.freeze([DELHIVERY_AUTHORIZED_PICKUP_ORDER_NUMBER]);
export const DELHIVERY_HELD_PICKUP_AWBS = Object.freeze([DELHIVERY_AUTHORIZED_PICKUP_AWB]);

/** Explicit fake-only marker. Request bodies cannot contain this symbol. */
export const ISOLATED_FAKE_PICKUP = Symbol("isolated-fake-delhivery-pickup");

/**
 * Documented Delhivery pickup contract used by the guarded execution path.
 * Fields match buildPickupRequest / PICKUP_REQUEST_PATH only.
 * pickup_date / pickup_time are IST facility wall-clock values (not UTC).
 */
export const DELHIVERY_PICKUP_CONTRACT = Object.freeze({
  path: PICKUP_REQUEST_PATH,
  method: "POST",
  fields: Object.freeze(["pickup_location", "pickup_date", "pickup_time", "expected_package_count"]),
  responseReferenceField: "pickup_id",
  retry: false,
  timezone: DELHIVERY_AUTHORIZED_PICKUP_TIMEZONE,
  uniqueness: "facility_ist_date",
  uniquenessFields: Object.freeze(["pickup_location", "pickup_date"]),
  maxDaysAhead: 7,
});

/**
 * Staging evidence: a later-date pickup succeeded while an earlier warehouse
 * request remained open. Same facility and same date with a different time
 * was rejected as a duplicate. Automatic pickup stays OFF until separately enabled.
 */
export const DELHIVERY_PICKUP_LATER_DATE_WHILE_UNRESOLVED_VERIFIED = true;

/**
 * Automatic pickup scheduler source. Prepared for later activation.
 * Also requires its own runtime flag and effective pickup execution.
 */
export const DELHIVERY_AUTOMATIC_PICKUP_ENABLED = true;

export const DELHIVERY_PICKUP_ACTIVE_CLAIM_STATUSES = Object.freeze([
  "requested",
  "reconciliation_required",
]);
export const DELHIVERY_PICKUP_KNOWN_CLAIM_STATUSES = Object.freeze([
  "requested",
  "reconciliation_required",
  "failed",
  "resolved_absent",
]);
export const DELHIVERY_PICKUP_CLAIM_SCOPE_COLUMN = "active_facility_date_key";
export const DELHIVERY_PICKUP_CLAIM_SCOPE_INDEX = "uq_delhivery_pickup_active_facility_date";
export const DELHIVERY_PICKUP_LEGACY_LOCATION_INDEX = "uq_delhivery_pickup_active_location";

function clean(value) {
  return String(value ?? "").trim();
}

function orderNumberFor(shipment = {}) {
  return clean(shipment.orderNumber || shipment.order_number);
}

function awbFor(shipment = {}) {
  return clean(shipment.awbNumber || shipment.awb_number);
}

export function istPickupCalendarDate(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: DELHIVERY_AUTHORIZED_PICKUP_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now instanceof Date ? now : new Date(now));
}

export function addIstCalendarDays(isoDate, days) {
  const date = normalizePickupClaimDate(isoDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  const utc = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(utc)) return "";
  return new Date(utc + Number(days) * 86400000).toISOString().slice(0, 10);
}

/**
 * Official pickup FAQ: date cannot be in the past and cannot be more than
 * 7 days from the creation date. Today in IST is allowed.
 */
export function assertPickupDateWindow(pickupDate, { now = new Date() } = {}) {
  const date = normalizePickupClaimDate(pickupDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    return { ok: false, code: "PICKUP_DATE_INVALID", message: "Pickup date must be YYYY-MM-DD." };
  }
  const today = istPickupCalendarDate(now);
  if (date < today) {
    return { ok: false, code: "PICKUP_DATE_PAST", message: "Pickup date cannot be in the past." };
  }
  const latest = addIstCalendarDays(today, DELHIVERY_PICKUP_CONTRACT.maxDaysAhead);
  if (date > latest) {
    return {
      ok: false,
      code: "PICKUP_DATE_TOO_FAR",
      message: "Pickup date should not be more than 7 days from pickup creation date.",
    };
  }
  return { ok: true, pickupDate: date, today, latest };
}

export function normalizePickupClaimDate(value) {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  const text = clean(value);
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) return text.slice(0, 10);
  return text;
}

export function buildActivePickupFacilityDateKey(pickupLocation, pickupDate) {
  const location = clean(pickupLocation);
  const date = normalizePickupClaimDate(pickupDate);
  if (!location || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  return `${location}|${date}`;
}

/**
 * Local claim uniqueness follows the documented Delhivery warehouse+day rule.
 * pickup_time remains a required request field and is not part of the claim key.
 */
export function assertPickupFacilityDateClaimScope(input = {}) {
  const pickupLocation = clean(input.pickupLocation);
  const pickupDate = normalizePickupClaimDate(input.pickupDate);
  if (!pickupLocation) {
    return {
      ok: false,
      code: "PICKUP_LOCATION_MISSING",
      message: "An approved pickup location is required.",
    };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(pickupDate) || Number.isNaN(Date.parse(`${pickupDate}T00:00:00Z`))) {
    return {
      ok: false,
      code: "PICKUP_DATE_INVALID",
      message: "Pickup date must be YYYY-MM-DD.",
    };
  }
  return {
    ok: true,
    pickupLocation,
    pickupDate,
    claimKey: buildActivePickupFacilityDateKey(pickupLocation, pickupDate),
    uniqueness: DELHIVERY_PICKUP_CONTRACT.uniqueness,
  };
}

/**
 * Server-owned pickup scope for future eligible orders. Request bodies cannot
 * override held historical orders, blocked order 106, booked/AWB requirements,
 * or the documented pickup date/time/count contract.
 */
export function assertControlledPickupActivationScope(input = {}) {
  const manifestReference = clean(input.manifestReference);
  const pickupDate = clean(input.pickupDate);
  const pickupTime = clean(input.pickupTime);
  const ids = Array.isArray(input.shipmentIds)
    ? input.shipmentIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
    : [];
  const shipments = Array.isArray(input.shipments) ? input.shipments : [];

  if (!manifestReference) {
    return {
      ok: false,
      code: "PICKUP_MANIFEST_REQUIRED",
      message: "A saved internal manifest reference is required before pickup.",
    };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(pickupDate) || Number.isNaN(Date.parse(`${pickupDate}T00:00:00Z`))) {
    return {
      ok: false,
      code: "PICKUP_DATE_INVALID",
      message: "Pickup date must be YYYY-MM-DD.",
    };
  }
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(pickupTime)) {
    return {
      ok: false,
      code: "PICKUP_TIME_INVALID",
      message: "Pickup time must be HH:MM:SS.",
    };
  }
  if (!ids.length || ids.length > 50 || new Set(ids).size !== ids.length) {
    return {
      ok: false,
      code: "PICKUP_SHIPMENT_NOT_AUTHORIZED",
      message: "Select one or more unique booked shipments for pickup.",
    };
  }
  if (shipments.length && shipments.length !== ids.length) {
    return {
      ok: false,
      code: "PICKUP_SHIPMENT_NOT_AUTHORIZED",
      message: "Selected shipment details must match the requested pickup count.",
    };
  }
  for (const shipment of shipments) {
    const id = Number(shipment.id);
    if (!ids.includes(id)) {
      return {
        ok: false,
        code: "PICKUP_SHIPMENT_NOT_AUTHORIZED",
        message: "Selected shipment details do not match the requested pickup shipments.",
      };
    }
    const orderNumber = orderNumberFor(shipment);
    if (DELHIVERY_BLOCKED_PICKUP_ORDER_NUMBERS.includes(orderNumber)) {
      return { ok: false, code: "ORDER_106_BLOCKED", message: "Order 106 remains independently blocked." };
    }
    if (DELHIVERY_HELD_PICKUP_ORDER_NUMBERS.includes(orderNumber) || DELHIVERY_HELD_PICKUP_AWBS.includes(awbFor(shipment))) {
      return {
        ok: false,
        code: "PICKUP_HISTORICAL_HOLD",
        message: "Order 108 and its unresolved pickup claim are on HOLD and cannot be retried, released, rebooked, cancelled, or modified.",
      };
    }
    if (clean(shipment.bookingStatus || shipment.booking_status) !== "booked" || !awbFor(shipment) || awbFor(shipment).startsWith("MOCK-")) {
      return {
        ok: false,
        code: "PICKUP_INELIGIBLE",
        message: "Pickup requires a booked shipment with a persisted real AWB.",
      };
    }
  }
  return {
    ok: true,
    enforced: true,
    sourceGateEnabled: DELHIVERY_PICKUP_EXECUTION_ENABLED === true,
    timezone: DELHIVERY_AUTHORIZED_PICKUP_TIMEZONE,
    manifestReference,
    pickupDate,
    pickupTime,
    packageCount: ids.length,
  };
}

export function isAutomaticPickupEnabled(env = process.env) {
  if (DELHIVERY_AUTOMATIC_PICKUP_ENABLED !== true) return false;
  if (DELHIVERY_PICKUP_LATER_DATE_WHILE_UNRESOLVED_VERIFIED !== true) return false;
  if (isAutomaticPickupRuntimeEnabled(env) !== true) return false;
  return isPickupExecutionEnabled(env);
}

export function buildPickupRequest(input = {}) {
  const location = clean(input.pickupLocation);
  const date = clean(input.pickupDate);
  const time = clean(input.pickupTime);
  const count = Number(input.expectedPackageCount);
  if (!location) throw Object.assign(new Error("An approved pickup location is required."), { code: "PICKUP_LOCATION_MISSING" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) {
    throw Object.assign(new Error("Pickup date must be YYYY-MM-DD."), { code: "PICKUP_DATE_INVALID" });
  }
  const window = assertPickupDateWindow(date, { now: input.now });
  if (!window.ok) throw Object.assign(new Error(window.message), { code: window.code });
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(time)) {
    throw Object.assign(new Error("Pickup time must be HH:MM:SS."), { code: "PICKUP_TIME_INVALID" });
  }
  if (!Number.isInteger(count) || count < 1) throw Object.assign(new Error("Expected package count must be a positive whole number."), { code: "PICKUP_COUNT_INVALID" });
  const shipments = Array.isArray(input.shipments) ? input.shipments : [];
  if (shipments.length !== count) throw Object.assign(new Error("Expected package count must match the selected shipments."), { code: "PICKUP_COUNT_MISMATCH" });
  for (const shipment of shipments) {
    const decision = labelEligibility(shipment);
    if (!decision.eligible) throw Object.assign(new Error(decision.blocks[0]), { code: "PICKUP_INELIGIBLE" });
    if (clean(shipment.pickupLocation) !== location) throw Object.assign(new Error("Selected shipments must use the pickup location."), { code: "PICKUP_LOCATION_MISMATCH" });
  }
  if (input.activeRequest) throw Object.assign(new Error("An open pickup request must be resolved first."), { code: "PICKUP_DUPLICATE" });
  return {
    pickup_location: location,
    pickup_date: date,
    pickup_time: time,
    expected_package_count: count,
  };
}

function pickupDuplicateMessage(body) {
  return [body?.error?.message, typeof body?.error === "string" ? body.error : "", body?.message, body?.remark, body?.rmk]
    .map(clean).join(" ").toLowerCase();
}

const flagIs = (value, expected) => value === expected || clean(value).toLowerCase() === String(expected);

export function isDuplicatePickupResponse(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return false;
  if (flagIs(body.pr_exist, true)) return true;
  if (Number(body?.error?.code) === 669) return true;
  if (/pickup request (?:already|for .* already) exist/.test(pickupDuplicateMessage(body))) return true;
  return flagIs(body.success, false) && Boolean(clean(body.pickup_id));
}

function isDuplicatePickupDetail(detail) {
  return /pickup request (?:already|for .* already) exist|"pr_exist"\s*:\s*"?true/i.test(clean(detail));
}

export function classifyPickupResponse(body) {
  if (isDuplicatePickupResponse(body)) {
    return {
      outcome: "duplicate",
      providerReference: "",
      existingPickupId: clean(body?.pickup_id),
      created: false,
      errorCode: "PICKUP_DUPLICATE",
    };
  }
  const scalar = typeof body?.pickup_id === "string" || typeof body?.pickup_id === "number";
  const reference = scalar ? clean(body.pickup_id) : "";
  if (body && typeof body === "object" && /^[A-Za-z0-9_-]{1,80}$/.test(reference) && reference !== "0"
    && !flagIs(body.success, false) && !flagIs(body.status, false) && !body.error) {
    return { outcome: "requested", providerReference: reference, created: true };
  }
  return { outcome: "reconciliation_required", providerReference: "", errorCode: "PICKUP_RESPONSE_AMBIGUOUS" };
}

/**
 * Validates and materializes a pickup payload without provider submission.
 */
export function prepareLocalPickupRequest(input = {}, options = {}) {
  const payload = buildPickupRequest(input);
  const executionEnabled = isPickupExecutionEnabled(options.env || process.env);
  return {
    ok: true,
    payload,
    executionEnabled,
    providerRequest: false,
    submitted: false,
    changesOrder: false,
    pickedUp: false,
    code: executionEnabled ? "" : "PICKUP_EXECUTION_DISABLED",
  };
}

function pickupExecutionAuthorized(options = {}) {
  if (options.isolatedFakePickup === ISOLATED_FAKE_PICKUP) return true;
  return isPickupExecutionEnabled(options.env || process.env);
}

/**
 * Guarded pickup execution against the documented `/fm/request/new/` contract.
 * Disabled by default. Isolated fake tests may authorize via ISOLATED_FAKE_PICKUP.
 * Never retries. Ambiguous responses require reconciliation.
 */
/** Compact attempt error_code for DB (VARCHAR 80). Never includes tokens or raw bodies. */
export function formatPickupAttemptErrorCode(error = {}) {
  const code = clean(error?.code) || "DELHIVERY_REQUEST_FAILED";
  const status = Number(error?.statusCode);
  if (Number.isInteger(status) && status > 0) {
    return `${code}:HTTP_${status}`.slice(0, 80);
  }
  return code.slice(0, 80);
}

export async function createPickupRequest(input, options = {}) {
  const prepared = prepareLocalPickupRequest(input, { env: options.env });
  if (!pickupExecutionAuthorized(options)) {
    return {
      outcome: "not_sent",
      requests: 0,
      payload: prepared.payload,
      errorCode: "PICKUP_EXECUTION_DISABLED",
      changesOrder: false,
      pickedUp: false,
      providerRequest: false,
      contract: DELHIVERY_PICKUP_CONTRACT,
    };
  }
  let calls = 0;
  let dispatched = false;
  try {
    // Documented contract: JSON POST /fm/request/new/ with the four pickup fields.
    const response = await delhiveryRequest({
      env: options.env,
      path: DELHIVERY_PICKUP_CONTRACT.path,
      method: DELHIVERY_PICKUP_CONTRACT.method,
      body: prepared.payload,
      retry: false,
      fetchImpl: async (...args) => {
        calls += 1;
        if (!options.fetchImpl) throw Object.assign(new Error("Live pickup creation is not available."), { code: "DELHIVERY_LIVE_BLOCKED" });
        dispatched = true;
        return options.fetchImpl(...args);
      },
    });
    const classified = classifyPickupResponse(response.body);
    return {
      ...classified,
      requests: calls,
      payload: prepared.payload,
      httpStatus: Number(response.status) || 0,
      providerDetail: "",
      changesOrder: false,
      pickedUp: false,
      providerRequest: true,
      retried: false,
      contract: DELHIVERY_PICKUP_CONTRACT,
    };
  } catch (error) {
    const code = error?.code || "DELHIVERY_REQUEST_FAILED";
    const errorCode = formatPickupAttemptErrorCode(error);
    const providerDetail = sanitizeProviderDetail(error?.providerDetail, [], 240);
    // Once the transport has been invoked the outcome is unknown, so the claim is kept.
    if (!dispatched && ["DELHIVERY_DISABLED", "DELHIVERY_TOKEN_MISSING", "DELHIVERY_LIVE_BLOCKED", "PICKUP_EXECUTION_DISABLED"].includes(code)) {
      return {
        outcome: "not_sent",
        requests: calls,
        payload: prepared.payload,
        errorCode,
        httpStatus: Number(error?.statusCode) || 0,
        providerDetail,
        changesOrder: false,
        pickedUp: false,
        providerRequest: false,
        retried: false,
        contract: DELHIVERY_PICKUP_CONTRACT,
      };
    }
    return {
      outcome: isDuplicatePickupDetail(providerDetail) ? "duplicate" : "reconciliation_required",
      requests: calls,
      payload: prepared.payload,
      errorCode: isDuplicatePickupDetail(providerDetail) ? "PICKUP_DUPLICATE" : errorCode,
      httpStatus: Number(error?.statusCode) || 0,
      providerDetail,
      changesOrder: false,
      pickedUp: false,
      providerRequest: calls > 0,
      retried: false,
      contract: DELHIVERY_PICKUP_CONTRACT,
    };
  }
}
