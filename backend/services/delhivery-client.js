const STAGING_ORIGIN = "https://staging-express.delhivery.com";
const PRODUCTION_ORIGIN = "https://track.delhivery.com";
const APPROVED_ORIGINS = {
  staging: new URL(STAGING_ORIGIN),
  production: new URL(PRODUCTION_ORIGIN),
};
const READ_METHODS = new Set(["GET", "HEAD"]);
const RETRYABLE_STATUS = new Set([429, 502, 503, 504]);
const DEFAULT_TIMEOUT_MS = 10000;
const MAX_READ_RETRIES = 2;

export const DELHIVERY_STAGING_ORIGIN = STAGING_ORIGIN;
export const DELHIVERY_PRODUCTION_ORIGIN = PRODUCTION_ORIGIN;

function clean(value) {
  return String(value ?? "").trim();
}

function enabledFlag(value) {
  return ["1", "true", "yes", "on"].includes(clean(value).toLowerCase());
}

function timeoutMs(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 1000 || parsed > 30000) return DEFAULT_TIMEOUT_MS;
  return parsed;
}

export function automatedTestRun(env = process.env) {
  return clean(env.NODE_TEST_CONTEXT) === "1" || clean(env.NODE_ENV).toLowerCase() === "test";
}

let legacyTokenWarningReported = false;

export function readDelhiveryConfig(env = process.env) {
  const environment = clean(env.DELHIVERY_ENV).toLowerCase();
  const stagingToken = clean(env.DELHIVERY_STAGING_API_TOKEN);
  const productionToken = clean(env.DELHIVERY_PRODUCTION_API_TOKEN);
  const legacyTokenConfigured = Boolean(clean(env.DELHIVERY_API_TOKEN));
  const configuredUrl = clean(environment === "production" ? env.DELHIVERY_PRODUCTION_BASE_URL : env.DELHIVERY_STAGING_BASE_URL);
  const warnings = [];
  if (legacyTokenConfigured) {
    warnings.push("DELHIVERY_API_TOKEN is ignored. Set DELHIVERY_STAGING_API_TOKEN or DELHIVERY_PRODUCTION_API_TOKEN.");
    if (!legacyTokenWarningReported) {
      legacyTokenWarningReported = true;
      console.warn("Delhivery configuration warning: DELHIVERY_API_TOKEN is ignored.");
    }
  }
  return {
    enabled: enabledFlag(env.DELHIVERY_ENABLED),
    environment,
    token: environment === "production" ? productionToken : environment === "staging" ? stagingToken : "",
    stagingToken,
    productionToken,
    tokensIdentical: Boolean(stagingToken) && stagingToken === productionToken,
    legacyTokenConfigured,
    warnings,
    baseUrl: configuredUrl,
    pickupLocation: clean(env.DELHIVERY_PICKUP_LOCATION),
    originPin: /^[1-9][0-9]{5}$/.test(clean(env.DELHIVERY_ORIGIN_PIN)) ? clean(env.DELHIVERY_ORIGIN_PIN) : "",
    timeoutMs: timeoutMs(env.DELHIVERY_TIMEOUT_MS),
    nodeEnv: clean(env.NODE_ENV).toLowerCase(),
    automatedTest: automatedTestRun(env),
  };
}

export function describeDelhiveryConfig(config = readDelhiveryConfig()) {
  return {
    enabled: config.enabled,
    environment: config.environment || "unset",
    tokenConfigured: Boolean(config.token),
    legacyTokenIgnored: Boolean(config.legacyTokenConfigured),
    warnings: config.warnings || [],
    pickupConfigured: Boolean(config.pickupLocation),
    originConfigured: Boolean(config.originPin),
    originPin: config.originPin || "",
    timeoutMs: config.timeoutMs,
  };
}

export function redactDelhiverySecrets(value, secrets = []) {
  let text = String(value ?? "");
  for (const secret of secrets) {
    const token = clean(secret);
    if (token.length < 4) continue;
    text = text.split(token).join("[redacted]");
  }
  return text.replace(/Authorization:\s*Token\s+\S+/gi, "Authorization: Token [redacted]");
}

function failure(message, code, statusCode = 0) {
  const error = new Error(message);
  error.code = code;
  error.statusCode = statusCode;
  return error;
}

export function approvedDelhiveryUrl(config) {
  const expected = APPROVED_ORIGINS[config.environment];
  if (!expected) {
    throw failure("Delhivery environment must be staging or production.", "DELHIVERY_ENV_INVALID");
  }
  const raw = config.baseUrl || expected.origin;
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw failure("Delhivery API host is not approved.", "DELHIVERY_HOST_INVALID");
  }
  if (url.protocol !== "https:" || url.hostname !== expected.hostname || url.origin !== expected.origin || url.username || url.password) {
    throw failure("Delhivery API host is not approved.", "DELHIVERY_HOST_INVALID");
  }
  if (config.environment === "production" && (config.automatedTest || config.nodeEnv !== "production")) {
    throw failure("Delhivery production requests are blocked outside production.", "DELHIVERY_PRODUCTION_BLOCKED");
  }
  return url;
}

