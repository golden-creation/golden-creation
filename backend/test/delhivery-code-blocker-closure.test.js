/**
 * Focused Delhivery code-blocker closure tests.
 * Gates stay closed. No live messages, checkout activation, or invented consent.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { createCheckoutDelhiveryFetch } from "../services/checkout-delhivery-fetch.js";
import { SHIPPING_CHARGE_PATH } from "../services/delhivery-shipping-cost.js";
import { createShipmentNotificationAdapters } from "../services/delhivery-notification-adapters.js";
import {
  DELHIVERY_NOTIFICATION_EMAIL_ENABLED,
  DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED,
  DELHIVERY_NOTIFICATION_SMS_ENABLED,
  DELHIVERY_NOTIFICATION_WHATSAPP_ENABLED,
  DELHIVERY_NOTIFICATION_WORKER_ENABLED,
  enqueueVerifiedShipmentNotifications,
} from "../services/delhivery-notification-integration.js";
import {
  DELHIVERY_NOTIFICATION_DISPATCH_ENABLED,
  ISOLATED_FAKE_LIFECYCLE,
} from "../services/delhivery-lifecycle.js";
import {
  hydrateNotificationDispatchRow,
  readVerifiedCommunicationPermission,
} from "../services/delhivery-notification-recipient.js";
import {
  notificationWorkerRunning,
  startProductionNotificationWorker,
  stopProductionNotificationWorker,
} from "../services/delhivery-notification-worker-startup.js";
import {
  previewMeasurementWorkbookImport,
} from "../services/packaging-measurement-workbook.js";
import {
  DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED,
  DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED,
} from "../services/delhivery-shipping-policy.js";
import { DELHIVERY_PICKUP_EXECUTION_ENABLED } from "../services/delhivery-pickup.js";

test("notification source gates and checkout/pickup execution stay off", () => {
  assert.equal(DELHIVERY_NOTIFICATION_ENQUEUE_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_WORKER_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_EMAIL_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_SMS_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_WHATSAPP_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_DISPATCH_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, false);
});

test("server mounts the notification worker default-off and never starts it unconditionally", () => {
  const server = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  assert.match(server, /startProductionNotificationWorker/);
  assert.match(server, /stopProductionNotificationWorker/);
  assert.match(server, /isNotificationWorkerEnabled/);
  assert.equal(server.includes("startProductionNotificationWorker({ env: process.env, query: commerce"), false);
});

test("notification worker startup stays disabled and does not query", () => {
  stopProductionNotificationWorker();
  let queryCalls = 0;
  const started = startProductionNotificationWorker({
    env: {},
    query: async () => {
      queryCalls += 1;
      throw new Error("must not query while notification worker is off");
    },
  });
  assert.equal(started.started, false);
  assert.equal(started.reason, "disabled");
  assert.equal(started.connectsDatabase, false);
  assert.equal(started.sendsMessages, false);
  assert.equal(queryCalls, 0);
  assert.equal(notificationWorkerRunning(), false);
});

test("recipient hydration loads stored contact fields and does not invent consent", async () => {
  const query = async (sql, params = []) => {
    if (/information_schema.COLUMNS/i.test(sql)) return [];
    if (/FROM orders/i.test(sql)) {
      assert.equal(params[0], 108);
      return [{
        id: 108,
        order_number: "108",
        customer_name: "Asha",
        customer_email: "asha@example.com",
        customer_phone: "9876543210",
        user_id: 9,
      }];
    }
    if (/FROM delhivery_shipments/i.test(sql)) {
      return [{ id: 4, order_id: 108, order_number: "108", awb_number: "48351010003194", cod_amount: 250 }];
    }
    return [];
  };

  const hydrated = await hydrateNotificationDispatchRow({
    id: 7,
    order_id: 108,
    shipment_id: 4,
    channel: "email",
    event_type: "delivered",
  }, { query });

  assert.equal(hydrated.recipientEmail, "asha@example.com");
  assert.equal(hydrated.recipientPhone, "9876543210");
  assert.equal(hydrated.customerName, "Asha");
  assert.equal(hydrated.orderNumber, "108");
  assert.equal(hydrated.awb, "48351010003194");
  assert.equal(hydrated.trackingUrl, "https://track.delhivery.com/track/package/48351010003194");
  assert.equal(hydrated.emailConsent, false);
  assert.equal(hydrated.smsConsent, false);
  assert.equal(hydrated.inventedConsent, false);

  const permission = readVerifiedCommunicationPermission({ customer_email: "asha@example.com" });
  assert.equal(permission.emailConsent, false);
  assert.equal(permission.inventedConsent, false);
});

test("stored verified communication permission is loaded when present", async () => {
  const permission = readVerifiedCommunicationPermission({
    customer_email_consent: 1,
    customer_sms_consent: 0,
  });
  assert.equal(permission.emailConsent, true);
  assert.equal(permission.smsConsent, false);
  assert.equal(permission.emailPermissionVerified, true);
});

test("shipment SMS requires a dedicated DLT template and ignores the order template", async () => {
  const adapters = createShipmentNotificationAdapters({
    env: {
      NIMBUS_SMS_ORDER_TEMPLATE_ID: "order-template-must-not-be-used",
    },
    sendNimbusSms: async () => {
      throw new Error("SMS must not send without a shipment template");
    },
  });
  const blocked = await adapters.sendSms({
    recipientPhone: "9876543210",
    smsConsent: true,
    order_number: "121",
    awb: "48351010003220",
  });
  assert.equal(blocked.code, "NOTIFICATION_SMS_TEMPLATE_REQUIRED");
  assert.equal(adapters.describeReadiness().nimbusSms.requires.includes("NIMBUS_SMS_SHIPMENT_TEMPLATE_ID"), true);
  assert.equal(
    adapters.describeReadiness().nimbusSms.requires.includes("NIMBUS_SMS_SHIPMENT_TEMPLATE_ID or NIMBUS_SMS_ORDER_TEMPLATE_ID"),
    false
  );
});

test("historical shipment notifications stay suppressed without an activation watermark", async () => {
  const historical = await enqueueVerifiedShipmentNotifications({
    orderId: 108,
    shipmentId: 4,
    awb: "48351010003194",
    lifecycleEvent: "delivered",
    historical: true,
  }, {
    isolatedFakeLifecycle: ISOLATED_FAKE_LIFECYCLE,
    enqueueEnabledOverride: true,
    query: async () => {
      throw new Error("historical enqueue must not write");
    },
  });
  assert.equal(historical.code, "NOTIFICATION_HISTORICAL_SUPPRESSED");
  assert.equal(historical.queued, false);
});

test("checkout Delhivery fetch times out instead of hanging", async () => {
  const fetchImpl = createCheckoutDelhiveryFetch({
    timeoutMs: 1000,
    networkImpl: (_url, init) => new Promise((_, reject) => {
      init.signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      });
    }),
  });
  await assert.rejects(
    fetchImpl(`https://track.delhivery.com${SHIPPING_CHARGE_PATH}?md=S&o_pin=122011&d_pin=476001`, { method: "GET" }),
    (error) => error.code === "CHECKOUT_TRANSPORT_TIMEOUT"
  );
});

test("measurement workbook preview skips blank staff cells and never invents values", () => {
  const preview = previewMeasurementWorkbookImport([
    {
      "Product ID": 11,
      "Staff Weight": "",
      "Staff Length": "",
    },
    {
      "Product ID": 11,
      "Staff Weight": "250",
      "Staff Weight Unit": "g",
      "Staff Length": "12",
      "Staff Breadth": "8",
      "Staff Height": "4",
      "Staff Dimension Unit": "cm",
    },
  ], {
    products: [{ id: 11, weight: null, weight_unit: null, dimensions: null }],
    variants: [],
  });
  assert.equal(preview.inventedMeasurements, false);
  assert.equal(preview.preview[0].skipped, true);
  assert.equal(preview.preview[1].skipped, false);
  assert.equal(preview.preview[1].plan.weight, 250);
  assert.equal(preview.ok, true);
});
