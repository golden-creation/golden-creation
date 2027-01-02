import assert from "node:assert/strict";
import test from "node:test";
import {
  createDelhiveryPackingViewSession,
  createPackingLoadGuard,
  describeAwbDisplay,
  describeBookingAuthorization,
  describeBookingStatus,
  describeBusyActionFeedback,
  describeNotificationCapabilities,
  describeShippingEligibility,
  describePickupReconciliationRow,
  describeReturnsLifecycleSection,
  describeRtoPhaseLabel,
  describeTrackingCapabilities,
  emptyPackingForm,
  filterNotificationRows,
  evaluateBookShipmentUi,
  evaluatePickupReconciliationUi,
  evaluateSubmitPickupUi,
  evaluateCancelShipmentUi,
  evaluateNdrActionUi,
  evaluateReverseBookingUi,
  describeHistoricalHold,
  canReconcileCourierAccounts,
  describeWalletReportUploadFeedback,
  executeGuardedPackingLoad,
  formatCapabilityStatus,
  isBookShipmentUiDisabled,
  isPackingSaveBlocked,
  mapPackingResponseToForm,
  normalizePickupTime,
  packingFormsEqual,
  resolveReadOnlyOrderIdentity,
} from "./delhiveryAdminUi.js";

/** Fake-only Book click session mirroring DelhiveryManagement run("book") + evaluateBookShipmentUi. */
function createFakeBookShipmentSession({ bookPost } = {}) {
  let pending = "";
  const posts = [];
  const feedback = [];
  return {
    get pending() { return pending; },
    get posts() { return posts.slice(); },
    get feedback() { return feedback.slice(); },
    evaluate(input) {
      return evaluateBookShipmentUi({
        ...input,
        pending: pending ? true : Boolean(input?.pending),
      });
    },
    async attemptBook(input) {
      const ui = this.evaluate(input);
      if (ui.disabled) {
        feedback.push({ kind: "blocked", code: ui.code, reason: ui.reason });
        return { posted: false, ui };
      }
      if (pending) {
        const busy = describeBusyActionFeedback(pending, "book");
        feedback.push({ kind: "busy", reason: busy });
        return { posted: false, ui, busy };
      }
      pending = "book";
      feedback.push({ kind: "progress", reason: "Booking request in progress…" });
      try {
        const result = await bookPost({
          orderNumber: input.selectedOrderNumber,
          shippingMode: input.shippingMode,
        });
        posts.push(result);
        feedback.push({
          kind: "success",
          reason: `Booking ${result.bookingStatus}. AWB ${result.awbNumber}.`,
        });
        return { posted: true, ui, result };
      } catch (error) {
        const text = error.code
          ? `${error.code}: ${error.message || "Request failed"}`
          : (error.message || "Request failed");
        feedback.push({ kind: "error", reason: text, code: error.code || "" });
        return { posted: false, ui, error };
      } finally {
        pending = "";
      }
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function syntheticPacking(orderId, measurements) {
  return {
    orderId,
    orderNumber: String(orderId),
    packing: measurements,
  };
}

test("manual tracking enabled while scheduler disabled", () => {
  const caps = describeTrackingCapabilities({
    trackingExecutionEnabled: true,
    labelExecutionEnabled: true,
    pickupExecutionEnabled: false,
    cancellationExecutionEnabled: false,
    releaseCandidateGates: {
      trackingExecutionEnabled: true,
      trackingSchedulerEnabled: false,
      trackingPersistEnabled: false,
      orderStatusSyncEnabled: false,
      labelExecutionEnabled: true,
      pickupExecutionEnabled: false,
      cancellationExecutionEnabled: false,
    },
  });
  assert.equal(caps.manualTrackingExecution, "Enabled");
  assert.equal(caps.automaticTrackingScheduler, "Disabled");
  assert.equal(caps.trackingPersistence, "Disabled");
  assert.equal(caps.automaticOrderStatusSync, "Disabled");
  assert.equal(caps.pickupExecution, "Disabled");
  assert.equal(caps.pickupReconciliationWrite, "Disabled");
  assert.equal(caps.cancellationExecution, "Disabled");
  assert.equal(caps.ndrExecution, "Disabled");
  assert.equal(caps.reverseExecution, "Disabled");
  assert.equal(caps.reverseRuntime, "Disabled");
  assert.equal(caps.reverseKillSwitch, "Clear");
  assert.equal(caps.labelExecution, "Enabled");
});

test("admin reverse capability follows the effective runtime gate", () => {
  const closed = describeTrackingCapabilities({
    reverseExecutionEnabled: false,
    reverseRuntimeEnabled: true,
    reverseGateClosed: false,
  });
  assert.equal(closed.reverseExecution, "Disabled");
  assert.equal(closed.reverseRuntime, "Enabled");
  const killed = describeTrackingCapabilities({
    reverseExecutionEnabled: false,
    reverseRuntimeEnabled: true,
    reverseGateClosed: true,
  });
  assert.equal(killed.reverseKillSwitch, "Closed");
  const open = describeTrackingCapabilities({
    reverseExecutionEnabled: true,
    reverseRuntimeEnabled: true,
    reverseGateClosed: false,
  });
  assert.equal(open.reverseExecution, "Enabled");
});

test("reverse booking UI stays closed without gate, confirmation, and reason", () => {
  assert.equal(evaluateReverseBookingUi({ reverseExecutionEnabled: false, confirm: true, reason: "Approved return", returnRequestId: "7", items: [{ orderItemId: 31, quantity: 1 }] }).code, "REVERSE_EXECUTION_DISABLED");
  assert.equal(evaluateReverseBookingUi({ reverseExecutionEnabled: true, confirm: false, reason: "Approved return", returnRequestId: "7", items: [{ orderItemId: 31, quantity: 1 }] }).code, "REVERSE_CONFIRMATION_REQUIRED");
  assert.equal(evaluateReverseBookingUi({ reverseExecutionEnabled: true, confirm: true, reason: "Approved return", returnRequestId: "7", items: [{ orderItemId: 31, quantity: 1 }] }).disabled, false);
});

test("F80 returns lifecycle sections stay preview-only when gates are closed", () => {
  const cancel = describeReturnsLifecycleSection(
    { id: "cancellation", title: "Cancellation", disabledReason: "Cancellation execution gate is closed." },
    { cancellationExecutionEnabled: false }
  );
  assert.equal(cancel.mode, "preview_only");
  assert.match(cancel.disabledReason, /closed/i);
  assert.equal(describeRtoPhaseLabel("rto_delivered"), "RTO delivered to origin (not customer delivery)");
});

test("F79 pickup reconciliation UI requires evidence and keeps write gate closed", () => {
  const row = describePickupReconciliationRow({
    id: 1,
    requestReference: "PU-1797419946890-1",
    requestStatus: "reconciliation_required",
    manifestReference: "GC-MF-20261216T09250",
    providerReference: null,
    expectedPackageCount: 1,
    pickupDate: "2026-12-17",
    pickupTime: "12:00:00",
    shipments: [{ orderNumber: "108", awbNumber: "48351010003194" }],
    attempts: [{ attemptStatus: "reconciliation_required", errorCode: "DELHIVERY_REQUEST_FAILED:HTTP_500" }],
    actions: {
      canPersistReconciliation: false,
      portalWorkflowRequired: true,
      nextActions: ["Open Delhivery One portal"],
    },
  });
  assert.equal(row.statusLabel, "Reconciliation required");
  assert.deepEqual(row.awbs, ["48351010003194"]);
  assert.equal(row.canPersist, false);
  assert.equal(row.retryAllowed, false);

  const blockedWrite = evaluatePickupReconciliationUi({
    pickupReconciliationWriteEnabled: false,
    requestStatus: "reconciliation_required",
    outcome: "provider_confirmed_exists",
    evidenceType: "portal_pickup_id",
    evidenceRef: "PX-9",
    reason: "Confirmed in Delhivery One portal",
  });
  assert.equal(blockedWrite.disabled, true);
  assert.equal(blockedWrite.code, "PICKUP_RECONCILIATION_WRITE_DISABLED");

  const missingRef = evaluatePickupReconciliationUi({
    pickupReconciliationWriteEnabled: true,
    requestStatus: "reconciliation_required",
    outcome: "provider_confirmed_exists",
    evidenceType: "portal_pickup_id",
    evidenceRef: "",
    reason: "Confirmed in Delhivery One portal",
  });
  assert.equal(missingRef.code, "PROVIDER_REFERENCE_REQUIRED");

  const held = evaluatePickupReconciliationUi({
    pickupReconciliationWriteEnabled: true,
    requestStatus: "reconciliation_required",
    protectedHold: true,
    outcome: "provider_confirmed_exists",
    evidenceType: "portal_pickup_id",
    evidenceRef: "PX-HELD",
    reason: "Must not persist historical hold",
  });
  assert.equal(held.code, "PICKUP_HISTORICAL_HOLD");

  const outOfScope = evaluatePickupReconciliationUi({
    pickupReconciliationWriteEnabled: true,
    requestStatus: "reconciliation_required",
    authorizedReconciliationTarget: false,
    outcome: "provider_confirmed_exists",
    evidenceType: "portal_pickup_id",
    evidenceRef: "PX-OTHER",
    reason: "Must not persist an unauthorized claim",
  });
  assert.equal(outOfScope.code, "PICKUP_RECONCILIATION_NOT_AUTHORIZED");
});

test("F76 notification row presentation and filters", () => {
  const rows = filterNotificationRows([
    {
      id: 1,
      orderNumber: "108",
      awb_number: "48351010003194",
      eventType: "delivered",
      channel: "email",
      templateReference: "shipment_delivered",
      deliveryStatus: "failed",
      attemptCount: 2,
      updatedAt: "2026-12-16T12:00:00+05:30",
      failureReason: "smtp timeout",
    },
    {
      id: 2,
      orderNumber: "109",
      eventType: "tracking",
      channel: "sms",
      deliveryStatus: "pending",
      attemptCount: 0,
    },
  ], { channel: "email", status: "failed" });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "Failed");
  assert.equal(rows[0].retryAllowed, true);
  assert.match(rows[0].lastAttemptAt, /IST/);
  const caps = describeNotificationCapabilities({
    notificationGates: {
      enqueueEffective: false,
      workerEffective: false,
      emailEffective: false,
      smsEffective: false,
      whatsappEffective: false,
    },
  });
  assert.equal(caps.enqueue, "Disabled");
  assert.equal(caps.whatsapp, "Disabled");
});

test("F72 persist and order sync capabilities when gates open and scheduler disarmed", () => {
  const caps = describeTrackingCapabilities({
    trackingExecutionEnabled: true,
    labelExecutionEnabled: true,
    pickupExecutionEnabled: false,
    cancellationExecutionEnabled: false,
    releaseCandidateGates: {
      trackingExecutionEnabled: true,
      trackingSchedulerEnabled: false,
      trackingPersistEnabled: true,
      orderStatusSyncEnabled: true,
      labelExecutionEnabled: true,
      pickupExecutionEnabled: false,
      cancellationExecutionEnabled: false,
    },
  });
  assert.equal(caps.manualTrackingExecution, "Enabled");
  assert.equal(caps.automaticTrackingScheduler, "Disabled");
  assert.equal(caps.trackingPersistence, "Enabled");
  assert.equal(caps.automaticOrderStatusSync, "Enabled");
  assert.equal(caps.pickupExecution, "Disabled");
});

test("submit pickup UI stays disabled when execution gate is off and enables for valid scoped selection", () => {
  assert.equal(normalizePickupTime("12:00"), "12:00:00");
  assert.equal(normalizePickupTime("12:00:00"), "12:00:00");
  assert.equal(normalizePickupTime("25:00"), "");

  const gated = evaluateSubmitPickupUi({
    pickupExecutionEnabled: false,
    pickupFacilityMatched: true,
    pickupDate: "2026-12-17",
    pickupTime: "12:00",
    manifestReference: "GC-MF-20261216T09250",
    selectedShipments: [{ id: 4, awbNumber: "48351010003194", bookingStatus: "booked" }],
  });
  assert.equal(gated.disabled, true);
  assert.equal(gated.code, "PICKUP_EXECUTION_DISABLED");

  const missingShipment = evaluateSubmitPickupUi({
    pickupExecutionEnabled: true,
    pickupFacilityMatched: true,
    pickupDate: "2026-12-17",
    pickupTime: "12:00:00",
    manifestReference: "GC-MF-20261216T09250",
    selectedShipments: [],
  });
  assert.equal(missingShipment.disabled, true);
  assert.equal(missingShipment.code, "SHIPMENT_SELECTION_REQUIRED");

  const ready = evaluateSubmitPickupUi({
    pickupExecutionEnabled: true,
    pickupFacilityMatched: true,
    pickupDate: "2026-12-17",
    pickupTime: "12:00",
    manifestReference: "GC-MF-20261216T09250",
    selectedShipments: [{ id: 4, orderNumber: "9001", awbNumber: "LIVEAWB9001", bookingStatus: "booked", pickupLocation: "Warehouse" }],
  });
  assert.equal(ready.disabled, false);
  assert.equal(ready.normalizedPickupTime, "12:00:00");
  assert.match(ready.reason, /Server will re-check/);

  const multi = evaluateSubmitPickupUi({
    pickupExecutionEnabled: true,
    pickupFacilityMatched: true,
    pickupDate: "2026-12-18",
    pickupTime: "12:00",
    manifestReference: "GC-MF-FUTURE",
    selectedShipments: [
      { id: 11, orderNumber: "9001", awbNumber: "LIVEAWB9001", bookingStatus: "booked", pickupLocation: "Warehouse" },
      { id: 12, orderNumber: "9002", awbNumber: "LIVEAWB9002", bookingStatus: "booked", pickupLocation: "Warehouse" },
    ],
  });
  assert.equal(multi.disabled, false);

  const held = evaluateSubmitPickupUi({
    pickupExecutionEnabled: true,
    pickupFacilityMatched: true,
    pickupDate: "2026-12-18",
    pickupTime: "12:00",
    manifestReference: "GC-MF-FUTURE",
    selectedShipments: [{ id: 4, orderNumber: "108", awbNumber: "48351010003194", bookingStatus: "booked" }],
  });
  assert.equal(held.disabled, true);
  assert.equal(held.code, "PROTECTED_LIVE_SHIPMENT");
});

test("NDR UI stays closed without the effective gate and blocks historical holds", () => {
  assert.equal(evaluateNdrActionUi({
    shipment: { orderNumber: "108", awbNumber: "48351010003194", bookingStatus: "booked" },
    action: "RE-ATTEMPT",
    confirm: true,
  }).disabled, true);
  assert.equal(evaluateNdrActionUi({
    shipment: { id: 9, orderNumber: "9001", awbNumber: "LIVEAWB9001", bookingStatus: "booked" },
    action: "RE-ATTEMPT",
    confirm: true,
  }).code, "NDR_EXECUTION_DISABLED");
  const ready = evaluateNdrActionUi({
    ndrExecutionEnabled: true,
    shipment: { id: 9, orderNumber: "9001", awbNumber: "LIVEAWB9001", bookingStatus: "booked" },
    action: "PICKUP_RESCHEDULE",
    confirm: true,
  });
  assert.equal(ready.disabled, false);
  assert.match(ready.reason, /not final success/);
});

test("cancel UI stays closed without the effective gate and blocks historical holds", () => {
  assert.equal(describeHistoricalHold({ orderNumber: "106" }).code, "ORDER_106_BLOCKED");
  assert.equal(evaluateCancelShipmentUi({ shipment: { orderNumber: "108", awbNumber: "48351010003194", bookingStatus: "booked" } }).disabled, true);
  const closed = evaluateCancelShipmentUi({ shipment: { id: 9, orderNumber: "9001", awbNumber: "LIVEAWB9001", bookingStatus: "booked" } });
  assert.equal(closed.disabled, true);
  assert.equal(closed.code, "CANCELLATION_EXECUTION_DISABLED");
  assert.match(closed.reason, /runtime gate/);
  const ready = evaluateCancelShipmentUi({
    cancellationExecutionEnabled: true,
    shipment: { id: 9, orderNumber: "9001", awbNumber: "LIVEAWB9001", bookingStatus: "booked", rawStatus: "Manifested" },
  });
  assert.equal(ready.disabled, false);
  assert.match(ready.reason, /not terminal cancellation/);
  assert.equal(evaluateCancelShipmentUi({
    cancellationExecutionEnabled: true,
    shipment: { id: 9, orderNumber: "9001", awbNumber: "LIVEAWB9001", bookingStatus: "booked", rawStatus: "In Transit" },
  }).code, "CANCELLATION_STATE_UNSUPPORTED");
  assert.equal(canReconcileCourierAccounts({ role: "Staff", permissions: ["shipping"] }), false);
  assert.equal(canReconcileCourierAccounts({ role: "Staff", permissions: ["shipping", "reports"] }), true);
  assert.equal(canReconcileCourierAccounts({ role: "Super Admin", permissions: [] }), true);
});

test("missing capability data shown as unverified", () => {
  assert.equal(formatCapabilityStatus(undefined), "Not verified");
  assert.equal(formatCapabilityStatus(null), "Not verified");
  const caps = describeTrackingCapabilities(null);
  assert.equal(caps.manualTrackingExecution, "Not verified");
  assert.equal(caps.automaticTrackingScheduler, "Not verified");
  assert.equal(caps.trackingPersistence, "Not verified");
  assert.equal(caps.automaticOrderStatusSync, "Not verified");
});

test("saved packing correctly populates all four fields with units-ready values", () => {
  const mapped = mapPackingResponseToForm({
    orderId: 106,
    orderNumber: "106",
    packing: { packedWeightGrams: 250, lengthCm: 20, widthCm: 10, heightCm: 5 },
  });
  assert.equal(mapped.hasSavedPacking, true);
  assert.deepEqual(mapped.form, {
    packedWeightGrams: "250",
    lengthCm: "20",
    widthCm: "10",
    heightCm: "5",
  });
  assert.match(mapped.statusLabel, /Saved packing/i);
});

test("no saved packing does not show fake defaults", () => {
  const mapped = mapPackingResponseToForm({ orderId: 106, orderNumber: "106", packing: null });
  assert.equal(mapped.hasSavedPacking, false);
  assert.deepEqual(mapped.form, emptyPackingForm());
  assert.equal(mapped.form.packedWeightGrams, "");
  assert.equal(mapped.statusLabel, "No saved packing");
  assert.equal(packingFormsEqual(mapped.form, { packedWeightGrams: "500", lengthCm: "40", widthCm: "30", heightCm: "20" }), false);
});

test("switching orders clears stale measurements", () => {
  const first = mapPackingResponseToForm({
    orderId: 106,
    packing: { packedWeightGrams: 250, lengthCm: 20, widthCm: 10, heightCm: 5 },
  });
  const second = mapPackingResponseToForm({ orderId: 107, packing: null });
  assert.equal(packingFormsEqual(first.form, second.form), false);
  assert.deepEqual(second.form, emptyPackingForm());
});

test("shipping eligibility true with closed path stays not authorized", () => {
  const preview = {
    eligible: true,
    bookingAuthorized: false,
    documentedPinServiceable: true,
    paymentModeSupported: true,
    bookingStatus: null,
    awbNumber: null,
    orderNumber: "200",
    message: "Shipment booking is not authorized.",
  };
  assert.equal(describeShippingEligibility(preview).label, "Eligible");
  const auth = describeBookingAuthorization({
    status: {
      productionBookingPathOpen: false,
      singleOrderBookingEnabled: false,
      allEligibleOrdersBookingEnabled: false,
      blockedBookingOrderNumbers: ["106"],
    },
    orderNumber: "200",
    preview,
  });
  assert.equal(auth.label, "Not authorized");
  assert.equal(auth.authorized, false);
  assert.equal(auth.permitted, false);
  assert.equal(auth.executionAuthorized, false);
  assert.equal(describeBookingStatus(preview), "Not booked");
  assert.equal(describeAwbDisplay({ awbNumber: preview.awbNumber, bookingStatus: preview.bookingStatus }), "Not generated");
});

test("order 106 independent block displayed correctly", () => {
  const auth = describeBookingAuthorization({
    status: {
      productionBookingPathOpen: false,
      blockedBookingOrderNumbers: ["106"],
      authorizedBookingOrderNumber: "106",
    },
    orderNumber: "106",
    preview: { eligible: true, bookingAuthorized: false },
  });
  assert.equal(auth.blocked, true);
  assert.equal(auth.label, "Not authorized");
  assert.match(auth.reason, /Order 106/);
});

function eligiblePreview108(extra = {}) {
  return {
    orderNumber: "108",
    eligible: true,
    bookingAuthorized: false,
    shippingMode: "surface",
    parcel: { weightGrams: 300, shippingMode: "surface" },
    actualPackedWeightGrams: 300,
    bookingStatus: null,
    awbNumber: null,
    ...extra,
  };
}

function openSingleOrderStatus(extra = {}) {
  return {
    productionBookingPathOpen: true,
    productionBookingClosed: false,
    singleOrderBookingEnabled: true,
    allEligibleOrdersBookingEnabled: false,
    authorizedBookingOrderNumber: "108",
    blockedBookingOrderNumbers: ["106"],
    ...extra,
  };
}

test("book shipment disabled when unauthorized or unknown", () => {
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: true,
    previewOrderAuthorized: false,
    pending: false,
    authorization: describeBookingAuthorization({ status: null }),
  }), true);
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: false,
    previewOrderAuthorized: true,
    pending: false,
    authorization: { label: "Not verified", authorized: false, permitted: false, blocked: false },
    preview: eligiblePreview108(),
    selectedOrderNumber: "108",
    shippingMode: "surface",
    hasSavedPacking: true,
  }), true);
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: false,
    previewOrderAuthorized: false,
    pending: false,
    authorization: { label: "Not authorized", authorized: false, permitted: false, blocked: true },
  }), true);
  const permitted = describeBookingAuthorization({
    status: openSingleOrderStatus(),
    orderNumber: "108",
    preview: eligiblePreview108(),
  });
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: false,
    previewOrderAuthorized: true,
    pending: false,
    authorization: permitted,
    preview: eligiblePreview108(),
    selectedOrderNumber: "108",
    shippingMode: "surface",
    hasSavedPacking: true,
  }), false);
});

