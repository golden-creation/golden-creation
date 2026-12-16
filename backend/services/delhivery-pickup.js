import { delhiveryRequest, sanitizeProviderDetail } from "./delhivery-client.js";
import { labelEligibility } from "./delhivery-label.js";

export const PICKUP_REQUEST_PATH = "/fm/request/new/";

/**
 * Controlled production pickup activation (STEP 29-F61 / F66).
 * Closed after production request id 1 returned DELHIVERY_REQUEST_FAILED.
 * Immediate closure remains available via DELHIVERY_PICKUP_GATE_CLOSED=true.
 * Request bodies cannot widen the authorized scope or reopen this flag.
 */
export const DELHIVERY_PICKUP_EXECUTION_ENABLED = false;

/** Env kill-switch. When true/1/yes, pickup execution is closed even if the source flag is open. */
export const DELHIVERY_PICKUP_GATE_CLOSED_ENV = "DELHIVERY_PICKUP_GATE_CLOSED";

/** Exact production activation target. Request bodies cannot change these values. */
export const DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE = "GC-MF-20261216T09250";
export const DELHIVERY_AUTHORIZED_PICKUP_SHIPMENT_ID = 4;
export const DELHIVERY_AUTHORIZED_PICKUP_ORDER_NUMBER = "108";
export const DELHIVERY_AUTHORIZED_PICKUP_AWB = "48351010003194";
/** IST wall-clock date/time for Delhivery `/fm/request/new/` — no UTC conversion. */
export const DELHIVERY_AUTHORIZED_PICKUP_DATE = "2026-12-17";
export const DELHIVERY_AUTHORIZED_PICKUP_TIME = "12:00:00";
export const DELHIVERY_AUTHORIZED_PICKUP_PACKAGE_COUNT = 1;
export const DELHIVERY_AUTHORIZED_PICKUP_TIMEZONE = "Asia/Kolkata";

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
});

function clean(value) {
  return String(value ?? "").trim();
}

/**
 * Server-owned activation scope. Bodies and deps cannot enlarge it.
 * Always validates the frozen authorized target so injected execution paths cannot widen scope
 * even while the source gate is closed.
 */
export function assertControlledPickupActivationScope(input = {}) {
  const manifestReference = clean(input.manifestReference);
  const pickupDate = clean(input.pickupDate);
  const pickupTime = clean(input.pickupTime);
  const ids = Array.isArray(input.shipmentIds)
    ? input.shipmentIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
    : [];
  const shipments = Array.isArray(input.shipments) ? input.shipments : [];

  if (manifestReference !== DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE) {
    return {
      ok: false,
      code: "PICKUP_MANIFEST_NOT_AUTHORIZED",
      message: "Pickup is restricted to the authorized production manifest only.",
    };
  }
  if (pickupDate !== DELHIVERY_AUTHORIZED_PICKUP_DATE || pickupTime !== DELHIVERY_AUTHORIZED_PICKUP_TIME) {
    return {
      ok: false,
      code: "PICKUP_WINDOW_NOT_AUTHORIZED",
      message: "Pickup is restricted to the authorized IST date and time window only.",
    };
  }
  if (ids.length !== DELHIVERY_AUTHORIZED_PICKUP_PACKAGE_COUNT || ids[0] !== DELHIVERY_AUTHORIZED_PICKUP_SHIPMENT_ID) {
    return {
      ok: false,
      code: "PICKUP_SHIPMENT_NOT_AUTHORIZED",
      message: "Pickup is restricted to the authorized production shipment only.",
    };
  }
  if (shipments.length !== DELHIVERY_AUTHORIZED_PICKUP_PACKAGE_COUNT) {
    return {
      ok: false,
      code: "PICKUP_SHIPMENT_NOT_AUTHORIZED",
      message: "Pickup is restricted to the authorized production shipment only.",
    };
  }
  const shipment = shipments[0] || {};
  if (Number(shipment.id) !== DELHIVERY_AUTHORIZED_PICKUP_SHIPMENT_ID) {
    return {
      ok: false,
      code: "PICKUP_SHIPMENT_NOT_AUTHORIZED",
      message: "Pickup is restricted to the authorized production shipment only.",
    };
  }
  if (clean(shipment.awbNumber) !== DELHIVERY_AUTHORIZED_PICKUP_AWB) {
    return {
      ok: false,
      code: "PICKUP_AWB_NOT_AUTHORIZED",
      message: "Pickup is restricted to the authorized production AWB only.",
    };
  }
  const orderNumber = clean(shipment.orderNumber || shipment.order_number);
  if (orderNumber && orderNumber !== DELHIVERY_AUTHORIZED_PICKUP_ORDER_NUMBER) {
    return {
      ok: false,
      code: "PICKUP_ORDER_NOT_AUTHORIZED",
      message: "Pickup is restricted to the authorized production order only.",
    };
  }
  return {
    ok: true,
    enforced: true,
    sourceGateEnabled: DELHIVERY_PICKUP_EXECUTION_ENABLED === true,
    timezone: DELHIVERY_AUTHORIZED_PICKUP_TIMEZONE,
    manifestReference: DELHIVERY_AUTHORIZED_PICKUP_MANIFEST_REFERENCE,
    shipmentId: DELHIVERY_AUTHORIZED_PICKUP_SHIPMENT_ID,
    awb: DELHIVERY_AUTHORIZED_PICKUP_AWB,
    pickupDate: DELHIVERY_AUTHORIZED_PICKUP_DATE,
    pickupTime: DELHIVERY_AUTHORIZED_PICKUP_TIME,
    packageCount: DELHIVERY_AUTHORIZED_PICKUP_PACKAGE_COUNT,
  };
}

/**
 * Effective pickup execution state. Kill-switch closes the gate without a code redeploy.
 * Request bodies cannot clear the kill-switch.
 */
export function isPickupExecutionEnabled(env = process.env) {
  const closed = clean(env?.[DELHIVERY_PICKUP_GATE_CLOSED_ENV]).toLowerCase();
  if (closed === "1" || closed === "true" || closed === "yes") return false;
  return DELHIVERY_PICKUP_EXECUTION_ENABLED === true;
}

/** Immediate + durable closure procedure for operators after the single attempt. */
export function describeControlledPickupGateClosure() {
  return {
    immediate: `Set ${DELHIVERY_PICKUP_GATE_CLOSED_ENV}=true on the production host/process and restart Node workers. No code redeploy required.`,
    durable: "Set DELHIVERY_PICKUP_EXECUTION_ENABLED = false in backend/services/delhivery-pickup.js, commit, push, and redeploy.",
    action: `Immediate: set ${DELHIVERY_PICKUP_GATE_CLOSED_ENV}=true and restart workers. Durable: set DELHIVERY_PICKUP_EXECUTION_ENABLED=false, commit, push, redeploy.`,
    keepAuthorizedConstants: true,
    reopenRequiresOwnerApproval: true,
    afterOutcome: "Close immediately whether the attempt returns requested, duplicate, ambiguous/reconciliation, or failure.",
  };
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
    if (["DELHIVERY_DISABLED", "DELHIVERY_TOKEN_MISSING", "DELHIVERY_LIVE_BLOCKED", "PICKUP_EXECUTION_DISABLED"].includes(code)) {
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
      outcome: "reconciliation_required",
      requests: calls,
      payload: prepared.payload,
      errorCode,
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
