import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  checkoutDestinationState,
  REGISTERED_DELHIVERY_PICKUP_FACILITY,
  registeredPickupFacilityMatches,
} from "../services/delhivery-serviceability.js";
import { evaluateCheckoutDeliveryPolicy, mapPinCheckToCheckoutEvidence } from "../services/checkout-pin-serviceability.js";
import { assessServiceabilityEvidence } from "../services/delhivery-surface-checkout-provider.js";
import { resolveCheckoutDeliveryDecision } from "../services/delhivery-checkout-quote.js";
import {
  evaluateDocumentedServiceabilityRestrictions,
  evaluateProductionPilotServiceability,
} from "../services/delhivery-admin-booking-flow.js";
import { assessProductionCheckoutConfig } from "../services/checkout-production-startup.js";
import {
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_PRODUCTION_PILOT_ENABLED,
  DELHIVERY_STAGING_BOOKING_ENABLED,
} from "../services/delhivery-live-booking-adapter.js";
import {
  DELHIVERY_CANCELLATION_EXECUTION_ENABLED,
  DELHIVERY_LABEL_EXECUTION_ENABLED,
  DELHIVERY_TRACKING_EXECUTION_ENABLED,
} from "../services/delhivery-shipment-lifecycle.js";
import { assertCheckoutPaymentReconciliation, verifyCheckoutShippingQuote } from "../services/delhivery-checkout-quote.js";
import { runIsolatedProductionPilot } from "../controllers/delhivery-admin.controller.js";

const NOW = Date.parse("2026-12-13T07:11:46.308Z");
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

function capturedPin(overrides = {}) {
  return {
    ok: true,
    found: true,
    pin: "110001",
    prepaid: true,
    cod: true,
    pickup: true,
    embargo: "unknown",
    embargoState: "missing",
    temporaryRestriction: "G",
    covidZone: "G",
    covidZoneState: "unknown",
    restrictionMetadataUnresolved: true,
    remarks: "",
    remarksState: "blank",
    remarksIndicateEmbargo: false,
    remarksIndicateServiceable: true,
    documentedPinDecision: "serviceable",
    documentedPinServiceable: true,
    checkedAt: new Date(NOW).toISOString(),
    fromCache: false,
    serviceable: true,
    ...overrides,
  };
}

test("captured covid_zone G stays undocumented and does not grant serviceability by itself", () => {
  const row = capturedPin();
  const destination = checkoutDestinationState(row);
  assert.equal(destination.state, "serviceable");
  assert.equal(destination.covidZoneUnrestricted, false);
  assert.equal(checkoutDestinationState(capturedPin({ documentedPinDecision: "unresolved", remarksIndicateServiceable: false })).state, "unresolved");
  assert.equal(checkoutDestinationState(capturedPin({ embargo: true })).reason, "SERVICEABILITY_EMBARGO");
  assert.equal(checkoutDestinationState(capturedPin({ prepaid: false, cod: false })).reason, "PIN_NOT_SERVICEABLE");
});

test("verified production PIN evidence can clear checkout serviceability without treating G as unrestricted", () => {
  const mapped = mapPinCheckToCheckoutEvidence(capturedPin(), {
    originPin: "122011",
    destinationPin: "110001",
  });
  assert.equal(mapped.ok, true);
  assert.equal(mapped.evidence.covidZone, "G");
  assert.equal(mapped.evidence.covidZoneUnrestricted, false);
  assert.equal(mapped.evidence.documentedPinDecision, "serviceable");
  const assessed = assessServiceabilityEvidence(mapped.evidence, {
    originPin: "122011",
    destinationPin: "110001",
    nowMs: NOW,
  });
  assert.equal(assessed.ok, true);
  assert.equal(assessed.evidence.routeVerified, true);
  assert.equal(assessed.evidence.surfaceAvailable, true);
  assert.equal(assessed.evidence.expressAvailable, false);
  assert.equal(assessed.evidence.covidZoneUnrestricted, false);
  const decision = resolveCheckoutDeliveryDecision({
    pin: "110001",
    eligiblePins: "110001",
    evidence: assessed.evidence,
    shippingQuoteAvailable: true,
    shippingMode: "surface",
    originPin: "122011",
    nowMs: NOW,
  });
  assert.equal(decision.ok, true);
  assert.equal(decision.policy.prepaidAllowed, true);
  assert.equal(decision.policy.fullCodAllowed, true);
  assert.equal(decision.policy.covidZoneUnrestricted, false);
  const outside = evaluateCheckoutDeliveryPolicy({
    pin: "560001",
    eligiblePins: "110001",
    evidence: { ...assessed.evidence, routeVerified: true },
    shippingQuoteAvailable: true,
  });
  assert.equal(outside.prepaidAllowed, true);
  assert.equal(outside.fullCodAllowed, false);
  assert.equal(outside.partialCodAllowed, false);
});

test("unknown embargo without documented remarks still fails closed", () => {
  const mapped = mapPinCheckToCheckoutEvidence({
    ok: true,
    found: true,
    pin: "110001",
    prepaid: true,
    embargo: "unknown",
    temporaryRestriction: false,
    checkedAt: new Date(NOW).toISOString(),
  }, { originPin: "122011", destinationPin: "110001" });
  assert.equal(mapped.evidence.embargoChecked, false);
  const assessed = assessServiceabilityEvidence(mapped.evidence, {
    originPin: "122011",
    destinationPin: "110001",
    nowMs: NOW,
  });
  assert.equal(assessed.ok, false);
  assert.equal(assessed.reason, "embargo_not_confirmed");
});

