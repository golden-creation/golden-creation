/**
 * B108–B112 local release-candidate readiness.
 * All production activation gates stay disabled. Importing this module does not
 * open sockets, load credentials, call providers, or mutate production data.
 */

import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_PRODUCTION_PILOT_ENABLED,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
  DELHIVERY_STAGING_BOOKING_ENABLED,
  isAllEligibleOrdersBookingEnabled,
  isBookingGateClosed,
  isProductionBookingPathOpen,
} from "./delhivery-live-booking-adapter.js";
import {
  DELHIVERY_LABEL_EXECUTION_ENABLED,
  DELHIVERY_TRACKING_EXECUTION_ENABLED,
} from "./delhivery-shipment-lifecycle.js";
import { isCancellationExecutionEnabled } from "./delhivery-cancellation-execution-gate.js";
import {
  DELHIVERY_NOTIFICATION_DISPATCH_ENABLED,
  DELHIVERY_ORDER_STATUS_SYNC_ENABLED,
  DELHIVERY_TRACKING_PERSIST_ENABLED,
  DELHIVERY_TRACKING_SCHEDULER_ENABLED,
  isOrderStatusSyncEnabled,
  isTrackingPersistEnabled,
  isTrackingSchedulerEnabled,
} from "./delhivery-lifecycle.js";
import {
  DELHIVERY_NOTIFICATION_EMAIL_ENABLED,
  DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED,
  DELHIVERY_NOTIFICATION_SMS_ENABLED,
  DELHIVERY_NOTIFICATION_WHATSAPP_ENABLED,
  DELHIVERY_NOTIFICATION_WORKER_ENABLED,
  describeNotificationEffectiveGates,
} from "./delhivery-notification-integration.js";
import { isPickupExecutionEnabled } from "./delhivery-pickup.js";
import {
  DELHIVERY_ACCOUNTS_POSTING_ENABLED as ACCOUNTS_POSTING_MODULE_FLAG,
} from "./delhivery-accounts.js";
import {
  checkoutEnabled,
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
  checkoutShippingIntegrationEnabled,
  isCheckoutShippingGateClosed,
} from "./delhivery-shipping-policy.js";
import { assessProductionCheckoutConfig, prepareProductionCheckoutStartup } from "./checkout-production-startup.js";

function flag(value) {
  return value === true;
}

/** Explicit automation / activation gates for the B108–B112 release candidate. */
export { DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED } from "./delhivery-shipping-policy.js";
export const DELHIVERY_ACCOUNTS_POSTING_ENABLED = ACCOUNTS_POSTING_MODULE_FLAG === true
  ? true
  : false;
export const DELHIVERY_INVENTORY_ON_AWB_ENABLED = false;
export { DELHIVERY_TRACKING_SCHEDULER_ENABLED };