test("unknown authorization fails closed", () => {
  const auth = describeBookingAuthorization({ status: null, orderNumber: "106" });
  assert.equal(auth.label, "Not verified");
  assert.equal(auth.authorized, false);
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: false,
    previewOrderAuthorized: true,
    authorization: auth,
  }), true);
});

test("view packing mapping never invents save payloads", () => {
  const mapped = mapPackingResponseToForm({
    orderId: 106,
    packing: { packedWeightGrams: 250, lengthCm: 20, widthCm: 10, heightCm: 5 },
  });
  assert.equal(Object.hasOwn(mapped, "save"), false);
  assert.equal(mapped.form.packedWeightGrams, "250");
});

test("save packing blocked while view-packing load is outstanding", () => {
  assert.equal(isPackingSaveBlocked({ pending: "view-packing", packingFrozen: false }), true);
  assert.equal(isPackingSaveBlocked({ pending: "view-order", packingFrozen: false }), true);
  assert.equal(isPackingSaveBlocked({ pending: "packing", packingFrozen: false }), true);
  assert.equal(isPackingSaveBlocked({ pending: "", packingFrozen: true }), true);
  assert.equal(isPackingSaveBlocked({ pending: "", packingFrozen: false }), false);
});

test("order A response after selecting B is ignored", async () => {
  const guard = createPackingLoadGuard();
  let currentOrderId = 101;
  const applied = [];
  const ignored = [];
  const loadA = deferred();

  const pendingA = executeGuardedPackingLoad({
    guard,
    orderId: 101,
    getCurrentOrderId: () => currentOrderId,
    load: async () => loadA.promise,
    onApply: (response) => applied.push(response),
    onIgnored: (event) => ignored.push(event),
  });

  currentOrderId = 102;
  guard.invalidate();
  loadA.resolve(syntheticPacking(101, { packedWeightGrams: 111, lengthCm: 1, widthCm: 1, heightCm: 1 }));

  const result = await pendingA;
  assert.equal(result.applied, false);
  assert.equal(result.reason, "stale-success");
  assert.equal(applied.length, 0);
  assert.equal(ignored[0]?.reason, "stale-success");
});

