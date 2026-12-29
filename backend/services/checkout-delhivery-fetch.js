/**
 * Checkout-only Delhivery transport. Creating it does not open a socket.
 * GET is allowed only for the Surface charge and PIN serviceability paths
 * on the approved HTTPS hosts. Booking, pickup, waybill, tracking, cancellation,
 * labels, and manifests are refused. The token is never written to a log.
 */

import { DELHIVERY_PRODUCTION_ORIGIN, DELHIVERY_STAGING_ORIGIN } from "./delhivery-client.js";
import { SHIPPING_CHARGE_PATH } from "./delhivery-shipping-cost.js";
import { PINCODE_PATH } from "./delhivery-serviceability.js";

export const CHECKOUT_DELHIVERY_FETCH = Symbol("gc.checkout.delhivery.fetch");
export const CHECKOUT_DELHIVERY_DEFAULT_TIMEOUT_MS = 10000;
export const CHECKOUT_DELHIVERY_MIN_TIMEOUT_MS = 1000;
export const CHECKOUT_DELHIVERY_MAX_TIMEOUT_MS = 30000;

export function readCheckoutDelhiveryTimeoutMs(value, fallback = CHECKOUT_DELHIVERY_DEFAULT_TIMEOUT_MS) {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < CHECKOUT_DELHIVERY_MIN_TIMEOUT_MS || parsed > CHECKOUT_DELHIVERY_MAX_TIMEOUT_MS) {
    return fallback;
  }
  return parsed;
}

const ALLOWED_ORIGINS = new Set([
  new URL(DELHIVERY_PRODUCTION_ORIGIN).origin,
  new URL(DELHIVERY_STAGING_ORIGIN).origin,
]);

const ALLOWED_PATHS = new Set([SHIPPING_CHARGE_PATH, PINCODE_PATH]);

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function requestUrl(value) {
  if (value instanceof URL) return new URL(value.href);
  try {
    return new URL(String(value || ""));
  } catch {
    throw failure("CHECKOUT_TRANSPORT_FORBIDDEN", "Checkout transport refused this endpoint.");
  }
}

/**
 * Validate a checkout courier request before any network call.
 * Error text is static so a token in the URL or headers is not copied out.
 */
export function assertCheckoutDelhiveryRequest(url, init = {}) {
  const target = requestUrl(url);
  const method = String(init.method || "GET").trim().toUpperCase();
  if (target.protocol !== "https:") {
    throw failure("CHECKOUT_TRANSPORT_FORBIDDEN", "Checkout transport requires HTTPS.");
  }
  if (!ALLOWED_ORIGINS.has(target.origin) || target.username || target.password) {
    throw failure("CHECKOUT_TRANSPORT_FORBIDDEN", "Checkout transport refused this host.");
  }
  if (method !== "GET") {
    throw failure("CHECKOUT_METHOD_FORBIDDEN", "Checkout transport allows GET only.");
  }
  if (!ALLOWED_PATHS.has(target.pathname)) {
    throw failure("CHECKOUT_TRANSPORT_FORBIDDEN", "Checkout transport refused this path.");
  }
  for (const key of target.searchParams.keys()) {
    if (/token|password|secret|authorization/i.test(key)) {
      throw failure("CHECKOUT_TRANSPORT_FORBIDDEN", "Checkout transport refused this endpoint.");
    }
  }
  return { url: target, method };
}

function redirectStatus(response) {
  const status = Number(response?.status);
  return status >= 300 && status < 400;
}

/**
 * Returns a guarded fetch. networkImpl is the inner primitive and is not
 * called until the returned function runs. A request body cannot supply it.
 */
export function createCheckoutDelhiveryFetch(options = {}) {
  if (options.request != null || options.req != null || options.body != null) {
    throw failure("CHECKOUT_REQUEST_FETCH_FORBIDDEN", "Checkout transport cannot be taken from a request.");
  }
  const networkImpl = options.networkImpl;
  const timeoutMs = readCheckoutDelhiveryTimeoutMs(
    options.timeoutMs ?? options.env?.DELHIVERY_TIMEOUT_MS ?? process.env.DELHIVERY_TIMEOUT_MS
  );
  async function checkoutDelhiveryFetch(url, init = {}) {
    const checked = assertCheckoutDelhiveryRequest(url, init);
    const impl = typeof networkImpl === "function" ? networkImpl : globalThis.fetch;
    if (typeof impl !== "function" || impl === checkoutDelhiveryFetch) {
      throw failure("CHECKOUT_FETCH_REQUIRED", "Checkout transport is missing its network primitive.");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let response;
    try {
      response = await impl(checked.url, {
        ...init,
        method: checked.method,
        redirect: "manual",
        signal: init.signal || controller.signal,
      });
    } catch (error) {
      if (error?.name === "AbortError" || controller.signal.aborted) {
        throw failure("CHECKOUT_TRANSPORT_TIMEOUT", "Checkout transport request timed out.");
      }
      throw failure("CHECKOUT_TRANSPORT_FAILED", "Checkout transport request failed.");
    } finally {
      clearTimeout(timer);
    }
    if (redirectStatus(response)) {
      throw failure("CHECKOUT_REDIRECT_FORBIDDEN", "Checkout transport refused a redirect.");
    }
    return response;
  }
  Object.defineProperty(checkoutDelhiveryFetch, CHECKOUT_DELHIVERY_FETCH, { value: true });
  return checkoutDelhiveryFetch;
}
