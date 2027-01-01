import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_PRODUCTION_PILOT_ENABLED,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
  DELHIVERY_STAGING_BOOKING_ENABLED,
} from "../services/delhivery-live-booking-adapter.js";
import { mapOfficialLabelSize } from "../services/delhivery-label.js";
import {
  DELHIVERY_CANCELLATION_EXECUTION_ENABLED,
  DELHIVERY_LABEL_EXECUTION_ENABLED,
  DELHIVERY_TRACKING_EXECUTION_ENABLED,
  describeAdminShipmentWorkflow,
  interpretProviderTracking,
  requestProviderPdfLabel,
  requestProviderTracking,
} from "../services/delhivery-shipment-lifecycle.js";

const lifecycleSource = fs.readFileSync(fileURLToPath(new URL("../services/delhivery-shipment-lifecycle.js", import.meta.url)), "utf8");
const controllerSource = fs.readFileSync(fileURLToPath(new URL("../controllers/delhivery-admin.controller.js", import.meta.url)), "utf8");
const managementSource = fs.readFileSync(fileURLToPath(new URL("../../saas-panel/src/pages/DelhiveryManagement.jsx", import.meta.url)), "utf8");
const adminApiSource = fs.readFileSync(fileURLToPath(new URL("../../saas-panel/src/lib/adminApi.js", import.meta.url)), "utf8");
const trackingMigration = fs.readFileSync(fileURLToPath(new URL("../scripts/delhivery-tracking-migration.sql", import.meta.url)), "utf8");

function trackingBody(status, statusType, scans, statusDateTime = scans[0]?.ScanDetail?.ScanDateTime || "") {
  return {
    ShipmentData: [{
      Shipment: {
        AWB: "LIVEAWB1",
        Status: { Status: status, StatusType: statusType, StatusDateTime: statusDateTime },
        Scans: scans,
      },
    }],
  };
}

function scan(status, statusType, scannedAt) {
  return { ScanDetail: { Scan: status, ScanType: statusType, ScanDateTime: scannedAt, ScannedLocation: "Hidden Place" } };
}

const booked = { id: 5, orderId: 4, bookingStatus: "booked", awbNumber: "LIVEAWB1" };

test("B75 admin workflow stays closed and independent of Packaging Master", () => {
  assert.equal(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);

  const closed = describeAdminShipmentWorkflow({ routeVerified: true, authorizesShipment: true, bookingAuthorized: true });
  assert.deepEqual(closed.steps.map((step) => step.id), [
    "order_received",
    "packing_saved",
    "mode_selected",
    "booking",
    "awb_persisted",
    "official_label",
    "dispatch_preparation",
    "tracking",
  ]);
  assert.equal(closed.packagingAssignmentRequired, false);
  assert.equal(closed.steps.find((step) => step.id === "packing_saved").packagingAssignmentRequired, false);
  assert.equal(closed.checkoutEnabled, false);
  assert.equal(closed.automaticBooking, false);
  assert.equal(closed.cancellationExecutionEnabled, false);
  assert.equal(closed.returnsEnabled, false);
  assert.equal(closed.routeVerified, false);
  assert.equal(closed.authorizesShipment, false);
  assert.equal(closed.bookingExecutionEnabled, true);
  assert.equal(closed.labelExecutionEnabled, true);
  assert.equal(closed.trackingExecutionEnabled, true);
  assert.equal(closed.steps.every((step) => step.available === false && step.reason), true);

  const prepared = describeAdminShipmentWorkflow({
    orderReceived: true,
    packingSaved: true,
    shippingMode: "express",
    bookingStatus: "booked",
    awbNumber: "LIVEAWB1",
    routeVerified: true,
    authorizesShipment: true,
  });
  assert.equal(prepared.steps.find((step) => step.id === "order_received").available, true);
  assert.equal(prepared.steps.find((step) => step.id === "packing_saved").available, true);
  assert.match(prepared.steps.find((step) => step.id === "packing_saved").reason, /Packaging Master assignment is not required/);
  assert.equal(prepared.steps.find((step) => step.id === "mode_selected").available, true);
  // Without an order number, all-eligible booking stays unavailable.
  assert.equal(prepared.steps.find((step) => step.id === "booking").available, false);
  assert.match(
    prepared.steps.find((step) => step.id === "booking").reason,
    /eligible genuine customer order|Controlled production booking is closed|limited to order 108/,
  );
  assert.equal(prepared.steps.find((step) => step.id === "awb_persisted").available, true);
  assert.equal(prepared.steps.find((step) => step.id === "dispatch_preparation").available, true);
  assert.match(prepared.steps.find((step) => step.id === "dispatch_preparation").reason, /does not submit the shipment/);
  assert.equal(prepared.steps.find((step) => step.id === "official_label").available, true);
  assert.deepEqual(prepared.steps.find((step) => step.id === "official_label").sizes, ["4R", "A4"]);
  assert.equal(prepared.steps.find((step) => step.id === "tracking").available, true);

  const eligibleOrder = describeAdminShipmentWorkflow({
    orderReceived: true,
    packingSaved: true,
    shippingMode: "surface",
    orderNumber: "107",
  });
  assert.equal(eligibleOrder.allEligibleOrdersBookingEnabled, true);
  assert.equal(eligibleOrder.steps.find((step) => step.id === "booking").available, true);

  const singleOrderOnlyClosed = describeAdminShipmentWorkflow({
    orderReceived: true,
    packingSaved: true,
    shippingMode: "surface",
    orderNumber: "107",
    allEligibleOrdersBookingEnabled: false,
    singleOrderBookingEnabled: false,
  });
  assert.equal(singleOrderOnlyClosed.steps.find((step) => step.id === "booking").available, false);
  assert.match(
    singleOrderOnlyClosed.steps.find((step) => step.id === "booking").reason,
    /Controlled production booking is closed|limited to order 108/,
  );

  const authorized = describeAdminShipmentWorkflow({
    orderReceived: true,
    packingSaved: true,
    shippingMode: "surface",
    orderNumber: "106",
  });
  assert.equal(authorized.steps.find((step) => step.id === "booking").available, false);
  assert.equal(authorized.orderBookingBlocked, true);
  assert.match(authorized.steps.find((step) => step.id === "booking").reason, /temporarily blocked/);
  assert.match(describeAdminShipmentWorkflow({ awbNumber: "MOCK-1", bookingStatus: "booked" }).steps.find((step) => step.id === "awb_persisted").reason, /mock AWB/i);
  assert.equal(prepared.routeVerified, false);
  assert.equal(prepared.authorizesShipment, false);
});