export function assertDelhiveryReady(config = readDelhiveryConfig()) {
  if (!config.enabled) {
    throw failure("Delhivery integration is disabled.", "DELHIVERY_DISABLED");
  }
  if (config.environment !== "staging" && config.environment !== "production") {
    throw failure("Delhivery environment must be staging or production.", "DELHIVERY_ENV_INVALID");
  }
  if (config.tokensIdentical) {
    throw failure("Delhivery staging and production tokens must be different.", "DELHIVERY_TOKEN_DUPLICATED");
  }
  if (!config.token) {
    throw failure("Delhivery API token is missing.", "DELHIVERY_TOKEN_MISSING");
  }
  approvedDelhiveryUrl(config);
  return config;
}

function requestPath(path, query) {
  const value = clean(path);
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("://")) {
    throw failure("Delhivery request path is not valid.", "DELHIVERY_PATH_INVALID");
  }
  const url = new URL(value, STAGING_ORIGIN);
  if (url.origin !== STAGING_ORIGIN || url.username || url.password) {
    throw failure("Delhivery request path is not valid.", "DELHIVERY_PATH_INVALID");
  }
  if (query && typeof query === "object") {
    for (const [key, item] of Object.entries(query)) {
      if (item !== undefined && item !== null && item !== "") url.searchParams.set(key, String(item));
    }
  }
  return `${url.pathname}${url.search}`;
}

async function readBody(response, secrets) {
  const text = await response.text();
  const redacted = redactDelhiverySecrets(text, secrets);
  if (!text) return { body: null, redacted };
  try {
    return { body: JSON.parse(text), redacted };
  } catch {
    throw failure("Delhivery returned an invalid response.", "DELHIVERY_INVALID_RESPONSE", response.status);
  }
}

export async function delhiveryRequest({
  env = process.env,
  config = readDelhiveryConfig(env),
  path,
  method = "GET",
  query,
body,
      formBody,
      fetchImpl = globalThis.fetch,
      retry = true,
    } = {}) {
  assertDelhiveryReady(config);
  const verb = clean(method).toUpperCase() || "GET";
  const readOnly = retry !== false && READ_METHODS.has(verb);
  if (formBody !== undefined && body !== undefined) {
    throw failure("Delhivery request cannot send two body formats.", "DELHIVERY_PATH_INVALID");
  }
  const origin = approvedDelhiveryUrl(config);
  const target = new URL(requestPath(path, query), origin.origin);
  const attempts = readOnly ? MAX_READ_RETRIES + 1 : 1;
  let lastError = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), config.timeoutMs);
    try {
      const response = await fetchImpl(target, {
        method: verb,
        headers: {
          Accept: "application/json",
          Authorization: `Token ${config.token}`,
          ...(formBody !== undefined ? { "Content-Type": "application/x-www-form-urlencoded" } : body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: formBody !== undefined ? String(formBody) : body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
        redirect: "error",
      });
      if (response.status === 401 || response.status === 403) {
        throw failure("Delhivery rejected the request.", "DELHIVERY_UNAUTHORIZED", response.status);
      }
      if (!response.ok) {
        const error = failure("Delhivery request failed.", "DELHIVERY_REQUEST_FAILED", response.status);
        if (readOnly && RETRYABLE_STATUS.has(response.status) && attempt < attempts) {
          lastError = error;
          continue;
        }
        throw error;
      }
      const parsed = await readBody(response, [config.token]);
      if (parsed.body !== null && (typeof parsed.body !== "object" || Array.isArray(parsed.body) === false && parsed.body === null)) {
        throw failure("Delhivery returned an invalid response.", "DELHIVERY_INVALID_RESPONSE", response.status);
      }
      return { status: response.status, body: parsed.body };
    } catch (error) {
      const aborted = error?.name === "AbortError" || error?.code === "ABORT_ERR";
      const wrapped = aborted
        ? failure("Delhivery request timed out.", "DELHIVERY_TIMEOUT")
        : error?.code
          ? error
          : failure(redactDelhiverySecrets(error?.message || "Delhivery request failed.", [config.token]), "DELHIVERY_REQUEST_FAILED");
      if (wrapped.message) wrapped.message = redactDelhiverySecrets(wrapped.message, [config.token]);
      if (readOnly && attempt < attempts && (aborted || wrapped.code === "DELHIVERY_REQUEST_FAILED")) {
        lastError = wrapped;
        continue;
      }
      throw wrapped;
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError || failure("Delhivery request failed.", "DELHIVERY_REQUEST_FAILED");
}
