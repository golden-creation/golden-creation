import crypto from "crypto";
import {
  beginTransaction,
  buildCheckoutQuote,
  commit,
  connectionQuery,
  dbQuery,
  deductQuoteStock,
  getConnection,
  insertQuotedOrder,
  restoreOrderStock,
  rollback,
} from "../services/commerce.service.js";
import { refreshLowStockNotifications } from "./expansion.controller.js";
import { sendOrderConfirmationSms } from "../services/sms.service.js";
import {
  sendOrderSuccessEmail,
  sendPaymentSuccessEmail,
} from "../services/email.service.js";
import { assertConfirmedCheckoutPayable, razorpayAmountPaise } from "../services/checkout-totals.js";
import { applyCapturedPayment } from "../services/payment-finalizer.js";
import { formatSequentialOrderNo } from "../services/sequential-order.service.js";
import { assessRazorpayCheckoutVerifyStatus } from "../services/razorpay-verify-status.js";
import { sendIncompletePaymentReminders } from "../services/payment-reminder.service.js";
import { buildPaymentPlan } from "../services/payment-policy.js";
import { normalizeCartItems } from "../services/commerce.service.js";
import { placeRazorpayCheckout } from "../services/checkout-transaction.js";
import { ordersHaveShipmentUpdatePermissionColumns } from "../services/shipment-update-permission.js";
import {
  beginCheckoutAttempt,
  checkoutPayloadHash,
  markCheckoutAttempt,
  normalizeIdempotencyKey,
  claimCheckoutQuote,
  recordCommitUncertainty,
} from "../services/checkout-attempt.js";
import {
  calculateOrderCommission,
  captureOrderAttribution,
} from "../services/referral-affiliate.service.js";
import {
  reconcileCapturedProviderPayments,
  reconcileStoredWebhookEvents,
  recoverWebhookEvent,
  webhookEventDecision,
} from "../services/payment-webhook-recovery.js";
import {
  assertCheckoutShippingPaymentAllowed,
  checkoutShippingLiveQuotesEnabled,
} from "../services/delhivery-shipping-policy.js";
import {
  assertCheckoutPaymentReconciliation,
  readCheckoutQuoteTransport,
  verifyCheckoutShippingQuote,
} from "../services/delhivery-checkout-quote.js";
import { productionRazorpayFetch, requestRazorpayOrder } from "../services/razorpay-checkout-transport.js";
import { assertTrustedPackagingForPayment } from "../services/checkout-parcel.js";
import { revalidateServerPackagingAssignment } from "../services/packaging-eligibility.js";
import { createMysqlPackagingRepository } from "../services/packaging-master-repository.js";
import { loadPackagingAllowanceSettings, readPackagingAllowanceSettings } from "../services/checkout-packaging-allowance.js";
import {
  assertCheckoutWeightLimit,
  checkoutWeightLimitPublic,
  evaluateCheckoutCartWeight,
} from "../services/checkout-weight-limit.js";
import {
  previewCheckoutShippingPilotPayment,
  previewCheckoutShippingPilotQuote,
} from "../services/delhivery-checkout-shipping-pilot-preview.js";
import { readPrivatePilotQuoteTransport } from "../services/delhivery-checkout-shipping-pilot-quote.js";
import {
  holdUncertaintySummary,
  PAYMENT_STATUS_TIMEOUT_MS,
  presentUncertainHold,
  razorpayOrderPaymentsPath,
  resolveExpiredPaymentHold,
} from "../services/payment-hold-expiry.js";
import { withPaymentHoldLock } from "../services/payment-hold-lock.js";

function checkoutQuoteOptions(req = {}) {
  const transport = readCheckoutQuoteTransport();
  return {
    quoteProvider: transport.quoteProvider || undefined,
    fetchImpl: transport.fetchImpl || undefined,
    env: transport.env,
    packagingRepository: transport.packagingRepository,
    now: transport.now,
    volumetricDivisor: transport.volumetricDivisor,
    packagingTrustMode: transport.packagingTrustMode,
    trustedPackaging: transport.trustedPackaging,
    customerId: Number(req?.customer?.id || req?.body?.userId || req?.customerId) || 0,
  };
}

async function assertShippingReadyForPayment(quote, context = {}) {
  const env = context.env || process.env;
  assertCheckoutWeightLimit(quote?.weightLimit);
  assertCheckoutShippingPaymentAllowed(quote, env);
  if ((checkoutShippingLiveQuotesEnabled(env) || quote.commercialShippingActive === true) && quote.deliveryMethod !== "Porter") {
    let packagingCheck;
    if (context.packagingTrustMode === "staff" && context.trustedPackaging) {
      packagingCheck = assertTrustedPackagingForPayment({
        packagingId: quote.packagingId || context.packagingId,
        expectedMeasurementVersion:
          quote.measurementVersion ?? context.measurementVersion ?? null,
        packagingCatalog: context.packagingCatalog || [],
        trustMode: context.packagingTrustMode,
        trustedPackaging: context.trustedPackaging,
      });
    } else {
      const packagingRepository =
        context.packagingRepository ||
        createMysqlPackagingRepository({
          query: (sql, values = []) => dbQuery(sql, values),
        });
      packagingCheck = await revalidateServerPackagingAssignment({
        items: context.cartItems || quote.items || [],
        repository: packagingRepository,
        expectedPackagingId: quote.packagingId || context.packagingId || null,
        expectedMeasurementVersion:
          quote.measurementVersion ?? context.measurementVersion ?? null,
      });
    }
    if (!packagingCheck.ok) {
      const error = new Error(
        quote.commercialShippingRequired === true
          ? "Unable to calculate shipping charges. Please try again."
          : "Shipping charges are being verified. Please try again."
      );
      error.statusCode = 422;
      error.code = "SHIPPING_QUOTE_REQUIRED";
      error.shippingStatus = packagingCheck.reason || "packaging_untrusted";
      throw error;
    }
  }
  const verified = verifyCheckoutShippingQuote(quote, context);
  if (!verified.ok) {
    const error = new Error(
      quote.commercialShippingRequired === true
        ? "Unable to calculate shipping charges. Please try again."
        : "Shipping charges are being verified. Please try again."
    );
    error.statusCode = 422;
    error.code = "SHIPPING_QUOTE_REQUIRED";
    error.shippingStatus = verified.reason || "stale_quote";
    throw error;
  }
  assertCheckoutPaymentReconciliation(quote, {
    paymentMethod: context.paymentMode,
    clientSnapshot: context.clientSnapshot ?? null,
    clientQuoteSnapshot: context.clientQuoteSnapshot ?? null,
    clientCodAllowed: context.clientCodAllowed === true,
    amount: context.paymentAmount,
    amountOnline: context.amountOnline,
  }, env);
  return verified;
}