export function describeReleaseCandidateGates(env = {}) {
  const productionBookingPathOpen = isProductionBookingPathOpen(env) === true;
  const allEligibleEffective = isAllEligibleOrdersBookingEnabled(env) === true;
  const singleEffective = flag(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED) && isBookingGateClosed(env) !== true;
  return Object.freeze({
    liveBookingFrameworkEnabled: flag(DELHIVERY_LIVE_BOOKING_ENABLED),
    singleOrderBookingEnabled: singleEffective,
    allEligibleOrdersBookingEnabled: allEligibleEffective,
    sourceAllEligibleOrdersBookingEnabled: flag(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED),
    bookingGateClosed: isBookingGateClosed(env) === true,
    productionBookingPathOpen,
    blockedBookingOrderNumbers: Object.freeze([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS]),
    stagingBookingEnabled: flag(DELHIVERY_STAGING_BOOKING_ENABLED),
    productionPilotEnabled: flag(DELHIVERY_PRODUCTION_PILOT_ENABLED),
    labelExecutionEnabled: flag(DELHIVERY_LABEL_EXECUTION_ENABLED),
    trackingExecutionEnabled: flag(DELHIVERY_TRACKING_EXECUTION_ENABLED),
    // Effective pickup gate: source activation AND emergency kill-switch clear.
    pickupExecutionEnabled: isPickupExecutionEnabled(env) === true,
    cancellationExecutionEnabled: isCancellationExecutionEnabled(env) === true,
    trackingPersistEnabled: isTrackingPersistEnabled(env),
    trackingSchedulerEnabled: isTrackingSchedulerEnabled(env),
    sourceTrackingPersistEnabled: flag(DELHIVERY_TRACKING_PERSIST_ENABLED),
    sourceTrackingSchedulerEnabled: flag(DELHIVERY_TRACKING_SCHEDULER_ENABLED),
    sourceOrderStatusSyncEnabled: flag(DELHIVERY_ORDER_STATUS_SYNC_ENABLED),
    orderStatusSyncEnabled: isOrderStatusSyncEnabled(env),
    notificationDispatchEnabled: flag(DELHIVERY_NOTIFICATION_DISPATCH_ENABLED),
    notificationEnqueueEnabled: flag(DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED),
    notificationWorkerEnabled: flag(DELHIVERY_NOTIFICATION_WORKER_ENABLED),
    notificationEmailEnabled: flag(DELHIVERY_NOTIFICATION_EMAIL_ENABLED),
    notificationSmsEnabled: flag(DELHIVERY_NOTIFICATION_SMS_ENABLED),
    notificationWhatsappEnabled: flag(DELHIVERY_NOTIFICATION_WHATSAPP_ENABLED),
    notificationEffective: describeNotificationEffectiveGates(env),
    accountsPostingEnabled: flag(DELHIVERY_ACCOUNTS_POSTING_ENABLED),
    inventoryOnAwbEnabled: flag(DELHIVERY_INVENTORY_ON_AWB_ENABLED),
    checkoutShippingEnabled: checkoutEnabled(env) === true,
    checkoutShippingActivationEnabled: flag(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED),
    checkoutShippingExecutionEnabled: flag(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED),
    checkoutShippingGateClosed: isCheckoutShippingGateClosed(env) === true,
    checkoutShippingLiveEnabled: checkoutShippingIntegrationEnabled(env) === true,
    automaticBooking: false,
    internalParcelModule: "HOLD",
  });
}

