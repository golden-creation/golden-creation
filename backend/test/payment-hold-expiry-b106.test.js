import test from "node:test";
import assert from "node:assert/strict";
import {
  assessPaymentPage,
  classifyGatewayPayments,
  enumerateOrderPayments,
  planPaymentHoldExpiry,
  presentUncertainHold,
  resolveExpiredPaymentHold,
} from "../services/payment-hold-expiry.js";
import { assertCheckoutCustomerContact } from "../services/checkout-contact.js";
import { buildCheckoutQuote } from "../services/commerce.service.js";
import { expirePendingPayments } from "../controllers/checkout.controller.js";
import { checkoutEnabled } from "../services/delhivery-shipping-policy.js";
import {
  evaluateFullCod,
  porterAvailability,
  standardDeliveryCharge,
} from "../services/payment-policy.js";
import { composeCheckoutTotal } from "../services/checkout-totals.js";

function pendingOrder(overrides = {}) {
  return {
    id: 50,
    order_number: "150",
    payment_status: "Pending",
    payment_method: "Full Online",
    order_status: "Pending",
    razorpay_order_id: "order_test_1",
    total_amount: 1100,
    amount_paid: 0,
    cod_due: 0,
    stock_restored_at: null,
    ...overrides,
  };
}

function capturedPayment(amountPaise = 110000, id = "pay_captured") {
  return {
    id,
    status: "captured",
    amount: amountPaise,
    currency: "INR",
    order_id: "order_test_1",
  };
}

function failedPayment(id = "pay_failed") {
  return { id, status: "failed", amount: 110000, currency: "INR", order_id: "order_test_1" };
}

function page(items) {
  return { entity: "collection", count: items.length, items };
}

function tracker() {
  return { finalized: 0, preserved: 0, expired: 0, uncertain: 0, stockDeductions: 0 };
}

function deps(state, fetchPaymentPage, extra = {}) {
  return {
    fetchPaymentPage,
    pageSize: 2,
    maxPages: 3,
    finalize: async (_order, gateway) => {
      state.finalized += 1;
      state.amount = gateway.amount;
      return { payment_status: "Paid" };
    },
    preserve: async () => {
      state.preserved += 1;
    },
    expire: async () => {
      state.expired += 1;
    },
    recordUncertain: async () => {
      state.uncertain += 1;
    },
    ...extra,
  };
}

test("a captured payment on a later page finalizes the same order", async () => {
  const state = tracker();
  const result = await resolveExpiredPaymentHold(pendingOrder(), deps(state, async ({ skip }) => {
    if (skip === 0) return page([failedPayment("pay_a"), failedPayment("pay_b")]);
    return page([capturedPayment()]);
  }));
  assert.equal(result.action, "finalize");
  assert.equal(state.finalized, 1);
  assert.equal(state.expired, 0);
  assert.equal(state.stockDeductions, 0);
});

test("an incomplete payment page stays uncertain and does not release stock", async () => {
  const state = tracker();
  const result = await resolveExpiredPaymentHold(pendingOrder(), deps(state, async () => ({
    entity: "collection",
    count: 2,
    items: [failedPayment()],
  })));
  assert.equal(result.action, "defer");
  assert.equal(result.reason, "incomplete_page");
  assert.equal(state.uncertain, 1);
  assert.equal(state.expired, 0);
});

test("identical duplicate payment rows are ignored and conflicting duplicates stay uncertain", async () => {
  const duplicate = await enumerateOrderPayments(async ({ skip }) => {
    if (skip === 0) return page([failedPayment("pay_same"), failedPayment("pay_other")]);
    return page([failedPayment("pay_same")]);
  }, { pageSize: 2, maxPages: 3 });
  assert.equal(duplicate.outcome, "complete");
  assert.equal(duplicate.payments.length, 2);

  const conflict = await enumerateOrderPayments(async ({ skip }) => {
    if (skip === 0) return page([capturedPayment(110000, "pay_same")]);
    return page([{ ...capturedPayment(100, "pay_same") }]);
  }, { pageSize: 1, maxPages: 3 });
  assert.equal(conflict.outcome, "uncertain");
  assert.equal(conflict.reason, "duplicate_conflict");
});