test("A to B to A selection ignores the original A response", async () => {
  const guard = createPackingLoadGuard();
  let currentOrderId = 201;
  const applied = [];
  const loadOriginalA = deferred();
  const loadLatestA = deferred();

  const originalA = executeGuardedPackingLoad({
    guard,
    orderId: 201,
    getCurrentOrderId: () => currentOrderId,
    load: async () => loadOriginalA.promise,
    onApply: (response) => applied.push({ source: "original", response }),
  });

  currentOrderId = 202;
  guard.invalidate();
  currentOrderId = 201;
  guard.invalidate();

  const latestA = executeGuardedPackingLoad({
    guard,
    orderId: 201,
    getCurrentOrderId: () => currentOrderId,
    load: async () => loadLatestA.promise,
    onApply: (response) => applied.push({ source: "latest", response }),
  });

  loadOriginalA.resolve(syntheticPacking(201, { packedWeightGrams: 10, lengthCm: 1, widthCm: 1, heightCm: 1 }));
  loadLatestA.resolve(syntheticPacking(201, { packedWeightGrams: 99, lengthCm: 9, widthCm: 8, heightCm: 7 }));

  const originalResult = await originalA;
  const latestResult = await latestA;
  assert.equal(originalResult.applied, false);
  assert.equal(latestResult.applied, true);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].source, "latest");
  assert.equal(applied[0].response.packing.packedWeightGrams, 99);
});

