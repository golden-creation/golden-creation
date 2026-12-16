/**
 * B110 / F76 — Adapter wiring for guarded shipment notification dispatch.
 * Uses existing Nimbus (SMS) and MailerCloud (email) services.
 * WhatsApp is not assumed: no Nimbus WhatsApp API exists in this codebase.
 * Importing this module does not send messages or read request bodies.
 */

import { sendTransactionalEmail } from "./email.service.js";
import { sendNimbusSms } from "./sms.service.js";
import {
  buildShipmentNotificationContent,
  classifyMailerCloudError,
  classifyNimbusError,
  isNotificationWhatsappEnabled,
  readSupportContact,
} from "./delhivery-notification-integration.js";
import { trackingUrl } from "./delhivery-lifecycle.js";

function clean(value) {
  return String(value ?? "").trim();
}

/**
 * Builds injected sendEmail / sendSms / sendWhatsapp callbacks.
 * Production channel gates stay off; callers must still authorize dispatch separately.
 */
export function createShipmentNotificationAdapters(deps = {}) {
  const env = deps.env || process.env;
  const sendEmailImpl = deps.sendTransactionalEmail || sendTransactionalEmail;
  const sendSmsImpl = deps.sendNimbusSms || sendNimbusSms;
  const support = readSupportContact(env);

  return {
    sendEmail: async (row = {}) => {
      const to = clean(row.recipient_email || row.recipientEmail || row.to);
      if (!to) return { skipped: true, reason: "No recipient email" };
      if (deps.requireCustomerConsent !== false) {
        const consented = row.emailConsent === true || row.customer_email_consent === true || row.consentEmail === true;
        if (!consented && deps.allowMissingConsent !== true) {
          return { skipped: true, reason: "Customer email consent is required", code: "NOTIFICATION_CONSENT_REQUIRED" };
        }
      }
      const content = buildShipmentNotificationContent({
        orderNumber: row.order_number || row.orderNumber || row.order_id || "",
        customerName: row.customer_name || row.customerName || "Customer",
        awb: row.awb || row.awb_number,
        statusLabel: row.status_label || row.event_type || row.eventType || row.event || "update",
        event: row.event_type || row.eventType || row.event,
        codDue: row.cod_due ?? row.codDue,
      }, env);
      try {
        const result = await sendEmailImpl({
          to,
          subject: content.subject,
          campaignId: `golden-creation-shipment-${clean(row.event_type || row.event || "update")}`,
          text: content.text,
          html: content.html,
        });
        if (result?.skipped) return result;
        return {
          ok: true,
          providerAccepted: true,
          deliveryConfirmed: false,
          messageId: result?.messageId || result?.messageId || "",
        };
      } catch (error) {
        const classified = classifyMailerCloudError(error);
        throw Object.assign(error instanceof Error ? error : new Error(String(error?.message || error)), {
          code: classified.errorCode,
          retryable: classified.retryable,
          accountActionRequired: classified.accountActionRequired,
        });
      }
    },

    sendSms: async (row = {}) => {
      const phone = clean(row.recipient_phone || row.recipientPhone || row.phone);
      if (!phone) return { skipped: true, reason: "No recipient phone" };
      if (deps.requireCustomerConsent !== false) {
        const consented = row.smsConsent === true || row.customer_sms_consent === true || row.consentSms === true;
        if (!consented && deps.allowMissingConsent !== true) {
          return { skipped: true, reason: "Customer SMS consent is required", code: "NOTIFICATION_CONSENT_REQUIRED" };
        }
      }
      const content = buildShipmentNotificationContent({
        orderNumber: row.order_number || row.orderNumber || "",
        customerName: row.customer_name || row.customerName || "Customer",
        awb: row.awb || row.awb_number,
        statusLabel: row.status_label || row.event_type || row.eventType || row.event || "update",
        codDue: row.cod_due ?? row.codDue,
      }, env);
      const configTemplateId = clean(
        deps.smsTemplateId
        || env.NIMBUS_SMS_SHIPMENT_TEMPLATE_ID
        || env.NIMBUS_SMS_ORDER_TEMPLATE_ID
      );
      if (!configTemplateId) {
        return {
          skipped: true,
          reason: "Nimbus shipment SMS template is not configured",
          code: "NOTIFICATION_SMS_TEMPLATE_REQUIRED",
        };
      }
      try {
        const result = await sendSmsImpl(
          {
            phone,
            message: content.text.slice(0, 600),
            templateId: configTemplateId,
          },
          { fetchImpl: deps.fetchImpl }
        );
        return {
          ok: true,
          providerAccepted: result?.ok === true,
          deliveryConfirmed: false,
          response: result?.response || "",
          supportEmail: support.email,
        };
      } catch (error) {
        const classified = classifyNimbusError(error);
        throw Object.assign(error instanceof Error ? error : new Error(String(error?.message || error)), {
          code: classified.errorCode,
          retryable: classified.retryable,
        });
      }
    },

    sendWhatsapp: async () => {
      if (!isNotificationWhatsappEnabled(env)) {
        return {
          skipped: true,
          reason: "WhatsApp shipment notifications are disabled",
          code: "NOTIFICATION_WHATSAPP_DISABLED",
        };
      }
      return {
        skipped: true,
        reason: "No verified Nimbus WhatsApp API or approved template exists in this codebase",
        code: "NOTIFICATION_WHATSAPP_PROVIDER_UNVERIFIED",
      };
    },

    describeReadiness() {
      return Object.freeze({
        mailerCloud: Object.freeze({
          adapter: "email.service.js / sendTransactionalEmail",
          knownQuotaError: "451 4.3.0 plan maximum sending limit exceeded",
          preservesOtpAndOrderMail: true,
        }),
        nimbusSms: Object.freeze({
          adapter: "sms.service.js / sendNimbusSms",
          requires: [
            "NIMBUS_SMS_ENABLED",
            "NIMBUS_SMS_USER_ID",
            "NIMBUS_SMS_PASSWORD",
            "NIMBUS_SMS_SENDER_ID",
            "NIMBUS_SMS_ENTITY_ID",
            "NIMBUS_SMS_SHIPMENT_TEMPLATE_ID or NIMBUS_SMS_ORDER_TEMPLATE_ID",
          ],
          dltRequired: true,
          evidenceInRepo: true,
        }),
        nimbusWhatsapp: Object.freeze({
          adapter: null,
          evidenceInRepo: false,
          ready: false,
          reason: "Repository only integrates Nimbus SMS HTTP SendSingleApi. Staff WhatsApp link helpers are not a customer WhatsApp Business API.",
        }),
        trackingUrlHelper: typeof trackingUrl === "function",
      });
    },
  };
}
