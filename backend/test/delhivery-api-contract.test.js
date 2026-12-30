import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  buildShipmentPayload,
  classifyBookingResponse,
  createDelhiveryShipment,
  SHIPMENT_CREATE_PATH,
} from "../services/delhivery-booking.js";
import { classifyMockBooking } from "../services/delhivery-booking-save.js";
import { readDelhiveryConfig } from "../services/delhivery-client.js";
import { addIstCalendarDays, createPickupRequest, istPickupCalendarDate } from "../services/delhivery-pickup.js";
import { submitNdrAction } from "../services/delhivery-returns.js";
import { quoteDelhiveryShipping } from "../services/delhivery-shipping-cost.js";
import { checkoutEnabled } from "../services/delhivery-shipping-policy.js";
import { readVolumetricDivisor } from "../services/shipping-weight.js";

const STAGING_TOKEN = "contract-staging-token-value";

function stagingEnv(overrides = {}) {
  return {
    NODE_ENV: "development",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "staging",
    DELHIVERY_STAGING_API_TOKEN: STAGING_TOKEN,
    DELHIVERY_PRODUCTION_API_TOKEN: "contract-production-token-value",
    DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com",
    DELHIVERY_ORIGIN_PIN: "122011",
    DELHIVERY_PICKUP_LOCATION: "Golden Creation",
    DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR: "5000",
    DELHIVERY_STAGING_EXPRESS_VOLUMETRIC_DIVISOR: "5000",
    DELHIVERY_TIMEOUT_MS: "1000",
    ...overrides,
  };
}

function baseShipment(overrides = {}, parcelOverrides = {}) {
  return {
    orderNumber: "GC-CONTRACT-1",
    customerName: "Asha Verma",
    mobile: "9876543210",
    address: "12 Market Road",
    pin: "110001",
    city: "Delhi",
    state: "Delhi",
    paymentMode: "prepaid",
    invoiceValue: 500,
    pickupLocation: "Golden Creation",
    parcels: [{
      reference: "1",
      shippingMode: "surface",
      weightGrams: 500,
      lengthCm: 40,
      widthCm: 30,
      heightCm: 20,
      description: "Parker Pen",
      quantity: 1,
      ...parcelOverrides,
    }],
    ...overrides,
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

test("DELHIVERY_ENABLED and DELHIVERY_CHECKOUT_ENABLED stay off by default", () => {
  assert.equal(readDelhiveryConfig({}).enabled, false);
  assert.equal(checkoutEnabled({}), false);
  assert.equal(checkoutEnabled({ DELHIVERY_CHECKOUT_ENABLED: "0" }), false);
  assert.equal(checkoutEnabled({ DELHIVERY_CHECKOUT_ENABLED: "false" }), false);
  assert.equal(checkoutEnabled({ DELHIVERY_CHECKOUT_ENABLED: "1" }), true);
});

test("Surface and Express payloads map documented fields, pickup, and payment modes", () => {
  const surface = buildShipmentPayload(baseShipment());
  assert.equal(surface.pickup_location.name, "Golden Creation");
  assert.equal(surface.shipments[0].shipping_mode, "Surface");
  assert.equal(surface.shipments[0].payment_mode, "Prepaid");
  assert.equal(surface.shipments[0].cod_amount, undefined);
  assert.equal(surface.shipments[0].total_amount, 500);
  assert.equal(surface.shipments[0].weight, 500);
  assert.equal(surface.shipments[0].shipment_length, 40);
  assert.equal(surface.shipments[0].shipment_width, 30);
  assert.equal(surface.shipments[0].shipment_height, 20);

  const express = buildShipmentPayload(baseShipment({}, { shippingMode: "express" }));
  assert.equal(express.shipments[0].shipping_mode, "Express");

  const cod = buildShipmentPayload(baseShipment({
    paymentMode: "cod",
    codAmount: 250,
  }));
  assert.equal(cod.shipments[0].payment_mode, "COD");
  assert.equal(cod.shipments[0].cod_amount, 250);

  assert.throws(
    () => buildShipmentPayload(baseShipment({ pickupLocation: "" })),
    (error) => error.code === "PICKUP_LOCATION_MISSING"
  );
  assert.throws(
    () => buildShipmentPayload(baseShipment({ paymentMode: "cod", codAmount: 0 })),
    (error) => error.code === "COD_AMOUNT_MISSING"
  );
  assert.throws(
    () => buildShipmentPayload(baseShipment({}, {
      weightGrams: 0,
      lengthCm: 10,
      widthCm: 10,
      heightCm: 10,
    })),
    (error) => error.code === "SHIPMENT_FIELD_MISSING"
  );
});

test("volumetric divisors fail closed before a create request when dimensions are present", async () => {
  assert.equal(readVolumetricDivisor(stagingEnv(), "surface").ok, true);
  assert.equal(readVolumetricDivisor(stagingEnv({
    DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR: "",
  }), "surface").ok, false);

  let calls = 0;
  const blocked = await createDelhiveryShipment(baseShipment(), {
    env: stagingEnv({ DELHIVERY_STAGING_SURFACE_VOLUMETRIC_DIVISOR: "" }),
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ success: true, packages: [{ waybill: "SHOULD-NOT-SEND" }] });
    },
  });
  assert.equal(blocked.outcome, "not_sent");
  assert.equal(blocked.errorCode, "VOLUMETRIC_DIVISOR_INVALID");
  assert.equal(blocked.requests, 0);
  assert.equal(calls, 0);
});

test("quotes use configured origin PIN and refuse an invalid origin", async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return jsonResponse([{ charge_DL: 100, gross_amount: 100, total_amount: 118, tax_data: { CGST: 9, SGST: 9 }, zone: "D", charged_weight: 500 }]);
  };
  const quote = await quoteDelhiveryShipping({
    mode: "surface",
    shipmentType: "forward",
    paymentMode: "prepaid",
    destinationPin: "110001",
    chargeableWeightGrams: 500,
    destinationState: "DL",
  }, { env: stagingEnv(), fetchImpl });
  assert.equal(quote.ok, true);
  assert.equal(calls[0].searchParams.get("o_pin"), "122011");
  assert.equal(calls[0].searchParams.get("md"), "S");

  const express = await quoteDelhiveryShipping({
    mode: "express",
    shipmentType: "forward",
    paymentMode: "prepaid",
    destinationPin: "560087",
    chargeableWeightGrams: 500,
    destinationState: "KA",
  }, { env: stagingEnv(), fetchImpl });
  assert.equal(calls[1].searchParams.get("md"), "E");
  assert.equal(express.mode, "express");

  const badOrigin = await quoteDelhiveryShipping({
    mode: "surface",
    shipmentType: "forward",
    paymentMode: "prepaid",
    destinationPin: "110001",
    chargeableWeightGrams: 500,
  }, {
    env: stagingEnv({ DELHIVERY_ORIGIN_PIN: "000000" }),
    fetchImpl: async () => {
      throw new Error("fetch must not run for an invalid origin PIN");
    },
  });
  assert.equal(badOrigin.ok, false);
  assert.equal(badOrigin.errorCode, "DELHIVERY_ORIGIN_PIN_INVALID");
});

test("failed and ambiguous booking responses never classify as booked", () => {
  assert.equal(classifyBookingResponse({ success: false, packages: [{ waybill: "X" }] }).outcome, "failed");
  assert.equal(classifyBookingResponse({ success: true, packages: [] }).outcome, "reconciliation_required");
  assert.equal(classifyBookingResponse({ success: true }).outcome, "reconciliation_required");
  assert.equal(classifyBookingResponse(null).outcome, "reconciliation_required");
  assert.equal(classifyBookingResponse({ success: true, packages: [{ waybill: "AWB1" }, { waybill: "" }] }).outcome, "reconciliation_required");

  const booked = classifyBookingResponse({ success: true, packages: [{ waybill: "AWB1" }] });
  assert.equal(booked.outcome, "booked");
  assert.deepEqual(booked.awbs, ["AWB1"]);

  assert.equal(classifyMockBooking({ body: { success: false } }).outcome, "failed");
  assert.equal(classifyMockBooking({ error: "timeout" }).outcome, "reconciliation_required");
  assert.equal(classifyMockBooking({ body: { success: true, packages: [{ waybill: "LIVE-1" }] } }).outcome, "reconciliation_required");
});

test("shipment create posts once, classifies provider failures, and does not retry writes", async () => {
  let calls = 0;
  const seen = [];
  const result = await createDelhiveryShipment(baseShipment({}, { shippingMode: "express" }), {
    env: stagingEnv(),
    fetchImpl: async (url, options) => {
      calls += 1;
      seen.push({
        path: url.pathname,
        method: options.method,
        auth: options.headers.Authorization,
        body: String(options.body || ""),
      });
      return jsonResponse({ success: false, packages: [] }, 200);
    },
  });
  assert.equal(calls, 1);
  assert.equal(result.requests, 1);
  assert.equal(result.outcome, "failed");
  assert.equal(result.errorCode, "DELHIVERY_BOOKING_REJECTED");
  assert.equal(seen[0].path, SHIPMENT_CREATE_PATH);
  assert.equal(seen[0].method, "POST");
  assert.equal(seen[0].auth, `Token ${STAGING_TOKEN}`);
  assert.match(seen[0].body, /Express/);
  assert.equal(seen[0].body.includes(STAGING_TOKEN), false);
  assert.equal(JSON.stringify(result).includes(STAGING_TOKEN), false);

  let retryCalls = 0;
  const rejected = await createDelhiveryShipment(baseShipment(), {
    env: stagingEnv(),
    fetchImpl: async () => {
      retryCalls += 1;
      return jsonResponse({}, 503);
    },
  });
  assert.equal(retryCalls, 1);
  assert.equal(rejected.outcome, "reconciliation_required");
  assert.equal(rejected.errorCode, "DELHIVERY_REQUEST_FAILED");
  assert.equal(rejected.awbs.length, 0);
});

test("missing configuration and disabled integration fail closed before transport", async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    throw new Error("network must not run");
  };

  const disabled = await createDelhiveryShipment(baseShipment(), {
    env: stagingEnv({ DELHIVERY_ENABLED: "false" }),
    fetchImpl,
  });
  assert.equal(disabled.outcome, "not_sent");
  assert.equal(disabled.errorCode, "DELHIVERY_DISABLED");

  const missingToken = await createDelhiveryShipment(baseShipment(), {
    env: stagingEnv({ DELHIVERY_STAGING_API_TOKEN: "" }),
    fetchImpl,
  });
  assert.equal(missingToken.outcome, "not_sent");
  assert.equal(missingToken.errorCode, "DELHIVERY_TOKEN_MISSING");

  assert.equal(calls, 0);
});

