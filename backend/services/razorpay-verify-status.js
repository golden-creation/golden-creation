/**
 * Pure Razorpay checkout-verify status gate.
 * Importing this module does not open sockets, load credentials, or contact Razorpay.
 * AUTHORIZED is never treated as CAPTURED.
 */

export function assessRazorpayCheckoutVerifyStatus(status) {
  const normalized = String(status ?? "").trim().toLowerCase();

  if (!normalized) {
    return Object.freeze({
      outcome: "reject",
      reason: "missing_status",
      finalize: false,
      httpStatus: 409,
      code: "PAYMENT_STATUS_MISSING",
      message: "Provider payment status is missing",
      providerStatus: "",
    });
  }

  if (normalized === "captured") {
    return Object.freeze({
      outcome: "finalize",
      reason: "captured",
      finalize: true,
      httpStatus: 200,
      code: "PAYMENT_CAPTURED",
      message: "",
      providerStatus: normalized,
    });
  }

  if (normalized === "authorized") {
    return Object.freeze({
      outcome: "pending_capture",
      reason: "authorized_not_captured",
      finalize: false,
      httpStatus: 409,
      code: "PAYMENT_NOT_CAPTURED",
      message: "Payment is authorized but not yet captured",
      providerStatus: normalized,
    });
  }

  return Object.freeze({
    outcome: "reject",
    reason: "unexpected_status",
    finalize: false,
    httpStatus: 409,
    code: "PAYMENT_STATUS_INELIGIBLE",
    message: "Payment is not captured",
    providerStatus: normalized,
  });
}