test("overlapping requests for the same order keep only the latest response", async () => {
  const guard = createPackingLoadGuard();
  const currentOrderId = 301;
  const applied = [];
  const first = deferred();
  const second = deferred();

  const firstPending = executeGuardedPackingLoad({
    guard,
    orderId: 301,
    getCurrentOrderId: () => currentOrderId,
    load: async () => first.promise,
    onApply: (response) => applied.push(response),
  });
  const secondPending = executeGuardedPackingLoad({
    guard,
    orderId: 301,
    getCurrentOrderId: () => currentOrderId,
    load: async () => second.promise,
    onApply: (response) => applied.push(response),
  });

  first.resolve(syntheticPacking(301, { packedWeightGrams: 1, lengthCm: 1, widthCm: 1, heightCm: 1 }));
  second.resolve(syntheticPacking(301, { packedWeightGrams: 2, lengthCm: 2, widthCm: 2, heightCm: 2 }));

  assert.equal((await firstPending).applied, false);
  assert.equal((await secondPending).applied, true);
  assert.equal(applied.length, 1);
  assert.equal(applied[0].packing.packedWeightGrams, 2);
});

test("stale request failure does not clear newer packing state", async () => {
  const guard = createPackingLoadGuard();
  let currentOrderId = 401;
  let packingState = { label: "empty" };
  const clears = [];
  const first = deferred();

  const firstPending = executeGuardedPackingLoad({
    guard,
    orderId: 401,
    getCurrentOrderId: () => currentOrderId,
    load: async () => first.promise,
    onApply: (response) => {
      packingState = response;
    },
    onFailure: () => {
      clears.push("cleared");
      packingState = { label: "cleared" };
    },
  });

  currentOrderId = 402;
  packingState = syntheticPacking(402, { packedWeightGrams: 40, lengthCm: 4, widthCm: 4, heightCm: 4 });
  guard.invalidate();

  first.reject(Object.assign(new Error("network"), { code: "PACKING_LOAD_FAILED" }));
  const result = await firstPending;
  assert.equal(result.applied, false);
  assert.equal(result.reason, "stale-error");
  assert.equal(clears.length, 0);
  assert.equal(packingState.orderId, 402);
  assert.equal(packingState.packing.packedWeightGrams, 40);
});

test("selection cleared during loading leaves packing fields empty", async () => {
  const state = {
    selectedOrderId: 501,
    packingForm: emptyPackingForm(),
    packingView: null,
    pending: false,
    saveCalls: 0,
  };
  const load = deferred();
  const session = createDelhiveryPackingViewSession({
    getSelectedOrderId: () => state.selectedOrderId,
    loadPacking: async () => load.promise,
    applyPacking: (response) => {
      const mapped = mapPackingResponseToForm(response);
      state.packingView = response;
      state.packingForm = mapped.form;
    },
    clearPacking: () => {
      state.packingForm = emptyPackingForm();
      state.packingView = null;
    },
    setViewPackingPending: (active) => {
      state.pending = active;
    },
  });

  const pendingLoad = session.viewPacking(501);
  assert.equal(state.pending, true);
  state.selectedOrderId = null;
  session.invalidateOutstanding();
  state.packingForm = emptyPackingForm();
  state.packingView = null;
  assert.equal(state.pending, false);

  load.resolve(syntheticPacking(501, { packedWeightGrams: 55, lengthCm: 5, widthCm: 5, heightCm: 5 }));
  const result = await pendingLoad;
  assert.equal(result.applied, false);
  assert.deepEqual(state.packingForm, emptyPackingForm());
  assert.equal(state.packingView, null);
});

test("component unmount during loading ignores stale state updates", async () => {
  const state = {
    selectedOrderId: 601,
    applied: 0,
    pending: true,
  };
  const load = deferred();
  const session = createDelhiveryPackingViewSession({
    getSelectedOrderId: () => state.selectedOrderId,
    loadPacking: async () => load.promise,
    applyPacking: () => {
      state.applied += 1;
    },
    setViewPackingPending: (active) => {
      state.pending = active;
    },
  });

  const pendingLoad = session.viewPacking(601);
  session.invalidateOutstanding();
  state.selectedOrderId = null;
  load.resolve(syntheticPacking(601, { packedWeightGrams: 60, lengthCm: 6, widthCm: 6, heightCm: 6 }));
  const result = await pendingLoad;
  assert.equal(result.applied, false);
  assert.equal(state.applied, 0);
  assert.equal(state.pending, false);
});

test("current packing response populates all four saved measurements", async () => {
  const state = {
    selectedOrderId: 701,
    packingForm: emptyPackingForm(),
    hasSavedPacking: false,
  };
  const session = createDelhiveryPackingViewSession({
    getSelectedOrderId: () => state.selectedOrderId,
    loadPacking: async (orderId) => syntheticPacking(orderId, {
      packedWeightGrams: 250,
      lengthCm: 20,
      widthCm: 10,
      heightCm: 5,
    }),
    applyPacking: (response) => {
      const mapped = mapPackingResponseToForm(response);
      state.packingForm = mapped.form;
      state.hasSavedPacking = mapped.hasSavedPacking;
    },
  });

  const result = await session.viewPacking(701);
  assert.equal(result.applied, true);
  assert.equal(state.hasSavedPacking, true);
  assert.deepEqual(state.packingForm, {
    packedWeightGrams: "250",
    lengthCm: "20",
    widthCm: "10",
    heightCm: "5",
  });
});