test("without an injected transport, live booking, pickup, and NDR stay blocked", async () => {
  const booking = await createDelhiveryShipment(baseShipment(), {
    env: stagingEnv(),
  });
  assert.equal(booking.outcome, "not_sent");
  assert.equal(booking.errorCode, "DELHIVERY_LIVE_BLOCKED");
  assert.equal(booking.requests, 1);
  assert.equal(booking.awbs.length, 0);

  const pickup = await createPickupRequest({
    pickupLocation: "Golden Creation",
    pickupDate: addIstCalendarDays(istPickupCalendarDate(), 1),
    pickupTime: "10:00:00",
    expectedPackageCount: 1,
    shipments: [{
      awbNumber: "MOCK-1",
      bookingStatus: "booked",
      deliveryMethod: "Standard",
      pickupLocation: "Golden Creation",
    }],
  }, { env: stagingEnv() });
  assert.equal(pickup.outcome, "not_sent");
  // F66 keeps the source gate closed; transport is never reached.
  assert.equal(pickup.errorCode, "PICKUP_EXECUTION_DISABLED");
  assert.equal(pickup.providerRequest, false);
  assert.equal(pickup.pickedUp, false);
  assert.equal(pickup.changesOrder, false);

  const ndr = await submitNdrAction({
    action: "RE-ATTEMPT",
    awb: "AWB1",
    statusCode: "EOD-74",
    attemptCount: 1,
    shipmentStatus: "Pending",
  }, { env: stagingEnv() });
  assert.equal(ndr.outcome, "not_sent");
  assert.equal(ndr.errorCode, "DELHIVERY_LIVE_BLOCKED");
  assert.equal(ndr.changesOrder, false);
});

test("B34DA label tracking and cancellation contracts stay fail closed", async () => {
  const {
    DELHIVERY_LABEL_EXECUTION_ENABLED,
    DELHIVERY_TRACKING_EXECUTION_ENABLED,
    DELHIVERY_CANCELLATION_CONTRACT_VERIFIED,
    evaluateLabelPrerequisites,
    interpretProviderLabelResponse,
    requestProviderLabel,
    interpretProviderTracking,
    requestProviderTracking,
    evaluateCancellationPrerequisites,
    requestProviderCancellation,
  } = await import("../services/delhivery-shipment-lifecycle.js");
  const shipment = { id: 9, orderId: 4, bookingStatus: "booked", awbNumber: "LIVEAWB1", shipmentType: "forward", rawStatus: "Manifested", providerStatus: "UD" };
  const env = stagingEnv();
  assert.equal(DELHIVERY_LABEL_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_CANCELLATION_CONTRACT_VERIFIED, false);
  assert.equal(evaluateLabelPrerequisites({ ...shipment, awbNumber: "" }).code, "AWB_MISSING");
  assert.equal(evaluateLabelPrerequisites({ ...shipment, awbNumber: "MOCK-1" }).mock, true);
  assert.equal(evaluateLabelPrerequisites(shipment, { orderId: 8 }).code, "SHIPMENT_ORDER_MISMATCH");
  assert.equal(interpretProviderLabelResponse({ packages: [{ wbn: "LIVEAWB1" }] }, "LIVEAWB1").documentKind, "provider-json");
  assert.equal(interpretProviderLabelResponse({ ok: true }, "LIVEAWB1").code, "LABEL_INVALID");
  assert.equal(interpretProviderLabelResponse({ packages: [{ wbn: "OTHER" }] }, "LIVEAWB1").code, "LABEL_AWB_MISMATCH");
  assert.equal(interpretProviderLabelResponse({ packages: [{ wbn: "LIVEAWB1", pdf_download_link: "https://evil.example/label.pdf" }] }, "LIVEAWB1").code, "LABEL_URL_REJECTED");
  let labelCalls = 0;
  const disabledLabel = await requestProviderLabel(shipment, { env, fetchImpl: async () => { labelCalls += 1; throw new Error("network"); } });
  assert.equal(disabledLabel.code, "LABEL_EXECUTION_DISABLED");
  assert.equal(labelCalls, 0);
  const label = await requestProviderLabel(shipment, {
    env,
    injectedTestExecution: true,
    fetchImpl: async (url, init) => {
      labelCalls += 1;
      assert.equal(String(url).includes("/api/p/packing_slip"), true);
      assert.equal(String(url).includes("wbns=LIVEAWB1"), true);
      assert.equal(init.redirect, "error");
      return jsonResponse({ packages: [{ wbn: "LIVEAWB1" }] });
    },
  });
  assert.equal(label.ok, true);
  assert.equal(label.requestCount, 1);
  const badOrigin = await requestProviderLabel(shipment, {
    env: stagingEnv({ DELHIVERY_STAGING_BASE_URL: "https://evil.example" }),
    injectedTestExecution: true,
    fetchImpl: async () => { labelCalls += 1; return jsonResponse({ packages: [{ wbn: "LIVEAWB1" }] }); },
  });
  assert.equal(badOrigin.ok, false);
  const redirected = await requestProviderLabel(shipment, {
    env,
    injectedTestExecution: true,
    fetchImpl: async () => ({ ok: true, status: 200, url: "https://evil.example/api/p/packing_slip", text: async () => JSON.stringify({ packages: [{ wbn: "LIVEAWB1" }] }) }),
  });
  assert.equal(redirected.ok, false);
  const timedOut = await requestProviderLabel(shipment, {
    env,
    injectedTestExecution: true,
    fetchImpl: async () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    },
  });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.requestCount, 1);

  const trackingBody = { ShipmentData: [{ Shipment: { AWB: "LIVEAWB1", Status: { Status: "In Transit", StatusType: "UD" }, Scans: [{ ScanDetail: { Scan: "In Transit", ScanType: "UD", ScanDateTime: "2026-12-13T08:00:00", ScannedLocation: "Delhi" } }] } }] };
  const tracked = interpretProviderTracking(trackingBody, "LIVEAWB1");
  assert.equal(tracked.ok, true);
  assert.equal(tracked.statusType, "UD");
  assert.equal(tracked.events[0].scannedAt, "2026-12-13T08:00:00");
  assert.equal(interpretProviderTracking({ ShipmentData: [{ Shipment: { AWB: "OTHER", Status: { StatusType: "UD" }, Scans: [] } }] }, "LIVEAWB1").code, "TRACKING_AWB_MISMATCH");
  assert.equal(interpretProviderTracking({ ShipmentData: [{ Shipment: { AWB: "LIVEAWB1", Status: { Status: "Mystery", StatusType: "ZZ" }, Scans: [] } }] }, "LIVEAWB1").statusType, "unknown");
  assert.equal(interpretProviderTracking({ nope: true }, "LIVEAWB1").code, "TRACKING_INVALID");
  const stale = interpretProviderTracking(trackingBody, "LIVEAWB1", { scannedAt: "2026-12-13T09:00:00", statusType: "DL", currentStatus: "Delivered" });
  assert.equal(stale.code, "TRACKING_STALE");
  assert.equal(stale.statusType, "DL");
  let trackingCalls = 0;
  const disabledTracking = await requestProviderTracking(shipment, { env, fetchImpl: async () => { trackingCalls += 1; throw new Error("network"); } });
  assert.equal(disabledTracking.code, "TRACKING_EXECUTION_DISABLED");
  assert.equal(trackingCalls, 0);
  const trackedRequest = await requestProviderTracking(shipment, {
    env,
    injectedTestExecution: true,
    fetchImpl: async (url) => {
      trackingCalls += 1;
      assert.equal(String(url).includes("/api/v1/packages/json/"), true);
      assert.equal(String(url).includes("waybill=LIVEAWB1"), true);
      return jsonResponse(trackingBody);
    },
  });
  assert.equal(trackedRequest.ok, true);
  assert.equal(trackedRequest.bookingCreated, false);
  assert.equal(trackedRequest.cancellationRequested, false);
  assert.equal(trackedRequest.paymentChanged, false);
  assert.equal(trackedRequest.stockChanged, false);
  const trackingFailure = await requestProviderTracking(shipment, {
    env,
    injectedTestExecution: true,
    fetchImpl: async () => jsonResponse({ error: "nope" }, 503),
  });
  assert.equal(trackingFailure.ok, false);
  assert.equal(trackingFailure.requestCount, 1);

  assert.equal(evaluateCancellationPrerequisites({ ...shipment, awbNumber: "" }, { confirm: true }).code, "AWB_MISSING");
  assert.equal(evaluateCancellationPrerequisites({ ...shipment, bookingStatus: "packing_saved" }, { confirm: true }).code, "CANCELLATION_STATE_INVALID");
  assert.equal(evaluateCancellationPrerequisites(shipment, { confirm: true, orderId: 1 }).code, "SHIPMENT_ORDER_MISMATCH");
  assert.equal(evaluateCancellationPrerequisites(shipment, { confirm: false }).code, "CANCELLATION_CONFIRMATION_REQUIRED");
  assert.equal(evaluateCancellationPrerequisites({ ...shipment, bookingStatus: "cancelled" }, { confirm: true }).code, "CANCELLATION_DUPLICATE");
  assert.equal(evaluateCancellationPrerequisites({ ...shipment, providerStatus: "DL", rawStatus: "Delivered" }, { confirm: true }).code, "CANCELLATION_DELIVERED");
  assert.equal(evaluateCancellationPrerequisites({ ...shipment, providerStatus: "UD", rawStatus: "In Transit" }, { confirm: true }).code, "CANCELLATION_STATE_UNSUPPORTED");
  assert.equal(evaluateCancellationPrerequisites({ ...shipment, shipmentType: "" }, { confirm: true }).code, "CANCELLATION_SHIPMENT_TYPE_UNRESOLVED");
  assert.equal(evaluateCancellationPrerequisites({ ...shipment, shipmentType: "reverse" }, { confirm: true }).code, "CANCELLATION_SHIPMENT_TYPE_UNSUPPORTED");
  const cancelled = await requestProviderCancellation(shipment, { confirm: true });
  assert.equal(cancelled.code, "CANCELLATION_EXECUTION_DISABLED");
  assert.equal(cancelled.providerRequest, false);
  assert.equal(cancelled.retried, false);
  assert.equal(cancelled.cancelled, false);
});