function cleanString(value) {
  return String(value || "").trim();
}

function toMoney(value) {
  return Number(Number(value || 0).toFixed(2));
}

function safeEqual(left, right) {
  const a = Buffer.from(cleanString(left));
  const b = Buffer.from(cleanString(right));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function razorpayConfigured() {
  return Boolean(
    cleanString(process.env.RAZORPAY_KEY_ID) &&
      cleanString(process.env.RAZORPAY_KEY_SECRET) &&
      cleanString(process.env.RAZORPAY_WEBHOOK_SECRET)
  );
}

async function callRazorpay(path, options = {}) {
  let expectedAmountPaise = null;
  if (path === "/orders" && options.body) {
    try {
      const parsed = JSON.parse(options.body);
      if (parsed.amount != null) expectedAmountPaise = Number(parsed.amount);
    } catch {
      expectedAmountPaise = null;
    }
  }
  return requestRazorpayOrder({
    fetchImpl: productionRazorpayFetch,
    path,
    method: options.method || "GET",
    body: options.body,
    keyId: process.env.RAZORPAY_KEY_ID,
    keySecret: process.env.RAZORPAY_KEY_SECRET,
    expectedAmountPaise,
  });
}

async function notifyOrder(order) {
  try {
    await dbQuery(
      `INSERT INTO admin_notifications (type, title, message, link)
       VALUES ('new_order', 'New order received', ?, '/orders')`,
      [
        `${order.order_number} placed by ${order.customer_name || "Customer"} for Rs. ${Number(
          order.total_amount || 0
        ).toFixed(2)}`,
      ]
    );
  } catch (error) {
    console.error("Order notification skipped:", error.message);
  }
  if (cleanString(order.customer_phone)) {
    void sendOrderConfirmationSms({
      phone: order.customer_phone,
      customerName: order.customer_name,
      orderNumber: order.order_number,
      totalAmount: order.total_amount,
    }).catch((error) => {
      console.error(`Order SMS failed for ${order.order_number}:`, error.message);
    });
  }
  if (cleanString(order.customer_email)) {
    void sendOrderSuccessEmail(order).catch((error) => {
      console.error(`Order email failed for ${order.order_number}:`, error.message);
    });
  }
  void refreshLowStockNotifications().catch((error) => {
    console.error("Low-stock refresh skipped:", error.message);
  });
}

function publicQuote(quote) {
  return {
    items: quote.items.map((item) => ({
      productId: item.productId,
      variantId: item.variantId,
      name: item.productName,
      itemType: item.itemType,
      quantity: item.quantity,
      price: item.price,
      lineTotal: item.lineTotal,
      gstInclusive: item.gstInclusive,
      gstRate: item.gstRate || 0,
      gstAmount: item.gstAmount || 0,
    })),
    subtotal: quote.subtotal,
    discountAmount: quote.discountAmount,
    discountedSubtotal: quote.discountedSubtotal,
    shippingFee: quote.shippingFee,
    shippingRule: quote.shippingRule,
    taxAmount: quote.taxAmount,
    totalAmount: quote.totalAmount,
    discountCode: quote.discountCode,
    paymentOptions: quote.paymentOptions,
    deliveryMethod: quote.deliveryMethod || "Standard",
    delivery: quote.delivery || null,
    courierCharge: quote.courierCharge ?? null,
    gcContribution: quote.gcContribution ?? null,
    customerShipping: quote.customerShipping ?? null,
    shippingQuoteRequired: Boolean(quote.shippingQuoteRequired),
    shippingVerified: quote.shippingVerified === true,
    shippingStatus: quote.shippingStatus || null,
    shippingVerificationMessage: quote.shippingVerificationMessage || null,
    commercialShippingRequired: quote.commercialShippingRequired === true,
    shippingMode: quote.shippingMode || quote.delivery?.shippingMode || null,
    shippingQuoteExpiresAt: quote.shippingQuoteExpiresAt || null,
    chargeableWeightGrams: quote.chargeableWeightGrams ?? null,
    actualWeightGrams: quote.actualWeightGrams ?? null,
    volumetricWeightGrams: quote.volumetricWeightGrams ?? null,
    weightLimit: quote.weightLimit || null,
    packagingId: quote.packagingId || null,
    measurementVersion: quote.measurementVersion ?? null,
    shipmentUpdatePermissionAvailable: quote.shipmentUpdatePermissionAvailable === true,
  };
}

export async function createCheckoutQuote(req, res) {
  try {
    const quote = await buildCheckoutQuote(req.body || {}, null, checkoutQuoteOptions(req));
    const shipmentUpdatePermissionAvailable = await ordersHaveShipmentUpdatePermissionColumns(dbQuery);
    res.json({ quote: publicQuote({ ...quote, shipmentUpdatePermissionAvailable }) });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      message: error.message || "Unable to calculate checkout",
    });
  }
}

export async function createCheckoutShippingPilotQuote(req, res) {
  try {
    const transport = readPrivatePilotQuoteTransport();
    const preview = await previewCheckoutShippingPilotQuote(req.body || {}, null, {
      fetchImpl: transport.fetchImpl || undefined,
      env: transport.env || process.env,
      authenticatedCustomer: Boolean(req.customer?.id),
      customerId: Number(req.customer?.id) || 0,
      serviceabilityProvider: transport.serviceabilityProvider || undefined,
    });
    res.json({ preview });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      message: error.message || "Unable to prepare the private checkout shipping quote",
      code: error.code || undefined,
      reason: error.reason || undefined,
    });
  }
}