test("a capture that arrives after an empty list does not find the stock already released", async () => {
  const state = tracker();
  const order = pendingOrder();
  const first = await resolveExpiredPaymentHold(order, deps(state, async () => page([])));
  const second = await resolveExpiredPaymentHold(order, deps(state, async () => page([capturedPayment()])));
  assert.equal(first.action, "defer");
  assert.equal(first.reason, "payment_not_terminal");
  assert.equal(second.action, "finalize");
  assert.equal(state.expired, 0);
  assert.equal(state.finalized, 1);
});

test("failed attempts during expiry keep the hold because another capture can still succeed", async () => {
  const state = tracker();
  const result = await resolveExpiredPaymentHold(pendingOrder(), deps(state, async () => page([failedPayment()])));
  assert.equal(result.action, "defer");
  assert.equal(result.reason, "payment_not_terminal");
  assert.equal(state.expired, 0);
  assert.equal(planPaymentHoldExpiry({
    order: pendingOrder(),
    gateway: { outcome: "not_terminal", reason: "failed_attempts_remain_payable" },
  }).action, "defer");
});

test("concurrent webhook and expiry finalization records one payment and does not restore stock", async () => {
  const state = tracker();
  let status = "Pending";
  let chain = Promise.resolve();
  const finalize = (current) => {
    const run = chain.then(async () => {
      if (status === "Paid") return { payment_status: "Paid", duplicate: true };
      state.finalized += 1;
      status = "Paid";
      current.payment_status = "Paid";
      return current;
    });
    chain = run.then(() => {}, () => {});
    return run;
  };
  const shared = deps(state, async () => page([capturedPayment()]), {
    reloadOrder: async (order) => ({ ...order, payment_status: status }),
    finalize,
  });
  const [first, second] = await Promise.all([
    resolveExpiredPaymentHold(pendingOrder(), shared),
    resolveExpiredPaymentHold(pendingOrder(), shared),
  ]);
  assert.equal(first.action, "finalize");
  assert.equal(second.action, "finalize");
  assert.equal(state.finalized, 1);
  assert.equal(state.expired, 0);
});

test("gateway timeout and HTTP 429 keep the hold", async () => {
  const timeout = await enumerateOrderPayments(async () => {
    throw Object.assign(new Error("timeout"), { code: "RAZORPAY_TIMEOUT" });
  });
  const limited = await enumerateOrderPayments(async () => {
    throw Object.assign(new Error("slow down"), { status: 429, code: "RAZORPAY_REQUEST_FAILED" });
  });
  assert.equal(timeout.reason, "timeout");
  assert.equal(limited.reason, "rate_limited");
  const state = tracker();
  const result = await resolveExpiredPaymentHold(pendingOrder(), deps(state, async () => {
    throw Object.assign(new Error("timeout"), { code: "RAZORPAY_TIMEOUT" });
  }));
  assert.equal(result.action, "defer");
  assert.equal(state.expired, 0);
});

test("an overlapping expiry job does not read orders", async () => {
  let queries = 0;
  const count = await expirePendingPayments({
    acquireJob: async () => false,
    query: async () => {
      queries += 1;
      return [];
    },
    remind: async () => {},
  });
  assert.equal(count, 0);
  assert.equal(queries, 0);
});

test("a late capture after stock restoration is preserved without another stock deduction", async () => {
  const state = tracker();
  const result = await resolveExpiredPaymentHold(pendingOrder({ stock_restored_at: "2026-12-14T00:00:00Z" }), deps(state, async () => page([capturedPayment()]), {
    finalize: async () => {
      state.finalized += 1;
      state.stockDeductions += 1;
    },
  }));
  assert.equal(result.action, "reconcile");
  assert.equal(result.reason, "stock_restored");
  assert.equal(state.preserved, 1);
  assert.equal(state.stockDeductions, 0);
  assert.equal(state.expired, 0);
});

test("an uncertain hold is visible to reconciliation without gateway payload fields", () => {
  const hold = presentUncertainHold({
    order_number: "150",
    payment_method: "Full Online",
    total_amount: 1100,
    cod_due: 0,
    payment_expires_at: "2026-12-14T12:00:00Z",
    razorpay_order_id: "order_test_1",
    payload_json: JSON.stringify({ reason: "timeout", card: "4111", email: "a@b.c", reconciliationRequired: true }),
  });
  assert.equal(hold.reason, "timeout");
  assert.equal(hold.reconciliationRequired, true);
  assert.equal(hold.providerOrderPresent, true);
  assert.equal("card" in hold, false);
  assert.equal("email" in hold, false);
  assert.equal(assessPaymentPage({ entity: "collection" }, 100).ok, false);
});

