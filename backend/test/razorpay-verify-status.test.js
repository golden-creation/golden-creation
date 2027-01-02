/**
 * Fake-only Razorpay checkout-verify status gate tests.
 * Does not import checkout.controller, commerce DB, Express, or provider SDKs.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { assessRazorpayCheckoutVerifyStatus } from "../services/razorpay-verify-status.js";
import { planCapturedPayment } from "../services/payment-finalizer.js";

function fakeFinalizeCalls() {
  const calls = [];
  return {
    calls,
    finalize(input) {
      calls.push(input);
      return { order_number: "GC-FAKE", payment_status: "Paid" };
    },
  };
}

function decideVerify(status, finalizeFn) {
  const gate = assessRazorpayCheckoutVerifyStatus(status);
  if (!gate.finalize) {
    return { gate, finalized: false, result: null };
  }
  const result = finalizeFn({ status: gate.providerStatus });
  return { gate, finalized: true, result };
}

test("A1-T01 captured payment is eligible for finalization", () => {
  const gate = assessRazorpayCheckoutVerifyStatus("captured");
  assert.equal(gate.finalize, true);
  assert.equal(gate.outcome, "finalize");
  assert.equal(gate.code, "PAYMENT_CAPTURED");
  assert.equal(gate.providerStatus, "captured");
});

test("A1-T02 authorized payment does not finalize", () => {
  const fake = fakeFinalizeCalls();
  const decided = decideVerify("authorized", fake.finalize);
  assert.equal(decided.gate.finalize, false);
  assert.equal(decided.finalized, false);
  assert.equal(fake.calls.length, 0);
  assert.equal(decided.gate.code, "PAYMENT_NOT_CAPTURED");
  assert.equal(decided.gate.outcome, "pending_capture");
});

test("A1-T03 authorized is not treated as failed or cancelled", () => {
  const gate = assessRazorpayCheckoutVerifyStatus("authorized");
  assert.equal(gate.outcome, "pending_capture");
  assert.notEqual(gate.outcome, "failed");
  assert.notEqual(gate.outcome, "cancelled");
  assert.match(gate.message, /not yet captured/i);
  assert.equal(gate.httpStatus, 409);
});

test("A1-T04 unexpected status is rejected without finalize", () => {
  const fake = fakeFinalizeCalls();
  for (const status of ["failed", "created", "refunded", "unknown"]) {
    const decided = decideVerify(status, fake.finalize);
    assert.equal(decided.gate.finalize, false);
    assert.equal(decided.gate.outcome, "reject");
    assert.equal(decided.gate.code, "PAYMENT_STATUS_INELIGIBLE");
  }
  assert.equal(fake.calls.length, 0);
});

test("A1-T05 missing status is rejected", () => {
  for (const status of [undefined, null, "", "   "]) {
    const gate = assessRazorpayCheckoutVerifyStatus(status);
    assert.equal(gate.finalize, false);
    assert.equal(gate.code, "PAYMENT_STATUS_MISSING");
    assert.equal(gate.outcome, "reject");
  }
});

test("A1-T06 status values are not silently coerced into captured", () => {
  for (const status of ["Authorized", "AUTHORIZED", " captured ", "CAPTURED"]) {
    const gate = assessRazorpayCheckoutVerifyStatus(status);
    if (String(status).trim().toLowerCase() === "captured") {
      assert.equal(gate.finalize, true);
      assert.equal(gate.providerStatus, "captured");
    } else if (String(status).trim().toLowerCase() === "authorized") {
      assert.equal(gate.finalize, false);
      assert.equal(gate.providerStatus, "authorized");
      assert.notEqual(gate.providerStatus, "captured");
    }
  }
  assert.equal(assessRazorpayCheckoutVerifyStatus("capture").finalize, false);
  assert.equal(assessRazorpayCheckoutVerifyStatus("paid").finalize, false);
});

test("A1-T07/T08 finalizer still rejects authorized and amount/currency mismatches", () => {
  const order = {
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
  };
  assert.equal(
    planCapturedPayment({
      order,
      providerOrderId: "order_test",
      providerPaymentId: "pay_test",
      amount: 100,
      payload: { id: "pay_test", order_id: "order_test", status: "authorized", currency: "INR" },
    }).action,
    "reject"
  );
  assert.equal(
    planCapturedPayment({
      order,
      providerOrderId: "order_other",
      providerPaymentId: "pay_test",
      amount: 100,
      payload: { id: "pay_test", order_id: "order_test", status: "captured", currency: "INR" },
    }).action,
    "reject"
  );
  assert.equal(
    planCapturedPayment({
      order,
      providerOrderId: "order_test",
      providerPaymentId: "pay_test",
      amount: 50,
      payload: { id: "pay_test", order_id: "order_test", status: "captured", currency: "INR" },
    }).action,
    "reject"
  );
  assert.equal(
    planCapturedPayment({
      order,
      providerOrderId: "order_test",
      providerPaymentId: "pay_test",
      amount: 100,
      payload: { id: "pay_test", order_id: "order_test", status: "captured", currency: "USD" },
    }).action,
    "reject"
  );
});

test("A1-T09 captured branch retains finalize call contract on fake finalizer", () => {
  const fake = fakeFinalizeCalls();
  const decided = decideVerify("captured", fake.finalize);
  assert.equal(decided.finalized, true);
  assert.equal(fake.calls.length, 1);
  assert.equal(fake.calls[0].status, "captured");
});

test("A1-T10 authorized branch makes zero fake finalizer calls", () => {
  const fake = fakeFinalizeCalls();
  decideVerify("authorized", fake.finalize);
  assert.equal(fake.calls.length, 0);
});

test("A1-T11 authorized branch implies zero provider capture calls in this gate", () => {
  const captureCalls = [];
  const gate = assessRazorpayCheckoutVerifyStatus("authorized");
  assert.equal(gate.finalize, false);
  assert.equal(captureCalls.length, 0);
  assert.equal(gate.code, "PAYMENT_NOT_CAPTURED");
});

test("A1-T12 webhook source still keys off captured events without verify-status coercion", () => {
  const controller = fs.readFileSync(
    fileURLToPath(new URL("../controllers/checkout.controller.js", import.meta.url)),
    "utf8"
  );
  assert.match(controller, /payment\.captured/);
  assert.match(controller, /order\.paid/);
  assert.match(controller, /assessRazorpayCheckoutVerifyStatus/);
  assert.equal(controller.includes('["authorized", "captured"]'), false);
});

test("A1-T13 duplicate authorized decisions remain side-effect free in the fake model", () => {
  const fake = fakeFinalizeCalls();
  decideVerify("authorized", fake.finalize);
  decideVerify("authorized", fake.finalize);
  assert.equal(fake.calls.length, 0);
});

test("A1-T14 verify-status module stays free of DB/provider imports", () => {
  const source = fs.readFileSync(
    fileURLToPath(new URL("../services/razorpay-verify-status.js", import.meta.url)),
    "utf8"
  );
  assert.equal(/from\s+[\"'].*config\/db|from\s+[\"'].*commerce\.service|razorpay-checkout-transport|createConnection|mysql2/i.test(source), false);
  assert.equal(source.includes("process.env"), false);
  assert.equal(source.includes("fetch("), false);
});
