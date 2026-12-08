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
  const embargo = Object.prototype.hasOwnProperty.call(postalCode, "embargo") ? flag(postalCode.embargo) : "unknown";
  const temporaryRestriction = postalCode.covid_zone === undefined || postalCode.covid_zone === null
    ? "unknown"
    : textOrUnknown(postalCode.covid_zone);
  const prepaid = flag(postalCode.pre_paid);
  const cod = flag(postalCode.cod);
  const pickup = flag(postalCode.pickup);
  const presentFlags = [prepaid, cod, pickup].filter((value) => value !== "unknown");
  const serviceable = presentFlags.length > 0 ? presentFlags.some(Boolean) : "unknown";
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
    temporaryRestriction,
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
    temporaryRestriction: "unknown",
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