test("view packing session never issues a save request", async () => {
  const saveCalls = [];
  const session = createDelhiveryPackingViewSession({
    getSelectedOrderId: () => 801,
    loadPacking: async (orderId) => {
      assert.equal(orderId, 801);
      return syntheticPacking(orderId, { packedWeightGrams: 12, lengthCm: 3, widthCm: 3, heightCm: 3 });
    },
    applyPacking: () => {},
  });
  await session.viewPacking(801);
  assert.equal(saveCalls.length, 0);
  assert.equal(typeof session.viewPacking, "function");
  assert.equal(session.savePacking, undefined);
});

test("DelhiveryManagement packing wiring uses generation and selection identity", async () => {
  // Mirrors DelhiveryManagement refs: selected shipment → orderId, invalidate on selection change.
  const shipments = [
    { id: "s-a", orderId: 901 },
    { id: "s-b", orderId: 902 },
  ];
  let selected = ["s-a"];
  const ui = {
    packingForm: emptyPackingForm(),
    packingMeta: { hasSavedPacking: false, orderId: null },
    pending: "",
    messages: [],
  };
  const responses = {
    901: deferred(),
    902: deferred(),
  };
  const session = createDelhiveryPackingViewSession({
    getSelectedOrderId: () => {
      const selectedId = selected[0];
      const shipment = shipments.find((item) => item.id === selectedId);
      return shipment?.orderId ?? null;
    },
    loadPacking: async (orderId) => responses[orderId].promise,
    applyPacking: (response) => {
      const mapped = mapPackingResponseToForm(response);
      ui.packingForm = mapped.form;
      ui.packingMeta = { hasSavedPacking: mapped.hasSavedPacking, orderId: mapped.orderId };
    },
    clearPacking: () => {
      ui.packingForm = emptyPackingForm();
      ui.packingMeta = { hasSavedPacking: false, orderId: null };
    },
    setViewPackingPending: (active) => {
      if (active) ui.pending = ui.pending || "view-packing";
      else if (ui.pending === "view-packing") ui.pending = "";
    },
  });

  const first = session.viewPacking(901);
  assert.equal(ui.pending, "view-packing");
  assert.equal(isPackingSaveBlocked({ pending: ui.pending }), true);

  selected = ["s-b"];
  session.invalidateOutstanding();
  ui.packingForm = emptyPackingForm();
  ui.packingMeta = { hasSavedPacking: false, orderId: null };
  assert.equal(ui.pending, "");

  const second = session.viewPacking(902);
  responses[901].resolve(syntheticPacking(901, { packedWeightGrams: 11, lengthCm: 1, widthCm: 1, heightCm: 1 }));
  responses[902].resolve(syntheticPacking(902, { packedWeightGrams: 22, lengthCm: 2, widthCm: 2, heightCm: 2 }));

  assert.equal((await first).applied, false);
  assert.equal((await second).applied, true);
  assert.deepEqual(ui.packingForm, {
    packedWeightGrams: "22",
    lengthCm: "2",
    widthCm: "2",
    heightCm: "2",
  });
  assert.equal(ui.packingMeta.orderId, 902);
  assert.equal(ui.pending, "");
  assert.equal(isPackingSaveBlocked({ pending: ui.pending }), false);
});

test("typed order number without shipment resolves distinct database id", () => {
  const identity = resolveReadOnlyOrderIdentity({
    typedOrderNumber: "106",
    selectedShipment: null,
    orders: [
      { id: 9001, orderNumber: "106", sequentialOrderNo: "01" },
      { id: 106, orderNumber: "GC-OTHER", sequentialOrderNo: "106" },
    ],
  });
  assert.equal(identity.ok, true);
  assert.equal(identity.orderId, 9001);
  assert.equal(identity.orderNumber, "106");
  assert.equal(identity.source, "order-number");
});

test("exact order number match ignores sequential_order_no lookalikes", () => {
  const identity = resolveReadOnlyOrderIdentity({
    typedOrderNumber: "42",
    selectedShipment: null,
    orders: [
      { id: 7, orderNumber: "GC-42", sequentialOrderNo: "42" },
      { id: 8, orderNumber: "42", sequentialOrderNo: "99" },
    ],
  });
  assert.equal(identity.ok, true);
  assert.equal(identity.orderId, 8);
});

test("ambiguous or missing order numbers fail closed", () => {
  assert.equal(resolveReadOnlyOrderIdentity({
    typedOrderNumber: "DUP",
    orders: [
      { id: 1, orderNumber: "DUP" },
      { id: 2, orderNumber: "DUP" },
    ],
  }).code, "ORDER_NUMBER_AMBIGUOUS");
  assert.equal(resolveReadOnlyOrderIdentity({
    typedOrderNumber: "MISSING",
    orders: [{ id: 1, orderNumber: "106" }],
  }).code, "ORDER_NOT_FOUND");
  assert.equal(resolveReadOnlyOrderIdentity({
    typedOrderNumber: "",
    selectedShipment: null,
    orders: [],
  }).code, "ORDER_IDENTITY_REQUIRED");
});

test("conflicting typed order and selected shipment are rejected", () => {
  const identity = resolveReadOnlyOrderIdentity({
    typedOrderNumber: "106",
    selectedShipment: { id: "s1", orderId: 55, orderNumber: "200" },
    orders: [{ id: 9001, orderNumber: "106" }],
  });
  assert.equal(identity.ok, false);
  assert.equal(identity.code, "ORDER_IDENTITY_CONFLICT");
});

test("selected shipment alone remains a valid read-only path", () => {
  const identity = resolveReadOnlyOrderIdentity({
    typedOrderNumber: "",
    selectedShipment: { id: "s1", orderId: 55, orderNumber: "200" },
    orders: [],
  });
  assert.equal(identity.ok, true);
  assert.equal(identity.orderId, 55);
  assert.equal(identity.source, "shipment");
});

test("View order and View packing resolve typed order without shipment selection", async () => {
  const apiCalls = [];
  const state = {
    typed: "106",
    selected: null,
    orderView: null,
    packingForm: emptyPackingForm(),
    hasSavedPacking: false,
    pending: "",
  };
  const session = createDelhiveryPackingViewSession({
    getTypedOrderNumber: () => state.typed,
    getSelectedShipment: () => state.selected,
    listOrders: async () => {
      apiCalls.push({ method: "GET", path: "/admin/orders?lifecycle=all" });
      return { orders: [{ id: 9001, orderNumber: "106", sequentialOrderNo: "12" }] };
    },
    loadOrderDetail: async (orderId) => {
      apiCalls.push({ method: "GET", path: `/admin/orders/${orderId}` });
      assert.equal(orderId, 9001);
      return { order: { id: 9001, order_number: "106", customer_name: "Asha" } };
    },
    loadPacking: async (orderId) => {
      apiCalls.push({ method: "GET", path: `/admin/orders/${orderId}/packing` });
      assert.equal(orderId, 9001);
      return syntheticPacking(9001, { packedWeightGrams: 250, lengthCm: 20, widthCm: 10, heightCm: 5 });
    },
    applyOrder: (response) => {
      state.orderView = response.order || response;
    },
    applyPacking: (response) => {
      const mapped = mapPackingResponseToForm(response);
      state.packingForm = mapped.form;
      state.hasSavedPacking = mapped.hasSavedPacking;
    },
    setViewOrderPending: (active) => {
      state.pending = active ? "view-order" : (state.pending === "view-order" ? "" : state.pending);
    },
    setViewPackingPending: (active) => {
      state.pending = active ? "view-packing" : (state.pending === "view-packing" ? "" : state.pending);
    },
  });

  const orderResult = await session.viewOrder();
  assert.equal(orderResult.applied, true);
  assert.equal(state.orderView.order_number, "106");

  const packingResult = await session.viewPacking();
  assert.equal(packingResult.applied, true);
  assert.equal(state.hasSavedPacking, true);
  assert.deepEqual(state.packingForm, {
    packedWeightGrams: "250",
    lengthCm: "20",
    widthCm: "10",
    heightCm: "5",
  });
  assert.equal(apiCalls.every((call) => call.method === "GET"), true);
  assert.equal(apiCalls.some((call) => /POST|PUT|PATCH|DELETE/.test(call.method)), false);
  assert.deepEqual(apiCalls.map((call) => call.path), [
    "/admin/orders?lifecycle=all",
    "/admin/orders/9001",
    "/admin/orders?lifecycle=all",
    "/admin/orders/9001/packing",
  ]);
});

