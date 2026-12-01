import { razorpayAmountPaise } from "./checkout-totals.js";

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
