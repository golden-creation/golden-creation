/**
 * Quote-only Delhivery registration for the private checkout shipping pilot.
 * Reuses the guarded GET charge adapter. Does not register public checkout
 * shipping, booking, pickup, order creation, or payment initiation.
 * Global DELHIVERY_CHECKOUT_ENABLED and source activation/execution stay OFF.
 */

import { CHECKOUT_DELHIVERY_FETCH } from "./checkout-delhivery-fetch.js";
import { createGuardedPinServiceabilityProvider } from "./checkout-pin-serviceability.js";
import { readDelhiveryConfig } from "./delhivery-client.js";
import {
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
} from "./delhivery-shipping-policy.js";

function clean(value) {
  return String(value ?? "").trim();
}

function flagOn(value) {
  return ["1", "true", "yes", "on"].includes(clean(value).toLowerCase());
}

function withheld(reason, extra = {}) {
  return {
    ok: false,
    registered: false,
    quoteOnly: true,
    fetchImpl: null,
    quoteProvider: null,
    reason,
    ...extra,
  };
}

export function assessPrivatePilotQuoteConfig(env = {}) {
  const missing = [];
  if (!flagOn(env.DELHIVERY_ENABLED)) missing.push("delhivery_enabled");
  if (clean(env.DELHIVERY_ORIGIN_PIN) !== "122011") missing.push("origin_pin");
  const environment = clean(env.DELHIVERY_ENV).toLowerCase();
  if (environment !== "production" && environment !== "staging") missing.push("environment");
  const config = readDelhiveryConfig(env);
  if (!clean(config.token)) missing.push("token");
  if (!clean(config.baseUrl)) missing.push("base_url");
  const surfaceDivisor = environment === "production"
    ? env.DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR
    : env.DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR;
  const expressDivisor = environment === "production"
    ? env.DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR
    : env.DELHIVERY_STAGING_EXPRESS_VOLUMETRIC_DIVISOR;
  if (!clean(surfaceDivisor)) missing.push("surface_volumetric_divisor");
  if (!clean(expressDivisor)) missing.push("express_volumetric_divisor");
  return { ok: missing.length === 0, missing };
}

let registration = null;

export function getPrivatePilotQuoteRegistration() {
  return registration;
}

export function resetPrivatePilotQuoteRegistration() {
  registration = null;
}

export function readPrivatePilotQuoteTransport() {
  if (!registration?.fetchImpl) {
    return {
      quoteProvider: null,
      fetchImpl: null,
      env: null,
      quoteOnly: true,
      serviceabilityProvider: null,
    };
  }
  const serviceability = createGuardedPinServiceabilityProvider({
    env: registration.env,
    fetchImpl: registration.fetchImpl,
  });
  return {
    quoteProvider: null,
    fetchImpl: registration.fetchImpl,
    env: registration.env,
    quoteOnly: true,
    serviceabilityProvider: serviceability.ok ? serviceability.provider : null,
  };
}

/**
 * Startup entry for quote-only pilot transport.
 * Public checkout registration remains a separate gated path.
 */
export function preparePrivatePilotQuoteStartup(deps = {}) {
  if (deps.request != null || deps.req != null || deps.body != null) {
    return withheld("request_registration_forbidden");
  }
  if (deps.useTestTransport === true || typeof deps.setCheckoutQuoteTransportForTests === "function") {
    return withheld("test_setter_forbidden");
  }
  if (deps.fetchImpl === globalThis.fetch) {
    return withheld("global_fetch_forbidden");
  }
  if (DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED === true
    || DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED === true) {
    return withheld("source_activation_must_stay_off");
  }
  const env = deps.env || {};
  if (flagOn(env.DELHIVERY_CHECKOUT_ENABLED)) {
    return withheld("global_checkout_must_stay_off");
  }
  const config = assessPrivatePilotQuoteConfig(env);
  if (!config.ok) return withheld("config_incomplete", { missing: config.missing });
  if (typeof deps.fetchImpl !== "function") return withheld("fetch_required");
  if (deps.fetchImpl[CHECKOUT_DELHIVERY_FETCH] !== true) return withheld("fetch_untrusted");

  registration = {
    fetchImpl: deps.fetchImpl,
    env,
    quoteOnly: true,
    registeredAt: Date.now(),
  };
  return {
    ok: true,
    registered: true,
    quoteOnly: true,
    fetchImpl: deps.fetchImpl,
    quoteProvider: null,
    reason: "",
    booksShipment: false,
    orderCreationAllowed: false,
    paymentInitiationAllowed: false,
    automaticPickup: false,
  };
}