export async function createCheckoutShippingPilotPaymentPreview(req, res) {
  try {
    const transport = readPrivatePilotQuoteTransport();
    const preview = await previewCheckoutShippingPilotPayment(req.body || {}, null, {
      fetchImpl: transport.fetchImpl || undefined,
      env: transport.env || process.env,
      authenticatedCustomer: Boolean(req.customer?.id),
      customerId: Number(req.customer?.id) || 0,
      serviceabilityProvider: transport.serviceabilityProvider || undefined,
    });
    res.json({ preview });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      message: error.message || "Unable to prepare the private checkout payment preview",
      code: error.code || undefined,
      reason: error.reason || undefined,
    });
  }
}

export async function createCodOrder(payload) {
  const key = normalizeIdempotencyKey(payload.idempotencyKey || payload.idempotency_key);
  const payloadHash = checkoutPayloadHash({ ...payload, paymentMode: "Full COD" });
  const started = await beginCheckoutAttempt(dbQuery, { key, payloadHash });
  if (started.mode === "stored" && started.response) return started.response;
  if (started.mode === "replay") {
    const rows = await dbQuery("SELECT * FROM orders WHERE id = ?", [started.orderId]);
    return codOrderResponse(rows[0], payload, null);
  }

  const quote = await claimCheckoutQuote({
    query: dbQuery,
    attemptId: started.attemptId,
    buildQuote: async () => {
      const quoted = await buildCheckoutQuote(payload, null, checkoutQuoteOptions({
        customerId: Number(payload?.userId || payload?.customer?.userId) || 0,
        body: payload,
      }));
      await assertShippingReadyForPayment(quoted, {
        cartItems: quoted.items,
        merchandise: quoted.discountedSubtotal,
        discountAmount: quoted.discountAmount,
        destinationPin: payload.customer?.zipCode || payload.customer?.zip_code || payload.zipCode,
        mode: quoted.shippingMode,
        chargeableWeightGrams: quoted.chargeableWeightGrams,
        providerTotal: quoted.providerTotal || quoted.courierCharge,
        customerCharge: quoted.customerShipping,
        paymentMode: "Full COD",
        packagingId: quoted.packagingId,
        measurementVersion: quoted.measurementVersion,
        paymentAmount: quoted.totalAmount,
        amountOnline: quoted.paymentOptions?.fullOnline?.amountOnline,
      });
      assertConfirmedCheckoutPayable(payload, quoted, "Full COD");
      if (!quoted.paymentOptions.fullCod.enabled) {
        const error = new Error("Cash on Delivery is currently unavailable");
        error.statusCode = 422;
        throw error;
      }
      return quoted;
    },
  });
  let connection;
  let commitConfirmed = false;
  try {
    await assertShippingReadyForPayment(quote, {
      cartItems: quote.items,
      merchandise: quote.discountedSubtotal,
      discountAmount: quote.discountAmount,
      destinationPin: payload.customer?.zipCode || payload.customer?.zip_code || payload.zipCode,
      mode: quote.shippingMode,
      chargeableWeightGrams: quote.chargeableWeightGrams,
      providerTotal: quote.providerTotal || quote.courierCharge,
      customerCharge: quote.customerShipping,
      paymentMode: "Full COD",
      packagingId: quote.packagingId,
      measurementVersion: quote.measurementVersion,
      paymentAmount: quote.totalAmount,
      amountOnline: quote.paymentOptions?.fullOnline?.amountOnline,
    });
    assertConfirmedCheckoutPayable(payload, quote, "Full COD");
    connection = await getConnection();
    await beginTransaction(connection);
    const created = await insertQuotedOrder(connection, {
      payload,
      quote,
      paymentMethod: "Full COD",
      paymentStatus: "COD Due",
      orderStatus: "Processing",
      amountPaid: 0,
      codDue: quote.totalAmount,
      checkoutAttemptId: started.attemptId,
    });
    await deductQuoteStock(connection, quote.items);
    await captureOrderAttribution(created.orderId, payload, connection);
    await calculateOrderCommission(created.orderId, connection);
    try {
      await commit(connection);
      commitConfirmed = true;
    } catch (error) {
      connection.destroy?.();
      connection.destroyed = true;
      const outcome = await recordCommitUncertainty(dbQuery, started.attemptId, error);
      if (!outcome.committed) throw outcome.error;
      const rows = await dbQuery("SELECT * FROM orders WHERE id = ?", [outcome.order.id]);
      return codOrderResponse(rows[0], payload, quote);
    }
    const rows = await dbQuery("SELECT * FROM orders WHERE id = ?", [created.orderId]);
    await notifyOrder(rows[0]);
    const response = codOrderResponse(rows[0], payload, quote);
    await markCheckoutAttempt(dbQuery, started.attemptId, "completed", {
      orderId: created.orderId,
      orderNumber: created.orderNumber,
      responseJson: JSON.stringify(response),
    });
    return response;
  } catch (error) {
    if (connection && !connection.destroyed && !commitConfirmed) {
      await rollback(connection).catch((rollbackError) => {
        console.error("COD checkout rollback failed:", rollbackError?.message || rollbackError);
      });
    }
    if (!commitConfirmed && !connection?.destroyed) {
      await markCheckoutAttempt(dbQuery, started.attemptId, "retryable", {
        errorMessage: error.message,
      }).catch((markError) => {
        console.error("Could not record retryable checkout:", markError?.message || markError);
      });
    }
    throw error;
  } finally {
    if (connection && !connection.destroyed) connection.release();
  }
}

function codOrderResponse(order, payload, quote) {
  return {
    id: order.order_number,
    orderNumber: order.order_number,
    sequentialOrderNo: formatSequentialOrderNo(order.sequential_order_no),
    databaseId: order.id,
    createdAt: order.created_at || new Date().toISOString(),
    status: order.order_status,
    paymentStatus: order.payment_status,
    amountPaid: Number(order.amount_paid || 0),
    codDue: Number(order.cod_due || 0),
    ...(quote ? publicQuote(quote) : {}),
    total: Number(order.total_amount),
    customer: payload.customer || {},
  };
}

