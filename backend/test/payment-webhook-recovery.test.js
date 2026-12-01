import assert from "node:assert/strict";
import test from "node:test";
import {
  capturedPaymentIsVerified,
  reconcileCapturedProviderPayments,
  reconcileStoredWebhookEvents,
  recoverWebhookEvent,
  webhookEventDecision,
} from "../services/payment-webhook-recovery.js";

const stored = {
  id: "pay_1",
  order_id: "order_1",
  amount: 10000,
};
const payload = JSON.stringify({
  event: "payment.captured",
  payload: { payment: { entity: stored } },
});

test("a processed or ignored webhook is not processed again", () => {
  assert.equal(webhookEventDecision("Processed"), "duplicate");
  assert.equal(webhookEventDecision("Ignored"), "duplicate");
  assert.equal(webhookEventDecision("Failed"), "retry");
  assert.equal(webhookEventDecision("Received"), "retry");
});

test("an unpaid order stays unpaid unless Razorpay reports the same captured payment and amount", () => {
  assert.equal(capturedPaymentIsVerified({ ...stored, status: "captured" }, stored), true);
  assert.equal(capturedPaymentIsVerified({ ...stored, status: "authorized" }, stored), false);
  assert.equal(capturedPaymentIsVerified({ ...stored, status: "captured", amount: 5000 }, stored), false);
  assert.equal(capturedPaymentIsVerified({ ...stored, status: "captured", order_id: "order_2" }, stored), false);
});

test("failed and received events retry only after Razorpay confirms capture", async () => {
  const marks = [];
  const finalized = [];
  const outcome = await recoverWebhookEvent(
    { id: 4, event_id: "evt_failed", status: "Failed", payload_json: payload },
    {
      fetchPayment: async () => ({ ...stored, status: "captured" }),
      finalize: async (payment) => {
        finalized.push(payment);
      },
      mark: async (_row, status) => marks.push(status),
    }
  );
  assert.equal(outcome.outcome, "processed");
  assert.equal(finalized[0].amount, 100);
  assert.deepEqual(marks, ["Processed"]);

  const refused = [];
  const unverified = await recoverWebhookEvent(
    { id: 5, event_id: "evt_received", status: "Received", payload_json: payload },
    {
      fetchPayment: async () => ({ ...stored, status: "authorized" }),
      finalize: async () => refused.push("paid"),
      mark: async () => {},
    }
  );
  assert.equal(unverified.outcome, "unverified");
  assert.deepEqual(refused, []);
});

test("a cancelled order with restored stock is flagged and not marked paid again", async () => {
  let paid = false;
  const outcome = await recoverWebhookEvent(
    { id: 6, event_id: "evt_cancel", status: "Failed", payload_json: payload },
    {
      fetchPayment: async () => ({ ...stored, status: "captured" }),
      finalize: async () => {
        const error = new Error("Payment arrived after the stock hold expired and was flagged for reconciliation");
        error.code = "PAYMENT_RECONCILIATION";
        throw error;
      },
      mark: async () => {
        paid = true;
      },
    }
  );
  assert.equal(outcome.outcome, "flagged");
  assert.equal(paid, true);
});

test("reconciliation selects only failed and received events and repeats safely", async () => {
  const state = [
    { id: 1, event_id: "done", status: "Processed", payload_json: payload },
    { id: 2, event_id: "retry", status: "Failed", payload_json: payload },
  ];
  const query = async (sql, values = []) => {
    if (sql.includes("SELECT")) {
      return state.filter((row) => ["Failed", "Received"].includes(row.status));
    }
    const row = state.find((item) => item.id === values[2]);
    if (row && ["Failed", "Received"].includes(row.status)) row.status = values[0];
    return { affectedRows: 1 };
  };
  const first = await reconcileStoredWebhookEvents({
    query,
    fetchPayment: async () => ({ ...stored, status: "captured" }),
    finalize: async () => {},
  });
  const second = await reconcileStoredWebhookEvents({
    query,
    fetchPayment: async () => {
      throw new Error("should not look up a finished event");
    },
    finalize: async () => {
      throw new Error("should not finalize a finished event");
    },
  });
  assert.deepEqual(first.map((item) => item.outcome), ["processed"]);
  assert.deepEqual(second, []);
  assert.equal(state.find((row) => row.id === 1).status, "Processed");
});

test("a provider payment missed during downtime is applied only when Razorpay says it is captured", async () => {
  const finalized = [];
  const results = await reconcileCapturedProviderPayments(["pay_1", "pay_1", "pay_2", ""], {
    fetchPayment: async (paymentId) => {
      if (paymentId === "pay_2") return { id: "pay_2", order_id: "order_2", amount: 10000, status: "authorized" };
      return { id: "pay_1", order_id: "order_1", amount: 10000, status: "captured" };
    },
    finalize: async (payment) => finalized.push(payment.providerPaymentId),
  });
  assert.deepEqual(finalized, ["pay_1"]);
  assert.deepEqual(results.map((item) => item.outcome), ["processed", "unverified"]);
});