test("missing packing leaves blank measurements and invents no defaults", async () => {
  const state = { typed: "106", packingForm: emptyPackingForm(), hasSavedPacking: true };
  const session = createDelhiveryPackingViewSession({
    getTypedOrderNumber: () => state.typed,
    getSelectedShipment: () => null,
    listOrders: async () => ({ orders: [{ id: 9001, orderNumber: "106" }] }),
    loadPacking: async () => ({ orderId: 9001, orderNumber: "106", packing: null }),
    applyPacking: (response) => {
      const mapped = mapPackingResponseToForm(response);
      state.packingForm = mapped.form;
      state.hasSavedPacking = mapped.hasSavedPacking;
    },
  });
  await session.viewPacking();
  assert.equal(state.hasSavedPacking, false);
  assert.deepEqual(state.packingForm, emptyPackingForm());
  assert.equal(packingFormsEqual(state.packingForm, {
    packedWeightGrams: "500",
    lengthCm: "40",
    widthCm: "30",
    heightCm: "20",
  }), false);
});

test("typed order input edited during packing lookup ignores stale response", async () => {
  const state = {
    typed: "106",
    packingForm: emptyPackingForm(),
    applied: 0,
  };
  const load = deferred();
  const list = deferred();
  const session = createDelhiveryPackingViewSession({
    getTypedOrderNumber: () => state.typed,
    getSelectedShipment: () => null,
    listOrders: async () => list.promise,
    loadPacking: async () => load.promise,
    applyPacking: () => {
      state.applied += 1;
    },
  });
  const pending = session.viewPacking();
  list.resolve({ orders: [{ id: 9001, orderNumber: "106" }] });
  await Promise.resolve();
  state.typed = "200";
  load.resolve(syntheticPacking(9001, { packedWeightGrams: 1, lengthCm: 1, widthCm: 1, heightCm: 1 }));
  const result = await pending;
  assert.equal(result.applied, false);
  assert.equal(state.applied, 0);
});

test("conflicting shipment during typed packing lookup fails closed before apply", async () => {
  const state = {
    typed: "106",
    selected: null,
  };
  const session = createDelhiveryPackingViewSession({
    getTypedOrderNumber: () => state.typed,
    getSelectedShipment: () => state.selected,
    listOrders: async () => ({ orders: [{ id: 9001, orderNumber: "106" }] }),
    loadPacking: async () => syntheticPacking(9001, { packedWeightGrams: 1, lengthCm: 1, widthCm: 1, heightCm: 1 }),
    applyPacking: () => {
      throw new Error("should not apply");
    },
  });
  state.selected = { id: "s-other", orderId: 55, orderNumber: "200" };
  await assert.rejects(() => session.viewPacking(), /does not match|ORDER_IDENTITY_CONFLICT/);
});

test("order 106 booking and cancellation gates remain closed in UI helpers", () => {
  const auth = describeBookingAuthorization({
    status: {
      productionBookingPathOpen: false,
      blockedBookingOrderNumbers: ["106"],
      authorizedBookingOrderNumber: "106",
    },
    orderNumber: "106",
    preview: { eligible: true, bookingAuthorized: false },
  });
  assert.equal(auth.blocked, true);
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: true,
    previewOrderAuthorized: false,
    authorization: auth,
  }), true);
  const caps = describeTrackingCapabilities({
    trackingExecutionEnabled: true,
    releaseCandidateGates: {
      trackingExecutionEnabled: true,
      trackingSchedulerEnabled: false,
      cancellationExecutionEnabled: false,
      pickupExecutionEnabled: false,
    },
  });
  assert.equal(caps.automaticTrackingScheduler, "Disabled");
  assert.equal(caps.cancellationExecution, "Disabled");
  assert.equal(caps.pickupExecution, "Disabled");
});

test("F2 closed gate disables Order 108 booking", () => {
  const auth = describeBookingAuthorization({
    status: {
      productionBookingPathOpen: false,
      productionBookingClosed: false,
      singleOrderBookingEnabled: false,
      allEligibleOrdersBookingEnabled: false,
      authorizedBookingOrderNumber: "108",
      blockedBookingOrderNumbers: ["106"],
    },
    orderNumber: "108",
    preview: eligiblePreview108(),
  });
  assert.equal(auth.label, "Not authorized");
  assert.equal(auth.permitted, false);
  assert.equal(auth.executionAuthorized, false);
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: true,
    previewOrderAuthorized: false,
    authorization: auth,
    preview: eligiblePreview108(),
    selectedOrderNumber: "108",
    shippingMode: "surface",
    hasSavedPacking: true,
  }), true);
});

test("F2 open injected gate with eligible preview bookingAuthorized false shows controlled permission", () => {
  const preview = eligiblePreview108();
  const auth = describeBookingAuthorization({
    status: openSingleOrderStatus(),
    orderNumber: "108",
    preview,
  });
  assert.equal(auth.label, "Permitted for controlled booking");
  assert.equal(auth.permitted, true);
  assert.equal(auth.authorized, false);
  assert.equal(auth.executionAuthorized, false);
  assert.match(auth.reason, /Final shipment authorization is checked by the server/);
  assert.equal(preview.bookingAuthorized, false);
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: false,
    previewOrderAuthorized: true,
    authorization: auth,
    preview,
    selectedOrderNumber: "108",
    shippingMode: "surface",
    hasSavedPacking: true,
  }), false);
});

test("F2 eligible preview never grants execution authorization", () => {
  const auth = describeBookingAuthorization({
    status: openSingleOrderStatus(),
    orderNumber: "108",
    preview: eligiblePreview108({ bookingAuthorized: false }),
  });
  assert.equal(auth.executionAuthorized, false);
  assert.equal(auth.authorized, false);
});

test("F2 unauthorized orders remain blocked under open injected gate", () => {
  const auth = describeBookingAuthorization({
    status: openSingleOrderStatus(),
    orderNumber: "200",
    preview: eligiblePreview108({ orderNumber: "200" }),
  });
  assert.equal(auth.label, "Not authorized");
  assert.equal(auth.permitted, false);
  assert.match(auth.reason, /restricted to order number 108/);
});

test("F2 missing status fails closed", () => {
  const auth = describeBookingAuthorization({ status: null, orderNumber: "108", preview: eligiblePreview108() });
  assert.equal(auth.label, "Not verified");
  assert.equal(auth.permitted, false);
});

test("F2 mismatched preview order cannot enable booking", () => {
  const auth = describeBookingAuthorization({
    status: openSingleOrderStatus(),
    orderNumber: "108",
    preview: eligiblePreview108({ orderNumber: "999" }),
  });
  assert.equal(auth.permitted, true);
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: false,
    previewOrderAuthorized: true,
    authorization: auth,
    preview: eligiblePreview108({ orderNumber: "999" }),
    selectedOrderNumber: "108",
    shippingMode: "surface",
    hasSavedPacking: true,
  }), true);
});

