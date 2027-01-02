/**
 * Focused logistics and finance completion checks.
 * Isolated fakes only. No production DB, provider mutation, refund, or stock write.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  DELHIVERY_AUTOMATIC_PICKUP_ENABLED,
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
  DELHIVERY_PICKUP_LATER_DATE_WHILE_UNRESOLVED_VERIFIED,
  addIstCalendarDays,
  assertPickupDateWindow,
  buildPickupRequest,
  isAutomaticPickupEnabled,
  istPickupCalendarDate,
} from "../services/delhivery-pickup.js";
import {
  isEligibleAutomaticPickupShipment,
  runAutomaticPickupCycle,
  startProductionDelhiveryPickupScheduler,
} from "../services/delhivery-pickup-scheduler.js";
import {
  DELHIVERY_CANCELLATION_EXECUTION_ENABLED,
  DELHIVERY_CANCELLATION_OFFICIAL_FORWARD_STATUSES,
  DELHIVERY_CANCELLATION_RESPONSE_CONTRACT_VERIFIED,
  evaluateCancellationPrerequisites,
  interpretCancellationResponse,
} from "../services/delhivery-shipment-lifecycle.js";
import {
  DOCUMENTED_REVERSE_CONTRACT,
  buildNdrAction,
  buildReverseShipmentPayload,
  ndrStatusLookupPath,
} from "../services/delhivery-returns.js";
import {
  DELHIVERY_NDR_EXECUTION_ENABLED,
  DELHIVERY_REVERSE_EXECUTION_ENABLED,
  isNdrExecutionEnabled,
  isReverseExecutionEnabled,
  previewReturnInspection,
  previewReversePickupOperation,
} from "../services/delhivery-returns-operations-f80.js";
import { normalizeCourierExpense } from "../services/courier-expenses.js";
import { previewInvoiceImport } from "../services/delhivery-invoice-import.js";
import {
  DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED,
  DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED,
} from "../services/delhivery-finance-guards.js";
import { classifyProviderTrackingStatus } from "../services/delhivery-tracking-classification.js";
import { lifecyclePreview } from "../services/delhivery-lifecycle.js";

const shipment = {
  awbNumber: "AWB-FUTURE-1",
  bookingStatus: "booked",
  pickupLocation: "Warehouse",
};

test("pickup date window follows official past/7-day rules and later-date pickup is verified while automatic pickup stays off", () => {
  const today = istPickupCalendarDate();
  assert.equal(assertPickupDateWindow(today).ok, true);
  assert.equal(assertPickupDateWindow(addIstCalendarDays(today, 7)).ok, true);
  assert.equal(assertPickupDateWindow(addIstCalendarDays(today, 8)).code, "PICKUP_DATE_TOO_FAR");
  assert.equal(assertPickupDateWindow(addIstCalendarDays(today, -1)).code, "PICKUP_DATE_PAST");
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_AUTOMATIC_PICKUP_ENABLED, true);
  assert.equal(DELHIVERY_PICKUP_LATER_DATE_WHILE_UNRESOLVED_VERIFIED, true);
  assert.equal(isAutomaticPickupEnabled({}), false);
  const payload = buildPickupRequest({
    pickupLocation: "Warehouse",
    pickupDate: addIstCalendarDays(today, 1),
    pickupTime: "13:00:00",
    expectedPackageCount: 1,
    shipments: [shipment],
  });
  assert.equal(payload.pickup_date, addIstCalendarDays(today, 1));
});

test("automatic pickup skips held/blocked orders and stays gated while historical pickup is unresolved", async () => {
  assert.equal(isEligibleAutomaticPickupShipment({
    id: 4,
    orderNumber: "108",
    awbNumber: "48351010003194",
    bookingStatus: "booked",
    packingSaved: true,
    manifestReference: "GC-MF-1",
  }), false);
  assert.equal(isEligibleAutomaticPickupShipment({
    id: 6,
    orderNumber: "106",
    awbNumber: "AWB106",
    bookingStatus: "booked",
    packingSaved: true,
    manifestReference: "GC-MF-1",
  }), false);
  assert.equal(isEligibleAutomaticPickupShipment({
    id: 9,
    orderNumber: "200",
    awbNumber: "AWB200",
    bookingStatus: "booked",
    packingSaved: true,
    manifestReference: "GC-MF-1",
  }), true);

  const gated = await runAutomaticPickupCycle({});
  assert.equal(gated.code, "AUTOMATIC_PICKUP_DISABLED");
  assert.equal(gated.providerRequest, false);
  assert.equal(gated.retriedHeldPickup, false);

  const unverified = await runAutomaticPickupCycle({
    isolatedFake: true,
    heldPickupOpen: true,
    loadEligibleShipments: async () => [],
    requestPickup: async () => {
      throw new Error("provider must not run");
    },
  });
  assert.equal(unverified.code, "NO_ELIGIBLE_PACKED_SHIPMENTS");
  assert.equal(startProductionDelhiveryPickupScheduler({ env: {} }).started, false);
});

test("tracking classifies delivered, NDR, and RTO without reversing delivered orders", () => {
  assert.equal(classifyProviderTrackingStatus("DL", "Delivered").lifecycleEvent, "delivered");
  assert.equal(classifyProviderTrackingStatus("UD", "Undelivered").lifecycleEvent, "failed_delivery");
  assert.equal(classifyProviderTrackingStatus("RT", "In Transit").lifecycleEvent, "rto_in_transit");
  const alreadyDelivered = lifecyclePreview({
    event: "in_transit",
    order: { orderStatus: "Delivered", deliveryMethod: "Standard" },
    parcels: [{ status: "in_transit" }],
  });
  assert.equal(alreadyDelivered.proposedStatus, null);
  assert.equal(alreadyDelivered.warnings.includes("would_reverse_progress"), true);
});

test("cancellation request stays verified, response stays unverified, and execution stays off", () => {
  assert.deepEqual([...DELHIVERY_CANCELLATION_OFFICIAL_FORWARD_STATUSES], ["Manifested", "In Transit", "Pending"]);
  assert.equal(DELHIVERY_CANCELLATION_RESPONSE_CONTRACT_VERIFIED, false);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);
  const manifested = evaluateCancellationPrerequisites({
    id: 9,
    orderId: 4,
    bookingStatus: "booked",
    awbNumber: "LIVEAWB1",
    shipmentType: "forward",
    rawStatus: "Manifested",
    providerStatus: "UD",
    orderNumber: "200",
  }, { confirm: true });
  assert.equal(manifested.ok, true);
  const inTransit = evaluateCancellationPrerequisites({
    id: 9,
    orderId: 4,
    bookingStatus: "booked",
    awbNumber: "LIVEAWB1",
    shipmentType: "forward",
    rawStatus: "In Transit",
    providerStatus: "UD",
    orderNumber: "200",
  }, { confirm: true });
  assert.equal(inTransit.ok, false);
  const interpreted = interpretCancellationResponse(200, { status: true }, "LIVEAWB1");
  assert.equal(interpreted.confirmed, false);
  assert.equal(interpreted.code, "CANCELLATION_OUTCOME_UNCONFIRMED");
});

test("NDR uses current official actions and reverse create stays gated", () => {
  const reattempt = buildNdrAction({
    action: "RE-ATTEMPT",
    awb: "AWB1",
    statusCode: "EOD-74",
    attemptCount: 1,
    shipmentStatus: "Pending",
  });
  assert.deepEqual(reattempt, { data: [{ waybill: "AWB1", act: "RE-ATTEMPT" }] });
  const reschedule = buildNdrAction({
    action: "PICKUP_RESCHEDULE",
    awb: "AWB1",
    statusCode: "EOD-21",
    attemptCount: 2,
    shipmentStatus: "Cancelled",
  });
  assert.equal(reschedule.data[0].act, "PICKUP_RESCHEDULE");
  assert.equal(ndrStatusLookupPath("UPL123"), "/api/cmu/get_bulk_upl/UPL123?verbose=true");
  assert.equal(DELHIVERY_NDR_EXECUTION_ENABLED, true);
  assert.equal(isNdrExecutionEnabled({}), false);
  assert.equal(DELHIVERY_REVERSE_EXECUTION_ENABLED, true);
  assert.equal(isReverseExecutionEnabled({}), false);
  assert.equal(DOCUMENTED_REVERSE_CONTRACT.paymentMode, "Pickup");
  assert.equal(DOCUMENTED_REVERSE_CONTRACT.pickupRequestRequired, false);
  assert.equal(DOCUMENTED_REVERSE_CONTRACT.responseContractVerified, true);
  assert.equal(DOCUMENTED_REVERSE_CONTRACT.executionEnabled, false);

  const reverse = previewReversePickupOperation({
    order: { orderStatus: "delivered", deliveryMethod: "Standard", orderNumber: "200" },
    adminApproved: true,
    pickupAddress: "12 Road",
    pickupPin: "122001",
    returnLocation: "Golden Creation",
    items: [{ quantity: 1, deliveredQuantity: 1 }],
  });
  assert.equal(reverse.ok, true);
  assert.equal(reverse.pickupRequestRequired, false);
  assert.equal(reverse.executionEnabled, false);
  assert.equal(reverse.reversePayload.shipments[0].payment_mode, "Pickup");
  const payload = buildReverseShipmentPayload({
    order: { orderStatus: "delivered", deliveryMethod: "Standard", orderNumber: "200" },
    adminApproved: true,
    pickupAddress: "12 Road",
    returnLocation: "Golden Creation",
    items: [{ quantity: 1, deliveredQuantity: 1 }],
  });
  assert.equal(payload.authorizesBooking, false);

  const inspection = previewReturnInspection({ physicalReceived: false, outcome: "accepted" });
  assert.equal(inspection.code, "PHYSICAL_RECEIPT_REQUIRED");
  assert.equal(inspection.stockRestored, false);
  assert.equal(inspection.refunded, false);
});

test("finance never records estimates as actuals and persist stays gated", () => {
  const verifiedEqual = normalizeCourierExpense({
    state: "Delhi",
    mode: "surface",
    paymentMode: "cod",
    expenseDate: "2026-12-16",
    estimated: "89.21",
    actual: "89.21",
    invoiceReference: "INV-1",
    orderNumber: "200",
  });
  assert.equal(verifiedEqual.ok, true);
  assert.equal(verifiedEqual.row.actual, "89.21");
  assert.equal(verifiedEqual.row.invoiceReference, "INV-1");
  const copiedEstimate = normalizeCourierExpense({
    state: "Delhi",
    mode: "surface",
    paymentMode: "cod",
    expenseDate: "2026-12-16",
    estimated: "89.21",
    actual: "89.21",
    orderNumber: "200",
    treatEstimateAsActual: true,
  });
  assert.equal(copiedEstimate.ok, false);
  const missingInvoice = normalizeCourierExpense({
    state: "Delhi",
    mode: "surface",
    paymentMode: "cod",
    expenseDate: "2026-12-16",
    estimated: "80.00",
    actual: "95.00",
    orderNumber: "200",
  });
  assert.equal(missingInvoice.ok, false);
  const invoice = previewInvoiceImport([{
    invoiceReference: "INV-2",
    chargeType: "forward",
    amount: "89.21",
    estimated: "89.21",
    gst: "0.00",
    awbNumber: "TESTAWB1",
  }]);
  assert.equal(invoice.results[0].ok, true);
  const copiedInvoice = previewInvoiceImport([{
    invoiceReference: "INV-3",
    chargeType: "forward",
    amount: "89.21",
    estimated: "89.21",
    gst: "0.00",
    awbNumber: "TESTAWB1",
    treatEstimateAsActual: true,
  }]);
  assert.equal(copiedInvoice.results[0].ok, false);
  assert.equal(copiedInvoice.results[0].errors.includes("estimate_as_actual_forbidden"), true);
  assert.equal(DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED, false);
  assert.equal(DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED, false);
});
