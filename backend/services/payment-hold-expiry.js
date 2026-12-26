/**
 * Payment-hold decisions. No database pool and no Razorpay call.
 *
 * Razorpay lists payments for an order with count (default 10, maximum 100)
 * and skip. The response count is the size of that page, not the total.
 * A page is complete only when it is a collection and its count matches items.
 * A short page ends the list. A full page means another page may exist.
 *
 * A Razorpay order in created or attempted status can still accept a new
 * payment after every earlier attempt has failed. An empty or failed list is
 * therefore not proof that a capture cannot arrive. This module does not
 * release stock for that case.
 */

export const RAZORPAY_PAYMENTS_PAGE_SIZE = 100;
export const RAZORPAY_PAYMENTS_MAX_PAGES = 5;
export const PAYMENT_STATUS_TIMEOUT_MS = 8000;

const FAILED_STATUSES = new Set(["failed"]);
const OPEN_STATUSES = new Set(["created", "authorized", "pending", "processing", "authenticated"]);

function money(value) {
  return Number(Number(value || 0).toFixed(2));
}

export function expectedHoldCaptureAmount(order = {}) {
  if (order.payment_method === "Partial COD") {
    return money(Number(order.total_amount) - Number(order.cod_due || 0));
  }
  return money(order.total_amount);
}

function paise(amountRupees) {
  return Math.round(money(amountRupees) * 100);
}

export function razorpayOrderPaymentsPath(razorpayOrderId, { count, skip } = {}) {
  const params = new URLSearchParams({
    count: String(count),
    skip: String(skip),
  });
  return `/orders/${encodeURIComponent(razorpayOrderId)}/payments?${params.toString()}`;
}

export function assessPaymentPage(body, requestedCount) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, reason: "malformed_page" };
  }
  if (body.entity !== "collection" || !Array.isArray(body.items) || !Number.isInteger(Number(body.count))) {
    return { ok: false, reason: "malformed_page" };
  }
  const count = Number(body.count);
  if (count !== body.items.length || body.items.length > requestedCount) {
    return { ok: false, reason: "incomplete_page" };
  }
  return { ok: true, items: body.items, complete: body.items.length < requestedCount };
}

function uncertain(reason) {
  return { outcome: "uncertain", reason, payments: [], pages: 0 };
}

export async function enumerateOrderPayments(fetchPage, { pageSize = RAZORPAY_PAYMENTS_PAGE_SIZE, maxPages = RAZORPAY_PAYMENTS_MAX_PAGES } = {}) {
  if (typeof fetchPage !== "function") return uncertain("gateway_transport_required");
  const byId = new Map();
  let skip = 0;
  for (let page = 0; page < maxPages; page += 1) {
    let body;
    try {
      body = await fetchPage({ count: pageSize, skip });
    } catch (error) {
      const status = Number(error?.status) || 0;
      if (status === 429 || error?.code === "RAZORPAY_RATE_LIMITED") return uncertain("rate_limited");
      if (error?.code === "RAZORPAY_TIMEOUT" || error?.name === "AbortError") return uncertain("timeout");
      return uncertain(error?.code || "gateway_error");
    }
    const assessed = assessPaymentPage(body, pageSize);
    if (!assessed.ok) return uncertain(assessed.reason);
    for (const item of assessed.items) {
      const id = String(item?.id || "").trim();
      if (!id) return uncertain("payment_id_missing");
      const previous = byId.get(id);
      if (previous) {
        const changed = previous.status !== item.status
          || Number(previous.amount) !== Number(item.amount)
          || String(previous.currency || "") !== String(item.currency || "");
        if (changed) return uncertain("duplicate_conflict");
        continue;
      }
      byId.set(id, item);
    }
    if (assessed.complete) {
      return { outcome: "complete", reason: "complete", payments: [...byId.values()], pages: page + 1 };
    }
    skip += pageSize;
  }
  return uncertain("pagination_limit");
}

export function classifyGatewayPayments(items, { expectedAmount = 0, razorpayOrderId = "" } = {}) {
  if (!Array.isArray(items)) {
    return { outcome: "uncertain", reason: "malformed", payment: null, payments: [] };
  }
  const captured = [];
  for (const item of items) {
    const status = String(item?.status || "").toLowerCase();
    if (!item?.id) return { outcome: "uncertain", reason: "payment_id_missing", payment: null, payments: items };
    if (status === "captured") captured.push(item);
    else if (!FAILED_STATUSES.has(status) && !OPEN_STATUSES.has(status)) {
      return { outcome: "uncertain", reason: "unrecognized_status", payment: null, payments: items };
    }
  }
  const open = items.filter((item) => OPEN_STATUSES.has(String(item?.status || "").toLowerCase()));
  if (captured.length > 1) {
    return { outcome: "reconcile", reason: "multiple_captures", payment: captured[0], payments: captured };
  }
  if (captured.length === 1) {
    const payment = captured[0];
    const currency = String(payment.currency || "").trim().toUpperCase();
    const linkedOrder = String(payment.order_id || "").trim();
    if (!linkedOrder || !razorpayOrderId || linkedOrder !== String(razorpayOrderId)) {
      return { outcome: "uncertain", reason: "order_mismatch", payment, payments: captured };
    }
    if (currency !== "INR") {
      return { outcome: "uncertain", reason: "currency_missing", payment, payments: captured };
    }
    if (!Number.isFinite(Number(payment.amount))) {
      return { outcome: "uncertain", reason: "amount_missing", payment, payments: captured };
    }
    const amount = Number(payment.amount) / 100;
    if (paise(amount) !== paise(expectedAmount)) {
      return { outcome: "reconcile", reason: "amount_mismatch", payment, payments: captured, amount };
    }
    return { outcome: "captured", reason: "captured", payment, payments: captured, amount };
  }
  if (open.length) {
    return { outcome: "uncertain", reason: "payment_not_settled", payment: open[0], payments: open };
  }
  return { outcome: "not_terminal", reason: items.length ? "failed_attempts_remain_payable" : "no_payment_attempt", payment: null, payments: [] };
}