test("F2 ineligible preview cannot enable booking", () => {
  const auth = describeBookingAuthorization({
    status: openSingleOrderStatus(),
    orderNumber: "108",
    preview: eligiblePreview108({ eligible: false }),
  });
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: false,
    previewOrderAuthorized: true,
    authorization: auth,
    preview: eligiblePreview108({ eligible: false }),
    selectedOrderNumber: "108",
    shippingMode: "surface",
    hasSavedPacking: true,
  }), true);
});

test("F2 missing packing or shipping mode cannot enable booking", () => {
  const auth = describeBookingAuthorization({
    status: openSingleOrderStatus(),
    orderNumber: "108",
    preview: eligiblePreview108(),
  });
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: false,
    previewOrderAuthorized: true,
    authorization: auth,
    preview: eligiblePreview108({ parcel: { shippingMode: "surface" }, actualPackedWeightGrams: null }),
    selectedOrderNumber: "108",
    shippingMode: "surface",
    hasSavedPacking: false,
  }), true);
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: false,
    previewOrderAuthorized: true,
    authorization: auth,
    preview: eligiblePreview108(),
    selectedOrderNumber: "108",
    shippingMode: "",
    hasSavedPacking: true,
  }), true);
});

test("F2 existing AWB and unresolved attempt keep booking disabled", () => {
  const auth = describeBookingAuthorization({
    status: openSingleOrderStatus(),
    orderNumber: "108",
    preview: eligiblePreview108(),
  });
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: false,
    previewOrderAuthorized: true,
    authorization: auth,
    preview: eligiblePreview108({ awbNumber: "1234567890", bookingStatus: "booked" }),
    selectedOrderNumber: "108",
    shippingMode: "surface",
    hasSavedPacking: true,
  }), true);
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: false,
    previewOrderAuthorized: true,
    authorization: auth,
    preview: eligiblePreview108({ bookingStatus: "reconciliation_required" }),
    selectedOrderNumber: "108",
    shippingMode: "surface",
    hasSavedPacking: true,
  }), true);
});

test("F2 in-flight pending keeps booking disabled", () => {
  const auth = describeBookingAuthorization({
    status: openSingleOrderStatus(),
    orderNumber: "108",
    preview: eligiblePreview108(),
  });
  assert.equal(isBookShipmentUiDisabled({
    productionClosed: false,
    previewOrderAuthorized: true,
    pending: true,
    authorization: auth,
    preview: eligiblePreview108(),
    selectedOrderNumber: "108",
    shippingMode: "surface",
    hasSavedPacking: true,
  }), true);
});

test("F2 legacy productionBookingClosed and productionBookingPathOpen stay distinct", () => {
  // Live on, single closed: path closed, legacy hard-closure false.
  const closedPath = {
    productionBookingPathOpen: false,
    productionBookingClosed: false,
    singleOrderBookingEnabled: false,
    allEligibleOrdersBookingEnabled: false,
    authorizedBookingOrderNumber: "108",
    blockedBookingOrderNumbers: ["106"],
  };
  const auth = describeBookingAuthorization({
    status: closedPath,
    orderNumber: "108",
    preview: eligiblePreview108(),
  });
  assert.equal(auth.label, "Not authorized");
  assert.match(auth.reason, /currently closed/);
  assert.equal(closedPath.productionBookingClosed, false);
  assert.equal(closedPath.productionBookingPathOpen, false);
});

function permitted108Auth() {
  return describeBookingAuthorization({
    status: openSingleOrderStatus(),
    orderNumber: "108",
    preview: eligiblePreview108(),
  });
}

function eligibleBookInput(extra = {}) {
  return {
    productionClosed: false,
    previewOrderAuthorized: true,
    pending: false,
    authorization: permitted108Auth(),
    preview: eligiblePreview108(),
    selectedOrderNumber: "108",
    shippingMode: "surface",
    hasSavedPacking: true,
    ...extra,
  };
}

test("F69 all-eligible status permits any non-blocked order and still blocks 106", () => {
  const openStatus = {
    productionBookingPathOpen: true,
    singleOrderBookingEnabled: false,
    allEligibleOrdersBookingEnabled: true,
    authorizedBookingOrderNumber: "108",
    blockedBookingOrderNumbers: ["106"],
  };
  const eligible = describeBookingAuthorization({
    status: openStatus,
    orderNumber: "120",
    preview: eligiblePreview108({ orderNumber: "120" }),
  });
  assert.equal(eligible.permitted, true);
  assert.equal(eligible.blocked, false);
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({
    productionClosed: false,
    previewOrderAuthorized: true,
    authorization: eligible,
    selectedOrderNumber: "120",
    preview: eligiblePreview108({ orderNumber: "120" }),
  })).disabled, false);

  const blocked = describeBookingAuthorization({ status: openStatus, orderNumber: "106" });
  assert.equal(blocked.blocked, true);
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({
    productionClosed: false,
    previewOrderAuthorized: false,
    authorization: blocked,
    selectedOrderNumber: "106",
    preview: eligiblePreview108({ orderNumber: "106" }),
  })).disabled, true);

  const killSwitchClosed = describeBookingAuthorization({
    status: {
      ...openStatus,
      productionBookingPathOpen: false,
      allEligibleOrdersBookingEnabled: false,
    },
    orderNumber: "120",
  });
  assert.equal(killSwitchClosed.permitted, false);
});

test("F9 evaluateBookShipmentUi exposes exact blocking codes for every gate", () => {
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({ pending: true })).code, "PENDING");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({ productionClosed: true })).code, "PRODUCTION_CLOSED");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({ previewOrderAuthorized: false })).code, "ORDER_NOT_PERMITTED");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({ authorization: null })).code, "STATUS_UNAVAILABLE");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({
    authorization: describeBookingAuthorization({
      status: openSingleOrderStatus(),
      orderNumber: "106",
      preview: eligiblePreview108({ orderNumber: "106" }),
    }),
    preview: eligiblePreview108({ orderNumber: "106" }),
    selectedOrderNumber: "106",
    previewOrderAuthorized: false,
  })).code, "ORDER_NOT_PERMITTED");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({
    authorization: { label: "Not authorized", permitted: false, blocked: true, reason: "Order 106 booking is temporarily blocked until genuine packing is verified." },
    previewOrderAuthorized: true,
  })).code, "ORDER_106_BLOCKED");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({
    authorization: { label: "Not verified", permitted: false, blocked: false },
  })).code, "NOT_VERIFIED");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({
    authorization: { label: "Not authorized", permitted: false, blocked: false, reason: "Closed." },
  })).code, "NOT_AUTHORIZED");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({ preview: null })).code, "PREVIEW_REQUIRED");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({
    preview: eligiblePreview108({ eligible: false }),
  })).code, "NOT_ELIGIBLE");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({ selectedOrderNumber: "" })).code, "ORDER_REQUIRED");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({
    preview: eligiblePreview108({ orderNumber: "999" }),
  })).code, "PREVIEW_IDENTITY_MISMATCH");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({ shippingMode: "" })).code, "MODE_REQUIRED");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({
    hasSavedPacking: false,
    preview: eligiblePreview108({ parcel: { shippingMode: "surface" }, actualPackedWeightGrams: null }),
  })).code, "PACKING_REQUIRED");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({
    preview: eligiblePreview108({ awbNumber: "123456789012" }),
  })).code, "EXISTING_AWB");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({
    preview: eligiblePreview108({ bookingStatus: "booking_pending" }),
  })).code, "ACTIVE_BOOKING");
  const enabled = evaluateBookShipmentUi(eligibleBookInput());
  assert.equal(enabled.disabled, false);
  assert.equal(enabled.code, "");
  assert.match(enabled.reason, /Final shipment authorization is checked by the server/);
  assert.equal(eligiblePreview108().bookingAuthorized, false);
});