test("unavailable stock preserves a capture and does not deduct", async () => {
  const state = tracker();
  const result = await resolveExpiredPaymentHold(pendingOrder({ fulfilmentPossible: false }), deps(state, async () => page([capturedPayment()])));
  assert.equal(result.action, "reconcile");
  assert.equal(result.reason, "stock_unavailable");
  assert.equal(state.expired, 0);
  assert.equal(state.finalized, 0);
});

test("pagination that cannot be finished fails closed", async () => {
  const listed = await enumerateOrderPayments(async () => page([failedPayment(), failedPayment()]), { pageSize: 2, maxPages: 2 });
  assert.equal(listed.outcome, "uncertain");
  assert.equal(listed.reason, "pagination_limit");
});

test("Full COD is not sent to the gateway and Partial COD finalizes the advance", async () => {
  let reads = 0;
  const cod = await resolveExpiredPaymentHold(pendingOrder({ payment_method: "Full COD", cod_due: 1100 }), deps(tracker(), async () => {
    reads += 1;
    return page([]);
  }));
  assert.equal(cod.action, "skip");
  assert.equal(reads, 0);
  const state = tracker();
  const partial = await resolveExpiredPaymentHold(pendingOrder({
    payment_method: "Partial COD",
    total_amount: 2000,
    cod_due: 1600,
  }), deps(state, async () => page([capturedPayment(40000, "pay_partial")])));
  assert.equal(partial.action, "finalize");
  assert.equal(state.amount, 400);
});

test("a missing currency or order id is not treated as a captured payment", () => {
  const missingCurrency = classifyGatewayPayments([{ ...capturedPayment(), currency: "" }], {
    expectedAmount: 1100,
    razorpayOrderId: "order_test_1",
  });
  const missingOrder = classifyGatewayPayments([{ ...capturedPayment(), order_id: "" }], {
    expectedAmount: 1100,
    razorpayOrderId: "order_test_1",
  });
  assert.equal(missingCurrency.outcome, "uncertain");
  assert.equal(missingOrder.outcome, "uncertain");
});

test("the expiry job finalizes from a fake page and does not create another order", async () => {
  const state = tracker();
  const count = await expirePendingPayments({
    acquireJob: async () => true,
    releaseJob: async () => {},
    query: async () => [pendingOrder()],
    fetchPaymentPage: async () => page([capturedPayment()]),
    finalize: async () => {
      state.finalized += 1;
      return { payment_status: "Paid" };
    },
    recordUncertain: async () => {
      state.uncertain += 1;
    },
    remind: async () => {},
  });
  assert.equal(count, 1);
  assert.equal(state.finalized, 1);
  assert.equal(state.uncertain, 0);
  assert.equal(state.expired, 0);
});

test("checkout rejects an invalid mobile or PIN before any catalog query", async () => {
  assert.throws(() => assertCheckoutCustomerContact({ phoneNumber: "5123456789", zipCode: "122011" }), /10-digit Indian mobile/);
  assert.throws(() => assertCheckoutCustomerContact({ phoneNumber: "+91 98111 11111", zipCode: "12201" }), /6-digit PIN/);
  const normalized = assertCheckoutCustomerContact({ phoneNumber: "+91 98111 11111", zipCode: "122011" });
  assert.equal(normalized.mobile, "9811111111");
  assert.equal(normalized.pin, "122011");
  let queries = 0;
  await assert.rejects(
    () => buildCheckoutQuote(
      { items: [{ productId: 1, quantity: 1 }], customer: { phoneNumber: "111", zipCode: "12" } },
      { query() { queries += 1; } }
    ),
    /10-digit Indian mobile/
  );
  assert.equal(queries, 0);
});

test("flat shipping, Porter, NCR COD, and checkout courier shipping stay unchanged", () => {
  assert.equal(standardDeliveryCharge(999), 99);
  assert.equal(standardDeliveryCharge(1000), 0);
  assert.equal(porterAvailability({ enabled: 1, pin: "122011", pins: "122011" }).shippingFee, 0);
  assert.equal(evaluateFullCod({
    enabled: true,
    total: 1500,
    pin: "600028",
    minAmount: 1000,
    maxAmount: 3000,
    restricted: true,
    pins: "122011",
  }).enabled, false);
  assert.equal(checkoutEnabled({}), false);
  assert.equal(composeCheckoutTotal({ subtotal: 800, shippingFee: 99, shippingDiscountAmount: 150 }).shippingFee, 0);
});