async function cancelPendingOrder(orderId, reason) {
  const connection = await getConnection();
  try {
    await beginTransaction(connection);
    const rows = await connectionQuery(
      connection,
      "SELECT * FROM orders WHERE id = ? FOR UPDATE",
      [orderId]
    );
    const order = rows[0];
    if (
      order &&
      order.payment_status === "Pending" &&
      !order.stock_restored_at
    ) {
      await restoreOrderStock(connection, orderId);
      await connectionQuery(
        connection,
        `UPDATE orders
            SET payment_status = 'Failed',
                order_status = 'Cancelled',
                stock_restored_at = NOW()
          WHERE id = ?`,
        [orderId]
      );
      await connectionQuery(
        connection,
        `INSERT INTO payment_transactions
          (order_id, provider, provider_order_id, event_type, status, amount, payload_json)
         VALUES (?, 'Razorpay', ?, 'order.cancelled', 'Failed', 0, ?)`,
        [orderId, order.razorpay_order_id, JSON.stringify({ reason })]
      );
    }
    await commit(connection);
  } catch (error) {
    await rollback(connection);
    throw error;
  } finally {
    connection.release();
  }
}

export async function createRazorpayOrder(req, res) {
  if (!razorpayConfigured()) {
    return res.status(503).json({ message: "Online payments are not configured" });
  }
  const mode = cleanString(req.body?.paymentMode || req.body?.payment_mode);
  if (!["Full Online", "Partial COD"].includes(mode)) {
    return res.status(400).json({ message: "Choose a valid online payment mode" });
  }

  const body = req.body || {};
  const key = normalizeIdempotencyKey(req.get("Idempotency-Key") || body.idempotencyKey || body.idempotency_key);
  const payloadHash = checkoutPayloadHash({ ...body, paymentMode: mode });
  const started = await beginCheckoutAttempt(dbQuery, { key, payloadHash });
  if (started.mode === "stored") {
    if (started.response) return res.status(201).json(started.response);
    return res.status(409).json({ message: started.message || "This checkout was already processed." });
  }
  if (started.mode === "replay") {
    const rows = await dbQuery("SELECT * FROM orders WHERE id = ?", [started.orderId]);
    const order = rows[0];
    if (order?.razorpay_order_id) {
      return res.status(201).json({
        order: {
          id: order.order_number,
          databaseId: order.id,
          razorpayOrderId: order.razorpay_order_id,
          keyId: process.env.RAZORPAY_KEY_ID,
          currency: "INR",
          amount: Number(order.total_amount) - Number(order.cod_due || 0),
          codDue: Number(order.cod_due || 0),
          customer: body.customer || {},
        },
      });
    }
  }

  let attemptSettled = started.mode !== "execute";
  let connection;
  try {
    connection = await getConnection();
    const completed = await placeRazorpayCheckout({
      connection,
      begin: beginTransaction,
      commit,
      rollback,
      release: (active) => active.release(),
      prepare: async () => {
        const quote = await buildCheckoutQuote(body, connection, checkoutQuoteOptions(req));
        await assertShippingReadyForPayment(quote, {
          cartItems: quote.items,
          merchandise: quote.discountedSubtotal,
          discountAmount: quote.discountAmount,
          destinationPin: body.customer?.zipCode || body.customer?.zip_code || body.zipCode,
          mode: quote.shippingMode,
          chargeableWeightGrams: quote.chargeableWeightGrams,
          providerTotal: quote.providerTotal || quote.courierCharge,
          customerCharge: quote.customerShipping,
          paymentMode: mode,
          packagingId: quote.packagingId,
          measurementVersion: quote.measurementVersion,
          paymentAmount: quote.totalAmount,
          amountOnline: (mode === "Partial COD" ? quote.paymentOptions?.partialCod : quote.paymentOptions?.fullOnline)?.amountOnline,
        });
        assertConfirmedCheckoutPayable(body, quote, mode);
        const option = mode === "Partial COD" ? quote.paymentOptions.partialCod : quote.paymentOptions.fullOnline;
        if (!option.enabled) {
          throw Object.assign(new Error(`${mode} is unavailable for this cart`), { statusCode: 422 });
        }
        const settings = await connectionQuery(connection, "SELECT stock_hold_minutes FROM payment_settings WHERE id = 1");
        const holdMinutes = Math.max(5, Number(settings[0]?.stock_hold_minutes || 30));
        return {
          quote,
          option,
          expiresAt: new Date(Date.now() + holdMinutes * 60 * 1000),
          replayOrderId: started.mode === "replay" ? started.orderId : null,
        };
      },
      work: async ({ quote, option, expiresAt, replayOrderId }) => {
        await assertShippingReadyForPayment(quote, {
          cartItems: quote.items,
          merchandise: quote.discountedSubtotal,
          discountAmount: quote.discountAmount,
          destinationPin: body.customer?.zipCode || body.customer?.zip_code || body.zipCode,
          mode: quote.shippingMode,
          chargeableWeightGrams: quote.chargeableWeightGrams,
          providerTotal: quote.providerTotal || quote.courierCharge,
          customerCharge: quote.customerShipping,
          paymentMode: mode,
          packagingId: quote.packagingId,
          measurementVersion: quote.measurementVersion,
          paymentAmount: quote.totalAmount,
          amountOnline: option.amountOnline,
        });
        assertConfirmedCheckoutPayable(body, quote, mode);
        if (replayOrderId) {
          const rows = await connectionQuery(connection, "SELECT id, order_number FROM orders WHERE id = ? FOR UPDATE", [replayOrderId]);
          return { orderId: rows[0].id, orderNumber: rows[0].order_number, quote, option, expiresAt };
        }
        const created = await insertQuotedOrder(connection, {
          payload: body,
          quote,
          paymentMethod: mode,
          paymentStatus: "Pending",
          orderStatus: "Pending",
          amountPaid: 0,
          codDue: option.amountCod,
          paymentExpiresAt: expiresAt,
          checkoutAttemptId: started.attemptId,
        });
        await deductQuoteStock(connection, quote.items);
        await captureOrderAttribution(created.orderId, body, connection);
        return created;
      },
      onUncertainCommit: async (error) => {
        connection.destroy?.();
        connection.destroyed = true;
        const outcome = await recordCommitUncertainty(dbQuery, started.attemptId, error);
        attemptSettled = true;
        if (!outcome.committed) return outcome;
        return {
          committed: true,
          created: { orderId: outcome.order.id, orderNumber: outcome.order.order_number },
        };
      },
      callProvider: async (created, { quote, option, expiresAt }) => {
        const razorpayOrder = await callRazorpay("/orders", {
          method: "POST",
          body: JSON.stringify({
            amount: razorpayAmountPaise(option.amountOnline),
            currency: "INR",
            receipt: created.orderNumber,
            notes: {
              application_order_id: String(created.orderId),
              payment_mode: mode,
            },
          }),
        });
        await dbQuery("UPDATE orders SET razorpay_order_id = ? WHERE id = ?", [razorpayOrder.id, created.orderId]);
        await dbQuery(
          `INSERT INTO payment_transactions
            (order_id, provider, provider_order_id, event_type, status, amount, payload_json)
           VALUES (?, 'Razorpay', ?, 'order.created', 'Pending', ?, ?)`,
          [created.orderId, razorpayOrder.id, option.amountOnline, JSON.stringify(razorpayOrder)]
        );
        return { created, quote, option, expiresAt, razorpayOrder };
      },
      compensate: async (created) => {
        await cancelPendingOrder(created.orderId, "Razorpay order was not completed");
        await markCheckoutAttempt(dbQuery, started.attemptId, "compensated", {
          orderId: created.orderId,
          orderNumber: created.orderNumber,
          errorMessage: "Razorpay order was not completed",
        });
        attemptSettled = true;
      },
    });

    const response = {
      order: {
        id: completed.created.orderNumber,
        databaseId: completed.created.orderId,
        razorpayOrderId: completed.razorpayOrder.id,
        keyId: process.env.RAZORPAY_KEY_ID,
        currency: "INR",
        amount: completed.option.amountOnline,
        amountPaise: completed.razorpayOrder.amount,
        codDue: completed.option.amountCod,
        expiresAt: completed.expiresAt.toISOString(),
        customer: body.customer || {},
        quote: publicQuote(completed.quote),
      },
    };
    await markCheckoutAttempt(dbQuery, started.attemptId, "completed", {
      orderId: completed.created.orderId,
      orderNumber: completed.created.orderNumber,
      responseJson: JSON.stringify(response),
    });
    res.status(201).json(response);
  } catch (error) {
    if (!attemptSettled) {
      await markCheckoutAttempt(dbQuery, started.attemptId, error.compensationError ? "ambiguous" : "retryable", {
        errorMessage: error.message,
      }).catch((markError) => {
        console.error("Could not record checkout attempt:", markError?.message || markError);
      });
    }
    res.status(error.statusCode || 400).json({
      message: error.message || "Unable to start payment",
    });
  }
}

