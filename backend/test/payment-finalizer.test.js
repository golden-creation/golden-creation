import assert from "node:assert/strict";
import test from "node:test";
import { planCapturedPayment } from "../services/payment-finalizer.js";

function order(overrides = {}) {
  return {
    id: 1,
    razorpay_order_id: "order_test",
    payment_status: "Failed",
    order_status: "Processing",
    payment_method: "Razorpay",
    total_amount: 100,
    cod_due: 0,
    amount_paid: 0,
    stock_restored_at: null,
    sequential_order_no: null,
    ...overrides,
  };
}

function captured(overrides = {}) {
  return {
    providerOrderId: "order_test",
    providerPaymentId: "pay_test",
    amount: 100,
    payload: { id: "pay_test", order_id: "order_test", status: "captured", currency: "INR", ...overrides },
  };
}

test("a delivered captured payment keeps fulfilment and records the payment once", () => {
  const delivered = order({
    id: 33,
    order_status: "Delivered",
    total_amount: 2400,
    razorpay_order_id: "order_33",
  });
  const plan = planCapturedPayment({
    order: delivered,
    ...captured({ id: "pay_33", order_id: "order_33" }),
    providerOrderId: "order_33",
    providerPaymentId: "pay_33",
    amount: 2400,
  });
  assert.equal(plan.action, "record_payment");
  assert.equal(plan.preserveFulfilment, true);
  assert.equal(plan.notifyFulfilment, false);
  assert.equal(plan.paymentStatus, "Paid");
  assert.equal(plan.amount, 2400);
  assert.equal(plan.allocateSequential, true);
  assert.equal(plan.deductStock, false);
  assert.equal(plan.createShipment, false);

  const repeat = planCapturedPayment({
    order: { ...delivered, payment_status: "Paid", sequential_order_no: 16, razorpay_payment_id: "pay_33" },
    ...captured({ id: "pay_33", order_id: "order_33" }),
    providerOrderId: "order_33",
    providerPaymentId: "pay_33",
    amount: 2400,
  });
  assert.equal(repeat.action, "already_paid");
  assert.equal(repeat.allocateSequential, false);
  assert.equal(repeat.notifyFulfilment, false);
});

test("shipped and in-transit orders keep their fulfilment status", () => {
  for (const status of ["Shipped", "Dispatched", "In Transit"]) {
    const plan = planCapturedPayment({ order: order({ order_status: status }), ...captured() });
    assert.equal(plan.action, "record_payment");
    assert.equal(plan.preserveFulfilment, true);
    assert.equal(plan.notifyFulfilment, false);
    assert.equal(plan.deductStock, false);
  }
});

test("a processing partial payment is recorded without treating it as fulfilled", () => {
  const plan = planCapturedPayment({
    order: order({
      id: 42,
      payment_method: "Partial COD",
      total_amount: 1395,
      cod_due: 1255.5,
      razorpay_order_id: "order_42",
    }),
    providerOrderId: "order_42",
    providerPaymentId: "pay_42",
    amount: 139.5,
    payload: { id: "pay_42", order_id: "order_42", status: "captured", currency: "INR" },
  });
  assert.equal(plan.action, "record_payment");
  assert.equal(plan.paymentStatus, "Partially Paid");
  assert.equal(plan.amount, 139.5);
  assert.equal(plan.preserveFulfilment, false);
  assert.equal(plan.notifyFulfilment, true);
  assert.equal(plan.allocateSequential, true);
  assert.equal(plan.deductStock, false);
});

test("a cancelled order with restored stock stays manual", () => {
  const plan = planCapturedPayment({
    order: order({ order_status: "Cancelled", stock_restored_at: "2026-01-01" }),
    ...captured(),
  });
  assert.equal(plan.action, "flag_manual");
  assert.equal(plan.allocateSequential, false);
  assert.equal(plan.deductStock, false);
});

test("amount, currency, and provider identity mismatches are rejected", () => {
  assert.equal(planCapturedPayment({ order: order(), ...captured(), amount: 50 }).action, "reject");
  assert.equal(planCapturedPayment({
    order: order(),
    ...captured({ currency: "USD" }),
  }).action, "reject");
  assert.equal(planCapturedPayment({
    order: order(),
    ...captured({ status: "authorized" }),
  }).action, "reject");
  assert.equal(planCapturedPayment({
    order: order(),
    ...captured(),
    providerOrderId: "order_other",
  }).action, "reject");
  assert.equal(planCapturedPayment({
    order: order(),
    ...captured(),
    providerPaymentId: "",
    payload: { order_id: "order_test", status: "captured", currency: "INR" },
  }).action, "reject");
});

test("a different provider payment id cannot reuse an already paid order", () => {
  for (const paymentStatus of ["Paid", "Partially Paid"]) {
    const plan = planCapturedPayment({
      order: order({
        payment_status: paymentStatus,
        razorpay_payment_id: "pay_recorded",
        amount_paid: paymentStatus === "Paid" ? 100 : 20,
        cod_due: paymentStatus === "Paid" ? 0 : 80,
        sequential_order_no: 9,
      }),
      ...captured({ id: "pay_other" }),
      providerPaymentId: "pay_other",
    });
    assert.equal(plan.action, "reject");
    assert.equal(plan.message, "Provider payment id does not match the recorded payment");
    assert.equal(plan.allocateSequential, false);
    assert.equal(plan.deductStock, false);
  }
});

test("an existing sequential number is preserved and stock is never part of the plan", () => {
  const plan = planCapturedPayment({
    order: order({ sequential_order_no: 7, order_status: "Delivered", total_amount: 2400 }),
    ...captured(),
    amount: 2400,
  });
  assert.equal(plan.allocateSequential, false);
  assert.equal(plan.deductStock, false);
  assert.equal(plan.createShipment, false);
});
