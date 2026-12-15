import { delhiveryRequest } from "./delhivery-client.js";
import { labelEligibility } from "./delhivery-label.js";

export const PICKUP_REQUEST_PATH = "/fm/request/new/";

/** Live provider pickup submission. Remains false until separate owner approval. */
export const DELHIVERY_PICKUP_EXECUTION_ENABLED = false;

/** Explicit fake-only marker. Request bodies cannot contain this symbol. */
export const ISOLATED_FAKE_PICKUP = Symbol("isolated-fake-delhivery-pickup");

/**
 * Documented Delhivery pickup contract used by the guarded execution path.
 * Fields match buildPickupRequest / PICKUP_REQUEST_PATH only.
 */
export const DELHIVERY_PICKUP_CONTRACT = Object.freeze({
  path: PICKUP_REQUEST_PATH,
  method: "POST",
  fields: Object.freeze(["pickup_location", "pickup_date", "pickup_time", "expected_package_count"]),
  responseReferenceField: "pickup_id",
  retry: false,
});

function clean(value) {
  return String(value ?? "").trim();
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

export function classifyPickupResponse(body) {
  const reference = clean(body?.pickup_id);
  if (body && typeof body === "object" && reference) return { outcome: "requested", providerReference: reference };
  return { outcome: "reconciliation_required", providerReference: "", errorCode: "PICKUP_RESPONSE_AMBIGUOUS" };
}

/**
 * Validates and materializes a pickup payload without provider submission.
 */
export function prepareLocalPickupRequest(input = {}) {
  const payload = buildPickupRequest(input);
  return {
    ok: true,
    payload,
    executionEnabled: DELHIVERY_PICKUP_EXECUTION_ENABLED === true,
    providerRequest: false,
    submitted: false,
    changesOrder: false,
    pickedUp: false,
    code: DELHIVERY_PICKUP_EXECUTION_ENABLED === true ? "" : "PICKUP_EXECUTION_DISABLED",
  };
}

function pickupExecutionAuthorized(options = {}) {
  if (options.isolatedFakePickup === ISOLATED_FAKE_PICKUP) return true;
  return DELHIVERY_PICKUP_EXECUTION_ENABLED === true;
}

/**
 * Guarded pickup execution against the documented `/fm/request/new/` contract.
 * Disabled by default. Isolated fake tests may authorize via ISOLATED_FAKE_PICKUP.
 * Never retries. Ambiguous responses require reconciliation.
 */
export async function createPickupRequest(input, options = {}) {
  const prepared = prepareLocalPickupRequest(input);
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
  try {
    const response = await delhiveryRequest({
      env: options.env,
      path: DELHIVERY_PICKUP_CONTRACT.path,
      method: DELHIVERY_PICKUP_CONTRACT.method,
      body: prepared.payload,
      retry: false,
      fetchImpl: async (...args) => {
        calls += 1;
        if (!options.fetchImpl) throw Object.assign(new Error("Live pickup creation is not available."), { code: "DELHIVERY_LIVE_BLOCKED" });
        return options.fetchImpl(...args);
      },
    });
    const classified = classifyPickupResponse(response.body);
    return {
      ...classified,
      requests: calls,
      payload: prepared.payload,
      changesOrder: false,
      pickedUp: false,
      providerRequest: true,
      retried: false,
      contract: DELHIVERY_PICKUP_CONTRACT,
    };
  } catch (error) {
    const code = error?.code || "DELHIVERY_REQUEST_FAILED";
    if (["DELHIVERY_DISABLED", "DELHIVERY_TOKEN_MISSING", "DELHIVERY_LIVE_BLOCKED", "PICKUP_EXECUTION_DISABLED"].includes(code)) {
      return {
        outcome: "not_sent",
        requests: calls,
        payload: prepared.payload,
        errorCode: code,
        changesOrder: false,
        pickedUp: false,
        providerRequest: false,
        retried: false,
        contract: DELHIVERY_PICKUP_CONTRACT,
      };
    }
    return {
      outcome: "reconciliation_required",
      requests: calls,
      payload: prepared.payload,
      errorCode: code,
      changesOrder: false,
      pickedUp: false,
      providerRequest: calls > 0,
      retried: false,
      contract: DELHIVERY_PICKUP_CONTRACT,
    };
  }
}