test("B34DC cancellation request stays unverified on success and closed for execution", async () => {
  const {
    DELHIVERY_CANCELLATION_CONTRACT_VERIFIED,
    DELHIVERY_CANCELLATION_REQUEST_CONTRACT_VERIFIED,
    DELHIVERY_CANCELLATION_RESPONSE_CONTRACT_VERIFIED,
    DELHIVERY_CANCELLATION_EXECUTION_ENABLED,
    evaluateCancellationPrerequisites,
    requestProviderCancellation,
    interpretProviderTracking,
  } = await import("../services/delhivery-shipment-lifecycle.js");
  const shipment = { id: 9, orderId: 4, bookingStatus: "booked", awbNumber: "LIVEAWB1", bookingReference: "GC-1", rawStatus: "Manifested", providerStatus: "UD", shipmentType: "forward" };
  assert.equal(DELHIVERY_CANCELLATION_CONTRACT_VERIFIED, false);
  assert.equal(DELHIVERY_CANCELLATION_REQUEST_CONTRACT_VERIFIED, true);
  assert.equal(DELHIVERY_CANCELLATION_RESPONSE_CONTRACT_VERIFIED, false);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);
  assert.equal(evaluateCancellationPrerequisites(shipment, { confirm: true }).ok, true);
  assert.equal(evaluateCancellationPrerequisites({ ...shipment, awbNumber: "MOCK-1" }, { confirm: true }).mock, true);
  assert.equal(evaluateCancellationPrerequisites(shipment, { confirm: true, awb: "OTHER" }).code, "CLIENT_AWB_REJECTED");
  assert.equal(evaluateCancellationPrerequisites({ ...shipment, rawStatus: "In Transit", providerStatus: "UD" }, { confirm: true }).code, "CANCELLATION_STATE_UNSUPPORTED");
  let calls = 0;
  const closed = await requestProviderCancellation(shipment, {
    confirm: true,
    env: stagingEnv(),
    fetchImpl: async () => { calls += 1; throw new Error("network"); },
  });
  assert.equal(closed.code, "CANCELLATION_EXECUTION_DISABLED");
  assert.equal(closed.cancelled, false);
  assert.equal(closed.requestContractVerified, true);
  assert.equal(closed.responseContractVerified, false);
  assert.equal(calls, 0);
  const unconfirmed = await requestProviderCancellation(shipment, {
    confirm: true,
    injectedTestExecution: true,
    env: stagingEnv(),
    fetchImpl: async (url, init) => {
      calls += 1;
      assert.equal(String(url).includes("/api/p/edit"), true);
      assert.equal(init.method, "POST");
      assert.equal(init.headers.Authorization, `Token ${STAGING_TOKEN}`);
      assert.equal(init.headers["Content-Type"], "application/json");
      assert.deepEqual(JSON.parse(init.body), { waybill: "LIVEAWB1", cancellation: "true" });
      assert.equal(init.redirect, "error");
      return jsonResponse({ success: true, status: "Manifested" }, 200);
    },
  });
  assert.equal(calls, 1);
  assert.equal(unconfirmed.cancelled, false);
  assert.equal(unconfirmed.code, "CANCELLATION_OUTCOME_UNCONFIRMED");
  assert.equal(unconfirmed.retried, false);
  assert.equal(unconfirmed.awbNumber, "LIVEAWB1");
  assert.equal(unconfirmed.bookingReference, "GC-1");
  assert.equal(unconfirmed.restoresStock, false);
  assert.equal(unconfirmed.refundsPayment, false);
  assert.equal(unconfirmed.busyChanged, false);
  assert.equal(unconfirmed.notificationSent, false);
  const malformed = await requestProviderCancellation({ ...shipment, id: 10 }, {
    confirm: true,
    injectedTestExecution: true,
    env: stagingEnv(),
    fetchImpl: async () => ({ ok: true, status: 200, text: async () => "not-json" }),
  });
  assert.equal(malformed.cancelled, false);
  assert.equal(malformed.outcome, "reconciliation_required");
  const timedOut = await requestProviderCancellation({ ...shipment, id: 11 }, {
    confirm: true,
    injectedTestExecution: true,
    env: stagingEnv(),
    fetchImpl: async () => {
      const error = new Error("aborted");
      error.name = "AbortError";
      throw error;
    },
  });
  assert.equal(timedOut.code, "CANCELLATION_OUTCOME_UNRESOLVED");
  assert.equal(timedOut.requestCount, 1);
  const manifested = interpretProviderTracking({ ShipmentData: [{ Shipment: { AWB: "LIVEAWB1", Status: { Status: "Manifested", StatusType: "UD" }, Scans: [{ ScanDetail: { Scan: "Manifested", ScanType: "UD", ScanDateTime: "2026-12-13T08:00:00", ScannedLocation: "Delhi" } }] } }] }, "LIVEAWB1");
  assert.equal(manifested.displayStatus, "Manifested / Undelivered");
  assert.equal(manifested.cancellationConfirmed, false);
  const returning = interpretProviderTracking({ ShipmentData: [{ Shipment: { AWB: "LIVEAWB1", Status: { Status: "In Transit", StatusType: "RT" }, Scans: [{ ScanDetail: { Scan: "In Transit", ScanType: "RT", ScanDateTime: "2026-12-13T09:00:00", ScannedLocation: "Delhi" } }] } }] }, "LIVEAWB1");
  assert.equal(returning.statusType, "RT");
  assert.equal(returning.displayStatus, "Return to Origin in progress");
  assert.equal(returning.returnCompleted, false);
  const canceled = interpretProviderTracking({ ShipmentData: [{ Shipment: { AWB: "LIVEAWB1", Status: { Status: "Canceled", StatusType: "CN" }, Scans: [{ ScanDetail: { Scan: "Canceled", ScanType: "CN", ScanDateTime: "2026-12-13T10:00:00", ScannedLocation: "Delhi" } }] } }] }, "LIVEAWB1");
  assert.equal(canceled.statusType, "CN");
  assert.equal(canceled.displayStatus, "Cancellation status reported by provider");
  assert.equal(canceled.cancellationConfirmed, false);
});

test("API timeouts classify as reconciliation and never invent a booked AWB", async () => {
  const timedOut = await createDelhiveryShipment(baseShipment(), {
    env: stagingEnv(),
    fetchImpl: async (_url, options) => new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      });
    }),
  });
  assert.equal(timedOut.outcome, "reconciliation_required");
  assert.equal(timedOut.errorCode, "DELHIVERY_TIMEOUT");
  assert.equal(timedOut.awbs.length, 0);
  assert.equal(JSON.stringify(timedOut).includes(STAGING_TOKEN), false);
});

function cancellationShipment(overrides = {}) {
  return {
    id: 9,
    orderId: 4,
    bookingStatus: "booked",
    awbNumber: "LIVEAWB1",
    bookingReference: "GC-1",
    rawStatus: "Manifested",
    providerStatus: "UD",
    shipmentType: "forward",
    ...overrides,
  };
}

function createCancellationFake(script = {}) {
  const shipments = new Map([[9, {
    id: 9,
    order_id: 4,
    awb_number: "LIVEAWB1",
    booking_reference: "GC-1",
    booking_status: "booked",
    provider_status: "Manifested",
    shipment_type: "forward",
    ...(script.shipment || {}),
  }]]);
  const attempts = script.attempts ? script.attempts.map((row) => ({ ...row })) : [];
  let operations = script.operations ? script.operations.map((row) => ({ ...row })) : [];
  let nextId = Math.max(0, ...operations.map((row) => Number(row.id) || 0)) + 1;
  const state = { inserts: 0, updates: 0, commits: 0, begins: 0, dispatchesBeforeCommit: 0, released: 0, destroyed: 0 };

  function activeOperation(shipmentId) {
    return operations.find((row) => Number(row.shipment_id) === Number(shipmentId) && ["reserved", "confirmed", "reconciliation_required"].includes(row.operation_status));
  }

  function query(sql, params, callback) {
    const text = String(sql).replace(/\s+/g, " ").trim();
    try {
      if (text.startsWith("SELECT id, order_id, awb_number, booking_reference")) {
        const row = shipments.get(Number(params[0]));
        callback(null, row ? [{ ...row }] : []);
        return;
      }
      if (text.includes("FROM delhivery_tracking_events")) {
        callback(null, script.trackingRawStatus ? [{ raw_status: script.trackingRawStatus }] : []);
        return;
      }
      if (text.includes("FROM delhivery_pickup_shipments")) {
        callback(null, []);
        return;
      }
      if (text.startsWith("SELECT id, attempt_status FROM delhivery_booking_attempts")) {
        callback(null, attempts.filter((row) => Number(row.shipment_id) === Number(params[0])).map((row) => ({ ...row })));
        return;
      }
      if (text.startsWith("SELECT id, shipment_id, awb_number, booking_reference, owner_admin_id, operation_status") && text.includes("WHERE shipment_id")) {
        const row = activeOperation(params[0]);
        callback(null, row ? [{ ...row }] : []);
        return;
      }
      if (text.startsWith("SELECT id, shipment_id, awb_number, booking_reference, owner_admin_id, operation_status") && text.includes("WHERE id")) {
        const row = operations.find((item) => Number(item.id) === Number(params[0]));
        callback(null, row ? [{ ...row }] : []);
        return;
      }
      if (text.startsWith("INSERT INTO delhivery_cancellation_operations")) {
        if (script.insertError) {
          callback(script.insertError);
          return;
        }
        if (activeOperation(params[0])) {
          const error = new Error("duplicate");
          error.code = "ER_DUP_ENTRY";
          error.errno = 1062;
          callback(error);
          return;
        }
        state.inserts += 1;
        const row = {
          id: nextId,
          shipment_id: params[0],
          awb_number: params[1],
          booking_reference: params[2],
          owner_admin_id: params[3],
          operation_status: "reserved",
        };
        nextId += 1;
        operations.push(row);
        callback(null, { insertId: row.id, affectedRows: script.insertAffectedRows ?? 1 });
        return;
      }
      if (text.startsWith("UPDATE delhivery_cancellation_operations")) {
        const [status, , , id, shipmentId, awb, bookingReference, owner, expected] = params;
        const row = operations.find((item) => Number(item.id) === Number(id));
        if (script.updateAffectedRows != null) {
          callback(null, { affectedRows: script.updateAffectedRows });
          return;
        }
        if (!row || Number(row.shipment_id) !== Number(shipmentId) || row.awb_number !== awb || row.booking_reference !== bookingReference || Number(row.owner_admin_id) !== Number(owner) || row.operation_status !== expected) {
          callback(null, { affectedRows: 0 });
          return;
        }
        row.operation_status = status;
        state.updates += 1;
        callback(null, { affectedRows: 1 });
        return;
      }
      callback(new Error(`Unexpected SQL: ${text}`));
    } catch (error) {
      callback(error);
    }
  }

  function getConnection(callback) {
    let snapshot = operations.map((row) => ({ ...row }));
    const connection = {
      beginTransaction(cb) {
        state.begins += 1;
        if (script.beginError) return cb(script.beginError);
        snapshot = operations.map((row) => ({ ...row }));
        cb();
      },
      commit(cb) {
        if (script.commitError) return cb(script.commitError);
        state.commits += 1;
        cb();
      },
      rollback(cb) {
        if (script.rollbackError) return cb(script.rollbackError);
        operations = snapshot.map((row) => ({ ...row }));
        cb();
      },
      release() {
        state.released += 1;
        if (script.releaseError) throw script.releaseError;
      },
      destroy() {
        state.destroyed += 1;
      },
      query,
    };
    callback(null, connection);
  }

  return {
    state,
    getConnection,
    operations: () => operations.map((row) => ({ ...row })),
    read: async (sql, params) => {
      void sql;
      const shipmentId = Number(params?.[0] || 0);
      return operations.filter((row) => (shipmentId === 0 || Number(row.shipment_id) === shipmentId) && ["reserved", "confirmed", "reconciliation_required"].includes(row.operation_status));
    },
  };
}

