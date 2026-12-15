/**
 * B110 — Adapter wiring for guarded shipment notification dispatch.
 * Uses existing Nimbus (SMS) and MailerCloud (email) services.
 * Importing this module does not send messages or read request bodies.
 */

import { sendTransactionalEmail } from "./email.service.js";
import { sendNimbusSms } from "./sms.service.js";
import { trackingUrl } from "./delhivery-lifecycle.js";

function clean(value) {
  return String(value ?? "").trim();
}

/**
 * Builds injected sendEmail / sendSms callbacks for dispatchPendingShipmentNotifications.
 * Production gates stay off; callers must still authorize dispatch separately.
 */
export function createShipmentNotificationAdapters(deps = {}) {
  const sendEmailImpl = deps.sendTransactionalEmail || sendTransactionalEmail;
  const sendSmsImpl = deps.sendNimbusSms || sendNimbusSms;

  return {
    sendEmail: async (row = {}) => {
      const to = clean(row.recipient_email || row.recipientEmail || row.to);
      if (!to) return { skipped: true, reason: "No recipient email" };
      const orderNumber = clean(row.order_number || row.orderNumber || row.order_id || "");
      const event = clean(row.event_type || row.eventType || row.event || "shipment");
      let link = "";
      try {
        if (row.awb || row.awb_number) link = trackingUrl(row.awb || row.awb_number);
      } catch {
        link = "";
      }
      return sendEmailImpl({
        to,
        subject: `Golden Creation order ${orderNumber || ""} — ${event}`.trim(),
        campaignId: `golden-creation-shipment-${event}`,
        text: `Your Golden Creation shipment update (${event}) for order ${orderNumber}.${link ? ` Track: ${link}` : ""}`,
        html: `<p>Your Golden Creation shipment update (<strong>${event}</strong>) for order <strong>${orderNumber || "—"}</strong>.</p>${link ? `<p><a href="${link}">Track shipment</a></p>` : ""}`,
      });
    },
    sendSms: async (row = {}) => {
      const phone = clean(row.recipient_phone || row.recipientPhone || row.phone);
      if (!phone) return { skipped: true, reason: "No recipient phone" };
      const orderNumber = clean(row.order_number || row.orderNumber || "");
      const event = clean(row.event_type || row.eventType || row.event || "update");
      const configTemplateId = clean(deps.smsTemplateId || process.env.NIMBUS_SMS_ORDER_TEMPLATE_ID);
      if (!configTemplateId && !deps.allowMissingSmsTemplate) {
        return { skipped: true, reason: "Nimbus shipment SMS template is not configured" };
      }
      return sendSmsImpl(
        {
          phone,
          message: `Dear Customer, your Golden Creation order ${orderNumber || "update"} status: ${event}. Team Golden Creation`,
          templateId: configTemplateId || "test-template",
        },
        { fetchImpl: deps.fetchImpl }
      );
    },
  };
}