async function finalizePayment({
  providerOrderId,
  providerPaymentId,
  amount,
  payload,
  eventType,
}) {
  const connection = await getConnection();
  let committed = false;
  try {
    await beginTransaction(connection);
    const query = (sql, values = []) => connectionQuery(connection, sql, values);
    const result = await applyCapturedPayment(query, {
      providerOrderId,
      providerPaymentId,
      amount,
      payload,
      eventType,
    });
    if (result.flagged) {
      await commit(connection);
      committed = true;
      const error = new Error(result.plan.message);
      error.statusCode = 409;
      error.code = "PAYMENT_RECONCILIATION";
      throw error;
    }
    if (result.plan.action === "already_paid") {
      await commit(connection);
      return result.order;
    }
    await calculateOrderCommission(result.order.id, connection);
    await commit(connection);
    committed = true;
    const updatedRows = await dbQuery("SELECT * FROM orders WHERE id = ?", [result.order.id]);
    if (result.plan.notifyFulfilment) await notifyOrder(updatedRows[0]);
    if (!result.plan.preserveFulfilment && cleanString(updatedRows[0]?.customer_email)) {
      void sendPaymentSuccessEmail(updatedRows[0]).catch((error) => {
        console.error(`Payment email failed for ${updatedRows[0].order_number}:`, error.message);
      });
    }
    return updatedRows[0];
  } catch (error) {
    if (!committed) await rollback(connection);
    throw error;
  } finally {
    connection.release();
  }
}

export async function verifyRazorpayPayment(req, res) {
  const providerOrderId = cleanString(req.body?.razorpay_order_id);
  const providerPaymentId = cleanString(req.body?.razorpay_payment_id);
  const signature = cleanString(req.body?.razorpay_signature);
  if (!providerOrderId || !providerPaymentId || !signature) {
    return res.status(400).json({ message: "Payment verification details are incomplete" });
  }
  const expected = crypto
    .createHmac("sha256", process.env.RAZORPAY_KEY_SECRET || "")
    .update(`${providerOrderId}|${providerPaymentId}`)
    .digest("hex");
  if (!safeEqual(expected, signature)) {
    return res.status(400).json({ message: "Payment signature is invalid" });
  }
  if (!req.customer?.id) return res.status(401).json({ message: "Authentication is required" });
  try {
    if (req.customer?.id) {
      const ownedRows = await dbQuery(
        "SELECT id FROM orders WHERE razorpay_order_id = ? AND user_id = ? LIMIT 1",
        [providerOrderId, Number(req.customer.id)]
      );
      if (!ownedRows.length) {
        return res.status(404).json({ message: "Payment order not found" });
      }
    }
    const payment = await callRazorpay(`/payments/${encodeURIComponent(providerPaymentId)}`);
    if (payment.order_id !== providerOrderId) {
      return res.status(400).json({ message: "Payment does not belong to this order" });
    }
    const statusGate = assessRazorpayCheckoutVerifyStatus(payment.status);
    if (!statusGate.finalize) {
      return res.status(statusGate.httpStatus).json({
        message: statusGate.message,
        code: statusGate.code,
        providerStatus: statusGate.providerStatus || null,
      });
    }
    const order = await finalizePayment({
      providerOrderId,
      providerPaymentId,
      amount: Number(payment.amount || 0) / 100,
      payload: payment,
      eventType: "checkout.verified",
    });
    res.json({
      order: {
        id: order.order_number,
        orderNumber: order.order_number,
        sequentialOrderNo: formatSequentialOrderNo(order.sequential_order_no),
        databaseId: order.id,
        createdAt: order.created_at || new Date().toISOString(),
        status: order.order_status,
        paymentStatus: order.payment_status,
        total: Number(order.total_amount),
        amountPaid: Number(order.amount_paid),
        codDue: Number(order.cod_due),
      },
    });
  } catch (error) {
    res.status(400).json({ message: error.message || "Payment verification failed" });
  }
}