test("B75 official Thermal 4R and A4 stay guarded", async () => {
  assert.equal(mapOfficialLabelSize("4R").pdfSize, "4R");
  assert.equal(mapOfficialLabelSize("A4").pdfSize, "A4");
  assert.equal(mapOfficialLabelSize("4x6").pdfSize, "4R");
  assert.equal(mapOfficialLabelSize("LETTER").code, "LABEL_SIZE_INVALID");
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    throw new Error("network");
  };
  const mockLabel = await requestProviderPdfLabel(
    { ...booked, awbNumber: "MOCK-B75" },
    { size: "4R", fetchImpl },
  );
  assert.equal(mockLabel.code, "MOCK_AWB_REAL_LABEL_REJECTED");
  assert.equal(mockLabel.providerRequest, false);
  const thermal = await requestProviderPdfLabel(booked, { size: "4R", action: "print", fetchImpl });
  const preview = await requestProviderPdfLabel(booked, { size: "A4", action: "preview", fetchImpl });
  const reprint = await requestProviderPdfLabel(booked, { size: "4R", action: "reprint", fetchImpl });
  assert.equal(thermal.code, "LABEL_EXECUTION_DISABLED");
  assert.equal(preview.code, "LABEL_EXECUTION_DISABLED");
  assert.equal(reprint.code, "LABEL_EXECUTION_DISABLED");
  assert.equal(thermal.providerRequest, false);
  assert.equal(preview.providerRequest, false);
  assert.equal(reprint.providerRequest, false);
  for (const result of [mockLabel, thermal, preview, reprint]) {
    const encoded = JSON.stringify(result);
    assert.equal(encoded.includes("token"), false);
    assert.equal(encoded.includes("pdf_download"), false);
    assert.equal(encoded.includes("amazonaws"), false);
    assert.equal(encoded.includes("X-Amz-"), false);
  }
  const missingAwb = await requestProviderPdfLabel({ ...booked, awbNumber: "" }, { size: "4R", action: "preview", fetchImpl });
  assert.equal(missingAwb.code, "AWB_MISSING");
  assert.equal(missingAwb.providerRequest, false);
  assert.equal(calls, 0);
  const tracking = await requestProviderTracking(booked, { fetchImpl });
  assert.equal(tracking.code, "TRACKING_EXECUTION_DISABLED");
  assert.equal(tracking.providerRequest, false);
  const mockTracking = await requestProviderTracking({ ...booked, awbNumber: "MOCK-B75" }, { fetchImpl });
  assert.equal(mockTracking.code, "MOCK_AWB_PROVIDER_TRACKING_REJECTED");
  assert.equal(calls, 0);
  const authorizedEnv = {
    NODE_ENV: "development",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "staging",
    DELHIVERY_STAGING_API_TOKEN: "fake-label-token",
    DELHIVERY_PRODUCTION_API_TOKEN: "fake-production-token",
    DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com",
    DELHIVERY_TIMEOUT_MS: "1000",
  };
  const authorizedLabel = await requestProviderPdfLabel(booked, {
    size: "4R",
    authorizedExecution: true,
    env: authorizedEnv,
    fetchImpl,
  });
  const authorizedTracking = await requestProviderTracking(booked, {
    authorizedExecution: true,
    env: authorizedEnv,
    fetchImpl,
  });
  assert.notEqual(authorizedLabel.code, "LABEL_EXECUTION_DISABLED");
  assert.notEqual(authorizedTracking.code, "TRACKING_EXECUTION_DISABLED");
  assert.equal(authorizedLabel.providerRequest, true);
  assert.equal(authorizedTracking.providerRequest, true);
  assert.equal(calls, 2);
});

