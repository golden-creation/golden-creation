/**
 * B108–B112 fake-only release-candidate regression.
 * No database, SQL, .env secrets, provider HTTP, real AWB, or customer notifications.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { evaluateDispatchPreparation } from "../services/delhivery-dispatch-prep.js";
import {
  createPickupRequest,
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
  prepareLocalPickupRequest,
  addIstCalendarDays,
  istPickupCalendarDate,
} from "../services/delhivery-pickup.js";
import {
  applyLifecycleStatusChange,
  DELHIVERY_NOTIFICATION_DISPATCH_ENABLED,
  DELHIVERY_ORDER_STATUS_SYNC_ENABLED,
  DELHIVERY_TRACKING_PERSIST_ENABLED,
  enqueueShipmentNotification,
  lifecyclePreview,
  notificationKey,
  notificationPreview,
  persistInjectedTrackingUpdate,
} from "../services/delhivery-lifecycle.js";
import { previewCodReconciliation, previewSettlementImport } from "../services/delhivery-accounts.js";
import { selectDueTrackingShipments, shouldPoll } from "../services/delhivery-tracking.js";
import {
  checkoutEnabled,
  describeCheckoutShippingReadiness,
} from "../services/delhivery-shipping-policy.js";
import { prepareProductionCheckoutStartup } from "../services/checkout-production-startup.js";
import {
  DELHIVERY_ACCOUNTS_POSTING_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_INVENTORY_ON_AWB_ENABLED,
  DELHIVERY_TRACKING_SCHEDULER_ENABLED,
  buildReleaseCandidateReport,
  describeReleaseCandidateGates,
} from "../services/delhivery-release-candidate.js";
import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
} from "../services/delhivery-live-booking-adapter.js";
import { createDelhiveryAdminHandlers } from "../controllers/delhivery-admin.controller.js";
import { REGISTERED_DELHIVERY_PICKUP_FACILITY } from "../services/delhivery-serviceability.js";

const PICKUP = REGISTERED_DELHIVERY_PICKUP_FACILITY;

test("B108 dispatch prep and local pickup stay provider-safe", async () => {
  const blocked = evaluateDispatchPreparation({
    bookingStatus: "booked",
    awbNumber: "MOCK-1",
    labelPrinted: true,
    manifestSaved: true,
    packingFrozen: true,
  });
  assert.equal(blocked.ready, false);
  assert.equal(blocked.submitsPickup, false);
  assert.equal(blocked.changesStock, false);
  assert.ok(blocked.blocks.some((item) => item.code === "MOCK_AWB_DISPATCH_BLOCKED"));

  const ready = evaluateDispatchPreparation({
    bookingStatus: "booked",
    awbNumber: "14908010020001",
    a4LabelPrinted: true,
    manifestReference: "MAN-1",
    packingFrozen: true,
  });
  assert.equal(ready.ready, true);
  assert.equal(ready.providerRequest, false);

  // F66 closes controlled pickup source gate; create stays not_sent.
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, true);
  const prepared = prepareLocalPickupRequest({
    pickupLocation: PICKUP,
    pickupDate: addIstCalendarDays(istPickupCalendarDate(), 1),
    pickupTime: "10:00:00",
    expectedPackageCount: 1,
    shipments: [{
      awbNumber: "14908010020001",
      bookingStatus: "booked",
      pickupLocation: PICKUP,
    }],
    activeRequest: false,
  });
  assert.equal(prepared.ok, true);
  assert.equal(prepared.submitted, false);
  assert.equal(prepared.executionEnabled, false);
  assert.equal(prepared.code, "PICKUP_EXECUTION_DISABLED");

  const created = await createPickupRequest({
    pickupLocation: PICKUP,
    pickupDate: addIstCalendarDays(istPickupCalendarDate(), 1),
    pickupTime: "10:00:00",
    expectedPackageCount: 1,
    shipments: [{
      awbNumber: "14908010020001",
      bookingStatus: "booked",
      pickupLocation: PICKUP,
    }],
    activeRequest: false,
  });
  assert.equal(created.outcome, "not_sent");
  assert.equal(created.errorCode, "PICKUP_EXECUTION_DISABLED");
  assert.equal(created.requests, 0);
  assert.equal(created.providerRequest, false);
});

test("B109 tracking selection, delivered preview, and sync gates are active with kill-switch close", async () => {
  assert.equal(DELHIVERY_TRACKING_PERSIST_ENABLED, true);
  assert.equal(DELHIVERY_ORDER_STATUS_SYNC_ENABLED, true);
  assert.equal(DELHIVERY_TRACKING_SCHEDULER_ENABLED, true);
  assert.equal(shouldPoll("DL"), false);
  assert.equal(shouldPoll("UD"), true);

  const due = selectDueTrackingShipments([
    { id: 1, awb_number: "MOCK-9", booking_status: "booked", statusType: "UD" },
    { id: 2, awb_number: "14908010020002", booking_status: "booked", statusType: "UD", last_tracked_at: "2020-01-01T00:00:00.000Z" },
    { id: 3, awb_number: "14908010020003", booking_status: "booked", statusType: "DL", rawStatus: "Delivered", last_tracked_at: "2026-12-15T11:00:00.000Z" },
    { id: 4, awb_number: "14908010020004", booking_status: "packing_saved", statusType: "UD" },
  ], { nowMs: Date.parse("2026-12-15T12:00:00.000Z") });
  assert.equal(due.length, 1);
  assert.equal(due[0].awb, "14908010020002");

  const delivered = lifecyclePreview({
    event: "delivered",
    order: { orderStatus: "In Transit", codDue: 0 },
    parcels: [{ status: "delivered" }],
  });
  assert.equal(delivered.proposedStatus, "Delivered");
  assert.equal(delivered.applied, false);
  assert.equal(delivered.syncEnabled, true);

  const apply = await applyLifecycleStatusChange(delivered, {
    updateOrderStatus: async () => ({ ok: true }),
  });
  assert.equal(apply.applied, true);
  assert.equal(apply.changesOrder, true);

  const closed = await applyLifecycleStatusChange(delivered, {
    env: { DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED: "true" },
    updateOrderStatus: () => {
      throw new Error("must not update orders when kill-switch closed");
    },
  });
  assert.equal(closed.code, "ORDER_STATUS_SYNC_DISABLED");
  assert.equal(closed.changesOrder, false);

  const persist = await persistInjectedTrackingUpdate({ injected: true, body: { ShipmentData: [] } }, {
    env: { DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED: "true" },
    applyParsedTracking: () => {
      throw new Error("must not persist when kill-switch closed");
    },
  });
  assert.equal(persist.code, "TRACKING_PERSIST_DISABLED");
  assert.equal(persist.providerRequest, false);
});

test("B110 notification outbox enqueue never sends customer messages", async () => {
  assert.equal(DELHIVERY_NOTIFICATION_DISPATCH_ENABLED, false);
  const preview = notificationPreview({
    event: "dispatched",
    channel: "email",
    orderNumber: "107",
    customerName: "Test Buyer",
    awb: "14908010020005",
  });
  assert.equal(preview.sent, false);
  assert.equal(preview.emailSent, false);
  assert.equal(preview.smsSent, false);
  assert.equal(preview.dispatchEnabled, false);

  const inserts = [];
  const queued = await enqueueShipmentNotification({
    event: "dispatched",
    channel: "email",
    orderId: 702,
    shipmentId: 901,
    orderNumber: "107",
    customerName: "Test Buyer",
    awb: "14908010020005",
  }, {
    query: async (sql, params) => {
      inserts.push({ sql, params });
      return { affectedRows: 1 };
    },
  });
  assert.equal(queued.ok, true);
  assert.equal(queued.queued, true);
  assert.equal(queued.sent, false);
  assert.equal(queued.dispatchEnabled, false);
  assert.equal(inserts.length, 1);
  assert.match(inserts[0].sql, /delhivery_notification_outbox/);
  assert.equal(queued.eventReference, notificationKey({
    orderId: 702,
    shipmentId: 901,
    event: "dispatched",
    channel: "email",
  }));

  const duplicate = await enqueueShipmentNotification({
    event: "dispatched",
    channel: "email",
    orderId: 702,
    shipmentId: 901,
    awb: "14908010020005",
  }, {
    query: async () => {
      const error = new Error("Duplicate");
      error.code = "ER_DUP_ENTRY";
      throw error;
    },
  });
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.sent, false);
});

test("B111 COD reconciliation and settlement previews never post accounts or inventory", () => {
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_INVENTORY_ON_AWB_ENABLED, false);

  const fullCod = previewCodReconciliation({
    paymentMode: "Full COD",
    orderTotal: "1499.00",
    codDue: "1499.00",
    collected: "1499.00",
    providerRemittance: "1499.00",
    bankReceipt: "1499.00",
    bankVerified: true,
    forwardCourierCharge: "80.00",
    gst: "14.40",
    customerShipping: "0.00",
  });
  assert.equal(fullCod.ok, true);
  assert.equal(fullCod.posted, false);
  assert.equal(fullCod.marksPaid, false);
  assert.equal(fullCod.changesAccounts, false);
  assert.equal(fullCod.changesInventory, false);
  assert.equal(fullCod.receivable.status, "bank_receipt_verified");

  const partial = previewCodReconciliation({
    paymentMode: "Partial COD",
    orderTotal: "1499.00",
    advance: "300.00",
    codDue: "1199.00",
    parcels: [{ allocatedCod: "1199.00" }],
  });
  assert.equal(partial.ok, true);
  assert.equal(partial.paymentMode, "partial-cod");
  assert.equal(partial.receivable.expectedCollection, "1199.00");
  assert.equal(partial.marksPaid, false);

  const imported = previewSettlementImport([
    { awb: "14908010020006", settlementReference: "S1", utr: "UTR1", remittance: "100.00" },
  ], ["14908010020006"]);
  assert.equal(imported.posted, false);
  assert.equal(imported.providerFormatVerified, false);
  assert.equal(imported.results[0].ok, true);
});

test("B112 checkout shipping readiness stays deactivated and preserves policy", () => {
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(checkoutEnabled({}), false);
  const readiness = describeCheckoutShippingReadiness({}, { verified: 12, incomplete: 142, total: 154 });
  assert.equal(readiness.checkoutShippingEnabled, false);
  assert.equal(readiness.activationWithheld, true);
  assert.equal(readiness.registeredProvider, false);
  assert.equal(readiness.policy.maximumContribution, "99.00");
  assert.equal(readiness.policy.contributionThreshold, "1000.00");
  assert.equal(readiness.policy.porterEligibleCharge, "0.00");
  assert.equal(readiness.policy.volumetricDivisorSurface, 5000);
  assert.equal(readiness.booksShipment, false);

  const startup = prepareProductionCheckoutStartup({
    env: {
      DELHIVERY_ENABLED: "true",
      DELHIVERY_CHECKOUT_ENABLED: "true",
      DELHIVERY_ENV: "production",
      DELHIVERY_ORIGIN_PIN: "122011",
      DELHIVERY_PRODUCTION_API_TOKEN: "fake",
      DELHIVERY_PRODUCTION_BASE_URL: "https://track.delhivery.com",
      DELHIVERY_PRODUCTION_SURFACE_VOLUMETRIC_DIVISOR: "5000",
      DELHIVERY_PICKUP_LOCATION: PICKUP,
    },
    activate: false,
  });
  assert.equal(startup.registered, false);
  assert.equal(startup.reason, "source_activation_disabled");
  assert.equal(readiness.checkoutShippingLiveEnabled, false);
  assert.equal(readiness.checkoutShippingExecutionEnabled, false);
});

test("B107–B112 release candidate: all-eligible manual booking open; other execution gates stay closed", () => {
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED, true);
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);

  const gates = describeReleaseCandidateGates({});
  assert.equal(gates.singleOrderBookingEnabled, false);
  assert.equal(gates.allEligibleOrdersBookingEnabled, true);
  assert.equal(gates.productionBookingPathOpen, true);
  assert.equal(gates.bookingGateClosed, false);
  assert.equal(gates.pickupExecutionEnabled, false);
  assert.equal(gates.sourceTrackingPersistEnabled, true);
  assert.equal(gates.sourceTrackingSchedulerEnabled, true);
  assert.equal(gates.sourceOrderStatusSyncEnabled, true);
  assert.equal(gates.trackingPersistEnabled, true);
  assert.equal(gates.orderStatusSyncEnabled, true);
  // Scheduler stays disarmed until production sets DELHIVERY_TRACKING_ENABLED=true.
  assert.equal(gates.trackingSchedulerEnabled, false);
  assert.equal(gates.notificationDispatchEnabled, false);
  assert.equal(gates.checkoutShippingEnabled, false);
  assert.equal(gates.automaticBooking, false);
  assert.equal(gates.internalParcelModule, "HOLD");

  const report = buildReleaseCandidateReport({});
  assert.equal(report.localDevelopmentComplete, true);
  assert.equal(report.productionVerificationComplete, false);
  assert.equal(report.milestones.b107.independentOrder106Block, true);
  assert.equal(report.milestones.b107.productionBookingPathOpen, true);
  assert.equal(report.milestones.b107.gatedExecution, "active_manual");
  assert.equal(report.milestones.b108.pickupExecutionEnabled, false);
  assert.equal(report.milestones.b109.orderStatusSyncEnabled, true);
  assert.equal(report.milestones.b109.gatedExecution, "source_enabled_runtime_disarmed");
  assert.equal(report.milestones.b110.notificationDispatchEnabled, false);
  assert.equal(report.milestones.b111.accountsPostingEnabled, false);
  assert.equal(report.milestones.b112.checkoutShippingEnabled, false);
  assert.ok(report.externalBlockers.length > 0);

  const handlers = createDelhiveryAdminHandlers({
    env: { NODE_ENV: "production", DELHIVERY_ENV: "production" },
    query: async () => [],
  });
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  handlers.status({}, res);
  assert.equal(res.body.singleOrderBookingEnabled, false);
  assert.equal(res.body.allEligibleOrdersBookingEnabled, true);
  assert.equal(res.body.productionBookingPathOpen, true);
  assert.equal(res.body.bookingGateClosed, false);
  assert.equal(res.body.authorizedBookingOrderNumber, "108");
  assert.equal(res.body.pickupExecutionEnabled, false);
  assert.deepEqual(res.body.blockedBookingOrderNumbers, ["106"]);
  assert.equal(res.body.releaseCandidate.localDevelopmentComplete, true);
  assert.equal(res.body.releaseCandidate.productionVerificationComplete, false);
  assert.equal(res.body.checkoutShippingReadiness.checkoutShippingEnabled, false);

  const management = fs.readFileSync(new URL("../../saas-panel/src/pages/DelhiveryManagement.jsx", import.meta.url), "utf8");
  assert.match(management, /B107–B112 release candidate/);
  assert.match(management, /Order 106 remains independently blocked/);
  const routes = fs.readFileSync(new URL("../routes/admin.routes.js", import.meta.url), "utf8");
  assert.match(routes, /delhivery\/dispatch-prep\/preview/);
});