export async function razorpayWebhook(req, res) {
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || "");
  const signature = cleanString(req.headers["x-razorpay-signature"]);
  const expected = crypto
    .createHmac("sha256", process.env.RAZORPAY_WEBHOOK_SECRET || "")
    .update(rawBody)
    .digest("hex");
  if (!razorpayConfigured() || !safeEqual(expected, signature)) {
    return res.status(400).json({ message: "Invalid webhook signature" });
  }
  let event;
  try {
    event = JSON.parse(rawBody.toString("utf8"));
  } catch {
    return res.status(400).json({ message: "Invalid webhook payload" });
  }
  const eventId =
    cleanString(req.headers["x-razorpay-event-id"]) ||
    crypto.createHash("sha256").update(rawBody).digest("hex");
  try {
    const result = await dbQuery(
      `INSERT IGNORE INTO payment_webhook_events
        (provider, event_id, event_type, payload_json)
       VALUES ('Razorpay', ?, ?, ?)`,
      [eventId, cleanString(event.event), rawBody.toString("utf8")]
    );
    if (!result.affectedRows) {
      const existing = await dbQuery(
        `SELECT id, event_id, status, payload_json
           FROM payment_webhook_events
          WHERE provider = 'Razorpay' AND event_id = ?
          LIMIT 1`,
        [eventId]
      );
      const stored = existing[0];
      if (!stored || webhookEventDecision(stored.status) === "duplicate") {
        return res.json({ received: true, duplicate: true });
      }
      const outcome = await recoverWebhookEvent(stored, {
        fetchPayment: (paymentId) => callRazorpay(`/payments/${encodeURIComponent(paymentId)}`),
        finalize: finalizePayment,
        mark: async (target, status, errorMessage) => {
          await dbQuery(
            `UPDATE payment_webhook_events
                SET status = ?, error_message = ?, processed_at = NOW()
              WHERE id = ? AND status IN ('Failed', 'Received')`,
            [status, errorMessage, target.id]
          );
        },
      });
      if (outcome.outcome === "unverified" || outcome.outcome === "failed" || outcome.outcome === "invalid") {
        return res.status(409).json({ received: true, reconciled: false, outcome: outcome.outcome });
      }
      return res.json({ received: true, reconciled: true, outcome: outcome.outcome });
    }

    const payment = event.payload?.payment?.entity;
    if (["payment.captured", "order.paid"].includes(event.event) && payment) {
      try {
        await finalizePayment({
          providerOrderId: payment.order_id,
          providerPaymentId: payment.id,
          amount: Number(payment.amount || 0) / 100,
          payload: event,
          eventType: event.event,
        });
      } catch (error) {
        if (error.code !== "PAYMENT_RECONCILIATION") throw error;
      }
      await dbQuery(
        `UPDATE payment_webhook_events
            SET status = 'Processed', processed_at = NOW()
          WHERE provider = 'Razorpay' AND event_id = ?`,
        [eventId]
      );
    } else {
      await dbQuery(
        `UPDATE payment_webhook_events
            SET status = 'Ignored', processed_at = NOW()
          WHERE provider = 'Razorpay' AND event_id = ?`,
        [eventId]
      );
    }
    res.json({ received: true });
  } catch (error) {
    await dbQuery(
      `UPDATE payment_webhook_events
          SET status = 'Failed', error_message = ?, processed_at = NOW()
        WHERE provider = 'Razorpay' AND event_id = ?`,
      [error.message, eventId]
    ).catch(() => {});
    res.status(500).json({ message: "Webhook processing failed" });
  }
}

export async function reconcileAdminPaymentWebhooks(req, res) {
  const role = String(req.admin?.role || "").trim().toLowerCase();
  if (role !== "super admin") {
    return res.status(403).json({ message: "Only a Super Admin can reconcile payments" });
  }
  try {
    const results = await reconcileStoredWebhookEvents({
      query: dbQuery,
      fetchPayment: (paymentId) => callRazorpay(`/payments/${encodeURIComponent(paymentId)}`),
      finalize: finalizePayment,
    });
    res.json({ results });
  } catch (error) {
    res.status(500).json({ message: error.message || "Payment reconciliation failed" });
  }
}

export async function reconcileAdminCapturedPayments(req, res) {
  const role = String(req.admin?.role || "").trim().toLowerCase();
  if (role !== "super admin") {
    return res.status(403).json({ message: "Only a Super Admin can reconcile payments" });
  }
  const paymentIds = Array.isArray(req.body?.paymentIds) ? req.body.paymentIds : [];
  if (!paymentIds.length || paymentIds.length > 100) {
    return res.status(400).json({ message: "Provide between 1 and 100 Razorpay payment ids" });
  }
  try {
    const results = await reconcileCapturedProviderPayments(paymentIds, {
      fetchPayment: (paymentId) => callRazorpay(`/payments/${encodeURIComponent(paymentId)}`),
      finalize: finalizePayment,
    });
    res.json({ results });
  } catch (error) {
    res.status(500).json({ message: error.message || "Payment reconciliation failed" });
  }
}

