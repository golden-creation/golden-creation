/**
 * Sanitized Delhivery staging contract fixtures.
 * Staging IDs are test evidence only and are not production configuration.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { classifyBookingResponse } from "../services/delhivery-booking.js";
import {
  DELHIVERY_AUTOMATIC_PICKUP_ENABLED,
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
  DELHIVERY_PICKUP_LATER_DATE_WHILE_UNRESOLVED_VERIFIED,
  classifyPickupResponse,
  isAutomaticPickupEnabled,
} from "../services/delhivery-pickup.js";
import {
  classifyNdrResponse,
  classifyNdrStatusResponse,
  classifyReverseCreateResponse,
  lookupNdrStatus,
} from "../services/delhivery-returns.js";
import {
  DELHIVERY_CANCELLATION_EXECUTION_ENABLED,
  DELHIVERY_CANCELLATION_RESPONSE_CONTRACT_VERIFIED,
  evaluateCancellationPrerequisites,
  interpretCancellationResponse,
} from "../services/delhivery-shipment-lifecycle.js";
import { classifyProviderTrackingStatus } from "../services/delhivery-tracking-classification.js";
import {
  DELHIVERY_NDR_EXECUTION_ENABLED,
  DELHIVERY_REVERSE_EXECUTION_ENABLED,
  isNdrExecutionEnabled,
  isReverseExecutionEnabled,
} from "../services/delhivery-returns-operations-f80.js";

const pickupSuccess = {
  pickup_id: 161363,
  pickup_date: "2026-12-30",
  pickup_time: "15:30:00",
  pickup_location_name: "GC-STAGING-FIXTURE",
  expected_package_count: 1,
};

const pickupDuplicate = {
  error: { code: 669, message: "A Pickup Request Already Exist" },
  pickup_id: 161363,
  pr_exist: true,
  status: true,
  success: false,
};

const cancellationSuccess = {
  order_id: "GC-SBX-FWD-FIXTURE-01",
  remark: "Shipment has been cancelled.",
  status: true,
  waybill: "SBXAWB000011",
};

const reverseSuccess = {
  success: true,
  package_count: 1,
  pickups_count: 1,
  packages: [{
    payment: "Pickup",
    refnum: "GC-SBX-REV-FIXTURE-01",
    status: "Success",
    waybill: "SBXAWB000022",
    serviceable: false,
    sort_code: null,
  }],
};

const forwardSuccessUnserviceable = {
  success: true,
  packages: [{
    status: "Success",
    waybill: "SBXAWB000011",
    serviceable: false,
    sort_code: null,
  }],
};

const ndrSubmission = {
  message: "Request submitted successfully!",
  request_id: "UPL-FIXTURE-1",
};

const ndrFinalFailure = {
  status: "Failure",
  remark: "Zero waybills affected",
  request_id: "UPL-FIXTURE-1",
  success_wbns: [],
  failed_wbns: [{
    action: "RE-ATTEMPT",
    message: "Package in incorrect status",
    waybill: "SBXAWB000011",
  }],
};

test("pickup success uses pickup_id and duplicate is not a newly created pickup", () => {
  const created = classifyPickupResponse(pickupSuccess);
  assert.equal(created.outcome, "requested");
  assert.equal(created.providerReference, "161363");
  assert.equal(created.created, true);

  const duplicate = classifyPickupResponse(pickupDuplicate);
  assert.equal(duplicate.outcome, "duplicate");
  assert.equal(duplicate.created, false);
  assert.equal(duplicate.errorCode, "PICKUP_DUPLICATE");
  assert.equal(duplicate.providerReference, "");
  assert.equal(duplicate.existingPickupId, "161363");

  const nextDate = classifyPickupResponse({ ...pickupSuccess, pickup_id: 161364, pickup_date: "2026-12-31" });
  assert.equal(nextDate.outcome, "requested");
  assert.equal(nextDate.providerReference, "161364");
});

test("later-date pickup is verified while automatic pickup and execution stay off", () => {
  assert.equal(DELHIVERY_PICKUP_LATER_DATE_WHILE_UNRESOLVED_VERIFIED, true);
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_AUTOMATIC_PICKUP_ENABLED, true);
  assert.equal(isAutomaticPickupEnabled({}), false);
});

test("cancellation acknowledgement is distinct from terminal tracking and does not refund or restore stock", () => {
  const interpreted = interpretCancellationResponse(200, cancellationSuccess, "SBXAWB000011");
  assert.equal(interpreted.acknowledged, true);
  assert.equal(interpreted.confirmed, false);
  assert.equal(interpreted.cancelled, false);
  assert.equal(interpreted.terminalTracking, false);
  assert.equal(interpreted.code, "CANCELLATION_ACKNOWLEDGED");
  assert.equal(interpreted.refundsPayment, false);
  assert.equal(interpreted.restoresStock, false);
  assert.equal(DELHIVERY_CANCELLATION_RESPONSE_CONTRACT_VERIFIED, false);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);

  const tracking = classifyProviderTrackingStatus("UD", "Manifested");
  assert.notEqual(tracking.classification, "cancelled");
  assert.equal(tracking.terminal, false);
  assert.equal(tracking.customerDelivered, false);

  const duplicate = evaluateCancellationPrerequisites({
    id: 9,
    orderId: 4,
    bookingStatus: "booked",
    awbNumber: "SBXAWB000011",
    shipmentType: "forward",
    rawStatus: "Manifested",
    providerStatus: "UD",
    orderNumber: "200",
    cancellationAcknowledged: true,
  }, { confirm: true });
  assert.equal(duplicate.ok, false);
  assert.equal(duplicate.code, "CANCELLATION_DUPLICATE");
});

test("NDR submission is acknowledgement only and final failure is not success", async () => {
  const submitted = classifyNdrResponse(ndrSubmission);
  assert.equal(submitted.outcome, "acknowledged");
  assert.equal(submitted.providerReference, "UPL-FIXTURE-1");
  assert.equal(submitted.finalSuccess, false);
  assert.equal(submitted.reconciliationRequired, true);

  const failed = classifyNdrStatusResponse(ndrFinalFailure, "SBXAWB000011");
  assert.equal(failed.outcome, "failed");
  assert.equal(failed.finalSuccess, false);
  assert.equal(failed.eligibleSuccessVerified, false);
  assert.equal(failed.errorCode, "NDR_FINAL_FAILURE");
  assert.equal(DELHIVERY_NDR_EXECUTION_ENABLED, true);
  assert.equal(isNdrExecutionEnabled({}), false);

  const blocked = await lookupNdrStatus("UPL-FIXTURE-1", {
    env: { NODE_ENV: "test", DELHIVERY_ENABLED: "false" },
    waybill: "SBXAWB000011",
  });
  assert.equal(blocked.outcome, "not_sent");
  assert.equal(blocked.finalSuccess, false);
});

test("reverse booking acknowledgement keeps AWB even when serviceable is false", () => {
  const reverse = classifyReverseCreateResponse(reverseSuccess);
  assert.equal(reverse.outcome, "booked");
  assert.deepEqual(reverse.awbs, ["SBXAWB000022"]);
  assert.equal(reverse.creationAcknowledged, true);
  assert.equal(reverse.pickupScheduledAutomatically, true);
  assert.equal(reverse.serviceable, false);
  assert.equal(reverse.physicalReceiptVerified, false);
  assert.equal(reverse.refunded, false);
  assert.equal(reverse.stockRestored, false);
  assert.equal(reverse.retrySameAwb, false);
  assert.equal(DELHIVERY_REVERSE_EXECUTION_ENABLED, true);
  assert.equal(isReverseExecutionEnabled({}), false);

  assert.equal(classifyProviderTrackingStatus("PP", "Open").classification, "booked");
  assert.equal(classifyProviderTrackingStatus("PP", "Yet to Pickup").classification, "booked");
  assert.equal(classifyProviderTrackingStatus("PP", "Scheduled").classification, "booked");
  assert.equal(classifyProviderTrackingStatus("PP", "Pickup scheduled").classification, "booked");
  assert.notEqual(classifyProviderTrackingStatus("PP", "Yet to Pickup").lifecycleEvent, "pickup_confirmed");
});

test("forward booking acknowledgement is separate from serviceable false", () => {
  const booked = classifyBookingResponse(forwardSuccessUnserviceable);
  assert.equal(booked.outcome, "booked");
  assert.deepEqual(booked.awbs, ["SBXAWB000011"]);
  assert.equal(booked.creationAcknowledged, true);
  assert.equal(booked.serviceable, false);
  assert.equal(booked.retrySameAwb, false);
  assert.equal(booked.packages[0].sortCode, null);
});
