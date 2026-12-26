import { delhiveryRequest, readDelhiveryConfig } from "./delhivery-client.js";

export const PINCODE_PATH = "/c/api/pin-codes/json/";
export const MAX_PINS_PER_CHECK = 10;
const DEFAULT_CACHE_MS = 300000;
const MAX_CACHE_MS = 900000;
const DEFAULT_CACHE_SIZE = 100;

const cache = new Map();

function clean(value) {
  return String(value ?? "").trim();
}

function flag(value) {
  const normalized = clean(value).toUpperCase();
  if (normalized === "Y") return true;
  if (normalized === "N") return false;
  return "unknown";
}

function textOrUnknown(value) {
  const normalized = clean(value);
  return normalized || "unknown";
}

export function classifyOptionalProviderField(postalCode, key) {
  if (!postalCode || typeof postalCode !== "object" || !Object.prototype.hasOwnProperty.call(postalCode, key)) {
    return { state: "missing", value: null, provenance: "omitted" };
  }
  const value = postalCode[key];
  if (value === null) return { state: "null", value: null, provenance: "null" };
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
    return { state: "malformed", value: null, provenance: "malformed" };
  }
  if (String(value).trim() === "") return { state: "blank", value, provenance: "blank" };
  const normalized = String(value).trim().toUpperCase();
  if (normalized === "Y" || normalized === "TRUE" || value === true) {
    return { state: "explicit", value, provenance: "explicit", polarity: "positive" };
  }
  if (normalized === "N" || normalized === "FALSE" || normalized === "NO" || value === false) {
    return { state: "explicit", value, provenance: "explicit", polarity: "negative" };
  }
  return { state: "unknown", value, provenance: "explicit", polarity: "unknown" };
}

export function classifyServiceabilityRemarks(postalCode) {
  if (!postalCode || typeof postalCode !== "object" || !Object.prototype.hasOwnProperty.call(postalCode, "remarks")) {
    return {
      remarks: null,
      remarksState: "missing",
      remarksProvenance: "omitted",
      remarksIndicateEmbargo: false,
      remarksIndicateServiceable: false,
    };
  }
  const value = postalCode.remarks;
  if (value === null) {
    return {
      remarks: null,
      remarksState: "null",
      remarksProvenance: "null",
      remarksIndicateEmbargo: false,
      remarksIndicateServiceable: false,
    };
  }
  if (typeof value !== "string") {
    return {
      remarks: null,
      remarksState: "malformed",
      remarksProvenance: "malformed",
      remarksIndicateEmbargo: false,
      remarksIndicateServiceable: false,
    };
  }
  if (value.trim() === "") {
    return {
      remarks: value,
      remarksState: "blank",
      remarksProvenance: "blank",
      remarksIndicateEmbargo: false,
      remarksIndicateServiceable: true,
    };
  }
  const embargo = value.toUpperCase().includes("EMBARGO");
  return {
    remarks: value,
    remarksState: "nonblank",
    remarksProvenance: "nonblank",
    remarksIndicateEmbargo: embargo,
    remarksIndicateServiceable: false,
  };
}

export function normalizeIndianPin(value) {
  const pin = clean(value);
  if (!/^[1-9]\d{5}$/.test(pin)) {
    const error = new Error("A valid six-digit Indian PIN code is required.");
    error.code = "DELHIVERY_PIN_INVALID";
    return { pin, error };
  }
  return { pin, error: null };
}

function cacheConfig(env) {
  const ttl = Number(env.DELHIVERY_SERVICEABILITY_CACHE_MS);
  const size = Number(env.DELHIVERY_SERVICEABILITY_CACHE_MAX);
  return {
    ttlMs: Number.isFinite(ttl) && ttl >= 0 && ttl <= MAX_CACHE_MS ? ttl : DEFAULT_CACHE_MS,
    maxSize: Number.isFinite(size) && size >= 1 && size <= 1000 ? Math.floor(size) : DEFAULT_CACHE_SIZE,
  };
}

export function clearDelhiveryServiceabilityCache() {
  cache.clear();
}

function cacheKey(environment, pin) {
  return `${environment}:${pin}`;
}

function readCache(environment, pin, now, ttlMs) {
  const entry = cache.get(cacheKey(environment, pin));
  if (!entry) return null;
  if (now - entry.storedAt >= ttlMs) {
    cache.delete(cacheKey(environment, pin));
    return null;
  }
  cache.delete(cacheKey(environment, pin));
  cache.set(cacheKey(environment, pin), entry);
  return { ...entry.result, fromCache: true, authorizesShipment: false };
}

function writeCache(environment, pin, result, now, maxSize) {
  const key = cacheKey(environment, pin);
  if (cache.has(key)) cache.delete(key);
  cache.set(key, { storedAt: now, result: { ...result, fromCache: false } });
  while (cache.size > maxSize) {
    const oldest = cache.keys().next().value;
    cache.delete(oldest);
  }
}