test("B34G durable reservation binds shipment identity and rejects invalid owners", async () => {
  const {
    reserveDurableCancellation,
    DELHIVERY_CANCELLATION_EXECUTION_ENABLED,
  } = await import("../services/delhivery-shipment-lifecycle.js");
  const fake = createCancellationFake();
  const shipment = cancellationShipment();
  const base = { confirm: true, adminId: 7, shipmentId: 9, orderId: 4, persistence: fake };
  assert.equal((await reserveDurableCancellation(shipment, { ...base, adminId: 0 }, fake)).code, "CANCELLATION_OWNER_INVALID");
  assert.equal((await reserveDurableCancellation(shipment, { ...base, adminId: 1.5 }, fake)).code, "CANCELLATION_OWNER_INVALID");
  assert.equal((await reserveDurableCancellation(shipment, { ...base, confirm: false }, fake)).code, "CANCELLATION_CONFIRMATION_REQUIRED");
  const ineligible = createCancellationFake({ shipment: { booking_status: "packing_saved" } });
  assert.equal((await reserveDurableCancellation(shipment, base, ineligible)).code, "CANCELLATION_STATE_INVALID");
  const missingEvidence = createCancellationFake({ shipment: { provider_status: "", booking_status: "booked" } });
  assert.equal((await reserveDurableCancellation({ ...shipment, rawStatus: "" }, base, missingEvidence)).code, "CANCELLATION_STATE_UNRESOLVED");
  const unresolved = createCancellationFake({ attempts: [{ shipment_id: 9, attempt_status: "in_flight" }] });
  assert.equal((await reserveDurableCancellation(shipment, base, unresolved)).code, "CANCELLATION_BOOKING_UNRESOLVED");
  const reserved = await reserveDurableCancellation(shipment, base, fake);
  assert.equal(reserved.ok, true);
  assert.equal(reserved.operationStatus, "reserved");
  assert.equal(reserved.shipmentId, 9);
  assert.equal(reserved.awbNumber, "LIVEAWB1");
  assert.equal(reserved.bookingReference, "GC-1");
  assert.equal(reserved.ownerAdminId, 7);
  assert.equal(fake.state.inserts, 1);
  assert.equal(reserved.providerRequest, false);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);
});

test("B34G reservation uniqueness blocks duplicates before any second dispatch", async () => {
  const { reserveDurableCancellation, runDurableProviderCancellation } = await import("../services/delhivery-shipment-lifecycle.js");
  const mismatch = createCancellationFake({ insertAffectedRows: 0 });
  const shipment = cancellationShipment();
  const request = { confirm: true, adminId: 7, shipmentId: 9, orderId: 4, injectedTestExecution: true, env: stagingEnv() };
  assert.equal((await reserveDurableCancellation(shipment, request, mismatch)).code, "CANCELLATION_RESERVATION_AFFECTED_ROWS");
  assert.equal(mismatch.operations().length, 0);

  const fake = createCancellationFake();
  let calls = 0;
  const first = await runDurableProviderCancellation(shipment, {
    ...request,
    persistence: fake,
    fetchImpl: async () => {
      calls += 1;
      assert.equal(fake.state.commits >= 1, true);
      return jsonResponse({ success: true }, 200);
    },
  });
  assert.equal(calls, 1);
  assert.equal(first.cancelled, false);
  assert.equal(first.operationStatus, "reconciliation_required");
  assert.equal(first.retried, false);
  const duplicate = await runDurableProviderCancellation(shipment, {
    ...request,
    persistence: fake,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ success: true }, 200);
    },
  });
  assert.equal(duplicate.code, "CANCELLATION_OPERATION_EXISTS");
  assert.equal(calls, 1);
  assert.equal(duplicate.providerRequest, false);

  const raced = createCancellationFake();
  const [left, right] = await Promise.all([
    reserveDurableCancellation(shipment, request, raced),
    reserveDurableCancellation(shipment, request, raced),
  ]);
  const outcomes = [left, right];
  assert.equal(outcomes.filter((item) => item.ok).length, 1);
  assert.equal(outcomes.some((item) => item.code === "CANCELLATION_OPERATION_EXISTS" || item.code === "CANCELLATION_RESERVATION_CONFLICT"), true);
  assert.equal(raced.state.inserts, 1);

  const foreign = createCancellationFake({
    operations: [{ id: 3, shipment_id: 9, awb_number: "LIVEAWB1", booking_reference: "GC-1", owner_admin_id: 8, operation_status: "reserved" }],
  });
  const conflict = await reserveDurableCancellation(shipment, request, foreign);
  assert.equal(conflict.code, "CANCELLATION_RESERVATION_CONFLICT");
  assert.equal(conflict.existingOperation.ownerMatched, false);
  assert.equal(conflict.existingOperation.operationId, null);
});

test("B34G finalization requires exact binding and keeps duplicate protection", async () => {
  const { reserveDurableCancellation, finalizeDurableCancellation } = await import("../services/delhivery-shipment-lifecycle.js");
  const fake = createCancellationFake();
  const reserved = await reserveDurableCancellation(cancellationShipment(), { confirm: true, adminId: 7, shipmentId: 9, orderId: 4 }, fake);
  const binding = {
    operationId: reserved.operationId,
    shipmentId: 9,
    awb: "LIVEAWB1",
    bookingReference: "GC-1",
    ownerAdminId: 7,
    expectedStatus: "reserved",
  };
  assert.equal((await finalizeDurableCancellation({ ...binding, ownerAdminId: 8 }, "reconciliation_required", {}, fake)).code, "CANCELLATION_OWNER_MISMATCH");
  assert.equal((await finalizeDurableCancellation({ ...binding, shipmentId: 10 }, "reconciliation_required", {}, fake)).code, "CANCELLATION_SHIPMENT_MISMATCH");
  assert.equal((await finalizeDurableCancellation({ ...binding, awb: "OTHER" }, "reconciliation_required", {}, fake)).code, "CANCELLATION_AWB_MISMATCH");
  assert.equal((await finalizeDurableCancellation({ ...binding, bookingReference: "OTHER" }, "reconciliation_required", {}, fake)).code, "CANCELLATION_BOOKING_REFERENCE_MISMATCH");
  assert.equal((await finalizeDurableCancellation({ ...binding, expectedStatus: "confirmed" }, "reconciliation_required", {}, fake)).code, "CANCELLATION_PRIOR_STATE_INVALID");
  const affected = createCancellationFake({
    operations: [{ id: reserved.operationId, shipment_id: 9, awb_number: "LIVEAWB1", booking_reference: "GC-1", owner_admin_id: 7, operation_status: "reserved" }],
    updateAffectedRows: 0,
  });
  assert.equal((await finalizeDurableCancellation(binding, "reconciliation_required", {}, affected)).code, "CANCELLATION_FINALIZATION_AFFECTED_ROWS");

  const confirmedFake = createCancellationFake();
  const confirmedReservation = await reserveDurableCancellation(cancellationShipment(), { confirm: true, adminId: 7, shipmentId: 9 }, confirmedFake);
  const confirmed = await finalizeDurableCancellation(
    { ...binding, operationId: confirmedReservation.operationId },
    "confirmed",
    { syntheticTrustedResult: { source: "fake-only", confirmed: true } },
    confirmedFake
  );
  assert.equal(confirmed.operationStatus, "confirmed");
  assert.equal(confirmed.activeKeyRetained, true);
  assert.equal(confirmed.cancelled, false);
  const blocked = await reserveDurableCancellation(cancellationShipment(), { confirm: true, adminId: 7, shipmentId: 9 }, confirmedFake);
  assert.equal(blocked.code, "CANCELLATION_OPERATION_EXISTS");

  const rejectedFake = createCancellationFake();
  const rejectedReservation = await reserveDurableCancellation(cancellationShipment(), { confirm: true, adminId: 7, shipmentId: 9 }, rejectedFake);
  const unverified = await finalizeDurableCancellation(
    { ...binding, operationId: rejectedReservation.operationId },
    "rejected",
    {},
    rejectedFake
  );
  assert.equal(unverified.code, "CANCELLATION_REJECTION_UNVERIFIED");
  const rejected = await finalizeDurableCancellation(
    { ...binding, operationId: rejectedReservation.operationId },
    "rejected",
    { syntheticTrustedResult: { source: "fake-only", definitiveRejection: true } },
    rejectedFake
  );
  assert.equal(rejected.operationStatus, "rejected");
  assert.equal(rejected.activeKeyRetained, false);
  const afterReject = await reserveDurableCancellation(cancellationShipment(), { confirm: true, adminId: 7, shipmentId: 9 }, rejectedFake);
  assert.equal(afterReject.ok, true);

  const ambiguousFake = createCancellationFake();
  let calls = 0;
  const ambiguous = await (await import("../services/delhivery-shipment-lifecycle.js")).runDurableProviderCancellation(cancellationShipment(), {
    confirm: true,
    adminId: 7,
    shipmentId: 9,
    injectedTestExecution: true,
    persistence: ambiguousFake,
    env: stagingEnv(),
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ success: true }, 200);
    },
  });
  assert.equal(ambiguous.operationStatus, "reconciliation_required");
  assert.equal(ambiguous.cancelled, false);
  assert.equal(calls, 1);
  const again = await reserveDurableCancellation(cancellationShipment(), { confirm: true, adminId: 7, shipmentId: 9 }, ambiguousFake);
  assert.equal(again.code, "CANCELLATION_OPERATION_EXISTS");
});

