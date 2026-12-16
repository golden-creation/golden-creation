import { lookup as dnsLookup } from "node:dns/promises";
import https from "node:https";
import net from "node:net";

const OFFICIAL_PDF_MAX_BYTES = 10 * 1024 * 1024;
const OFFICIAL_PDF_STORAGE_DOWNLOAD_ENABLED = false;

function normalizeNetworkAddress(value) {
  const host = String(value ?? "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = host.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  return mapped ? mapped[1] : host;
}

function isUnsafeNetworkAddress(value) {
  const host = normalizeNetworkAddress(value);
  if (!host || host === "localhost" || host.endsWith(".local")) return true;
  const parts = host.split(".").map((part) => Number(part));
  if (parts.length === 4 && parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255)) {
    const [a, b, c] = parts;
    if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 192 && b === 0 && (c === 0 || c === 2)) return true;
    if (a === 198 && (b === 18 || b === 19 || b === 51)) return true;
    if (a === 203 && b === 0 && c === 113) return true;
    return false;
  }
  if (host === "::1" || host === "::" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:") || host.startsWith("ff") || host.startsWith("2001:db8")) return true;
  return net.isIP(host) === 0;
}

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

/**
 * Short operator-safe provider body excerpt for pickup diagnostics.
 * Never retains tokens, Authorization headers, phones, emails, or address-like PII.
 * Not persisted to error_code (VARCHAR 80); only for logs / API diagnostic fields.
 */
export function sanitizeProviderDetail(value, secrets = [], maxLength = 240) {
  let text = redactDelhiverySecrets(String(value ?? "").replace(/\s+/g, " ").trim(), secrets);
  text = text
    .replace(/\bAuthorization["\s:=]*Token\s+[^\s"',}\\]+/gi, "Authorization: Token [redacted]")
    .replace(/\bToken\s+[A-Za-z0-9._\-]{8,}/gi, "Token [redacted]")
    .replace(/(Bearer\s+)[^\s"'\\]+/gi, "$1[redacted]")
    .replace(/(token|password|authorization|api[_-]?key)(["\s]*)(=|:)\s*["']?[^\s&"',}]+/gi, "$1$2$3[redacted]")
    .replace(/(phone|mobile|customer_phone|phone_number)(["\s]*)(=|:)\s*["']?\d{6,}["']?/gi, "$1$2$3[redacted]")
    .replace(/\b(?:\+?91[\s-]?)?[6-9]\d{9}\b/g, "[redacted-phone]")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted-email]");
  const limit = Number.isInteger(maxLength) && maxLength > 0 ? maxLength : 240;
  return text.slice(0, limit);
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
        // Capture a short sanitized body for diagnostics. Never log or return the token.
        let providerDetail = "";
        try {
          const raw = await response.text();
          providerDetail = sanitizeProviderDetail(raw, [config.token], 240);
        } catch (_readError) {
          providerDetail = "";
        }
        const error = failure("Delhivery request failed.", "DELHIVERY_REQUEST_FAILED", response.status);
        error.providerDetail = providerDetail;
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

function storageFailure(message, code, statusCode = 0) {
  return failure(message, code, statusCode);
}

function storageTimeoutMs(value) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_TIMEOUT_MS;
  return parsed;
}

function withStorageTimeout(work, limit) {
  let timer;
  return Promise.race([
    work,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(storageFailure("The provider PDF download timed out.", "LABEL_DOWNLOAD_TIMEOUT")), limit);
    }),
  ]).finally(() => clearTimeout(timer));
}

function pinnedRequest(options) {
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: options.address,
      servername: options.servername,
      port: 443,
      path: options.path,
      method: "GET",
      headers: {
        Host: options.hostHeader,
        Accept: "application/pdf",
        Connection: "close",
      },
      rejectUnauthorized: true,
      agent: false,
      lookup: (_hostname, _opts, callback) => callback(null, options.address, options.family),
    }, (response) => {
      const chunks = [];
      let size = 0;
      response.on("data", (chunk) => {
        size += chunk.length;
        if (size > options.maxBytes) {
          request.destroy();
          reject(storageFailure("The provider label response is too large.", "LABEL_TOO_LARGE"));
          return;
        }
        chunks.push(chunk);
      });
      response.on("end", () => {
        resolve({
          status: response.statusCode,
          contentType: String(response.headers["content-type"] || ""),
          contentLength: Number(response.headers["content-length"] || 0),
          bytes: Buffer.concat(chunks),
          remoteAddress: response.socket?.remoteAddress || "",
          redirected: false,
        });
      });
    });
    request.setTimeout(options.timeoutMs, () => {
      request.destroy();
      reject(storageFailure("The provider PDF download timed out.", "LABEL_DOWNLOAD_TIMEOUT"));
    });
    request.on("error", () => reject(storageFailure("The provider PDF could not be downloaded.", "LABEL_DOWNLOAD_FAILED")));
    request.end();
  });
}

