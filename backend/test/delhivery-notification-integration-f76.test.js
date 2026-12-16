/**
 * STEP 29-F76 — Customer notification integration (fake-only, gates closed).
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
} from "../services/delhivery-live-booking-adapter.js";
import {
  DELHIVERY_NOTIFICATION_DISPATCH_ENABLED,
  DELHIVERY_ORDER_STATUS_SYNC_ENABLED,
  DELHIVERY_TRACKING_PERSIST_ENABLED,
  ISOLATED_FAKE_LIFECYCLE,
} from "../services/delhivery-lifecycle.js";
import { DELHIVERY_PICKUP_EXECUTION_ENABLED } from "../services/delhivery-pickup.js";
import {
  DELHIVERY_ACCOUNTS_POSTING_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_INVENTORY_ON_AWB_ENABLED,
  describeReleaseCandidateGates,
} from "../services/delhivery-release-candidate.js";
import { DELHIVERY_CANCELLATION_EXECUTION_ENABLED } from "../services/delhivery-shipment-lifecycle.js";
import { createShipmentNotificationAdapters } from "../services/delhivery-notification-adapters.js";
import {
  DELHIVERY_NOTIFICATION_EMAIL_ENABLED,
  DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED,
  DELHIVERY_NOTIFICATION_GATE_CLOSED_ENV,
  DELHIVERY_NOTIFICATION_SMS_ENABLED,
  DELHIVERY_NOTIFICATION_WHATSAPP_ENABLED,
  DELHIVERY_NOTIFICATION_WORKER_ENABLED,
  SHIPMENT_NOTIFICATION_EVENT_MATRIX,
  buildShipmentNotificationContent,
  classifyMailerCloudError,
  classifyNimbusError,
  describeNotificationEffectiveGates,
  enqueueVerifiedShipmentNotifications,
  isNotificationEnqueueEnabled,
  isNotificationWorkerEnabled,
  maybeEnqueueAfterVerifiedTracking,
} from "../services/delhivery-notification-integration.js";
import {
  createNotificationOutboxRepository,
  resetNotificationWorkerTickForTests,
  runNotificationOutboxWorkerTick,
} from "../services/delhivery-notification-outbox.js";
import {
  ISOLATED_FAKE_TRACKING,
  executeGuardedTrackingCycle,
} from "../services/delhivery-tracking-scheduler.js";

test("F76 source gates stay closed; booking/tracking gates preserved", () => {
  assert.equal(DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_WORKER_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_EMAIL_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_SMS_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_WHATSAPP_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_DISPATCH_ENABLED, false);
  assert.equal(isNotificationEnqueueEnabled({}), false);
  assert.equal(isNotificationWorkerEnabled({}), false);
  assert.equal(isNotificationEnqueueEnabled({ [DELHIVERY_NOTIFICATION_GATE_CLOSED_ENV]: "true" }), false);

  assert.equal(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
  assert.equal(DELHIVERY_TRACKING_PERSIST_ENABLED, true);
  assert.equal(DELHIVERY_ORDER_STATUS_SYNC_ENABLED, true);
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_INVENTORY_ON_AWB_ENABLED, false);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, false);

  const gates = describeReleaseCandidateGates({});
  assert.equal(gates.notificationEnqueueEnabled, false);
  assert.equal(gates.notificationWorkerEnabled, false);
  assert.equal(gates.notificationEmailEnabled, false);
  assert.equal(gates.notificationSmsEnabled, false);
  assert.equal(gates.notificationWhatsappEnabled, false);
  assert.equal(describeNotificationEffectiveGates({}).enqueueEffective, false);
});

test("F76 event matrix and content exclude secrets; MailerCloud quota is non-retryable", () => {
  assert.ok(SHIPMENT_NOTIFICATION_EVENT_MATRIX.shipment_booked);
  assert.ok(SHIPMENT_NOTIFICATION_EVENT_MATRIX.pickup_confirmed);
  assert.ok(SHIPMENT_NOTIFICATION_EVENT_MATRIX.in_transit);
  assert.ok(SHIPMENT_NOTIFICATION_EVENT_MATRIX.out_for_delivery);
  assert.ok(SHIPMENT_NOTIFICATION_EVENT_MATRIX.delivered);
  assert.ok(SHIPMENT_NOTIFICATION_EVENT_MATRIX.failed_delivery);
  assert.ok(SHIPMENT_NOTIFICATION_EVENT_MATRIX.rto_initiated);

  const content = buildShipmentNotificationContent({
    customerName: "Asha",
    orderNumber: "108",
    awb: "48351010003194",
    statusLabel: "Delivered",
    codDue: 250,
  });
  assert.match(content.subject, /Golden Creation/);
  assert.match(content.text, /48351010003194/);
  assert.match(content.text, /COD payable/);
  assert.equal(content.text.includes("password"), false);
  assert.equal(content.trackingUrl.startsWith("https://track.delhivery.com/"), true);

  const quota = classifyMailerCloudError({
    message: "451 4.3.0 plan maximum sending limit exceeded",
  });
  assert.equal(quota.kind, "quota_exhausted");
  assert.equal(quota.retryable, false);
  assert.equal(quota.errorCode, "MAILERCLOUD_QUOTA_EXCEEDED");
  assert.match(quota.accountActionRequired, /MailerCloud/);

  const auth = classifyMailerCloudError({ message: "535 Authentication failed" });
  assert.equal(auth.kind, "auth_invalid");
  assert.equal(auth.retryable, false);

  const net = classifyMailerCloudError({ message: "ETIMEDOUT connecting to smtp" });
  assert.equal(net.retryable, true);

  const nimbus = classifyNimbusError({ message: "Nimbus SMS request timed out after 10000ms" });
  assert.equal(nimbus.errorCode, "NIMBUS_TIMEOUT");

  const readiness = createShipmentNotificationAdapters({}).describeReadiness();
  assert.equal(readiness.nimbusWhatsapp.ready, false);
  assert.equal(readiness.nimbusWhatsapp.evidenceInRepo, false);
  assert.equal(readiness.mailerCloud.preservesOtpAndOrderMail, true);
});

test("F76 consent and approved SMS template remain mandatory before channel send", async () => {
  const adapters = createShipmentNotificationAdapters({
    sendTransactionalEmail: async () => ({ ok: true, messageId: "m1" }),
    sendNimbusSms: async () => ({ ok: true }),
  });
  const emailBlocked = await adapters.sendEmail({
    recipientEmail: "customer@example.com",
    event_type: "delivered",
    order_number: "108",
  });
  assert.equal(emailBlocked.code, "NOTIFICATION_CONSENT_REQUIRED");
  assert.equal(emailBlocked.skipped, true);

  const smsNoConsent = await adapters.sendSms({
    recipientPhone: "9999999999",
    event_type: "delivered",
    order_number: "108",
  });
  assert.equal(smsNoConsent.code, "NOTIFICATION_CONSENT_REQUIRED");

  const smsNoTemplate = await adapters.sendSms({
    recipientPhone: "9999999999",
    event_type: "delivered",
    order_number: "108",
    smsConsent: true,
  });
  assert.equal(smsNoTemplate.code, "NOTIFICATION_SMS_TEMPLATE_REQUIRED");

  const whatsapp = await adapters.sendWhatsapp({ recipientPhone: "9999999999" });
  assert.equal(whatsapp.code, "NOTIFICATION_WHATSAPP_DISABLED");
});

test("F76 enqueue rejects mock/historical; duplicates and kill-switch; worker stays off", async () => {
  const inserts = [];
  const query = async (sql, params) => {
    inserts.push({ sql, params });
    if (/duplicate/i.test(String(params?.[0] || "")) && inserts.length > 1) {
      throw Object.assign(new Error("Duplicate"), { code: "ER_DUP_ENTRY" });
    }
    return { affectedRows: 1 };
  };

  const disabled = await enqueueVerifiedShipmentNotifications({
    orderId: 108,
    shipmentId: 4,
    awb: "48351010003194",
    orderNumber: "108",
    lifecycleEvent: "delivered",
    verifiedLive: true,
  }, { query });
  assert.equal(disabled.code, "NOTIFICATION_ENQUEUE_DISABLED");

  const mock = await enqueueVerifiedShipmentNotifications({
    orderId: 108,
    awb: "MOCK-1",
    lifecycleEvent: "delivered",
    verifiedLive: true,
  }, {
    query,
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    enqueueEnabledOverride: true,
  });
  assert.equal(mock.code, "NOTIFICATION_REQUIRES_REAL_AWB");

  const historical = await enqueueVerifiedShipmentNotifications({
    orderId: 108,
    shipmentId: 4,
    awb: "48351010003194",
    lifecycleEvent: "in_transit",
    historical: true,
  }, {
    query,
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    enqueueEnabledOverride: true,
  });
  assert.equal(historical.code, "NOTIFICATION_HISTORICAL_SUPPRESSED");
  assert.equal(historical.suppressed, true);

  const queued = await enqueueVerifiedShipmentNotifications({
    orderId: 108,
    shipmentId: 4,
    awb: "48351010003194",
    orderNumber: "108",
    customerName: "Asha",
    lifecycleEvent: "delivered",
    verifiedLive: true,
    channels: ["email"],
  }, {
    query,
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    enqueueEnabledOverride: true,
  });
  assert.equal(queued.queued, true);
  assert.equal(queued.sent, false);
  assert.equal(inserts.length, 1);

  const dup = await enqueueVerifiedShipmentNotifications({
    orderId: 108,
    shipmentId: 4,
    awb: "48351010003194",
    lifecycleEvent: "delivered",
    verifiedLive: true,
    channels: ["email"],
  }, {
    query: async (sql, params) => {
      throw Object.assign(new Error("Duplicate entry"), { code: "ER_DUP_ENTRY" });
    },
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    enqueueEnabledOverride: true,
  });
  assert.equal(dup.duplicate, true);
  assert.equal(dup.sent, false);

  const whatsapp = await enqueueVerifiedShipmentNotifications({
    orderId: 108,
    shipmentId: 4,
    awb: "48351010003194",
    lifecycleEvent: "delivered",
    verifiedLive: true,
    channels: ["whatsapp"],
  }, {
    query,
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    enqueueEnabledOverride: true,
  });
  assert.equal(whatsapp.channels[0].code, "NOTIFICATION_WHATSAPP_DISABLED");

  resetNotificationWorkerTickForTests();
  const worker = await runNotificationOutboxWorkerTick({
    query: async () => [],
  });
  assert.equal(worker.ran, false);
  assert.equal(worker.reason, "disabled");
});

test("F76 worker: quota blocks without retry; overlap protected; failure isolates booking", async () => {
  resetNotificationWorkerTickForTests();
  const marks = [];
  const repo = {
    loadPending: async () => ([{
      id: 7,
      channel: "email",
      attempt_count: 0,
      event_type: "delivered",
      order_number: "108",
      recipient_email: "buyer@example.com",
      awb: "48351010003194",
    }]),
    markDelivery: async (row) => {
      marks.push(row);
      return row;
    },
  };

  const quota = await runNotificationOutboxWorkerTick({
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    workerEnabledOverride: true,
    channelOverride: true,
    requireDurableClaim: false,
    repository: repo,
    adapters: {
      sendEmail: async () => {
        throw Object.assign(new Error("451 4.3.0 plan maximum sending limit exceeded"), {
          code: "MAILERCLOUD_QUOTA_EXCEEDED",
        });
      },
      sendSms: async () => ({ ok: true }),
    },
  });
  assert.equal(quota.ran, true);
  assert.equal(quota.failed, 1);
  assert.equal(quota.reversesBooking, false);
  assert.equal(marks[0].deliveryStatus, "blocked");

  resetNotificationWorkerTickForTests();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const slow = runNotificationOutboxWorkerTick({
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    workerEnabledOverride: true,
    channelOverride: true,
    requireDurableClaim: false,
    repository: {
      loadPending: async () => {
        await gate;
        return [];
      },
      markDelivery: async () => ({}),
      getSchema: async () => ({ claimColumns: false }),
    },
    adapters: createShipmentNotificationAdapters({
      sendTransactionalEmail: async () => ({ ok: true }),
      smsTemplateId: "tpl",
      allowMissingConsent: true,
    }),
  });
  await new Promise((resolve) => setImmediate(resolve));
  const overlap = await runNotificationOutboxWorkerTick({
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    workerEnabledOverride: true,
    requireDurableClaim: false,
    repository: repo,
  });
  assert.equal(overlap.reason, "overlap");
  release();
  await slow;

  const unauthorized = await createNotificationOutboxRepository(async () => [{
    id: 9,
    deliveryStatus: "failed",
    attemptCount: 1,
  }], { schema: { claimColumns: false, errorColumns: false } }).authorizeManualRetry(9, { adminAuthorized: false });
  assert.equal(unauthorized.code, "NOTIFICATION_RETRY_UNAUTHORIZED");

  const missingSchema = await runNotificationOutboxWorkerTick({
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    workerEnabledOverride: true,
    requireDurableClaim: true,
    repository: {
      getSchema: async () => ({ claimColumns: false }),
      loadPending: async () => [],
      markDelivery: async () => ({}),
    },
  });
  assert.equal(missingSchema.reason, "claim_schema_required");
});

test("F76 durable claim recovers expired ownership without blind resent of sent rows", async () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z");
  const rows = [{
    id: 1,
    event_reference: "108|4|delivered|email",
    order_id: 108,
    shipment_id: 4,
    event_type: "delivered",
    channel: "email",
    template_reference: "shipment_delivered",
    delivery_status: "pending",
    attempt_count: 0,
    claim_owner: "old-worker",
    claim_expires_at: "2026-12-16 11:00:00",
    provider_accepted_at: null,
  }];
  const query = async (sql, params = []) => {
    const text = String(sql);
    if (text.includes("information_schema.COLUMNS")) {
      return [
        { name: "claim_owner" },
        { name: "claim_expires_at" },
        { name: "last_error_code" },
        { name: "last_error_detail" },
        { name: "last_attempt_at" },
        { name: "awb_number" },
        { name: "order_number" },
        { name: "provider_accepted_at" },
      ];
    }
    if (text.includes("provider_accepted_at IS NOT NULL") && text.includes("reconciliation_required")) {
      let affected = 0;
      for (const row of rows) {
        if (row.delivery_status !== "pending" || !row.provider_accepted_at) continue;
        if (row.claim_owner && row.claim_expires_at && row.claim_expires_at > params[1]) continue;
        row.delivery_status = "reconciliation_required";
        row.claim_owner = null;
        row.claim_expires_at = null;
        affected += 1;
      }
      return { affectedRows: affected };
    }
    if (text.startsWith("UPDATE") && text.includes("INNER JOIN")) {
      const owner = params[3];
      const expires = params[4];
      let affected = 0;
      for (const row of rows) {
        if (row.delivery_status !== "pending") continue;
        if (row.provider_accepted_at) continue;
        if (!row.claim_owner || row.claim_expires_at <= params[1]) {
          row.claim_owner = owner;
          row.claim_expires_at = expires;
          affected += 1;
        }
      }
      return { affectedRows: affected };
    }
    if (text.includes("claim_owner = ?") && text.includes("claim_expires_at = ?") && text.startsWith("SELECT")) {
      return rows.filter((row) => row.claim_owner === params[0] && row.claim_expires_at === params[1]);
    }
    if (text.includes("NOTIFICATION_CLAIM_LOST") && text.includes("reconciliation_required")) {
      const row = rows.find((item) => item.id === params[params.length - 1] && item.delivery_status === "pending");
      if (!row) return { affectedRows: 0 };
      row.delivery_status = "reconciliation_required";
      row.provider_accepted_at = row.provider_accepted_at || "2026-12-16 12:00:00";
      row.claim_owner = null;
      row.claim_expires_at = null;
      return { affectedRows: 1 };
    }
    if (text.startsWith("UPDATE") && text.includes("claim_owner = ?")) {
      const row = rows.find((item) => item.id === params[params.length - 2] && item.claim_owner === params[params.length - 1]);
      if (!row) return { affectedRows: 0 };
      row.delivery_status = params[0];
      row.attempt_count = params[1];
      if (["sent", "failed", "blocked", "reconciliation_required"].includes(params[0])) {
        row.claim_owner = null;
        row.claim_expires_at = null;
      }
      return { affectedRows: 1 };
    }
    return [];
  };

  const repo = createNotificationOutboxRepository(query);
  const claimed = await repo.claimPendingBatch({ owner: "worker-b", nowMs: now, limit: 5 });
  assert.equal(claimed.ok, true);
  assert.equal(claimed.claimed, 1);
  assert.equal(claimed.rows[0].claim_owner, "worker-b");

  const ok = await repo.markDelivery({
    id: 1,
    deliveryStatus: "sent",
    attemptCount: 1,
    claimOwner: "worker-b",
    providerAccepted: true,
  });
  assert.equal(ok.ok, true);
  assert.equal(rows[0].delivery_status, "sent");
  assert.equal(rows[0].claim_owner, null);

  rows.push({
    id: 2,
    event_reference: "109|5|delivered|email",
    order_id: 109,
    shipment_id: 5,
    event_type: "delivered",
    channel: "email",
    template_reference: "shipment_delivered",
    delivery_status: "pending",
    attempt_count: 0,
    claim_owner: "worker-b",
    claim_expires_at: "2026-12-16 12:05:00",
    provider_accepted_at: null,
  });
  const lost = await repo.markDelivery({
    id: 2,
    deliveryStatus: "sent",
    attemptCount: 1,
    claimOwner: "stale-worker",
    providerAccepted: true,
  });
  assert.equal(lost.code, "NOTIFICATION_CLAIM_LOST");
  assert.equal(lost.ambiguous, true);
  assert.equal(lost.deliveryStatus, "reconciliation_required");
  assert.equal(rows[1].delivery_status, "reconciliation_required");
  assert.equal(rows[1].claim_owner, null);
});

test("F76 expired claim with provider acceptance quarantines instead of reclaim/resend", async () => {
  const now = Date.parse("2026-12-16T12:00:00.000Z");
  const rows = [{
    id: 3,
    event_reference: "110|6|delivered|email",
    order_id: 110,
    shipment_id: 6,
    event_type: "delivered",
    channel: "email",
    template_reference: "shipment_delivered",
    delivery_status: "pending",
    attempt_count: 1,
    claim_owner: "crashed-worker",
    claim_expires_at: "2026-12-16 11:00:00",
    provider_accepted_at: "2026-12-16 10:55:00",
    last_error_code: null,
  }, {
    id: 4,
    event_reference: "111|7|delivered|email",
    order_id: 111,
    shipment_id: 7,
    event_type: "delivered",
    channel: "email",
    template_reference: "shipment_delivered",
    delivery_status: "pending",
    attempt_count: 0,
    claim_owner: "crashed-after-accept",
    claim_expires_at: "2026-12-16 11:00:00",
    provider_accepted_at: null,
    last_error_code: "NOTIFICATION_DISPATCH_IN_FLIGHT",
  }];
  const query = async (sql, params = []) => {
    const text = String(sql);
    if (text.includes("information_schema.COLUMNS")) {
      return [
        { name: "claim_owner" },
        { name: "claim_expires_at" },
        { name: "provider_accepted_at" },
        { name: "last_error_code" },
        { name: "last_error_detail" },
      ];
    }
    if (text.includes("reconciliation_required") && (text.includes("provider_accepted_at IS NOT NULL") || text.includes("NOTIFICATION_DISPATCH_IN_FLIGHT"))) {
      let affected = 0;
      for (const row of rows) {
        if (row.delivery_status !== "pending") continue;
        const uncertain = Boolean(row.provider_accepted_at) || row.last_error_code === "NOTIFICATION_DISPATCH_IN_FLIGHT";
        if (!uncertain) continue;
        if (row.claim_owner && row.claim_expires_at && row.claim_expires_at > params[1]) continue;
        row.delivery_status = "reconciliation_required";
        row.claim_owner = null;
        row.claim_expires_at = null;
        affected += 1;
      }
      return { affectedRows: affected };
    }
    if (text.startsWith("UPDATE") && text.includes("INNER JOIN")) {
      let affected = 0;
      for (const row of rows) {
        if (row.delivery_status !== "pending" || row.provider_accepted_at) continue;
        if (row.last_error_code === "NOTIFICATION_DISPATCH_IN_FLIGHT") continue;
        if (!row.claim_owner || row.claim_expires_at <= params[1]) {
          row.claim_owner = params[3];
          row.claim_expires_at = params[4];
          affected += 1;
        }
      }
      return { affectedRows: affected };
    }
    if (text.startsWith("SELECT") && text.includes("claim_owner = ?")) {
      return rows.filter((row) => row.claim_owner === params[0] && row.claim_expires_at === params[1]);
    }
    return [];
  };
  const repo = createNotificationOutboxRepository(query);
  const claimed = await repo.claimPendingBatch({ owner: "worker-c", nowMs: now, limit: 5 });
  assert.equal(claimed.ok, true);
  assert.equal(claimed.claimed, 0);
  assert.equal(rows[0].delivery_status, "reconciliation_required");
  assert.equal(rows[0].claim_owner, null);
  assert.equal(rows[1].delivery_status, "reconciliation_required");
  assert.equal(rows[1].claim_owner, null);
});

test("F76 markDispatchInFlight stamps before provider call so crash cannot auto-resend", async () => {
  const row = {
    id: 5,
    delivery_status: "pending",
    claim_owner: "worker-d",
    last_error_code: null,
  };
  const query = async (sql, params = []) => {
    const text = String(sql);
    if (text.includes("information_schema.COLUMNS")) {
      return [
        { name: "claim_owner" },
        { name: "claim_expires_at" },
        { name: "last_error_code" },
        { name: "last_error_detail" },
        { name: "provider_accepted_at" },
      ];
    }
    if (text.startsWith("UPDATE") && text.includes("last_error_code = ?") && text.includes("claim_owner = ?")) {
      if (row.claim_owner !== params[params.length - 1] || row.delivery_status !== "pending") {
        return { affectedRows: 0 };
      }
      row.last_error_code = params[0];
      return { affectedRows: 1 };
    }
    return [];
  };
  const repo = createNotificationOutboxRepository(query);
  const stamped = await repo.markDispatchInFlight({ id: 5, claimOwner: "worker-d" });
  assert.equal(stamped.ok, true);
  assert.equal(row.last_error_code, "NOTIFICATION_DISPATCH_IN_FLIGHT");
  const lost = await repo.markDispatchInFlight({ id: 5, claimOwner: "other-worker" });
  assert.equal(lost.code, "NOTIFICATION_CLAIM_LOST");
  assert.equal(lost.ambiguous, true);
});

test("F76 tracking composition does not enqueue while gate closed; repeated transit dedupes when forced", async () => {
  const inserts = [];
  const query = async (sql, params) => {
    if (String(sql).includes("delhivery_scheduler_lock")) {
      return [{ ownerId: "f76", expiresAt: "2099-01-01 00:00:00" }];
    }
    if (String(sql).includes("INSERT INTO delhivery_notification_outbox")) {
      if (inserts.some((row) => row[0] === params[0])) {
        throw Object.assign(new Error("dup"), { code: "ER_DUP_ENTRY" });
      }
      inserts.push(params);
      return { affectedRows: 1 };
    }
    return [];
  };

  const body = {
    ShipmentData: [{
      Shipment: {
        AWB: "48351010003194",
        Status: { Status: "In Transit", StatusType: "UD", StatusDateTime: "2026-12-16T18:00:00+05:30" },
        Scans: [{
          ScanDetail: {
            Scan: "In Transit",
            ScanType: "UD",
            ScanDateTime: "2026-12-16T18:00:00+05:30",
            ScannedLocation: "DEL",
          },
        }],
      },
    }],
  };

  const closed = await executeGuardedTrackingCycle({
    isolatedFakeTracking: ISOLATED_FAKE_TRACKING,
    env: { DELHIVERY_TRACKING_ENABLED: "true" },
    due: [],
    injectedTrackingBodies: [body],
    persistEnabled: true,
    syncEnabled: false,
    query,
    loadExistingEvents: async () => [],
    persistEvents: async () => {},
    loadOrderByAwb: async () => ({ id: 108, orderNumber: "108", orderStatus: "Dispatched", codDue: 0 }),
  });
  assert.equal(closed.ran, true);
  assert.equal(closed.notifications?.[0]?.code, "NOTIFICATION_ENQUEUE_DISABLED");
  assert.equal(inserts.length, 0);

  const first = await maybeEnqueueAfterVerifiedTracking({
    lifecycleEvent: "in_transit",
    awb: "48351010003194",
    orderId: 108,
    shipmentId: 4,
    orderNumber: "108",
    scannedAt: "2026-12-16T18:00:00+05:30",
    verifiedLive: true,
  }, {
    query,
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    enqueueEnabledOverride: true,
  });
  assert.equal(first.queued, true);

  const second = await maybeEnqueueAfterVerifiedTracking({
    lifecycleEvent: "in_transit",
    awb: "48351010003194",
    orderId: 108,
    shipmentId: 4,
    orderNumber: "108",
    scannedAt: "2026-12-16T19:00:00+05:30",
    verifiedLive: true,
  }, {
    query,
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    enqueueEnabledOverride: true,
  });
  assert.equal(second.duplicate, true);
  assert.equal(second.sent, false);
});