test("B34G persistence uncertainty never dispatches or claims success", async () => {
  const { reserveDurableCancellation, runDurableProviderCancellation, finalizeDurableCancellation } = await import("../services/delhivery-shipment-lifecycle.js");
  const shipment = cancellationShipment();
  const request = { confirm: true, adminId: 7, shipmentId: 9, injectedTestExecution: true, env: stagingEnv() };
  let calls = 0;
  const begin = createCancellationFake({ beginError: Object.assign(new Error("begin"), { code: "BEGIN_FAILED" }) });
  const beginResult = await runDurableProviderCancellation(shipment, { ...request, persistence: begin, fetchImpl: async () => { calls += 1; return jsonResponse({}, 200); } });
  assert.equal(beginResult.ok, false);
  assert.equal(calls, 0);
  assert.equal(begin.state.inserts, 0);

  const rollback = createCancellationFake({ insertAffectedRows: 0, rollbackError: Object.assign(new Error("rollback"), { code: "ROLLBACK_FAILED" }) });
  const rollbackResult = await reserveDurableCancellation(shipment, request, rollback);
  assert.equal(rollbackResult.code, "CANCELLATION_PERSISTENCE_INDETERMINATE");
  assert.equal(rollbackResult.persistenceIndeterminate, true);

  const commit = createCancellationFake({ commitError: Object.assign(new Error("commit"), { code: "COMMIT_FAILED" }) });
  const commitResult = await runDurableProviderCancellation(shipment, { ...request, persistence: commit, fetchImpl: async () => { calls += 1; return jsonResponse({}, 200); } });
  assert.equal(commitResult.code, "CANCELLATION_PERSISTENCE_INDETERMINATE");
  assert.equal(calls, 0);
  assert.equal(commitResult.providerRequest, false);

  const cleanup = createCancellationFake({ releaseError: new Error("release") });
  const reserved = await reserveDurableCancellation(shipment, request, cleanup);
  assert.equal(reserved.ok, true);
  assert.equal(reserved.cleanupFailed, true);

  const finalFake = createCancellationFake({ commitError: Object.assign(new Error("commit"), { code: "COMMIT_FAILED" }) });
  finalFake.state.commits = 0;
  const seeded = createCancellationFake();
  const reservation = await reserveDurableCancellation(shipment, request, seeded);
  const updatesBefore = seeded.state.updates;
  const indeterminate = await finalizeDurableCancellation(
    { operationId: reservation.operationId, shipmentId: 9, awb: "LIVEAWB1", bookingReference: "GC-1", ownerAdminId: 7, expectedStatus: "reserved" },
    "reconciliation_required",
    {},
    createCancellationFake({
      operations: seeded.operations(),
      commitError: Object.assign(new Error("commit"), { code: "COMMIT_FAILED" }),
    })
  );
  assert.equal(indeterminate.code, "CANCELLATION_PERSISTENCE_INDETERMINATE");
  assert.equal(seeded.state.updates, updatesBefore);
  void finalFake;
});

test("B34G restart recovery keeps unresolved cancellation operations protected", async () => {
  const { inspectCancellationRecovery, reconcileReservedCancellationAfterRestart, reserveDurableCancellation } = await import("../services/delhivery-shipment-lifecycle.js");
  const fake = createCancellationFake({
    operations: [
      { id: 1, shipment_id: 9, awb_number: "LIVEAWB1", booking_reference: "GC-1", owner_admin_id: 7, operation_status: "reserved", created_at: "2020-01-01T00:00:00Z" },
    ],
  });
  const reserved = await inspectCancellationRecovery(fake, { shipmentId: 9 });
  assert.equal(reserved.readOnly, true);
  assert.equal(reserved.autoRelease, false);
  assert.equal(reserved.autoResend, false);
  assert.equal(reserved.ageBasedRelease, false);
  assert.equal(reserved.operations[0].protected, true);
  assert.equal(reserved.operations[0].dispatchAssumedAbsent, false);
  assert.equal((await reserveDurableCancellation(cancellationShipment(), { confirm: true, adminId: 7, shipmentId: 9 }, fake)).code, "CANCELLATION_OPERATION_EXISTS");

  const reconciled = await reconcileReservedCancellationAfterRestart(
    { operationId: 1, shipmentId: 9, awb: "LIVEAWB1", bookingReference: "GC-1", ownerAdminId: 7 },
    fake
  );
  assert.equal(reconciled.operationStatus, "reconciliation_required");
  assert.equal(reconciled.activeKeyRetained, true);
  assert.equal((await inspectCancellationRecovery(fake, { shipmentId: 9 })).operations[0].operationStatus, "reconciliation_required");

  const confirmed = createCancellationFake({
    operations: [{ id: 2, shipment_id: 9, awb_number: "LIVEAWB1", booking_reference: "GC-1", owner_admin_id: 7, operation_status: "confirmed" }],
  });
  assert.equal((await inspectCancellationRecovery(confirmed, { shipmentId: 9 })).operations[0].protected, true);
  assert.equal((await reserveDurableCancellation(cancellationShipment(), { confirm: true, adminId: 11, shipmentId: 9 }, confirmed)).providerRequest, false);
});

