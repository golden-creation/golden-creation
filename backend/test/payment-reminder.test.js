import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  INCOMPLETE_PAYMENT_MESSAGE,
  reminderChannels,
  reminderGraceMinutes,
  sendIncompletePaymentReminders,
} from "../services/payment-reminder.service.js";

test("mocked reminders do not open the shared database pool", () => {
  const source = fs.readFileSync(fileURLToPath(new URL("../services/payment-reminder.service.js", import.meta.url)), "utf8");
  assert.equal(source.includes('import db from "../config/db.js"'), false);
  assert.match(source, /await import\("\.\.\/config\/db\.js"\)/);
  const handles = process._getActiveHandles().map((handle) => handle?.constructor?.name);
  assert.equal(handles.includes("Pool"), false);
});

test("incomplete payment reminders use a 15 minute grace period and one mocked send", async () => {
  assert.equal(reminderGraceMinutes({}), 15);
  assert.equal(reminderGraceMinutes({ PAYMENT_REMINDER_GRACE_MINUTES: "20" }), 20);
  assert.deepEqual(reminderChannels({ MAILER_CLOUD_ENABLED: "false", NIMBUS_SMS_ENABLED: "false" }), []);
  assert.match(INCOMPLETE_PAYMENT_MESSAGE, /www\.goldencreation\.in/);
  const unavailable = await sendIncompletePaymentReminders({
    env: {},
    channels: [],
    query: async () => {
      throw new Error("query should not run");
    },
  });
  assert.equal(unavailable.skipped, true);

  const writes = [];
  const sent = [];
  const now = new Date("2026-11-30T12:00:00Z");
  const pending = {
    id: 7,
    order_number: "100",
    customer_email: "buyer@example.com",
    customer_phone: "9999999999",
    payment_method: "Full Online",
    payment_status: "Pending",
    created_at: "2026-11-30T11:00:00Z",
  };
  const result = await sendIncompletePaymentReminders({
    now,
    env: { PAYMENT_REMINDER_GRACE_MINUTES: "15" },
    channels: ["email"],
    send: async (order) => {
      sent.push(order.id);
      return ["email"];
    },
    query: async (sql, values) => {
      if (String(sql).includes("payment_status = 'Pending'")) return [pending];
      if (String(sql).startsWith("SELECT payment_status")) return [{ payment_status: "Pending", payment_method: "Full Online" }];
      writes.push({ sql, values });
      return { affectedRows: 1 };
    },
  });
  assert.equal(result.sent, 1);
  assert.deepEqual(sent, [7]);
  assert.equal(writes.length, 1);
  assert.match(writes[0].sql, /payment\.reminder/);
  assert.equal(writes[0].values[1], "Sent");

  const paid = await sendIncompletePaymentReminders({
    now,
    channels: ["email"],
    send: async () => {
      throw new Error("must not send");
    },
    query: async (sql) => {
      if (String(sql).includes("payment_status = 'Pending'")) return [pending];
      if (String(sql).startsWith("SELECT payment_status")) return [{ payment_status: "Paid", payment_method: "Full Online" }];
      throw new Error("must not record a reminder");
    },
  });
  assert.equal(paid.sent, 0);

  const cod = await sendIncompletePaymentReminders({
    now,
    channels: ["email"],
    send: async () => ["email"],
    query: async (sql) => {
      if (String(sql).includes("payment_method IN")) return [];
      throw new Error("COD query should not insert");
    },
  });
  assert.equal(cod.sent, 0);
});

test("a failed reminder provider is recorded once and does not confirm an order", async () => {
  const writes = [];
  await sendIncompletePaymentReminders({
    channels: ["sms"],
    send: async () => {
      throw new Error("provider unavailable");
    },
    query: async (sql) => {
      if (String(sql).includes("payment_status = 'Pending'")) {
        return [{ id: 3, payment_method: "Partial COD", payment_status: "Pending", created_at: "2020-01-01" }];
      }
      if (String(sql).startsWith("SELECT payment_status")) {
        return [{ payment_status: "Pending", payment_method: "Partial COD" }];
      }
      writes.push(sql);
      return { affectedRows: 1 };
    },
  });
  assert.equal(writes.length, 1);
  assert.match(writes[0], /payment\.reminder/);
});