test("pilot serviceability accepts documented remarks with preserved G and still does not authorize booking", () => {
  const row = capturedPin();
  assert.equal(evaluateDocumentedServiceabilityRestrictions(row).ok, true);
  assert.equal(evaluateDocumentedServiceabilityRestrictions(row).covidZoneUnrestricted, false);
  const decision = evaluateProductionPilotServiceability(row, {
    destinationPin: "110001",
    originPin: "122011",
    pickupLocation: REGISTERED_DELHIVERY_PICKUP_FACILITY,
    paymentMode: "prepaid",
    nowMs: NOW,
  });
  assert.equal(decision.ok, true);
  assert.equal(decision.evidence.authorizesShipment, false);
  assert.equal(evaluateDocumentedServiceabilityRestrictions(capturedPin({
    temporaryRestriction: "Containment",
    covidZone: "Containment",
  })).code, "SERVICEABILITY_RESTRICTION_UNRESOLVED");
});

test("production checkout config requires the registered pickup facility and gates stay closed", () => {
  assert.equal(registeredPickupFacilityMatches(REGISTERED_DELHIVERY_PICKUP_FACILITY), true);
  assert.equal(registeredPickupFacilityMatches("G-38, BAANI THE ADDRESS SHOPING ARCADE"), false);
  const env = {
    DELHIVERY_ENABLED: "true",
    DELHIVERY_CHECKOUT_ENABLED: "true",
    DELHIVERY_ENV: "production",
    DELHIVERY_PRODUCTION_API_TOKEN: "fixture-token",
    DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
    DELHIVERY_ORIGIN_PIN: "122011",
    DELHIVERY_PICKUP_LOCATION: REGISTERED_DELHIVERY_PICKUP_FACILITY,
    DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
  };
  assert.equal(assessProductionCheckoutConfig(env).ok, true);
  assert.equal(assessProductionCheckoutConfig({ ...env, DELHIVERY_PICKUP_LOCATION: "" }).missing.includes("pickup_location"), true);
  const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
  assert.equal(server.includes("DELHIVERY_CHECKOUT_ACTIVATE"), true);
  assert.equal(server.includes("activate: true"), false);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
  assert.equal(DELHIVERY_LABEL_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_TRACKING_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, false);
});

test("legacy checkout payment stays available while flags are off", () => {
  const legacy = assertCheckoutPaymentReconciliation(
    { deliveryMethod: "Standard", shippingFee: 99, totalAmount: 1098 },
    { paymentMethod: "Full Online" },
    { DELHIVERY_CHECKOUT_ENABLED: "false" }
  );
  assert.deepEqual(legacy, { ok: true, reason: "legacy_flat" });
  const verified = verifyCheckoutShippingQuote(
    { deliveryMethod: "Standard", shippingFee: 99, shippingVerified: true, shippingQuoteRequired: false },
    {},
    { DELHIVERY_CHECKOUT_ENABLED: "false" }
  );
  assert.equal(verified.ok, true);
});

test("production pilot rejects a pickup name that is not the registered facility", async () => {
  let connected = false;
  const result = await runIsolatedProductionPilot({
    orderNumber: "GC-PROD-PILOT-B34-001",
    orderId: 91,
    orderItemId: 7,
    adminId: 1,
    shippingMode: "surface",
    sender: { name: "Golden Creation", phone: "9999999999", address: "Pickup", pin: "122011" },
    recipient: { name: "Pilot Recipient", phone: "9876543210", address: "Street", city: "New Delhi", state: "Delhi", pin: "110001" },
    injectedTestExecution: true,
    executionConfig: {
      NODE_ENV: "production",
      DELHIVERY_ENV: "production",
      DELHIVERY_ENABLED: "true",
      DELHIVERY_PRODUCTION_API_TOKEN: "production-pilot-token",
      DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
      DELHIVERY_ORIGIN_PIN: "122011",
      DELHIVERY_PICKUP_LOCATION: "Golden Creation Production",
      DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
      DELHIVERY_PRODUCTION_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
    },
    connectionFactory: async () => {
      connected = true;
      throw new Error("database must stay closed");
    },
    fetchImpl: async () => {
      throw new Error("network must stay closed");
    },
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, "PRODUCTION_PILOT_PICKUP_MISMATCH");
  assert.equal(connected, false);
});

test("admin tracking returns stored shipment status without a provider call while execution stays closed", async () => {
  const { createDelhiveryAdminHandlers } = await import("../controllers/delhivery-admin.controller.js");
  let calls = 0;
  const handlers = createDelhiveryAdminHandlers({
    query: async (sql) => {
      if (String(sql).includes("delhivery_tracking_events")) {
        return [{ status: "Manifested", statusType: "UD", scannedAt: "2026-12-13T08:00:00", location: "Gurugram" }];
      }
      return [{ id: 5, orderId: 4, orderNumber: "GC-PROD-PILOT-B34-001", awbNumber: "LIVEAWB1", bookingStatus: "booked", providerStatus: "UD", rawStatus: "Manifested", lastUpdate: "2026-12-13T08:00:00" }];
    },
    fetchImpl: async () => { calls += 1; throw new Error("network"); },
    env: { NODE_ENV: "test", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "staging" },
  });
  const response = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await handlers.tracking({ params: { id: "5" }, query: {} }, response);
  assert.equal(response.statusCode, 409);
  assert.equal(response.body.code, "TRACKING_EXECUTION_DISABLED");
  assert.equal(response.body.storedTracking, true);
  assert.equal(response.body.providerRefresh, false);
  assert.equal(response.body.awb, "LIVEAWB1");
  assert.equal(response.body.timeline[0].status, "Manifested");
  assert.equal(calls, 0);
  assert.equal(DELHIVERY_TRACKING_EXECUTION_ENABLED, false);
});
