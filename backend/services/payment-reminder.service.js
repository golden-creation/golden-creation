import { sendTransactionalEmail } from "./email.service.js";
import { sendNimbusSms } from "./sms.service.js";

export const INCOMPLETE_PAYMENT_MESSAGE = `Dear Customer,

You have not completed your payment for your Golden Creation order.

Your order will be confirmed only after the required payment is successfully completed.

Please complete your payment by visiting your cart on our website.

www.goldencreation.in

Thank you,
Golden Creation`;

async function query(sql, values = []) {
  const { default: db } = await import("../config/db.js");
  return new Promise((resolve, reject) => {
    db.query(sql, values, (error, results) => {
      if (error) reject(error);
      else resolve(results);
    });
  });
}

export function reminderGraceMinutes(env = process.env) {
  const value = Number(env.PAYMENT_REMINDER_GRACE_MINUTES);
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 15;
}

export function reminderChannels(env = process.env) {
  const channels = [];
  if (String(env.MAILER_CLOUD_ENABLED || "").toLowerCase() === "true") channels.push("email");
  if (
    String(env.NIMBUS_SMS_ENABLED || "").toLowerCase() === "true"
    && String(env.NIMBUS_SMS_REMINDER_TEMPLATE_ID || "").trim()
  ) {
    channels.push("sms");
  }
  return channels;
}

async function deliverReminder(order, channels, env) {
  const delivered = [];
  if (channels.includes("email") && order.customer_email) {
    await sendTransactionalEmail({
      to: order.customer_email,
      subject: "Complete your Golden Creation payment",
      text: INCOMPLETE_PAYMENT_MESSAGE,
    });
    delivered.push("email");
  }
  if (channels.includes("sms") && order.customer_phone) {
    await sendNimbusSms({
      phone: order.customer_phone,
      message: INCOMPLETE_PAYMENT_MESSAGE,
      templateId: env.NIMBUS_SMS_REMINDER_TEMPLATE_ID,
    });
    delivered.push("sms");
  }
  return delivered;
}

export async function sendIncompletePaymentReminders({
  query: runQuery = query,
  now = new Date(),
  env = process.env,
  channels = reminderChannels(env),
  send = (order) => deliverReminder(order, channels, env),
} = {}) {
  if (!channels.length) {
    return {
      sent: 0,
      skipped: true,
      reason: "No email or approved SMS reminder template is configured. WhatsApp is not connected to an approved API.",
    };
  }
  const cutoff = new Date(now.getTime() - reminderGraceMinutes(env) * 60 * 1000);
  const rows = await runQuery(
    `SELECT id, order_number, customer_email, customer_phone, payment_method, payment_status, created_at
       FROM orders
      WHERE payment_status = 'Pending'
        AND payment_method IN ('Full Online', 'Partial COD')
        AND created_at <= ?
        AND NOT EXISTS (
          SELECT 1 FROM payment_transactions
           WHERE order_id = orders.id
             AND event_type = 'payment.reminder'
        )`,
    [cutoff]
  );
  let sent = 0;
  for (const row of rows || []) {
    const fresh = await runQuery("SELECT payment_status, payment_method FROM orders WHERE id = ? LIMIT 1", [row.id]);
    const current = fresh?.[0];
    if (!current || current.payment_status !== "Pending" || !["Full Online", "Partial COD"].includes(current.payment_method)) {
      continue;
    }
    try {
      const delivered = await send(row);
      await runQuery(
        `INSERT INTO payment_transactions
          (order_id, provider, event_type, status, amount, payload_json)
         VALUES (?, 'Golden Creation', 'payment.reminder', ?, 0, ?)`,
        [row.id, delivered?.length ? "Sent" : "Failed", JSON.stringify({ channels: delivered || [], message: INCOMPLETE_PAYMENT_MESSAGE })]
      );
      if (delivered?.length) sent += 1;
    } catch (error) {
      await runQuery(
        `INSERT INTO payment_transactions
          (order_id, provider, event_type, status, amount, payload_json)
         VALUES (?, 'Golden Creation', 'payment.reminder', 'Failed', 0, ?)`,
        [row.id, JSON.stringify({ error: error.message || "Reminder failed" })]
      );
    }
  }
  return { sent, skipped: false, whatsapp: "not configured" };
}
