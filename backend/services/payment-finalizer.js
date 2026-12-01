import { razorpayAmountPaise } from "./checkout-totals.js";
import { assignSequentialOrderNo } from "./sequential-order.service.js";

const ADVANCED_FULFILMENT = new Set(["Shipped", "Dispatched", "In Transit", "Delivered"]);

function money(value) {
  return Number(Number(value || 0).toFixed(2));
}

function clean(value) {
  return String(value || "").trim();
}

function paymentEntity(payload) {
  if (payload?.payload?.payment?.entity) return payload.payload.payment.entity;
  return payload && typeof payload === "object" ? payload : {};
}

export function expectedCapturedAmount(order) {
  if (order?.payment_method === "Partial COD") {
    return money(Number(order.total_amount) - Number(order.cod_due));
  }
  return money(order?.total_amount);
}

export function planCapturedPayment({
  order,
  providerOrderId,
  providerPaymentId,
  amount,
  payload,
}) {
  const entity = paymentEntity(payload);
  const paymentId = clean(providerPaymentId || entity.id);
  const orderId = clean(providerOrderId || entity.order_id);
  const status = clean(entity.status).toLowerCase();
  const currency = clean(entity.currency).toUpperCase();
  const base = {
    deductStock: false,
    createShipment: false,
    notifyFulfilment: false,
    allocateSequential: false,
    preserveFulfilment: false,
    paymentStatus: null,
    amount: null,
  };

  if (!order) return { ...base, action: "reject", message: "Application order not found" };
  if (!paymentId) return { ...base, action: "reject", message: "Provider payment id is required" };
  if (!orderId || orderId !== clean(order.razorpay_order_id)) {
    return { ...base, action: "reject", message: "Provider order id does not match the order" };
  }
  if (status !== "captured") {
    return { ...base, action: "reject", message: "Provider payment is not captured" };
  }
  if (currency !== "INR") {
    return { ...base, action: "reject", message: "Provider currency must be INR" };
  }

  const preserveFulfilment = ADVANCED_FULFILMENT.has(order.order_status);
  if (["Paid", "Partially Paid"].includes(order.payment_status)) {
    const recordedPaymentId = clean(order.razorpay_payment_id);
    if (recordedPaymentId && recordedPaymentId !== paymentId) {
      return { ...base, action: "reject", message: "Provider payment id does not match the recorded payment" };
    }
    return {
      ...base,
      action: "already_paid",
      preserveFulfilment: true,
      allocateSequential: order.sequential_order_no == null || order.sequential_order_no === "",
    };
  }
  if (order.stock_restored_at || order.order_status === "Cancelled") {
    return { ...base, action: "flag_manual", message: "Payment arrived after the stock hold expired and was flagged for reconciliation" };
  }

  const expected = expectedCapturedAmount(order);
  if (amount === null || amount === undefined || razorpayAmountPaise(amount) !== razorpayAmountPaise(expected)) {
    return { ...base, action: "reject", message: "Payment amount does not match the order" };
  }

  const paymentStatus = Number(order.cod_due || 0) > 0 ? "Partially Paid" : "Paid";
  return {
    ...base,
    action: "record_payment",
    preserveFulfilment,
    notifyFulfilment: !preserveFulfilment,
    allocateSequential: order.sequential_order_no == null || order.sequential_order_no === "",
    paymentStatus,
    amount: expected,
  };
}

export async function applyCapturedPayment(query, input) {
  const rows = await query(
    "SELECT * FROM orders WHERE razorpay_order_id = ? FOR UPDATE",
    [input.providerOrderId]
  );
  const order = rows[0];
  const plan = planCapturedPayment({
    order,
    providerOrderId: input.providerOrderId,
    providerPaymentId: input.providerPaymentId,
    amount: input.amount,
    payload: input.payload,
  });
  if (plan.action === "reject") {
    const error = new Error(plan.message);
    error.code = "PAYMENT_REJECTED";
    throw error;
  }
  if (plan.action === "already_paid") {
    if (plan.allocateSequential) await assignSequentialOrderNo(query, order.id);
    return { plan, order };
  }
  if (plan.action === "flag_manual") {
    const existing = await query(
      `SELECT id FROM payment_transactions
        WHERE order_id = ? AND event_type = 'payment.reconciliation' AND provider_payment_id = ?
        LIMIT 1`,
      [order.id, input.providerPaymentId || ""]
    );
    if (!existing.length) {
      await query(
        `INSERT INTO payment_transactions
          (order_id, provider, provider_order_id, provider_payment_id, event_type, status, amount, payload_json)
         VALUES (?, 'Razorpay', ?, ?, 'payment.reconciliation', 'Received', ?, ?)`,
        [order.id, input.providerOrderId, input.providerPaymentId, input.amount, JSON.stringify(input.payload || {})]
      );
    }
    return { plan, order, flagged: true };
  }
  await query(
    `UPDATE orders
        SET payment_status = ?,
            amount_paid = ?,
            razorpay_payment_id = ?,
            payment_completed_at = NOW(),
            payment_expires_at = NULL
            ${plan.preserveFulfilment ? "" : ", order_status = 'Processing'"}
      WHERE id = ?`,
    [plan.paymentStatus, plan.amount, input.providerPaymentId, order.id]
  );
  await query(
    `INSERT IGNORE INTO payment_transactions
      (order_id, provider, provider_order_id, provider_payment_id, event_type, status, amount, payload_json)
     VALUES (?, 'Razorpay', ?, ?, ?, 'Paid', ?, ?)`,
    [order.id, input.providerOrderId, input.providerPaymentId, input.eventType, plan.amount, JSON.stringify(input.payload || {})]
  );
  await assignSequentialOrderNo(query, order.id);
  const updated = await query("SELECT * FROM orders WHERE id = ?", [order.id]);
  return { plan, order: updated[0] };
}