test("B76 tracking dedupe, stale status, and terminal transitions stay safe", () => {
  const first = interpretProviderTracking(
    trackingBody("In Transit", "UD", [scan("In Transit", "UD", "2026-12-13T08:00:00")]),
    "LIVEAWB1",
  );
  assert.equal(first.ok, true);
  assert.equal(first.timezoneResolved, false);
  assert.equal(first.events[0].scannedAt, "2026-12-13T08:00:00");
  assert.equal(JSON.stringify(first.events).includes("Hidden Place"), false);
  const stored = [{
    awb: "LIVEAWB1",
    rawStatus: "In Transit",
    statusType: "UD",
    scannedAt: "2026-12-13T08:00:00",
    location: "Gurugram",
  }];
  const duplicate = interpretProviderTracking(
    trackingBody("In Transit", "UD", [
      { ScanDetail: { Scan: "In Transit", ScanType: "UD", ScanDateTime: "2026-12-13T08:00:00", ScannedLocation: "Gurugram" } },
      { ScanDetail: { Scan: "In Transit", ScanType: "UD", ScanDateTime: "2026-12-13T08:00:00", ScannedLocation: "Gurugram" } },
      scan("Out for delivery", "UD", "2026-12-13T10:00:00"),
    ], "2026-12-13T10:00:00"),
    "LIVEAWB1",
    { scannedAt: "2026-12-13T08:00:00", statusType: "UD", rawStatus: "In Transit", events: stored },
  );
  assert.equal(duplicate.events.length, 2);
  assert.equal(duplicate.events[0].rawStatus, "In Transit");
  assert.equal(duplicate.events[1].rawStatus, "Out for delivery");
  assert.equal(JSON.stringify(duplicate.events).includes("Gurugram"), false);
  const distinctLocations = interpretProviderTracking(
    trackingBody("In Transit", "UD", [
      { ScanDetail: { Scan: "In Transit", ScanType: "UD", ScanDateTime: "2026-12-13T08:00:00", ScannedLocation: "Gurugram" } },
      { ScanDetail: { Scan: "In Transit", ScanType: "UD", ScanDateTime: "2026-12-13T08:00:00", ScannedLocation: "Delhi hub" } },
    ]),
    "LIVEAWB1",
  );
  assert.equal(distinctLocations.events.length, 2);
  assert.equal(JSON.stringify(distinctLocations.events).includes("Gurugram"), false);
  assert.equal(JSON.stringify(distinctLocations.events).includes("Delhi hub"), false);
  assert.equal(JSON.stringify(duplicate.events).includes("Hidden Place"), false);
  const stale = interpretProviderTracking(
    trackingBody("In Transit", "UD", [scan("In Transit", "UD", "2026-12-13T07:00:00")], "2026-12-13T07:00:00"),
    "LIVEAWB1",
    { scannedAt: "2026-12-13T08:00:00", statusType: "UD", rawStatus: "In Transit", events: first.events },
  );
  assert.equal(stale.code, "TRACKING_STALE");
  assert.equal(stale.preserved, true);
  assert.equal(stale.statusType, "UD");
  assert.equal(stale.events.length, 1);
  const terminal = interpretProviderTracking(
    trackingBody("In Transit", "UD", [scan("In Transit", "UD", "2026-12-14T09:00:00")], "2026-12-14T09:00:00"),
    "LIVEAWB1",
    { scannedAt: "2026-12-13T12:00:00", statusType: "DL", rawStatus: "Delivered", events: [{ awb: "LIVEAWB1", rawStatus: "Delivered", statusType: "DL", scannedAt: "2026-12-13T12:00:00", timezoneResolved: false }] },
  );
  assert.equal(terminal.code, "TRACKING_TERMINAL_CORRECTION");
  assert.equal(terminal.statusType, "UD");
  assert.equal(terminal.preserved, false);
  assert.equal(terminal.reconciliationRequired, true);
  assert.equal(terminal.reversesOrder, false);
  assert.equal(terminal.events.some((event) => event.rawStatus === "Delivered"), true);
  assert.equal(terminal.events.some((event) => event.rawStatus === "In Transit"), true);
  const offset = interpretProviderTracking(
    trackingBody("In Transit", "UD", [scan("In Transit", "UD", "2026-12-13T08:00:00Z")], "2026-12-13T08:00:00Z"),
    "LIVEAWB1",
  );
  assert.equal(offset.timezoneResolved, true);
  assert.equal(offset.events[0].timezoneResolved, true);
  assert.equal(offset.events[0].scannedAt, "2026-12-13T08:00:00Z");
});

