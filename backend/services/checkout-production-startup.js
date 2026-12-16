/**
 * Explicit checkout startup plan. Registration stays withheld unless a later
 * owner step passes activate: true together with both flags, config, and an
 * injected fetch. This module does not read request bodies or call the network.
 */

import { CHECKOUT_DELHIVERY_FETCH } from "./checkout-delhivery-fetch.js";
import { createGuardedPinServiceabilityProvider } from "./checkout-pin-serviceability.js";
import { registeredPickupFacilityMatches } from "./delhivery-serviceability.js";
import { registerSurfaceCheckoutProvider } from "./delhivery-surface-checkout-provider.js";
import {
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  isCheckoutShippingGateClosed,
} from "./delhivery-shipping-policy.js";

function clean(value) {
  return String(value ?? "").trim();
}

function flagOn(value) {
  return ["1", "true", "yes", "on"].includes(clean(value).toLowerCase());
}

function withheld(reason, extra = {}) {
  return { ok: false, registered: false, quoteProvider: null, reason, ...extra };
}

export function assessProductionCheckoutConfig(env = {}) {
  const missing = [];
  if (!flagOn(env.DELHIVERY_ENABLED) || !flagOn(env.DELHIVERY_CHECKOUT_ENABLED)) missing.push("flags");
  if (clean(env.DELHIVERY_ORIGIN_PIN) !== "122011") missing.push("origin_pin");
  const environment = clean(env.DELHIVERY_ENV).toLowerCase();
  if (environment !== "production" && environment !== "staging") missing.push("environment");
  const token = environment === "production" ? env.DELHIVERY_PRODUCTION_API_TOKEN : env.DELHIVERY_STAGING_API_TOKEN;
  const baseUrl = environment === "production" ? env.DELHIVERY_PRODUCTION_BASE_URL : env.DELHIVERY_STAGING_BASE_URL;
  const divisor = environment === "production"
    ? env.DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR
    : env.DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR;
  if (!clean(token)) missing.push("token");
  if (!clean(baseUrl)) missing.push("base_url");
  if (!clean(divisor)) missing.push("volumetric_divisor");
  if (environment === "production" && !registeredPickupFacilityMatches(env.DELHIVERY_PICKUP_LOCATION)) {
    missing.push("pickup_location");
  }
  return { ok: missing.length === 0, missing };
}

/**
 * Startup entry. activate defaults to false. A request, test setter, or
 * global fetch cannot register the provider.
 */
export function prepareProductionCheckoutStartup(deps = {}) {
  if (deps.request != null || deps.req != null || deps.body != null) {
    return withheld("request_registration_forbidden");
  }
  if (deps.useTestTransport === true || typeof deps.setCheckoutQuoteTransportForTests === "function") {
    return withheld("test_setter_forbidden");
  }
  if (deps.fetchImpl === globalThis.fetch) {
    return withheld("global_fetch_forbidden");
  }
  const env = deps.env || {};
  if (!flagOn(env.DELHIVERY_ENABLED) || !flagOn(env.DELHIVERY_CHECKOUT_ENABLED)) {
    return withheld("flags_required");
  }
  if (isCheckoutShippingGateClosed(env)) {
    return withheld("checkout_shipping_gate_closed");
  }
  if (DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED !== true) {
    return withheld("source_activation_disabled");
  }
  if (DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED !== true) {
    return withheld("source_execution_disabled");
  }
  const config = assessProductionCheckoutConfig(env);
  if (!config.ok) return withheld("config_incomplete", { missing: config.missing });
  if (deps.activate !== true) return { ok: true, registered: false, quoteProvider: null, reason: "activation_withheld" };
  if (typeof deps.fetchImpl !== "function") return withheld("fetch_required");
  if (deps.fetchImpl[CHECKOUT_DELHIVERY_FETCH] !== true) return withheld("fetch_untrusted");

  const serviceability = createGuardedPinServiceabilityProvider({
    env,
    fetchImpl: deps.fetchImpl,
    now: deps.now,
    checkPins: deps.checkPins,
  });
  if (!serviceability.ok) return withheld(serviceability.reason);

  const registered = registerSurfaceCheckoutProvider({
    env,
    fetchImpl: deps.fetchImpl,
    now: deps.now,
    serviceabilityProvider: serviceability.provider,
    activate: true,
  });
  return {
    ok: registered.registered === true,
    registered: registered.registered === true,
    quoteProvider: registered.registered ? registered.quoteProvider : null,
    reason: registered.registered ? "" : registered.reason,
  };
}
