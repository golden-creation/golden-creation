import { razorpayAmountPaise } from "./checkout-totals.js";
import {
  assertCheckoutPaymentReconciliation,
  assessPersistedShippingSnapshot,
  buildPersistedCheckoutSnapshot,
} from "./delhivery-checkout-quote.js";

/**
 * Explicit production wiring. Isolated checkout must not pass global fetch.
 */
export function productionRazorpayFetch(url, init) {
  return fetch(url, init);
}

function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function assertRazorpayInitiation(quote = {}, payment = {}, env = {}) {
  const snapshot = quote.orderQuoteSnapshot || (quote.commercialShippingActive === true
    ? buildPersistedCheckoutSnapshot(quote, payment)
    : null);
  if (quote.commercialShippingActive === true) {
    const assessed = assessPersistedShippingSnapshot(snapshot);
    if (!assessed.ok) throw failure(assessed.reason.toUpperCase(), "Shipping snapshot is not ready for payment.");
  }
  const reconciled = assertCheckoutPaymentReconciliation(
    snapshot ? { ...quote, orderQuoteSnapshot: snapshot } : quote,
    payment,
    env
  );
  const amountPaise = razorpayAmountPaise(payment.amountOnline ?? quote.totalAmount);
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) {
    throw failure("RAZORPAY_AMOUNT_INVALID", "Razorpay amount is invalid.");
  }
  if (payment.amountPaise != null && Number(payment.amountPaise) !== amountPaise) {
    throw failure("RAZORPAY_AMOUNT_MISMATCH", "Razorpay amount does not match the server quote.");
  }
  if (payment.paymentMethod === "Full Online" && reconciled.totalPaise != null && reconciled.totalPaise !== amountPaise) {
    throw failure("RAZORPAY_AMOUNT_MISMATCH", "Razorpay amount does not match the server quote.");
  }
  return { amountPaise, snapshot, reconciled };
}

export async function requestRazorpayOrder({
  fetchImpl,
  path = "/orders",
  method = "POST",
  body,
  keyId,
  keySecret,
  expectedAmountPaise = null,
} = {}) {
  if (typeof fetchImpl !== "function") {
    throw failure("RAZORPAY_TRANSPORT_REQUIRED", "Razorpay transport is required.");
  }
  if (fetchImpl === globalThis.fetch) {
    throw failure("RAZORPAY_GLOBAL_FETCH_FORBIDDEN", "Razorpay checkout cannot use unrestricted global fetch.");
  }
  if (!String(keyId || "").trim() || !String(keySecret || "").trim()) {
    throw failure("RAZORPAY_NOT_CONFIGURED", "Razorpay is not configured.");
  }

  let response;
  try {
    response = await fetchImpl(`https://api.razorpay.com/v1${path}`, {
      method,
      body,
      headers: {
        Authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
        "Content-Type": "application/json",
      },
    });
  } catch {
    throw failure("RAZORPAY_NETWORK_REJECTED", "Razorpay request failed");
  }

  let payload = null;
  try {
    payload = typeof response?.json === "function" ? await response.json() : null;
  } catch {
    payload = null;
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw failure("RAZORPAY_RESPONSE_MALFORMED", "Razorpay request failed");
  }
  if (response.ok === false) {
    const error = failure("RAZORPAY_REQUEST_FAILED", payload?.error?.description || "Razorpay request failed");
    error.status = Number(response.status) || 0;
    throw error;
  }
  if (String(method).toUpperCase() === "POST" && path === "/orders" && !payload.id) {
    throw failure("RAZORPAY_RESPONSE_MALFORMED", "Razorpay request failed");
  }
  if (expectedAmountPaise != null && Number(payload.amount) !== Number(expectedAmountPaise)) {
    throw failure("RAZORPAY_AMOUNT_MISMATCH", "Razorpay amount does not match the server quote.");
  }
  return payload;
}