test("F9 closed gates, Order 106, stale preview, packing, pending, and AWB prevent booking", () => {
  const closed = evaluateBookShipmentUi(eligibleBookInput({ productionClosed: true, previewOrderAuthorized: false }));
  assert.equal(closed.disabled, true);
  assert.equal(closed.code, "PRODUCTION_CLOSED");

  const blocked106 = evaluateBookShipmentUi(eligibleBookInput({
    previewOrderAuthorized: false,
    authorization: describeBookingAuthorization({
      status: openSingleOrderStatus(),
      orderNumber: "106",
      preview: eligiblePreview108({ orderNumber: "106" }),
    }),
    preview: eligiblePreview108({ orderNumber: "106" }),
    selectedOrderNumber: "106",
  }));
  assert.equal(blocked106.disabled, true);
  assert.ok(blocked106.code === "ORDER_NOT_PERMITTED" || blocked106.code === "ORDER_106_BLOCKED");

  assert.equal(evaluateBookShipmentUi(eligibleBookInput({
    preview: eligiblePreview108({ orderNumber: "200" }),
    selectedOrderNumber: "108",
  })).code, "PREVIEW_IDENTITY_MISMATCH");

  assert.equal(evaluateBookShipmentUi(eligibleBookInput({
    hasSavedPacking: false,
    preview: eligiblePreview108({ parcel: { shippingMode: "surface" }, actualPackedWeightGrams: null }),
  })).code, "PACKING_REQUIRED");

  assert.equal(evaluateBookShipmentUi(eligibleBookInput({ pending: true })).code, "PENDING");
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({
    preview: eligiblePreview108({ awbNumber: "998877665544" }),
  })).code, "EXISTING_AWB");
});

test("F9 eligible Order 108 with Surface and saved packing posts exactly once (fake-only)", async () => {
  let bookCalls = 0;
  const session = createFakeBookShipmentSession({
    bookPost: async ({ orderNumber, shippingMode }) => {
      bookCalls += 1;
      assert.equal(orderNumber, "108");
      assert.equal(shippingMode, "surface");
      return {
        orderNumber: "108",
        bookingStatus: "booked",
        awbNumber: "FAKE108AWB001",
        bookingAuthorized: false,
      };
    },
  });
  const input = eligibleBookInput();
  assert.equal(input.preview.bookingAuthorized, false);
  assert.equal(session.evaluate(input).disabled, false);

  const first = await session.attemptBook(input);
  assert.equal(first.posted, true);
  assert.equal(bookCalls, 1);
  assert.equal(session.posts.length, 1);
  assert.match(session.feedback.at(-1).reason, /Booking booked\. AWB FAKE108AWB001/);

  // Second click while already booked (existing AWB on preview) must not POST again.
  const afterBook = eligibleBookInput({
    preview: eligiblePreview108({ awbNumber: "FAKE108AWB001", bookingStatus: "booked" }),
  });
  const second = await session.attemptBook(afterBook);
  assert.equal(second.posted, false);
  assert.equal(second.ui.code, "EXISTING_AWB");
  assert.equal(bookCalls, 1);
});

test("F9 pending click shows explicit busy feedback without a duplicate POST", async () => {
  const gate = deferred();
  let bookCalls = 0;
  const session = createFakeBookShipmentSession({
    bookPost: async () => {
      bookCalls += 1;
      await gate.promise;
      return { bookingStatus: "booked", awbNumber: "FAKE108AWB002" };
    },
  });
  const input = eligibleBookInput();
  const inFlight = session.attemptBook(input);
  await Promise.resolve();
  assert.equal(session.pending, "book");
  const raced = await session.attemptBook(input);
  assert.equal(raced.posted, false);
  assert.ok(raced.busy || raced.ui.code === "PENDING");
  assert.match(describeBusyActionFeedback("book", "book"), /already in progress/);
  gate.resolve();
  const done = await inFlight;
  assert.equal(done.posted, true);
  assert.equal(bookCalls, 1);
});

test("F9 fake booking surfaces server rejection and network failure beside controls", async () => {
  const rejectSession = createFakeBookShipmentSession({
    bookPost: async () => {
      const error = new Error("Controlled booking is closed.");
      error.code = "ORDER_NOT_AUTHORIZED";
      throw error;
    },
  });
  const rejected = await rejectSession.attemptBook(eligibleBookInput());
  assert.equal(rejected.posted, false);
  assert.match(rejectSession.feedback.at(-1).reason, /ORDER_NOT_AUTHORIZED/);

  const networkSession = createFakeBookShipmentSession({
    bookPost: async () => {
      throw new Error("Failed to fetch");
    },
  });
  const failed = await networkSession.attemptBook(eligibleBookInput());
  assert.equal(failed.posted, false);
  assert.match(networkSession.feedback.at(-1).reason, /Failed to fetch/);
});

test("WalletReport upload feedback shows loading, filename, errors, and reconciliation totals", () => {
  const loading = describeWalletReportUploadFeedback({
    loading: true,
    filename: "WalletReport-30_12_2026-20_48_05.xlsx",
  });
  assert.equal(loading.loading, true);
  assert.match(loading.loadingText, /WalletReport-30_12_2026-20_48_05\.xlsx/);
  assert.equal(loading.filename, "WalletReport-30_12_2026-20_48_05.xlsx");
  assert.equal(loading.success, false);

  const failed = describeWalletReportUploadFeedback({
    filename: "bad.xlsx",
    error: {
      code: "ROW_PARSE",
      message: "Request failed",
      validationErrors: [{ code: "ROW_PARSE", message: "Sheet Deductions row 2: miles_invalid" }],
    },
  });
  assert.deepEqual(failed.validationErrors, ["Sheet Deductions row 2: miles_invalid"]);
  assert.equal(failed.success, false);

  const success = describeWalletReportUploadFeedback({
    filename: "WalletReport-30_12_2026-20_48_05.xlsx",
    preview: {
      ok: true,
      sourceFilename: "WalletReport-30_12_2026-20_48_05.xlsx",
      uniqueTransactions: 38,
      duplicateCount: 36,
      persistEnabled: false,
      providerFormatVerified: false,
      reconciliation: {
        deductions: "1579.99",
        refunds: "977.53",
        recharge: "1000.00",
        closingBalance: "369.90",
        reconciliationDifference: "0.00",
        summarySheetDifference: "0.00",
      },
    },
  });
  assert.equal(success.success, true);
  assert.match(success.successText, /Persist remains OFF/);
  assert.equal(success.uniqueTransactions, 38);
  assert.equal(success.duplicateCount, 36);
  assert.equal(success.deductions, "1579.99");
  assert.equal(success.refunds, "977.53");
  assert.equal(success.recharge, "1000.00");
  assert.equal(success.closingBalance, "369.90");
  assert.equal(success.reconciliationDifference, "0.00");
  assert.equal(success.summarySheetDifference, "0.00");
  assert.equal(success.persistEnabled, false);
  assert.equal(success.providerFormatVerified, false);
});

test("F9 preview.bookingAuthorized false never grants execution authorization", () => {
  const preview = eligiblePreview108({ bookingAuthorized: false });
  const auth = describeBookingAuthorization({
    status: openSingleOrderStatus(),
    orderNumber: "108",
    preview,
  });
  assert.equal(preview.bookingAuthorized, false);
  assert.equal(auth.executionAuthorized, false);
  assert.equal(auth.authorized, false);
  assert.equal(auth.permitted, true);
  assert.equal(evaluateBookShipmentUi(eligibleBookInput({ preview, authorization: auth })).disabled, false);
});
