export const SHIPPING_VERIFICATION_MESSAGE =
  "Shipping charges are being verified. Please try again.";

export const SHIPPING_CALCULATION_ERROR =
  "Unable to calculate shipping charges. Please try again.";

export function shippingVerificationPending(quote) {
  if (!quote) return false;
  return (
    quote.shippingQuoteRequired === true ||
    quote.shippingVerified === false ||
    (quote.shippingStatus &&
      ["pending_verification", "pending_measurement", "unserviceable", "stale_quote"].includes(
        quote.shippingStatus
      ))
  );
}

export function presentCheckoutAmounts(quote, { loading = false, error = "" } = {}) {
  if (loading || !quote) {
    return {
      ready: false,
      unavailable: Boolean(error) && !loading,
      shippingConfirmed: false,
      shippingVerificationPending: false,
      shippingVerificationMessage: null,
      shippingLabel: loading ? "Calculating..." : "Calculated at checkout",
      taxLabel: loading ? "Calculating..." : "Calculated at checkout",
      totalLabel: loading ? "Calculating..." : "Calculated at checkout",
      shippingAmount: null,
      taxAmount: null,
      totalAmount: null,
    };
  }

  const pending = shippingVerificationPending(quote);
  const shippingAmount = pending ? null : Number(quote.shippingFee);
  const taxAmount = Number(quote.taxAmount || 0);
  const totalAmount = pending ? null : Number(quote.totalAmount);
  const verificationMessage = pending
    ? quote.shippingVerificationMessage || SHIPPING_VERIFICATION_MESSAGE
    : null;
  return {
    ready: !pending && Number.isFinite(totalAmount),
    shippingConfirmed: !pending && Number.isFinite(shippingAmount),
    shippingVerificationPending: pending,
    shippingVerificationMessage: verificationMessage,
    // Internal courier / contribution amounts stay off the customer summary.
    customerShipping: quote.customerShipping ?? null,
    expressSurcharge: quote.expressSurcharge ?? null,
    freeStandardShipping:
      !pending
      && Number.isFinite(Number(quote.shippingFee))
      && Number(quote.shippingFee) === 0
      && String(quote.deliveryMethod || "Standard") !== "Porter",
    shippingLabel: pending
      ? verificationMessage
      : Number.isFinite(shippingAmount)
        ? ""
        : "Calculated at checkout",
    shippingAmount: Number.isFinite(shippingAmount) ? shippingAmount : null,
    taxLabel: taxAmount > 0 ? "" : "Included",
    taxAmount,
    totalLabel: pending ? verificationMessage : "",
    totalAmount: Number.isFinite(totalAmount) ? totalAmount : null,
    subtotal: Number(quote.subtotal),
    discountAmount: Number(quote.discountAmount || 0),
  };
}

export function acceptLatestQuote(requestId, latestRequestId, quote) {
  if (requestId !== latestRequestId) return null;
  return quote || null;
}