export async function getPaymentStatus(req, res) {
  const orderNumber = cleanString(req.params.orderNumber);
  const userId = Number(req.customer?.id || 0);
  const email = cleanString(req.query.email);
  const phone = cleanString(req.query.phone);
  if (!userId) return res.status(401).json({ message: "Authentication is required" });
  try {
    const rows = await dbQuery(
      `SELECT order_number, order_status, payment_status, total_amount,
              amount_paid, cod_due, payment_expires_at
        FROM orders
        WHERE order_number = ?
          AND (
            (? > 0 AND user_id = ?)
            OR (
              ? = 0
              AND ? <> ''
              AND (customer_email = ? OR customer_phone = ?)
            )
          )
        LIMIT 1`,
      [orderNumber, userId, userId, userId, email || phone, email, phone]
    );
    if (!rows.length) return res.status(404).json({ message: "Order not found" });
    res.json({ payment: rows[0] });
  } catch {
    res.status(500).json({ message: "Unable to load payment status" });
  }
}

export async function markCodCollected(req, res) {
  const orderId = Number(req.params.id);
  const connection = await getConnection();
  try {
    await beginTransaction(connection);
    const rows = await connectionQuery(
      connection,
      "SELECT * FROM orders WHERE id = ? FOR UPDATE",
      [orderId]
    );
    const order = rows[0];
    if (!order) {
      await rollback(connection);
      return res.status(404).json({ message: "Order not found" });
    }
    if (Number(order.cod_due || 0) <= 0) {
      await rollback(connection);
      return res.status(409).json({ message: "This order has no COD balance" });
    }
    const collected = Number(order.cod_due);
    await connectionQuery(
      connection,
      `UPDATE orders
          SET amount_paid = total_amount,
              cod_due = 0,
              payment_status = 'Paid',
              cod_collected_at = NOW(),
              payment_completed_at = COALESCE(payment_completed_at, NOW())
        WHERE id = ?`,
      [orderId]
    );
    await connectionQuery(
      connection,
      `INSERT INTO payment_transactions
        (order_id, provider, event_type, status, amount, payload_json)
       VALUES (?, 'COD', 'cod.collected', 'Paid', ?, ?)`,
      [
        orderId,
        collected,
        JSON.stringify({ adminId: req.admin?.id || null, remarks: req.body?.remarks || "" }),
      ]
    );
    await commit(connection);
    res.json({ message: "COD balance marked as collected" });
  } catch (error) {
    await rollback(connection);
    res.status(500).json({ message: error.message || "Unable to collect COD balance" });
  } finally {
    connection.release();
  }
}

export async function previewCheckoutWeight(req, res) {
  try {
    const items = await normalizeCartItems(req.body?.items || []);
    if (!items.length) {
      return res.status(400).json({ message: "Add a product to check checkout weight" });
    }
    const packagingRepository = createMysqlPackagingRepository({
      query: (sql, values = []) => dbQuery(sql, values),
    });
    const packagingAllowance = await loadPackagingAllowanceSettings((sql, values = []) => dbQuery(sql, values));
    const weightLimit = checkoutWeightLimitPublic(await evaluateCheckoutCartWeight({
      items,
      repository: packagingRepository,
      env: process.env,
      packagingAllowance,
    }));
    res.json({ weightLimit });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      message: error.message || "Unable to check checkout weight",
    });
  }
}