test("B75 execution gates and admin reasons stay disabled", () => {
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_STAGING_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_PRODUCTION_PILOT_ENABLED, false);
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, "108");
  assert.equal(DELHIVERY_LABEL_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);
  assert.match(lifecycleSource, /export const DELHIVERY_LABEL_EXECUTION_ENABLED = true/);
  assert.match(lifecycleSource, /export const DELHIVERY_TRACKING_EXECUTION_ENABLED = true/);
  assert.match(lifecycleSource, /DELHIVERY_CANCELLATION_EXECUTION_ENABLED/);
  assert.match(controllerSource, /adminWorkflow: describeAdminShipmentWorkflow\(\{ env \}\)/);
  assert.match(controllerSource, /"download", "preview", "print", "reprint", "mock"/);
  assert.match(controllerSource, /Label size must be A4 or Thermal 4R/);
  assert.match(managementSource, /Preview Thermal Label – 4R/);
  assert.match(managementSource, /downloadOfficialLabel\(id, "4R", "print"\)/);
  assert.match(managementSource, /downloadOfficialLabel\(id, "A4", "preview"\)/);
  assert.match(managementSource, /Print Thermal Label – 4x6/);
  assert.match(managementSource, /Checkout packaging is selected automatically from common packaging in Shipping Settings/);
  // Booking disable wiring uses evaluateBookShipmentUi → disabled={bookShipmentDisabled}
  // with colocated #book-shipment-feedback for the exact blocking reason.
  assert.equal(managementSource.includes("evaluateBookShipmentUi"), true);
  assert.equal(managementSource.includes("disabled={bookShipmentDisabled}"), true);
  assert.match(managementSource, /evaluateBookShipmentUi\(\{\s*productionClosed/);
  assert.equal(managementSource.includes("book-shipment-feedback"), true);
  assert.equal(managementSource.includes("previewOrderAuthorized"), true);
  assert.equal(managementSource.includes("Shipping eligibility is not permission to execute shipment booking."), true);
  assert.equal(managementSource.includes("Order 106 booking is temporarily blocked until genuine packing is verified."), true);
  assert.equal(managementSource.includes("evaluateCancelShipmentUi"), true);
  assert.equal(managementSource.includes("disabled={cancelShipmentUi.disabled || selected[0] !== item.id}"), true);
  assert.equal(managementSource.includes("Cancellation execution is currently disabled."), true);
  assert.equal(managementSource.includes("cancelDelhiveryShipment"), true);
  assert.match(trackingMigration, /UNIQUE KEY uq_delhivery_tracking_event \(awb_number, scanned_at, raw_status, location\)/);
  assert.match(lifecycleSource, /cleanText\(event\.awb\)\}\|\$\{cleanText\(event\.scannedAt\)\}\|\$\{cleanText\(event\.rawStatus\)\}\|\$\{cleanText\(event\.location\)\}/);
  assert.match(adminApiSource, /new URLSearchParams\(\{ size, action \}\)/);
  assert.equal(adminApiSource.includes("pdf_download_link"), false);
  assert.equal(adminApiSource.includes("track.delhivery.com"), false);
  assert.match(controllerSource, /"url", "baseUrl", "providerUrl", "pdfUrl", "awb", "awbNumber", "waybill"/);
  assert.equal(controllerSource.includes("routeVerified: true"), false);
  assert.equal(controllerSource.includes("authorizesShipment: true"), false);
});