function fulfilmentBlocked(order = {}) {
  return Boolean(order.stock_restored_at)
    || String(order.order_status || "") === "Cancelled"
    || order.fulfilmentPossible === false;
}

export function planPaymentHoldExpiry({ order, gateway } = {}) {
  if (!order || String(order.payment_status || "") !== "Pending") {
    return { action: "skip", reason: "not_pending" };
  }
  if (order.payment_method === "Full COD") {
    return { action: "skip", reason: "cod_order" };
  }
  const evidence = gateway || { outcome: "uncertain", reason: "missing_gateway" };
  if (fulfilmentBlocked(order)) {
    if (evidence.outcome === "captured" || evidence.outcome === "reconcile") {
      return { action: "reconcile", reason: order.stock_restored_at ? "stock_restored" : "stock_unavailable" };
    }
    if (evidence.outcome === "uncertain" || evidence.outcome === "not_terminal") {
      return { action: "defer", reason: evidence.reason || "uncertain" };
    }
    return { action: "skip", reason: "stock_already_released" };
  }
  if (evidence.outcome === "captured") return { action: "finalize", reason: "captured" };
  if (evidence.outcome === "reconcile") return { action: "reconcile", reason: evidence.reason || "reconcile" };
  if (evidence.outcome === "not_terminal") return { action: "defer", reason: "payment_not_terminal" };
  return { action: "defer", reason: evidence.reason || "uncertain" };
}

export function presentUncertainHold(row = {}) {
  let reason = "uncertain";
  try {
    const parsed = JSON.parse(row.hold_payload || row.payload_json || "{}");
    if (parsed && typeof parsed.reason === "string" && parsed.reason.length <= 80) reason = parsed.reason;
  } catch {
    reason = "uncertain";
  }
  return {
    orderNumber: String(row.order_number || ""),
    paymentMethod: String(row.payment_method || ""),
    totalAmount: money(row.total_amount),
    codDue: money(row.cod_due),
    expiresAt: row.payment_expires_at || null,
    reason,
    providerOrderPresent: Boolean(String(row.razorpay_order_id || "").trim()),
    reconciliationRequired: true,
  };
}

export function holdUncertaintySummary(order = {}, gateway = {}) {
  return {
    reason: String(gateway.reason || "uncertain").slice(0, 80),
    orderNumber: String(order.order_number || ""),
    reconciliationRequired: true,
  };
}

async function readGateway(order, deps) {
  if (!order.razorpay_order_id) {
    return { outcome: "uncertain", reason: "gateway_order_missing", payment: null, payments: [] };
  }
  const enumerated = await enumerateOrderPayments(deps.fetchPaymentPage, {
    pageSize: deps.pageSize,
    maxPages: deps.maxPages,
  });
  if (enumerated.outcome !== "complete") {
    return { outcome: "uncertain", reason: enumerated.reason, payment: null, payments: [] };
  }
  return classifyGatewayPayments(enumerated.payments, {
    expectedAmount: expectedHoldCaptureAmount(order),
    razorpayOrderId: order.razorpay_order_id,
  });
}

/**
 * Does not release stock. A matching capture finalizes the existing order.
 * Every other gateway result keeps the hold for reconciliation. A later
 * capture can still succeed after a failed or empty payment list, so this
 * does not claim that external capture race is closed.
 */
export async function resolveExpiredPaymentHold(order, deps = {}) {
  const current = typeof deps.reloadOrder === "function" ? await deps.reloadOrder(order) : order;
  if (!current || String(current.payment_status || "") !== "Pending") {
    return { action: "skip", reason: "not_pending" };
  }
  if (current.payment_method === "Full COD") {
    return { action: "skip", reason: "cod_order" };
  }
  const gateway = await readGateway(current, deps);
  const plan = planPaymentHoldExpiry({ order: current, gateway });
  if (plan.action === "finalize") {
    try {
      const saved = await deps.finalize(current, gateway);
      return { action: "finalize", reason: plan.reason, order: saved };
    } catch (error) {
      if (error?.code === "PAYMENT_RECONCILIATION" || error?.code === "PAYMENT_REJECTED") {
        if (typeof deps.preserve === "function") await deps.preserve(current, gateway);
        return { action: "reconcile", reason: error.code };
      }
      if (typeof deps.recordUncertain === "function") {
        await deps.recordUncertain(current, { reason: error?.code || "finalize_uncertain" });
      }
      return { action: "defer", reason: error?.code || "finalize_uncertain" };
    }
  }
  if (plan.action === "reconcile") {
    if (typeof deps.preserve === "function") await deps.preserve(current, gateway);
    return { action: "reconcile", reason: plan.reason };
  }
  if (plan.action === "defer" && typeof deps.recordUncertain === "function") {
    await deps.recordUncertain(current, gateway);
  }
  return { action: plan.action, reason: plan.reason };
}