function mapPostalCode(postalCode, pin, environment, checkedAt) {
  const embargoField = classifyOptionalProviderField(postalCode, "embargo");
  const covidField = classifyOptionalProviderField(postalCode, "covid_zone");
  const embargo = embargoField.state === "missing" || embargoField.state === "null" || embargoField.state === "blank" || embargoField.state === "malformed"
    ? "unknown"
    : flag(postalCode.embargo);
  const temporaryRestriction = covidField.state === "missing" || covidField.state === "null"
    ? "unknown"
    : covidField.state === "malformed"
      ? "unknown"
      : textOrUnknown(postalCode.covid_zone);
  const prepaid = flag(postalCode.pre_paid);
  const cod = flag(postalCode.cod);
  const pickup = flag(postalCode.pickup);
  const presentFlags = [prepaid, cod, pickup].filter((value) => value !== "unknown");
  const serviceable = presentFlags.length > 0 ? presentFlags.some(Boolean) : "unknown";
  const remarks = classifyServiceabilityRemarks(postalCode);
  const pinDecision = documentedPinDecision(remarks, embargo);
  return {
    pin,
    found: true,
    ok: true,
    serviceable,
    prepaid,
    cod,
    pickup,
    reversePickup: "unknown",
    embargo,
    embargoState: embargoField.state,
    embargoProvenance: embargoField.provenance,
    temporaryRestriction,
    covidZone: covidField.state === "missing" ? null : postalCode.covid_zone,
    covidZoneState: covidField.state,
    covidZoneProvenance: covidField.provenance,
    remarks: remarks.remarks,
    remarksState: remarks.remarksState,
    remarksProvenance: remarks.remarksProvenance,
    remarksIndicateEmbargo: remarks.remarksIndicateEmbargo,
    remarksIndicateServiceable: remarks.remarksIndicateServiceable,
    documentedPinServiceable: pinDecision.documentedPinServiceable,
    documentedPinDecision: pinDecision.documentedPinDecision,
    pinServiceabilityCode: pinDecision.pinServiceabilityCode,
    restrictionMetadataUnresolved: covidField.state !== "missing" && covidField.state !== "null",
    covidZoneDocumented: false,
    inc: Object.prototype.hasOwnProperty.call(postalCode, "inc") ? postalCode.inc : null,
    incPresent: Object.prototype.hasOwnProperty.call(postalCode, "inc"),
    oda: flag(postalCode.is_oda),
    city: textOrUnknown(postalCode.city),
    district: textOrUnknown(postalCode.district),
    state: textOrUnknown(postalCode.state_code),
    checkedAt,
    environment,
    fromCache: false,
    authorizesShipment: false,
    errorCode: "",
  };
}

export const REGISTERED_DELHIVERY_PICKUP_FACILITY = "G-38, BAANI THE ADDRESS SHOPING ARCADE,";

export function registeredPickupFacilityMatches(value) {
  return String(value ?? "").trim() === REGISTERED_DELHIVERY_PICKUP_FACILITY;
}

function explicitTemporaryRestriction(row) {
  if (row?.temporaryRestriction === true) return true;
  const value = String(row?.temporaryRestriction ?? row?.covidZone ?? "").trim().toUpperCase();
  return value === "Y" || value === "YES" || value === "RED" || value === "CONTAINMENT";
}

export function checkoutDestinationState(row) {
  if (!row || row.found !== true) {
    return { state: "unserviceable", reason: "PIN_NOT_FOUND", covidZoneUnrestricted: false };
  }
  if (row.embargo === true || row.remarksIndicateEmbargo === true) {
    return { state: "unserviceable", reason: "SERVICEABILITY_EMBARGO", covidZoneUnrestricted: false };
  }
  if (explicitTemporaryRestriction(row)) {
    return { state: "unserviceable", reason: "SERVICEABILITY_RESTRICTION", covidZoneUnrestricted: false };
  }
  // covid_zone G is observed and preserved. It is not documented as unrestricted
  // and does not itself make a PIN serviceable. Documented blank remarks do.
  if (row.documentedPinDecision !== "serviceable") {
    return {
      state: "unresolved",
      reason: "SERVICEABILITY_REMARKS_UNRESOLVED",
      covidZoneUnrestricted: false,
    };
  }
  if (row.prepaid !== true && row.cod !== true) {
    return { state: "unserviceable", reason: "PIN_NOT_SERVICEABLE", covidZoneUnrestricted: false };
  }
  return { state: "serviceable", reason: "", covidZoneUnrestricted: false };
}