export async function previewPaymentEligibility(req, res) {
  try {
    const items = await normalizeCartItems(req.body?.items || []);
    if (!items.length) {
      return res.status(400).json({ message: "Add a product to preview payment eligibility" });
    }
    const packagingRepository = createMysqlPackagingRepository({
      query: (sql, values = []) => dbQuery(sql, values),
    });
    const [settings] = await dbQuery("SELECT * FROM payment_settings WHERE id = 1");
    assertCheckoutWeightLimit(await evaluateCheckoutCartWeight({
      items,
      repository: packagingRepository,
      env: process.env,
      packagingAllowance: readPackagingAllowanceSettings(settings),
    }));
    const customer = req.body?.customer || {};
    const pin = customer.zipCode || customer.pin || "";
    const plan = buildPaymentPlan({
      lines: items.map((item) => ({
        productId: item.productId,
        name: item.productName,
        quantity: item.quantity,
        lineTotal: item.lineTotal,
      })),
      settings: settings || {},
      pin,
      razorpayConfigured: Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET),
      deliveryMethod: req.body?.deliveryMethod === "Porter" ? "Porter" : "Standard",
    });
    res.json({
      cart: plan.cart,
      lines: plan.lines,
      distance: plan.distance,
      fullOnlineAvailable: true,
      eligibility: plan.eligibility,
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({ message: error.message || "Unable to preview payment eligibility" });
  }
}

function fetchWithTimeout(fetchImpl, timeoutMs) {
  return async (url, init = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetchImpl(url, { ...init, signal: controller.signal });
    } catch (error) {
      if (error?.name === "AbortError") {
        const timeout = new Error("Payment status request timed out");
        timeout.code = "RAZORPAY_TIMEOUT";
        throw timeout;
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  };
}

function livePaymentPage(razorpayOrderId) {
  return ({ count, skip }) => requestRazorpayOrder({
    fetchImpl: fetchWithTimeout(productionRazorpayFetch, PAYMENT_STATUS_TIMEOUT_MS),
    path: razorpayOrderPaymentsPath(razorpayOrderId, { count, skip }),
    method: "GET",
    keyId: process.env.RAZORPAY_KEY_ID,
    keySecret: process.env.RAZORPAY_KEY_SECRET,
  });
}

async function recordUncertainHold(order, gateway) {
  const summary = holdUncertaintySummary(order, gateway);
  const providerOrderId = cleanString(order.razorpay_order_id) || `local-order-${order.id}`;
  const existing = await dbQuery(
    `SELECT id FROM payment_transactions
      WHERE provider = 'Razorpay'
        AND provider_order_id = ?
        AND provider_payment_id = 'hold'
        AND event_type = 'payment.hold_uncertain'
      LIMIT 1`,
    [providerOrderId]
  );
  if (!existing.length) {
    await dbQuery(
      `INSERT INTO payment_transactions
        (order_id, provider, provider_order_id, provider_payment_id, event_type, status, amount, payload_json)
       VALUES (?, 'Razorpay', ?, 'hold', 'payment.hold_uncertain', 'Received', 0, ?)`,
      [order.id, providerOrderId, JSON.stringify(summary)]
    );
  }
  const message = `Payment hold ${summary.orderNumber} needs reconciliation (${summary.reason})`.slice(0, 255);
  const noted = await dbQuery(
    "SELECT id FROM admin_notifications WHERE type = 'payment_hold' AND message = ? LIMIT 1",
    [message]
  );
  if (!noted.length) {
    await dbQuery(
      `INSERT INTO admin_notifications (type, title, message, link)
       VALUES ('payment_hold', 'Payment hold needs reconciliation', ?, '/payments')`,
      [message]
    );
  }
  return { recorded: true, reconciliationRequired: true };
}

function superAdmin(req) {
  return String(req.admin?.role || "").trim().toLowerCase() === "super admin";
}

export async function listUncertainPaymentHolds(req, res) {
  if (!superAdmin(req)) {
    return res.status(403).json({ message: "Only a Super Admin can review payment holds" });
  }
  try {
    const rows = await dbQuery(
      `SELECT o.order_number, o.payment_method, o.total_amount, o.cod_due, o.payment_expires_at,
              o.razorpay_order_id, t.payload_json AS hold_payload
         FROM orders o
         LEFT JOIN payment_transactions t
           ON t.order_id = o.id
          AND t.event_type = 'payment.hold_uncertain'
          AND t.provider_payment_id = 'hold'
        WHERE o.payment_status = 'Pending'
          AND o.payment_method IN ('Full Online', 'Partial COD')
          AND o.payment_expires_at IS NOT NULL
          AND o.payment_expires_at <= NOW()
          AND o.stock_restored_at IS NULL
        ORDER BY o.payment_expires_at
        LIMIT 100`
    );
    res.json({ holds: rows.map((row) => presentUncertainHold(row)) });
  } catch (error) {
    res.status(500).json({ message: error.message || "Unable to list payment holds" });
  }
}

export async function recheckUncertainPaymentHold(req, res) {
  if (!superAdmin(req)) {
    return res.status(403).json({ message: "Only a Super Admin can review payment holds" });
  }
  const orderNumber = cleanString(req.params.orderNumber);
  if (!orderNumber) return res.status(400).json({ message: "Order number is required" });
  try {
    const rows = await dbQuery(
      `SELECT * FROM orders
        WHERE order_number = ?
          AND payment_status = 'Pending'
          AND payment_method IN ('Full Online', 'Partial COD')
        LIMIT 1`,
      [orderNumber]
    );
    const order = rows[0];
    if (!order) return res.status(404).json({ message: "Uncertain payment hold was not found" });
    const result = await resolveExpiredPaymentHold(order, {
      fetchPaymentPage: livePaymentPage(order.razorpay_order_id),
      finalize: (current, gateway) => finalizePayment({
        providerOrderId: current.razorpay_order_id,
        providerPaymentId: gateway.payment.id,
        amount: gateway.amount,
        payload: gateway.payment,
        eventType: "payment.captured",
      }),
      preserve: preserveCapturedPayment,
      recordUncertain: recordUncertainHold,
    });
    res.json({
      orderNumber,
      action: result.action,
      reason: result.reason,
      reconciliationRequired: result.action !== "finalize",
    });
  } catch (error) {
    res.status(500).json({ message: error.message || "Unable to recheck the payment hold" });
  }
}

async function preserveCapturedPayment(order, gateway) {
  const payments = gateway?.payments?.length ? gateway.payments : gateway?.payment ? [gateway.payment] : [];
  for (const payment of payments) {
    const paymentId = cleanString(payment?.id);
    if (!paymentId) continue;
    const existing = await dbQuery(
      `SELECT id FROM payment_transactions
        WHERE order_id = ? AND provider_payment_id = ?
        LIMIT 1`,
      [order.id, paymentId]
    );
    if (existing.length) continue;
    await dbQuery(
      `INSERT INTO payment_transactions
        (order_id, provider, provider_order_id, provider_payment_id, event_type, status, amount, payload_json)
       VALUES (?, 'Razorpay', ?, ?, 'payment.reconciliation', 'Received', ?, ?)`,
      [
        order.id,
        order.razorpay_order_id,
        paymentId,
        Number(payment.amount || 0) / 100,
        JSON.stringify(payment),
      ]
    );
  }
  return { preserved: true, reconciliationRequired: true };
}

async function runExpiryWork(deps) {
  const query = deps.query || dbQuery;
  const rows = await query(
    `SELECT *
       FROM orders
      WHERE payment_status = 'Pending'
        AND payment_method IN ('Full Online', 'Partial COD')
        AND payment_expires_at IS NOT NULL
        AND payment_expires_at <= NOW()
        AND stock_restored_at IS NULL
      LIMIT 100`
  );
  for (const row of rows) {
    await resolveExpiredPaymentHold(row, {
      fetchPaymentPage: deps.fetchPaymentPage || livePaymentPage(row.razorpay_order_id),
      pageSize: deps.pageSize,
      maxPages: deps.maxPages,
      reloadOrder: deps.reloadOrder,
      finalize: deps.finalize || (async (order, gateway) => finalizePayment({
        providerOrderId: order.razorpay_order_id,
        providerPaymentId: gateway.payment.id,
        amount: gateway.amount,
        payload: gateway.payment,
        eventType: "payment.captured",
      })),
      preserve: deps.preserve || preserveCapturedPayment,
      recordUncertain: deps.recordUncertain || recordUncertainHold,
    });
  }
  if (typeof deps.remind === "function") {
    await deps.remind();
  } else if (String(process.env.PAYMENT_REMINDER_ENABLED || "").toLowerCase() === "true") {
    await sendIncompletePaymentReminders().catch((error) => {
      console.error("Incomplete payment reminder failed:", error.message);
    });
  }
  return rows.length;
}

export async function expirePendingPayments(deps = {}) {
  if (typeof deps.acquireJob === "function") {
    let locked = false;
    try {
      locked = await deps.acquireJob() === true;
      if (!locked) return 0;
      return await runExpiryWork(deps);
    } finally {
      if (locked) await deps.releaseJob?.();
    }
  }
  const outcome = await withPaymentHoldLock(
    deps.openConnection || getConnection,
    () => runExpiryWork(deps),
    deps.connectionQuery || connectionQuery
  );
  return outcome.result;
}