export async function fetchProviderStoragePdf({
  url,
  connectImpl,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  maxBytes = OFFICIAL_PDF_MAX_BYTES,
  lookup,
  pinnedAddress,
  downloadEnabled = OFFICIAL_PDF_STORAGE_DOWNLOAD_ENABLED === true,
} = {}) {
  if (downloadEnabled !== true && typeof connectImpl !== "function") {
    throw storageFailure("Official PDF storage download is disabled.", "LABEL_STORAGE_DOWNLOAD_DISABLED");
  }
  let target;
  try {
    target = new URL(String(url));
  } catch {
    throw storageFailure("The provider PDF URL is not approved.", "LABEL_URL_REJECTED");
  }
  if (target.protocol !== "https:" || target.username || target.password || target.hash || (target.port && target.port !== "443")) {
    throw storageFailure("The provider PDF URL is not approved.", "LABEL_URL_REJECTED");
  }
  const limit = storageTimeoutMs(timeoutMs);
  const resolver = typeof lookup === "function" ? lookup : null;
  let pinned = normalizeNetworkAddress(pinnedAddress);
  if (pinned) {
    if (!net.isIP(pinned) || isUnsafeNetworkAddress(pinned)) {
      throw storageFailure("The provider PDF host resolved to an unsafe address.", "LABEL_URL_REJECTED");
    }
    if (resolver) {
      let records;
      try {
        records = await withStorageTimeout(Promise.resolve(resolver(target.hostname)), limit);
      } catch (error) {
        if (error?.code === "LABEL_DOWNLOAD_TIMEOUT") throw error;
        throw storageFailure("The provider PDF host could not be resolved.", "LABEL_STORAGE_DNS_FAILED");
      }
      const addresses = (Array.isArray(records) ? records : [records]).map((item) => normalizeNetworkAddress(item?.address || item)).filter(Boolean);
      if (!addresses.length || addresses.some((address) => isUnsafeNetworkAddress(address)) || addresses[0] !== pinned) {
        throw storageFailure("The provider PDF host resolved to an unsafe address.", "LABEL_URL_REJECTED");
      }
    }
  } else {
    if (!resolver) throw storageFailure("The provider PDF host could not be resolved.", "LABEL_STORAGE_DNS_FAILED");
    let records;
    try {
      records = await withStorageTimeout(Promise.resolve(resolver(target.hostname)), limit);
    } catch (error) {
      if (error?.code === "LABEL_DOWNLOAD_TIMEOUT") throw error;
      throw storageFailure("The provider PDF host could not be resolved.", "LABEL_STORAGE_DNS_FAILED");
    }
    const addresses = (Array.isArray(records) ? records : [records]).map((item) => normalizeNetworkAddress(item?.address || item)).filter(Boolean);
    if (!addresses.length || addresses.some((address) => isUnsafeNetworkAddress(address))) {
      throw storageFailure("The provider PDF host resolved to an unsafe address.", "LABEL_URL_REJECTED");
    }
    pinned = addresses[0];
  }
  const family = net.isIP(pinned);
  if (!family) throw storageFailure("The provider PDF host resolved to an unsafe address.", "LABEL_URL_REJECTED");
  const requestPath = `${target.pathname}${target.search}`;
  const started = Date.now();
  let response;
  try {
    const request = {
      address: pinned,
      family,
      servername: target.hostname,
      hostHeader: target.hostname,
      path: requestPath,
      method: "GET",
      headers: { Accept: "application/pdf", Host: target.hostname },
      rejectUnauthorized: true,
      timeoutMs: limit,
      maxBytes,
    };
    response = await withStorageTimeout(
      typeof connectImpl === "function" ? connectImpl(request) : pinnedRequest(request),
      limit,
    );
  } catch (error) {
    if (error?.code) throw error;
    throw storageFailure("The provider PDF could not be downloaded.", "LABEL_DOWNLOAD_FAILED");
  }
  if (Date.now() - started > limit) throw storageFailure("The provider PDF download timed out.", "LABEL_DOWNLOAD_TIMEOUT");
  if (normalizeNetworkAddress(response?.remoteAddress) !== pinned) {
    throw storageFailure("The provider PDF connection did not match the pinned address.", "LABEL_REMOTE_ADDRESS_MISMATCH");
  }
  if (response?.redirected === true || (Number(response?.status) >= 300 && Number(response?.status) < 400)) {
    throw storageFailure("Provider PDF redirects are not allowed.", "LABEL_REDIRECT_REJECTED", response.status);
  }
  if (Number(response?.status) < 200 || Number(response?.status) >= 300) {
    throw storageFailure("The provider PDF could not be downloaded.", "LABEL_DOWNLOAD_FAILED", response?.status);
  }
  const declared = Number(response.contentLength || 0);
  if (declared > maxBytes) throw storageFailure("The provider label response is too large.", "LABEL_TOO_LARGE");
  const bytes = Buffer.isBuffer(response.bytes) ? response.bytes : Buffer.from(response.bytes || []);
  if (bytes.length > maxBytes) throw storageFailure("The provider label response is too large.", "LABEL_TOO_LARGE");
  if (declared > 0 && bytes.length !== declared) throw storageFailure("The provider PDF response was incomplete.", "LABEL_PDF_INCOMPLETE");
  return {
    status: response.status,
    contentType: String(response.contentType || ""),
    bytes,
    contentLength: declared,
    pinnedAddress: pinned,
    remoteAddress: normalizeNetworkAddress(response.remoteAddress),
    servername: target.hostname,
    tlsHostnameVerification: true,
  };
}
