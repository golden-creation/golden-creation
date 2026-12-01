const RETRYABLE_STATUSES = new Set(["Failed", "Received"]);
const FINISHED_STATUSES = new Set(["Processed", "Ignored"]);
const CAPTURE_EVENTS = new Set(["payment.captured", "order.paid"]);

export function webhookEventDecision(status) {
  if (FINISHED_STATUSES.has(status)) return "duplicate";
  if (!status || RETRYABLE_STATUSES.has(status)) return "retry";
  return "retry";
}

export function capturedPaymentIsVerified(livePayment, storedPayment) {
  if (!livePayment || !storedPayment) return false;
  if (livePayment.status !== "captured") return false;
  if (!livePayment.id || livePayment.id !== storedPayment.id) return false;
  if (!livePayment.order_id || livePayment.order_id !== storedPayment.order_id) return false;
  return Number(livePayment.amount) === Number(storedPayment.amount);
}

export async function recoverWebhookEvent(row, { fetchPayment, finalize, mark }) {
  let event;
  try {
    event = JSON.parse(row.payload_json || "");
  } catch {
    await mark(row, "Failed", "Stored webhook payload is not valid JSON");
    return { eventId: row.event_id, outcome: "invalid" };
  }
  const storedPayment = event?.payload?.payment?.entity;
  if (!CAPTURE_EVENTS.has(event?.event) || !storedPayment?.id) {
    await mark(row, "Ignored", null);
    return { eventId: row.event_id, outcome: "ignored" };
  }
  let livePayment;
  try {
    livePayment = await fetchPayment(storedPayment.id);
  } catch (error) {
    await mark(row, "Failed", error.message || "Razorpay payment lookup failed");
    return { eventId: row.event_id, outcome: "unverified" };
  }
  if (!capturedPaymentIsVerified(livePayment, storedPayment)) {
    await mark(row, "Failed", "Razorpay has not captured this payment for the stored order and amount");
    return { eventId: row.event_id, outcome: "unverified" };
  }
  try {
    await finalize({
      providerOrderId: livePayment.order_id,
      providerPaymentId: livePayment.id,
      amount: Number(livePayment.amount || 0) / 100,
      payload: event,
      eventType: event.event,
    });
  } catch (error) {
    if (error.code === "PAYMENT_RECONCILIATION") {
      await mark(row, "Processed", error.message);
      return { eventId: row.event_id, outcome: "flagged" };
    }
    await mark(row, "Failed", error.message || "Webhook processing failed");
    return { eventId: row.event_id, outcome: "failed" };
  }
  await mark(row, "Processed", null);
  return { eventId: row.event_id, outcome: "processed" };
}

export async function reconcileStoredWebhookEvents({ query, fetchPayment, finalize }) {
  const rows = await query(
    `SELECT id, event_id, event_type, status, payload_json
       FROM payment_webhook_events
      WHERE provider = 'Razorpay'
        AND status IN ('Failed', 'Received')
      ORDER BY id ASC`
  );
  const results = [];
  for (const row of rows) {
    results.push(await recoverWebhookEvent(row, {
      fetchPayment,
      finalize,
      mark: async (target, status, errorMessage) => {
        await query(
          `UPDATE payment_webhook_events
              SET status = ?, error_message = ?, processed_at = NOW()
            WHERE id = ? AND status IN ('Failed', 'Received')`,
          [status, errorMessage, target.id]
        );
      },
    }));
  }
  return results;
}

export async function reconcileCapturedProviderPayments(paymentIds, { fetchPayment, finalize }) {
  const results = [];
  for (const paymentId of [...new Set(paymentIds.map((value) => String(value || "").trim()).filter(Boolean))]) {
    let livePayment;
    try {
      livePayment = await fetchPayment(paymentId);
    } catch (error) {
      results.push({ paymentId, outcome: "unverified", message: error.message || "Razorpay payment lookup failed" });
      continue;
    }
    if (livePayment?.status !== "captured" || !livePayment.order_id || !livePayment.id) {
      results.push({ paymentId, outcome: "unverified" });
      continue;
    }
    try {
      await finalize({
        providerOrderId: livePayment.order_id,
        providerPaymentId: livePayment.id,
        amount: Number(livePayment.amount || 0) / 100,
        payload: livePayment,
        eventType: "payment.reconciliation",
      });
      results.push({ paymentId, outcome: "processed" });
    } catch (error) {
      results.push({
        paymentId,
        outcome: error.code === "PAYMENT_RECONCILIATION" ? "flagged" : "failed",
        message: error.message,
      });
    }
  }
  return results;
}