export function documentedPinDecision(remarks, embargo) {
  if (remarks?.remarksIndicateEmbargo === true || embargo === true) {
    return { documentedPinServiceable: false, documentedPinDecision: "non-serviceable", pinServiceabilityCode: "SERVICEABILITY_EMBARGO" };
  }
  if (remarks?.remarksState === "blank" && remarks?.remarksIndicateServiceable === true) {
    return { documentedPinServiceable: true, documentedPinDecision: "serviceable", pinServiceabilityCode: "" };
  }
  if (!remarks || remarks.remarksState === "missing" || remarks.remarksState === "null" || remarks.remarksState === "malformed" || remarks.remarksState === "nonblank") {
    return { documentedPinServiceable: false, documentedPinDecision: "unresolved", pinServiceabilityCode: "SERVICEABILITY_REMARKS_UNRESOLVED" };
  }
  return { documentedPinServiceable: false, documentedPinDecision: "unresolved", pinServiceabilityCode: "SERVICEABILITY_REMARKS_UNRESOLVED" };
}

function missingPin(pin, environment, checkedAt) {
  return {
    pin,
    found: false,
    ok: true,
    serviceable: false,
    prepaid: "unknown",
    cod: "unknown",
    pickup: "unknown",
    reversePickup: "unknown",
    embargo: "unknown",
    embargoState: "missing",
    embargoProvenance: "omitted",
    temporaryRestriction: "unknown",
    covidZone: null,
    covidZoneState: "missing",
    covidZoneProvenance: "omitted",
    remarks: null,
    remarksState: "missing",
    remarksProvenance: "omitted",
    remarksIndicateEmbargo: false,
    remarksIndicateServiceable: false,
    documentedPinServiceable: false,
    documentedPinDecision: "non-serviceable",
    pinServiceabilityCode: "SERVICEABILITY_NSZ",
    restrictionMetadataUnresolved: false,
    covidZoneDocumented: false,
    inc: null,
    incPresent: false,
    oda: "unknown",
    city: "unknown",
    district: "unknown",
    state: "unknown",
    checkedAt,
    environment,
    fromCache: false,
    authorizesShipment: false,
    errorCode: "",
  };
}

function failedPin(pin, environment, checkedAt, errorCode) {
  return {
    ...missingPin(pin, environment, checkedAt),
    ok: false,
    serviceable: "unknown",
    documentedPinServiceable: false,
    documentedPinDecision: "unresolved",
    pinServiceabilityCode: errorCode,
    errorCode,
  };
}

function providerErrorCode(error) {
  if (error?.code === "DELHIVERY_TIMEOUT") return "DELHIVERY_TIMEOUT";
  if (error?.code === "DELHIVERY_UNAUTHORIZED") return "DELHIVERY_UNAUTHORIZED";
  if (error?.code === "DELHIVERY_INVALID_RESPONSE") return "DELHIVERY_INVALID_RESPONSE";
  if (error?.statusCode === 429) return "DELHIVERY_RATE_LIMITED";
  if (error?.statusCode === 503 || error?.statusCode === 502 || error?.statusCode === 504) return "DELHIVERY_UNAVAILABLE";
  return error?.code || "DELHIVERY_REQUEST_FAILED";
}

export async function checkDelhiveryServiceability(pins, {
  env = process.env,
  fetchImpl,
  fresh = false,
  now = () => Date.now(),
} = {}) {
  const requested = Array.isArray(pins) ? pins : [pins];
  if (requested.length < 1 || requested.length > MAX_PINS_PER_CHECK) {
    const error = new Error("Delhivery accepts one PIN code per request, up to 10 checks.");
    error.code = "DELHIVERY_PIN_LIMIT";
    throw error;
  }
  const normalized = requested.map(normalizeIndianPin);
  const invalid = normalized.find((entry) => entry.error);
  if (invalid) throw invalid.error;

  const config = readDelhiveryConfig(env);
  const checkedAt = new Date(now()).toISOString();
  const { ttlMs, maxSize } = cacheConfig(env);
  const results = [];

  for (const entry of normalized) {
    if (!fresh && config.environment) {
      const cached = readCache(config.environment, entry.pin, now(), ttlMs);
      if (cached) {
        results.push(cached);
        continue;
      }
    }
    try {
      const response = await delhiveryRequest({
        env,
        config,
        path: PINCODE_PATH,
        method: "GET",
        query: { filter_codes: entry.pin },
        fetchImpl,
      });
      const body = response.body;
      if (!body || !Array.isArray(body.delivery_codes)) {
        results.push(failedPin(entry.pin, config.environment, checkedAt, "DELHIVERY_INVALID_RESPONSE"));
        continue;
      }
      const match = body.delivery_codes.find((item) => clean(item?.postal_code?.pin) === entry.pin);
      const mapped = match?.postal_code
        ? mapPostalCode(match.postal_code, entry.pin, config.environment, checkedAt)
        : missingPin(entry.pin, config.environment, checkedAt);
      writeCache(config.environment, entry.pin, mapped, now(), maxSize);
      results.push(mapped);
    } catch (error) {
      results.push(failedPin(entry.pin, config.environment || "unset", checkedAt, providerErrorCode(error)));
    }
  }

  return { environment: config.environment || "unset", checkedAt, results };
}