export function assessMilestoneReadiness(env = {}) {
  const gates = describeReleaseCandidateGates(env);
  const checkoutConfig = assessProductionCheckoutConfig(env);
  const checkoutStartup = prepareProductionCheckoutStartup({ env, activate: false });

  return Object.freeze({
    b107: Object.freeze({
      localImplementation: "complete",
      independentOrder106Block: gates.blockedBookingOrderNumbers.includes("106"),
      productionBookingPathOpen: gates.productionBookingPathOpen,
      gatedExecution: gates.productionBookingPathOpen ? "active_manual" : "implemented_disabled",
      fakeOnlyVerified: true,
      productionVerified: false,
    }),
    b108: Object.freeze({
      localImplementation: "complete",
      bookingPathLocallyImplemented: true,
      labelContractsImplemented: true,
      manifestImplemented: true,
      dispatchPrepChecklistImplemented: true,
      pickupPayloadImplemented: true,
      pickupGuardedExecutionImplemented: true,
      pickupExecutionEnabled: gates.pickupExecutionEnabled,
      gatedExecution: gates.pickupExecutionEnabled ? "enabled" : "implemented_disabled",
      fakeOnlyVerified: true,
      productionVerified: false,
      externalBlockers: Object.freeze([
        "Official PDF storage download remains contract-gated until provider verification.",
        "Live pickup submission requires separate owner approval and staging/production credentials.",
      ]),
    }),
    b109: Object.freeze({
      localImplementation: "complete",
      trackingParseAndIdempotencyImplemented: true,
      deliveredMappingPreviewImplemented: true,
      trackingSchedulerMountImplemented: true,
      trackingPersistAndOrderSyncImplemented: true,
      trackingDueShipmentRepositoryImplemented: true,
      trackingPersistEnabled: gates.trackingPersistEnabled,
      trackingSchedulerEnabled: gates.trackingSchedulerEnabled,
      orderStatusSyncEnabled: gates.orderStatusSyncEnabled,
      gatedExecution: gates.sourceTrackingSchedulerEnabled ? (gates.trackingSchedulerEnabled ? "armed" : "source_enabled_runtime_disarmed") : "implemented_disabled",
      fakeOnlyVerified: true,
      productionVerified: false,
      externalBlockers: Object.freeze([
        "Automatic polling arms only when DELHIVERY_TRACKING_ENABLED=true and DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED is clear.",
        "NDR/RTO remain tracking-event only until separate order-status values are approved.",
      ]),
    }),
    b110: Object.freeze({
      localImplementation: "complete",
      outboxEnqueueImplemented: true,
      duplicateKeyImplemented: true,
      guardedDispatchImplemented: true,
      nimbusMailerCloudAdaptersImplemented: true,
      notificationDispatchEnabled: gates.notificationDispatchEnabled,
      notificationEnqueueEnabled: gates.notificationEnqueueEnabled,
      notificationWorkerEnabled: gates.notificationWorkerEnabled,
      notificationEmailEnabled: gates.notificationEmailEnabled,
      notificationSmsEnabled: gates.notificationSmsEnabled,
      notificationWhatsappEnabled: gates.notificationWhatsappEnabled,
      gatedExecution: gates.notificationDispatchEnabled || gates.notificationEnqueueEnabled
        ? "partially_enabled"
        : "implemented_disabled",
      fakeOnlyVerified: true,
      productionVerified: false,
      externalBlockers: Object.freeze([
        "F76 notification enqueue/worker/email/SMS/WhatsApp execution gates remain closed; no real customer messages.",
        "MailerCloud 451 plan maximum sending limit exceeded requires account-side quota restoration.",
        "Nimbus shipment SMS requires DLT-approved template IDs (NIMBUS_SMS_SHIPMENT_TEMPLATE_ID).",
        "No verified Nimbus WhatsApp Business API exists in this repository.",
      ]),
    }),
    b111: Object.freeze({
      localImplementation: "complete",
      courierExpenseImplemented: true,
      codReconciliationPreviewImplemented: true,
      guardedAccountsPostingImplemented: true,
      accountsPostingEnabled: gates.accountsPostingEnabled,
      inventoryOnAwbEnabled: gates.inventoryOnAwbEnabled,
      gatedExecution: gates.accountsPostingEnabled ? "enabled" : "implemented_disabled",
      fakeOnlyVerified: true,
      productionVerified: false,
      externalBlockers: Object.freeze([
        "Real COD remittance and shipping invoice sample files are still pending from Delhivery.",
        "BUSY accounting integration remains HOLD.",
        "Inventory deduction remains admin Dispatched workflow, not AWB-driven.",
      ]),
    }),
    b112: Object.freeze({
      localImplementation: "complete",
      packagingMasterImplemented: true,
      checkoutQuoteEngineImplemented: true,
      shippingPolicyPreserved: true,
      guardedCheckoutShippingCalculationImplemented: true,
      checkoutShippingEnabled: gates.checkoutShippingEnabled,
      checkoutShippingExecutionEnabled: gates.checkoutShippingExecutionEnabled,
      checkoutConfigReady: checkoutConfig.ok,
      checkoutStartupRegistered: checkoutStartup.registered === true,
      gatedExecution: gates.checkoutShippingExecutionEnabled ? "enabled" : "implemented_disabled",
      fakeOnlyVerified: true,
      productionVerified: false,
      externalBlockers: Object.freeze([
        "Staff measurement of 154 products is still pending; do not invent or import values.",
        "Checkout Delhivery shipping remains disabled until separate owner activation.",
        "Express checkout provider registration stays withheld with activate:false.",
      ]),
    }),
  });
}

export function buildReleaseCandidateReport(env = {}) {
  const gates = describeReleaseCandidateGates(env);
  const milestones = assessMilestoneReadiness(env);
  const externalBlockers = Object.freeze([
    ...milestones.b108.externalBlockers,
    ...milestones.b109.externalBlockers,
    ...milestones.b110.externalBlockers,
    ...milestones.b111.externalBlockers,
    ...milestones.b112.externalBlockers,
  ]);
  return Object.freeze({
    releaseCandidate: "B107-B112",
    localDevelopmentComplete: true,
    productionVerificationComplete: false,
    gates,
    milestones,
    externalBlockers,
    recommendedNextCheckpoint: "CHECKPOINT A — read-only production verification after owner approval",
  });
}
