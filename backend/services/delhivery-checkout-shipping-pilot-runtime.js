/**
 * Restricted live checkout registration for customer 161 / SKU 17804.
 * Default OFF. Does not open global DELHIVERY_CHECKOUT_ENABLED or source
 * activation/execution. Booking, pickup, order creation, and payment stay
 * behind the existing checkout payment path. Kill-switch closes immediately.
 */

import { CHECKOUT_DELHIVERY_FETCH } from "./checkout-delhivery-fetch.js";
import { createGuardedPinServiceabilityProvider } from "./checkout-pin-serviceability.js";
import { registeredPickupFacilityMatches } from "./delhivery-serviceability.js";
import { registerSurfaceCheckoutProvider } from "./delhivery-surface-checkout-provider.js";
import { readDelhiveryConfig } from "./delhivery-client.js";
import {
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  checkoutEnabled,
  checkoutShippingPilotRuntimeEnabled,
  isCheckoutShippingGateClosed,
} from "./delhivery-shipping-policy.js";
import { readApprovedCheckoutShippingPilotCustomerId } from "./delhivery-checkout-shipping-pilot-scope.js";

function clean(value) {
  return String(value ?? "").trim();
}

function flagOn(value) {
  return ["1", "true", "yes", "on"].includes(clean(value).toLowerCase());
}

function withheld(reason, extra = {}) {
  return { ok: false, registered: false, quoteProvider: null, reason, ...extra };
}

export function assessRestrictedPilotCheckoutConfig(env = {}) {
  const missing = [];
  if (!flagOn(env.DELHIVERY_ENABLED)) missing.push("delhivery_enabled");
  if (clean(env.DELHIVERY_ORIGIN_PIN) !== "122011") missing.push("origin_pin");
  const environment = clean(env.DELHIVERY_ENV).toLowerCase();
  if (environment !== "production" && environment !== "staging") missing.push("environment");
  const config = readDelhiveryConfig(env);
  if (!clean(config.token)) missing.push("token");
  if (!clean(config.baseUrl)) missing.push("base_url");
  const divisor = environment === "production"
    ? env.DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR
    : env.DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR;
  if (!clean(divisor)) missing.push("volumetric_divisor");
  if (environment === "production" && !registeredPickupFacilityMatches(env.DELHIVERY_PICKUP_LOCATION)) {
    missing.push("pickup_location");
  }
  if (!readApprovedCheckoutShippingPilotCustomerId(env)) missing.push("pilot_customer");
  return { ok: missing.length === 0, missing };
}

export function prepareRestrictedPilotCheckoutStartup(deps = {}) {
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
  if (!checkoutShippingPilotRuntimeEnabled(env)) {
    if (isCheckoutShippingGateClosed(env)) return withheld("checkout_shipping_gate_closed");
    return withheld("pilot_runtime_off");
  }
  if (checkoutEnabled(env)) return withheld("global_checkout_must_stay_off");
  if (DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED === true
    || DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED === true) {
    return withheld("source_activation_must_stay_off");
  }
  const config = assessRestrictedPilotCheckoutConfig(env);
  if (!config.ok) return withheld("config_incomplete", { missing: config.missing });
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
    restrictedPilot: true,
  });
  return {
    ok: registered.registered === true,
    registered: registered.registered === true,
    quoteProvider: registered.registered ? registered.quoteProvider : null,
    reason: registered.registered ? "" : registered.reason,
    restrictedPilot: true,
    booksShipment: false,
    automaticPickup: false,
  };
}