test("B34G closed cancellation does not reserve, resolve credentials, or call a provider", async () => {
  const lifecycle = await import("../services/delhivery-shipment-lifecycle.js");
  const {
    DELHIVERY_LIVE_BOOKING_ENABLED,
    DELHIVERY_STAGING_BOOKING_ENABLED,
    DELHIVERY_PRODUCTION_PILOT_ENABLED,
  } = await import("../services/delhivery-live-booking-adapter.js");
  let calls = 0;
  let persistenceCalls = 0;
  const closed = await lifecycle.requestProviderCancellation(cancellationShipment(), {
    confirm: true,
    env: { ...stagingEnv(), DELHIVERY_CANCELLATION_EXECUTION_ENABLED: "true" },
    persistence: { getConnection() { persistenceCalls += 1; } },
    fetchImpl: async () => { calls += 1; throw new Error("network"); },
  });
  assert.equal(closed.code, "CANCELLATION_EXECUTION_DISABLED");
  assert.equal(closed.reservationWritten, false);
  assert.equal(closed.credentialResolved, false);
  assert.equal(calls, 0);
  assert.equal(persistenceCalls, 0);
  const interpreted = lifecycle.interpretCancellationResponse(200, { success: true, status: "Canceled" }, "LIVEAWB1");
  assert.equal(interpreted.confirmed, false);
  assert.equal(interpreted.cancelled, false);
  assert.equal(lifecycle.DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);
  assert.equal(lifecycle.DELHIVERY_CANCELLATION_RESPONSE_CONTRACT_VERIFIED, false);
  assert.equal(lifecycle.DELHIVERY_LABEL_EXECUTION_ENABLED, true);
  assert.equal(lifecycle.DELHIVERY_TRACKING_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
  const source = fs.readFileSync(fileURLToPath(new URL("../controllers/delhivery-admin.controller.js", import.meta.url)), "utf8");
  assert.equal(source.includes("DELHIVERY_STAGING_CONNECTION_VERIFY_ENABLED = false"), true);
  assert.equal(source.includes("DELHIVERY_STAGING_PACKING_ENABLED = false"), true);
  assert.equal(source.includes("DELHIVERY_STAGING_READONLY_EXECUTION_ENABLED = false"), true);
});

test("B34G cancellation side effects stay absent", async () => {
  const { runDurableProviderCancellation } = await import("../services/delhivery-shipment-lifecycle.js");
  const fake = createCancellationFake();
  const result = await runDurableProviderCancellation(cancellationShipment(), {
    confirm: true,
    adminId: 7,
    shipmentId: 9,
    injectedTestExecution: true,
    persistence: fake,
    env: stagingEnv(),
    fetchImpl: async () => jsonResponse({ success: true }, 200),
  });
  assert.equal(result.paymentChanged, false);
  assert.equal(result.refundsPayment, false);
  assert.equal(result.restoresStock, false);
  assert.equal(result.busyChanged, false);
  assert.equal(result.notificationSent, false);
  assert.equal(result.changesOrder, false);
  assert.equal(result.cancelled, false);
});

test("B34G migration and isolated frontend source stay static and unexecuted", async () => {
  const migration = fs.readFileSync(fileURLToPath(new URL("../scripts/delhivery-cancellation-migration.sql", import.meta.url)), "utf8");
  const vite = fs.readFileSync(fileURLToPath(new URL("../../saas-panel/vite.config.js", import.meta.url)), "utf8");
  for (const status of ["reserved", "confirmed", "rejected", "reconciliation_required"]) {
    assert.equal(migration.includes(`'${status}'`), true);
  }
  assert.equal(migration.includes("chk_delhivery_cancellation_status"), true);
  assert.equal(migration.includes("UNIQUE KEY uq_delhivery_cancellation_active"), true);
  assert.equal(migration.includes("FOREIGN KEY (shipment_id) REFERENCES delhivery_shipments (id)"), true);
  assert.equal(migration.includes("operation_status IN ('reserved', 'confirmed', 'reconciliation_required')"), true);
  assert.equal(migration.includes("ON DELETE RESTRICT"), true);
  assert.equal(/ALTER TABLE\s+(orders|payment_settings|delhivery_booking_attempts|delhivery_shipments)/i.test(migration), false);
  assert.equal(migration.includes("CREATE TABLE IF NOT EXISTS delhivery_cancellation_operations"), true);
  assert.equal(migration.includes("PROVISIONAL"), true);
  assert.equal(vite.includes("GC_ISOLATED_TEST"), true);
  assert.equal(vite.includes("http://127.0.0.1:5001"), true);
  assert.equal(vite.includes("host: '127.0.0.1'"), true);
  assert.equal(vite.includes("'/api': isolatedBackend"), true);
  assert.equal(vite.includes("'/images': isolatedBackend"), true);
  assert.equal(vite.includes("'http://localhost:5000'"), true);
  assert.equal(vite.includes("process.env.VITE_PROXY"), false);
  const customerVite = fs.readFileSync(fileURLToPath(new URL("../../frontend/vite.config.js", import.meta.url)), "utf8");
  assert.equal(customerVite.includes("GC_ISOLATED_TEST"), true);
  assert.equal(customerVite.includes("http://127.0.0.1:5001"), true);
  assert.equal(customerVite.includes("port: 5174"), true);
  assert.equal(customerVite.includes("http://localhost:5000"), true);
  assert.equal(customerVite.includes("process.env.VITE_PROXY"), false);
});

const OBSERVED_PDF_HOST = "express-hq-prod.s3.ap-south-1.amazonaws.com";
const OBSERVED_PDF_QUERY = "X-Amz-Signature=fake-signature&X-Amz-Expires=60";

function observedPdfUrl(awb = "LIVEAWB1", query = OBSERVED_PDF_QUERY) {
  return `https://${OBSERVED_PDF_HOST}/packing-slip/${awb}.pdf${query ? `?${query}` : ""}`;
}

function observedPdfBody(overrides = {}) {
  return {
    packages: [{
      wbn: "LIVEAWB1",
      pdf_download_link: observedPdfUrl(),
      pdf_encoding: "base64",
      ...overrides,
    }],
    packages_found: 1,
  };
}

test("B39 official PDF label path stays fail closed and retrieves only a trusted fake PDF", async () => {
  const {
    DELHIVERY_LABEL_EXECUTION_ENABLED,
    DELHIVERY_TRACKING_EXECUTION_ENABLED,
    requestProviderPdfLabel,
    interpretProviderTracking,
    requestProviderTracking,
  } = await import("../services/delhivery-shipment-lifecycle.js");
  const {
    mapOfficialLabelSize,
    officialPdfRequestQuery,
    parseOfficialPdfLabelResponse,
    approveOfficialPdfUrl,
    validateOfficialPdfBytes,
    renderMockLabelPdf,
    inspectOfficialPdfEngine,
    OFFICIAL_PDF_MAX_BYTES,
    OFFICIAL_PDF_RESPONSE_CONTRACT_OBSERVED,
    OFFICIAL_PDF_RESPONSE_CONTRACT_VERIFIED,
    OFFICIAL_PDF_STORAGE_DOWNLOAD_ENABLED,
    OFFICIAL_PDF_STORAGE_HOSTS_VERIFIED,
    OFFICIAL_PDF_STORAGE_HOST_OBSERVED,
    OFFICIAL_PDF_ABSENT_CONTENT_TYPE_OBSERVED,
  } = await import("../services/delhivery-label.js");
  const { fetchProviderStoragePdf } = await import("../services/delhivery-client.js");
  const shipment = { id: 9, orderId: 4, bookingStatus: "booked", awbNumber: "LIVEAWB1" };
  const env = stagingEnv();
  const { PDFDocument: FixturePdfDocument } = await import("pdf-lib");
  const syntheticOfficialPdf = async (width, height) => {
    const document = await FixturePdfDocument.create();
    document.addPage([width, height]);
    const created = document.getPage(0);
    created.setMediaBox(0, 0, width, height);
    created.setCropBox(0, 0, width, height);
    return Buffer.from(await document.save());
  };
  const encryptedOfficialPdf = () => {
    const objects = [
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n",
      "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /CropBox [0 0 595.28 841.89] /Rotate 0 >>\nendobj\n",
      "4 0 obj\n<< /Filter /Standard /V 1 /R 2 /O <0000000000000000000000000000000000000000000000000000000000000000> /U <0000000000000000000000000000000000000000000000000000000000000000> /P -4 >>\nendobj\n",
    ];
    let body = "%PDF-1.4\n";
    const offsets = [0];
    for (const object of objects) {
      offsets.push(Buffer.byteLength(body));
      body += object;
    }
    const xrefOffset = Buffer.byteLength(body);
    let xref = "xref\n0 5\n0000000000 65535 f \n";
    for (let index = 1; index <= 4; index += 1) xref += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
    body += `${xref}trailer\n<< /Size 5 /Root 1 0 R /Encrypt 4 0 R /ID [<00> <00>] >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    return Buffer.from(body);
  };
  const signatureOnlyPdf = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");
  const malformedPdf = Buffer.from("%PDF-1.4\nthis is not a loadable pdf\n%%EOF\n");
  const thermalPdf = await syntheticOfficialPdf(288, 432);
  const a4Pdf = await syntheticOfficialPdf(595, 842);
  const wrongPdf = await syntheticOfficialPdf(612, 792);
  const truncatedPdf = thermalPdf.subarray(0, Math.floor(thermalPdf.length / 2));
  const encryptedPdf = encryptedOfficialPdf();
  const zeroPagePdf = (() => {
    const objects = [
      "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n",
      "2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\n",
    ];
    let body = "%PDF-1.4\n";
    const offsets = [0];
    for (const object of objects) {
      offsets.push(Buffer.byteLength(body));
      body += object;
    }
    const xrefOffset = Buffer.byteLength(body);
    let xref = "xref\n0 3\n0000000000 65535 f \n";
    for (let index = 1; index <= 2; index += 1) xref += `${String(offsets[index]).padStart(10, "0")} 00000 n \n`;
    body += `${xref}trailer\n<< /Size 3 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    return Buffer.from(body);
  })();
  const pdf = thermalPdf;
  const publicAddress = "93.184.216.34";
  let lookups = 0;
  const lookup = async (host) => {
    lookups += 1;
    assert.equal(host, OBSERVED_PDF_HOST);
    return [{ address: publicAddress }];
  };
  const pdfConnect = (extra = {}) => async (request) => {
    assert.equal(request.address, publicAddress);
    assert.equal(request.servername, OBSERVED_PDF_HOST);
    assert.equal(request.hostHeader, OBSERVED_PDF_HOST);
    assert.equal(request.headers.Host, OBSERVED_PDF_HOST);
    assert.equal(request.headers.Authorization, undefined);
    assert.equal(request.rejectUnauthorized, true);
    assert.equal(request.path.startsWith("/packing-slip/LIVEAWB1.pdf?"), true);
    assert.equal(request.path.includes(OBSERVED_PDF_QUERY), true);
    assert.equal(JSON.stringify(request.headers).includes("Token"), false);
    return {
      status: extra.status ?? 200,
      contentType: Object.prototype.hasOwnProperty.call(extra, "contentType") ? extra.contentType : "application/pdf",
      contentLength: extra.contentLength ?? (extra.bytes || pdf).length,
      bytes: extra.bytes || pdf,
      remoteAddress: extra.remoteAddress || request.address,
      redirected: extra.redirected === true,
    };
  };
  assert.equal(DELHIVERY_LABEL_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_EXECUTION_ENABLED, true);
  assert.equal(OFFICIAL_PDF_RESPONSE_CONTRACT_OBSERVED, true);
  assert.equal(OFFICIAL_PDF_RESPONSE_CONTRACT_VERIFIED, false);
  assert.equal(OFFICIAL_PDF_STORAGE_DOWNLOAD_ENABLED, false);
  assert.equal(OFFICIAL_PDF_STORAGE_HOSTS_VERIFIED, true);
  assert.equal(OFFICIAL_PDF_ABSENT_CONTENT_TYPE_OBSERVED, true);
  assert.equal(OFFICIAL_PDF_STORAGE_HOST_OBSERVED, OBSERVED_PDF_HOST);
  assert.equal(mapOfficialLabelSize("A4").pdfSize, "A4");
  assert.equal(mapOfficialLabelSize("4x6").pdfSize, "4R");
  assert.equal(mapOfficialLabelSize("4R").printSize, "4x6");
  assert.equal(mapOfficialLabelSize("LETTER").code, "LABEL_SIZE_INVALID");
  assert.equal(mapOfficialLabelSize("").code, "LABEL_SIZE_INVALID");
  assert.equal(mapOfficialLabelSize().code, "LABEL_SIZE_INVALID");
  assert.equal(officialPdfRequestQuery("LIVEAWB1", "4x6").query.pdf, "true");
  assert.equal(officialPdfRequestQuery("LIVEAWB1", "4x6").query.pdf_size, "4R");
  assert.equal(officialPdfRequestQuery("LIVEAWB1", "A4").query.wbns, "LIVEAWB1");

  const parsed = parseOfficialPdfLabelResponse(observedPdfBody(), "LIVEAWB1");
  assert.equal(parsed.ok, true);
  assert.equal(parsed.providerUrl, observedPdfUrl());
  assert.equal(parsed.pdfEncoding, "base64");
  assert.equal(parsed.pdfEncodingAuthorizesLabel, false);
  assert.equal(parsed.universalContractVerified, false);
  assert.equal(parseOfficialPdfLabelResponse(observedPdfBody({ wbn: "LIVEAWB1", pdf_download_link: "" }), "LIVEAWB1").code, "LABEL_PDF_URL_MISSING");
  assert.equal(parseOfficialPdfLabelResponse({ ok: true }, "LIVEAWB1").code, "LABEL_INVALID");
  assert.equal(parseOfficialPdfLabelResponse(observedPdfBody({ wbn: "OTHER", pdf_download_link: observedPdfUrl("OTHER") }), "LIVEAWB1").code, "LABEL_AWB_MISMATCH");
  assert.equal(parseOfficialPdfLabelResponse({ packages: [{ wbn: "LIVEAWB1", pdf_download_link: observedPdfUrl() }, { wbn: "LIVEAWB1", pdf_download_link: observedPdfUrl() }], packages_found: 2 }, "LIVEAWB1").code, "LABEL_PACKAGES_AMBIGUOUS");
  assert.equal(parseOfficialPdfLabelResponse({ packages: [{ wbn: "LIVEAWB1", pdf_download_link: observedPdfUrl(), extra: "https://evil.example/other.pdf" }], packages_found: 1 }, "LIVEAWB1").code, "LABEL_URL_AMBIGUOUS");
  assert.equal(parseOfficialPdfLabelResponse(observedPdfBody({ pdf_download_link: "http://express-hq-prod.s3.ap-south-1.amazonaws.com/packing-slip/LIVEAWB1.pdf" }), "LIVEAWB1").code, "LABEL_URL_REJECTED");
  assert.equal(parseOfficialPdfLabelResponse(observedPdfBody(), "LIVEAWB1", { status: 500 }).code, "LABEL_HTTP_ERROR");
  assert.equal(parseOfficialPdfLabelResponse(observedPdfBody(), "MOCK-1").code, "MOCK_AWB_REAL_LABEL_REJECTED");

  const approved = await approveOfficialPdfUrl(observedPdfUrl(), { awb: "LIVEAWB1", lookup });
  assert.equal(approved.ok, true);
  assert.equal(approved.url, observedPdfUrl());
  assert.equal(approved.pinnedAddress, publicAddress);
  assert.equal(approved.storageDownloadEnabled, false);
  assert.equal((await approveOfficialPdfUrl("https://labels.example.test/packing-slip/LIVEAWB1.pdf", { awb: "LIVEAWB1", lookup })).code, "LABEL_URL_REJECTED");
  assert.equal((await approveOfficialPdfUrl("https://other.s3.ap-south-1.amazonaws.com/packing-slip/LIVEAWB1.pdf", { awb: "LIVEAWB1", lookup })).code, "LABEL_URL_REJECTED");
  assert.equal((await approveOfficialPdfUrl(`http://${OBSERVED_PDF_HOST}/packing-slip/LIVEAWB1.pdf`, { awb: "LIVEAWB1", lookup })).code, "LABEL_URL_REJECTED");
  assert.equal((await approveOfficialPdfUrl(`https://user:pass@${OBSERVED_PDF_HOST}/packing-slip/LIVEAWB1.pdf`, { awb: "LIVEAWB1", lookup })).code, "LABEL_URL_REJECTED");
  assert.equal((await approveOfficialPdfUrl(`https://${OBSERVED_PDF_HOST}:8443/packing-slip/LIVEAWB1.pdf`, { awb: "LIVEAWB1", lookup })).code, "LABEL_URL_REJECTED");
  assert.equal((await approveOfficialPdfUrl(`${observedPdfUrl()}#frag`, { awb: "LIVEAWB1", lookup })).code, "LABEL_URL_REJECTED");
  assert.equal((await approveOfficialPdfUrl(`https://${OBSERVED_PDF_HOST}/packing-slip/OTHER.pdf?${OBSERVED_PDF_QUERY}`, { awb: "LIVEAWB1", lookup })).code, "LABEL_URL_REJECTED");
  assert.equal((await approveOfficialPdfUrl(`https://${OBSERVED_PDF_HOST}/packing-slip/../LIVEAWB1.pdf`, { awb: "LIVEAWB1", lookup })).code, "LABEL_URL_REJECTED");
  assert.equal((await approveOfficialPdfUrl(observedPdfUrl(), { awb: "LIVEAWB1", lookup: async () => [{ address: "127.0.0.1" }] })).code, "LABEL_URL_REJECTED");
  assert.equal((await approveOfficialPdfUrl(observedPdfUrl(), { awb: "LIVEAWB1", lookup: async () => [{ address: "10.0.0.8" }] })).code, "LABEL_URL_REJECTED");
  assert.equal((await approveOfficialPdfUrl(observedPdfUrl(), { awb: "LIVEAWB1", lookup: async () => [{ address: "169.254.169.254" }] })).code, "LABEL_URL_REJECTED");
  assert.equal((await approveOfficialPdfUrl(observedPdfUrl(), { awb: "LIVEAWB1", lookup: async () => [{ address: "::1" }] })).code, "LABEL_URL_REJECTED");
  assert.equal((await approveOfficialPdfUrl(observedPdfUrl(), { awb: "LIVEAWB1", lookup: async () => [{ address: "100.64.0.8" }] })).code, "LABEL_URL_REJECTED");
  assert.equal((await approveOfficialPdfUrl(observedPdfUrl(), { awb: "LIVEAWB1", lookup: async () => [{ address: publicAddress }, { address: "10.0.0.8" }] })).code, "LABEL_URL_REJECTED");
  assert.equal(validateOfficialPdfBytes(Buffer.from("<html>no</html>"), "text/html").code, "LABEL_CONTENT_TYPE_MISMATCH");
  assert.equal(validateOfficialPdfBytes(signatureOnlyPdf, "").code, "LABEL_CONTENT_TYPE_MISMATCH");
  assert.equal(validateOfficialPdfBytes(signatureOnlyPdf, "", OFFICIAL_PDF_MAX_BYTES, 0, { allowAbsentOfficialContentType: true }).ok, true);
  assert.equal(validateOfficialPdfBytes(Buffer.from("%PDX-1.4"), "application/pdf").code, "LABEL_SIGNATURE_MISMATCH");
  assert.equal(validateOfficialPdfBytes(Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(OFFICIAL_PDF_MAX_BYTES, 65)]), "application/pdf").code, "LABEL_TOO_LARGE");
  assert.equal(validateOfficialPdfBytes(pdf, "application/pdf", OFFICIAL_PDF_MAX_BYTES, pdf.length + 4).code, "LABEL_PDF_INCOMPLETE");
  assert.equal(validateOfficialPdfBytes(pdf, "application/pdf").signatureOnly, true);
  assert.equal(validateOfficialPdfBytes(pdf, "application/pdf").completePdfVerified, false);
  assert.equal((await inspectOfficialPdfEngine(thermalPdf)).code, "LABEL_SIZE_INVALID");
  assert.equal((await inspectOfficialPdfEngine(thermalPdf, { pdfSize: "LETTER" })).code, "LABEL_SIZE_INVALID");
  assert.equal((await inspectOfficialPdfEngine(malformedPdf, { pdfSize: "4R" })).code, "LABEL_PDF_ENGINE_INVALID");
  assert.equal((await inspectOfficialPdfEngine(signatureOnlyPdf, { pdfSize: "4R" })).code, "LABEL_PDF_ENGINE_INVALID");
  assert.equal((await inspectOfficialPdfEngine(truncatedPdf, { pdfSize: "4R" })).code, "LABEL_PDF_ENGINE_INVALID");
  assert.equal((await inspectOfficialPdfEngine(wrongPdf, { pdfSize: "4R" })).code, "LABEL_PDF_ENGINE_INVALID");
  assert.equal((await inspectOfficialPdfEngine(encryptedPdf, { pdfSize: "A4" })).code, "LABEL_PDF_ENCRYPTED");
  assert.equal((await inspectOfficialPdfEngine(zeroPagePdf, { pdfSize: "4R" })).code, "LABEL_PDF_ENGINE_INVALID");
  const thermalEngine = await inspectOfficialPdfEngine(thermalPdf, { pdfSize: "4R" });
  assert.equal(thermalEngine.ok, true);
  assert.equal(thermalEngine.pageCount, 1);
  assert.equal(thermalEngine.pages[0].mediaWidthPoints, 288);
  assert.equal(thermalEngine.pages[0].mediaHeightPoints, 432);
  assert.equal(thermalEngine.pages[0].cropWidthPoints, 288);
  assert.equal(thermalEngine.pages[0].cropHeightPoints, 432);
  assert.equal([0, 90, 180, 270].includes(thermalEngine.pages[0].rotationDegrees), true);
  assert.equal(thermalEngine.completePdfVerified, true);
  assert.equal(thermalEngine.barcodeVerified, false);
  const a4Engine = await inspectOfficialPdfEngine(a4Pdf, { pdfSize: "A4" });
  assert.equal(a4Engine.ok, true);
  assert.equal(a4Engine.pageCount, 1);
  assert.equal(a4Engine.pages[0].mediaWidthPoints, 595);
  assert.equal(a4Engine.pages[0].mediaHeightPoints, 842);
  assert.equal(a4Engine.completePdfVerified, true);
  assert.equal((await inspectOfficialPdfEngine(thermalPdf, { pdfSize: "A4" })).code, "LABEL_PDF_ENGINE_INVALID");
  assert.equal((await inspectOfficialPdfEngine(a4Pdf, { pdfSize: "4R" })).code, "LABEL_PDF_ENGINE_INVALID");
  const swappedThermal = await syntheticOfficialPdf(432, 288);
  const swappedA4 = await syntheticOfficialPdf(842, 595);
  assert.equal((await inspectOfficialPdfEngine(swappedThermal, { pdfSize: "4R" })).code, "LABEL_PDF_ENGINE_INVALID");
  assert.equal((await inspectOfficialPdfEngine(swappedA4, { pdfSize: "A4" })).code, "LABEL_PDF_ENGINE_INVALID");
  const engine = await inspectOfficialPdfEngine(pdf, { pdfSize: "4R" });
  assert.equal(engine.ok, true);
  assert.equal(engine.pageCount >= 1, true);
  assert.equal(engine.pages[0].mediaWidthPoints > 0, true);
  assert.equal(engine.completePdfVerified, true);
  assert.equal(engine.barcodeVerified, false);
  const labelSource = fs.readFileSync(fileURLToPath(new URL("../services/delhivery-label.js", import.meta.url)), "utf8");
  assert.equal(labelSource.includes("powershell"), false);
  assert.equal(labelSource.includes("Windows.Data.Pdf"), false);
  assert.equal(labelSource.includes("child_process"), false);
  assert.equal(labelSource.includes("pdf-lib"), true);

  let calls = 0;
  let downloads = 0;
  const disabled = await requestProviderPdfLabel(shipment, {
    env,
    size: "A4",
    fetchImpl: async () => { calls += 1; throw new Error("network"); },
    storageConnectImpl: async () => { downloads += 1; throw new Error("storage"); },
  });
  assert.equal(disabled.code, "LABEL_EXECUTION_DISABLED");
  assert.equal(calls, 0);
  assert.equal(downloads, 0);
  assert.equal((await requestProviderPdfLabel({ ...shipment, awbNumber: "" }, { env, injectedTestExecution: true, fetchImpl: async () => { calls += 1; } })).code, "AWB_MISSING");
  assert.equal((await requestProviderPdfLabel({ ...shipment, awbNumber: "MOCK-1" }, { env, injectedTestExecution: true, fetchImpl: async () => { calls += 1; } })).code, "MOCK_AWB_REAL_LABEL_REJECTED");
  assert.equal((await requestProviderPdfLabel(shipment, { env, injectedTestExecution: true, orderId: 8, fetchImpl: async () => { calls += 1; } })).code, "SHIPMENT_ORDER_MISMATCH");
  assert.equal((await requestProviderPdfLabel({ ...shipment, bookingStatus: "packing_saved" }, { env, injectedTestExecution: true, fetchImpl: async () => { calls += 1; } })).code, "LABEL_BOOKING_REQUIRED");
  assert.equal((await requestProviderPdfLabel(shipment, { env, injectedTestExecution: true, size: "LETTER", fetchImpl: async () => { calls += 1; } })).code, "LABEL_SIZE_INVALID");
  assert.equal((await requestProviderPdfLabel(shipment, { env, injectedTestExecution: true, fetchImpl: async () => { calls += 1; } })).code, "LABEL_SIZE_INVALID");
  assert.equal((await requestProviderPdfLabel(shipment, { env, injectedTestExecution: true, size: "A4", pdfSize: "4R", fetchImpl: async () => { calls += 1; } })).code, "LABEL_SIZE_INVALID");
  assert.equal(calls, 0);

  const missingUrl = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    lookup,
    fetchImpl: async () => { calls += 1; return jsonResponse({ packages: [{ wbn: "LIVEAWB1" }], packages_found: 1 }); },
  });
  assert.equal(missingUrl.code, "LABEL_PDF_URL_MISSING");
  const malformed = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    fetchImpl: async () => jsonResponse({ packages: "nope" }),
  });
  assert.equal(malformed.code, "LABEL_INVALID");
  const unverifiedHost = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "A4",
    lookup,
    fetchImpl: async (url) => {
      calls += 1;
      assert.equal(String(url).includes("/api/cmu/create.json"), false);
      return jsonResponse(observedPdfBody({ pdf_download_link: "https://labels.example.test/packing-slip/LIVEAWB1.pdf" }));
    },
  });
  assert.equal(unverifiedHost.code, "LABEL_URL_REJECTED");
  await assert.rejects(
    () => fetchProviderStoragePdf({ url: observedPdfUrl(), lookup, pinnedAddress: publicAddress }),
    (error) => error.code === "LABEL_STORAGE_DOWNLOAD_DISABLED",
  );

  const trustedFetch = async (url, init) => {
    calls += 1;
    const target = String(url);
    assert.equal(target.includes("/api/p/packing_slip"), true);
    assert.equal(target.includes("wbns=LIVEAWB1"), true);
    assert.equal(target.includes("pdf=true"), true);
    assert.equal(target.includes("/api/cmu/create.json"), false);
    assert.equal(init.redirect, "error");
    return jsonResponse(observedPdfBody());
  };
  calls = 0;
  lookups = 0;
  const downloaded = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    lookup,
    storageConnectImpl: pdfConnect(),
    fetchImpl: async (url, init) => {
      assert.equal(String(url).includes("pdf_size=4R"), true);
      return trustedFetch(url, init);
    },
  });
  assert.equal(downloaded.ok, true);
  assert.equal(downloaded.pdfSize, "4R");
  assert.equal(downloaded.waybill, "LIVEAWB1");
  assert.equal(downloaded.pdf.subarray(0, 5).toString("utf8"), "%PDF-");
  assert.equal(downloaded.pdfEncoding, "base64");
  assert.equal(downloaded.pdfEncodingAuthorizesLabel, false);
  assert.equal(downloaded.bookingCreated, false);
  assert.equal(downloaded.shipmentMutated, false);
  assert.equal(downloaded.providerUrl, undefined);
  assert.equal(calls, 1);
  assert.equal(lookups, 2);

  const redirected = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    lookup,
    storageConnectImpl: pdfConnect({ status: 302, redirected: true, bytes: Buffer.alloc(0), contentLength: 0 }),
    fetchImpl: async () => jsonResponse(observedPdfBody()),
  });
  assert.equal(redirected.code, "LABEL_REDIRECT_REJECTED");
  const mismatch = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    lookup,
    storageConnectImpl: pdfConnect({ remoteAddress: "1.1.1.1" }),
    fetchImpl: async () => jsonResponse(observedPdfBody()),
  });
  assert.equal(mismatch.code, "LABEL_REMOTE_ADDRESS_MISMATCH");
  const rebound = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    lookup: async () => [{ address: publicAddress }],
    storageConnectImpl: pdfConnect(),
    fetchImpl: async () => jsonResponse(observedPdfBody()),
  });
  assert.equal(rebound.ok, true);
  const changedDns = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    lookup: (() => {
      let count = 0;
      return async () => {
        count += 1;
        return [{ address: count === 1 ? publicAddress : "1.1.1.1" }];
      };
    })(),
    storageConnectImpl: pdfConnect(),
    fetchImpl: async () => jsonResponse(observedPdfBody()),
  });
  assert.equal(changedDns.code, "LABEL_URL_REJECTED");
  const invalidPdf = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    lookup,
    storageConnectImpl: pdfConnect({ bytes: Buffer.from("<html>label</html>"), contentType: "text/html" }),
    fetchImpl: async () => jsonResponse(observedPdfBody()),
  });
  assert.equal(invalidPdf.code, "LABEL_CONTENT_TYPE_MISMATCH");
  const absentType = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    lookup,
    storageConnectImpl: pdfConnect({ contentType: "" }),
    fetchImpl: async () => jsonResponse(observedPdfBody()),
  });
  assert.equal(absentType.ok, true);
  assert.equal(absentType.contentTypeAbsent, true);
  assert.equal(absentType.completePdfVerified, true);
  assert.equal(absentType.pageCount >= 1, true);
  assert.equal(absentType.barcodeVerified, false);
  const signatureOnly = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    lookup,
    storageConnectImpl: pdfConnect({ bytes: signatureOnlyPdf, contentLength: signatureOnlyPdf.length }),
    fetchImpl: async () => jsonResponse(observedPdfBody()),
  });
  assert.equal(signatureOnly.code, "LABEL_PDF_ENGINE_INVALID");
  const incomplete = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    lookup,
    storageConnectImpl: pdfConnect({ contentLength: pdf.length + 8 }),
    fetchImpl: async () => jsonResponse(observedPdfBody()),
  });
  assert.equal(incomplete.code, "LABEL_PDF_INCOMPLETE");
  const oversizedBytes = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(OFFICIAL_PDF_MAX_BYTES, 65)]);
  const oversized = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    lookup,
    storageConnectImpl: pdfConnect({ bytes: oversizedBytes, contentLength: oversizedBytes.length }),
    fetchImpl: async () => jsonResponse(observedPdfBody()),
  });
  assert.equal(oversized.code, "LABEL_TOO_LARGE");
  const timedOut = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    lookup,
    timeoutMs: 20,
    storageConnectImpl: async () => new Promise(() => {}),
    fetchImpl: async () => jsonResponse(observedPdfBody()),
  });
  assert.equal(timedOut.code, "LABEL_DOWNLOAD_TIMEOUT");
  const failed = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    fetchImpl: async () => jsonResponse({ packages: [] }, 500),
  });
  assert.equal(failed.ok, false);
  const thermalOk = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4R",
    lookup,
    storageConnectImpl: pdfConnect({ bytes: thermalPdf, contentLength: thermalPdf.length }),
    fetchImpl: async (url) => {
      assert.equal(String(url).includes("pdf_size=4R"), true);
      return jsonResponse(observedPdfBody());
    },
  });
  assert.equal(thermalOk.ok, true);
  assert.equal(thermalOk.pdfSize, "4R");
  const a4Ok = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "A4",
    lookup,
    storageConnectImpl: pdfConnect({ bytes: a4Pdf, contentLength: a4Pdf.length }),
    fetchImpl: async (url) => {
      assert.equal(String(url).includes("pdf_size=A4"), true);
      return jsonResponse(observedPdfBody());
    },
  });
  assert.equal(a4Ok.ok, true);
  assert.equal(a4Ok.pdfSize, "A4");
  const thermalAsA4 = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "A4",
    lookup,
    storageConnectImpl: pdfConnect({ bytes: thermalPdf, contentLength: thermalPdf.length }),
    fetchImpl: async () => jsonResponse(observedPdfBody()),
  });
  assert.equal(thermalAsA4.ok, false);
  assert.equal(thermalAsA4.code, "LABEL_PDF_ENGINE_INVALID");
  const a4AsThermal = await requestProviderPdfLabel(shipment, {
    env,
    injectedTestExecution: true,
    size: "4x6",
    lookup,
    storageConnectImpl: pdfConnect({ bytes: a4Pdf, contentLength: a4Pdf.length }),
    fetchImpl: async () => jsonResponse(observedPdfBody()),
  });
  assert.equal(a4AsThermal.ok, false);
  assert.equal(a4AsThermal.code, "LABEL_PDF_ENGINE_INVALID");

  let active = 0;
  let maxActive = 0;
  const sizes = [];
  const sequential = await Promise.all([
    requestProviderPdfLabel(shipment, {
      env,
      injectedTestExecution: true,
      size: "4x6",
      lookup,
      storageConnectImpl: async (request) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 30));
        active -= 1;
        return pdfConnect({ bytes: thermalPdf, contentLength: thermalPdf.length })(request);
      },
      fetchImpl: async (url) => {
        sizes.push(String(url).includes("pdf_size=4R") ? "4R" : "A4");
        return jsonResponse(observedPdfBody());
      },
    }),
    requestProviderPdfLabel(shipment, {
      env,
      injectedTestExecution: true,
      size: "A4",
      lookup,
      storageConnectImpl: async (request) => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        await new Promise((resolve) => setTimeout(resolve, 10));
        active -= 1;
        return pdfConnect({ bytes: a4Pdf, contentLength: a4Pdf.length })(request);
      },
      fetchImpl: async (url) => {
        sizes.push(String(url).includes("pdf_size=A4") ? "A4" : "4R");
        return jsonResponse(observedPdfBody());
      },
    }),
  ]);
  assert.equal(sequential[0].ok, true);
  assert.equal(sequential[1].ok, true);
  assert.equal(maxActive, 1);
  assert.deepEqual(sizes, ["4R", "A4"]);

  const deliveredBody = {
    ShipmentData: [{
      Shipment: {
        AWB: "LIVEAWB1",
        Status: { Status: "Delivered", StatusType: "DL", StatusCode: "EOD-38", StatusDateTime: "2026-12-13T12:27:01.002" },
        DeliveryDate: "2026-12-13T12:27:01",
        ExpectedDeliveryDate: "2026-12-14",
        PromisedDeliveryDate: "2026-12-14",
        PickUpDate: "2026-12-12T09:00:00",
        OrderType: "Pre-paid",
        CODAmount: 0,
        ChargedWeight: "0.5",
        Origin: "Origin",
        Destination: "Destination",
        ReferenceNo: "17",
        PickupLocation: "Golden Creation",
        Scans: [
          { ScanDetail: { Scan: "Out for delivery", ScanType: "UD", ScanDateTime: "2026-12-13T09:00:00.000", ScannedLocation: "Hidden Place" } },
          { ScanDetail: { Scan: "Delivered", ScanType: "DL", StatusCode: "EOD-38", ScanDateTime: "2026-12-13T12:27:01.002", ScannedLocation: "Hidden Place" } },
          { ScanDetail: { Scan: "In Transit", ScanType: "UD", ScanDateTime: "2026-12-13T10:00:00.000", ScannedLocation: "Hidden Place" } },
        ],
      },
    }],
  };
  const delivered = interpretProviderTracking(deliveredBody, "LIVEAWB1");
  assert.equal(delivered.ok, true);
  assert.equal(delivered.displayStatus, "Delivered");
  assert.equal(delivered.statusType, "DL");
  assert.equal(delivered.statusCode, "EOD-38");
  assert.equal(delivered.scannedAt, "2026-12-13T12:27:01.002");
  assert.equal(delivered.timezoneResolved, false);
  assert.equal(delivered.cancellationConfirmed, false);
  assert.equal(delivered.returnCompleted, false);
  assert.equal(delivered.events[0].rawStatus, "Out for delivery");
  assert.equal(delivered.events[1].rawStatus, "Delivered");
  assert.equal(delivered.events[2].rawStatus, "In Transit");
  assert.equal(JSON.stringify(delivered.events).includes("Hidden Place"), false);
  assert.equal(interpretProviderTracking({ ShipmentData: [deliveredBody.ShipmentData[0], deliveredBody.ShipmentData[0]] }, "LIVEAWB1").code, "TRACKING_AWB_AMBIGUOUS");
  assert.equal(interpretProviderTracking({
    ShipmentData: [{ Shipment: { AWB: "LIVEAWB1", Status: { Status: "Delivered", StatusType: "DL", StatusDateTime: "not-a-time" }, Scans: [] } }],
  }, "LIVEAWB1").code, "TRACKING_TIMESTAMP_INVALID");
  assert.equal(interpretProviderTracking({
    ShipmentData: [{ Shipment: { AWB: "LIVEAWB1", Status: { Status: "Delivered", StatusType: "DL" }, Scans: [{ ScanDetail: { Scan: "Delivered", ScanType: "DL", ScanDateTime: "yesterday" } }] } }],
  }, "LIVEAWB1").code, "TRACKING_TIMESTAMP_INVALID");
  const staleDelivered = interpretProviderTracking(deliveredBody, "LIVEAWB1", { scannedAt: "2026-12-13T13:00:00.000", statusType: "DL", currentStatus: "Delivered", displayStatus: "Delivered" });
  assert.equal(staleDelivered.code, "TRACKING_STALE");
  assert.equal(staleDelivered.preserved, true);
  let trackingCalls = 0;
  const disabledTracking = await requestProviderTracking(shipment, { env, fetchImpl: async () => { trackingCalls += 1; throw new Error("network"); } });
  assert.equal(disabledTracking.code, "TRACKING_EXECUTION_DISABLED");
  assert.equal(trackingCalls, 0);

  const mockPdf = await renderMockLabelPdf({
    awbNumber: "MOCK-B39",
    bookingStatus: "booked",
    orderNumber: "GC-MOCK",
    pickupLocation: "Golden Creation",
    customerName: "Test",
    paymentMode: "prepaid",
    codAmount: 0,
    packedWeightGrams: 500,
  });
  assert.equal(mockPdf.subarray(0, 5).toString("utf8"), "%PDF-");
  assert.equal(fs.readFileSync(fileURLToPath(new URL("../services/delhivery-label.js", import.meta.url)), "utf8").includes("TEST ONLY"), true);
  assert.equal(DELHIVERY_LABEL_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_EXECUTION_ENABLED, true);
});
