/**
 * Authorized RTO, return, inspection, refund, and stock-restoration operations.
 * Reuses F80 classifiers, return request storage, Razorpay transport, and the inventory ledger.
 * RTO or delivery status never restore stock or issue a refund.
 * Physical receipt and item-wise inspection are required first.
 * Refund and stock-restoration runtime gates stay default OFF.
 */

import { requestRazorpayOrder } from "./razorpay-checkout-transport.js";
import { classifyRto } from "./delhivery-returns.js";
import { refineRtoPhase } from "./delhivery-returns-operations-f80.js";
import {
  describeControlledReturnRefundGateClosure,
  evaluateReturnRefundExecutionGates,
  isReturnRefundExecutionEnabled,
} from "./delhivery-return-refund-execution-gate.js";
import {
  describeControlledReturnStockGateClosure,
  evaluateReturnStockExecutionGates,
  isReturnStockExecutionEnabled,
} from "./delhivery-return-stock-execution-gate.js";
import { requireInternalStockWrite } from "./inventory-internal-gates.js";
import { writePhysicalStock } from "./inventory-stock-write.js";
import { loadProductInventoryUom } from "./inventory-unit-config.js";
import { detectInventorySchema, SCHEMA_KIND } from "./inventory-schema-compat.js";

export const DELHIVERY_RETURN_PROTECTED_ORDER_NUMBER = "108";
export const DELHIVERY_RETURN_PROTECTED_AWB = "48351010003194";
export const DELHIVERY_RETURN_BLOCKED_ORDER_NUMBER = "106";
export const DELHIVERY_RETURN_PROTECTED_REQUEST_ID = 8;
export const RETURN_RESTORE_LOCATIONS = Object.freeze(["shop", "warehouse"]);

function clean(value) {
  return String(value ?? "").trim();
}

function money(value) {
  const amount = Number(value);
  if (!Number.isFinite(amount)) return 0;
  return Math.round(amount * 100) / 100;
}

function paise(value) {
  return Math.round(money(value) * 100);
}

function isMissingSchema(error) {
  const code = clean(error?.code);
  return code === "ER_NO_SUCH_TABLE" || code === "ER_BAD_FIELD_ERROR";
}

function isDuplicateKey(error) {
  return clean(error?.code) === "ER_DUP_ENTRY";
}

function isAmbiguousProviderError(error) {
  const code = clean(error?.code);
  const status = Number(error?.status || 0);
  if (code === "RAZORPAY_REQUEST_FAILED" && status >= 400 && status < 500) return false;
  return true;
}

export function returnOperationSafetyFlags() {
  return {
    refunded: false,
    stockRestored: false,
    razorpayRequested: false,
    inventoryWrite: false,
    automaticRefund: false,
    automaticStockRestoration: false,
  };
}

export function assertProtectedReturnMutation(input = {}) {
  const orderNumber = clean(input.orderNumber || input.order_number);
  const awb = clean(input.awb || input.awbNumber || input.awb_number);
  const returnRequestId = Number(input.returnRequestId || input.return_request_id || 0);
  if (orderNumber === DELHIVERY_RETURN_BLOCKED_ORDER_NUMBER) {
    return { ok: false, code: "ORDER_106_BLOCKED", message: "Order 106 remains independently blocked." };
  }
  if (orderNumber === DELHIVERY_RETURN_PROTECTED_ORDER_NUMBER || awb === DELHIVERY_RETURN_PROTECTED_AWB) {
    return { ok: false, code: "PROTECTED_LIVE_SHIPMENT", message: "Order 108 / AWB 48351010003194 remains on HOLD." };
  }
  if (returnRequestId === DELHIVERY_RETURN_PROTECTED_REQUEST_ID) {
    return { ok: false, code: "RETURN_REQUEST_8_PROTECTED", message: "Return request 8 remains unmodified." };
  }
  return { ok: true };
}

export function classifyInspectionQuantities(item = {}) {
  const expected = Number(item.expectedQuantity ?? item.expected_quantity ?? item.quantity);
  const received = Number(item.receivedQuantity ?? item.received_quantity ?? 0);
  const sellable = Number(item.sellableQuantity ?? item.sellable_quantity ?? 0);
  const damaged = Number(item.damagedQuantity ?? item.damaged_quantity ?? 0);
  const missing = Number(item.missingQuantity ?? item.missing_quantity ?? 0);
  if (![expected, received, sellable, damaged, missing].every((value) => Number.isInteger(value) && value >= 0)) {
    return { ok: false, code: "INSPECTION_QUANTITY_INVALID", message: "Inspection quantities must be whole numbers." };
  }
  if (expected < 1) {
    return { ok: false, code: "INSPECTION_EXPECTED_REQUIRED", message: "Expected quantity is required." };
  }
  if (received > expected) {
    return { ok: false, code: "INSPECTION_RECEIVED_EXCEEDS_EXPECTED", message: "Received quantity cannot exceed the expected quantity." };
  }
  if (sellable + damaged !== received) {
    return { ok: false, code: "INSPECTION_CLASSIFICATION_MISMATCH", message: "Sellable and damaged quantities must equal received quantity." };
  }
  if (received + missing !== expected) {
    return { ok: false, code: "INSPECTION_MISSING_MISMATCH", message: "Received plus missing quantity must equal expected quantity." };
  }
  return {
    ok: true,
    expectedQuantity: expected,
    receivedQuantity: received,
    sellableQuantity: sellable,
    damagedQuantity: damaged,
    missingQuantity: missing,
  };
}

export function summarizeInspectionItems(items = []) {
  const classified = [];
  for (const item of items) {
    const result = classifyInspectionQuantities(item);
    if (!result.ok) return result;
    classified.push({ ...item, ...result });
  }
  if (!classified.length) {
    return { ok: false, code: "INSPECTION_ITEMS_REQUIRED", message: "Item-wise inspection lines are required." };
  }
  const totals = classified.reduce((acc, item) => ({
    expectedQuantity: acc.expectedQuantity + item.expectedQuantity,
    receivedQuantity: acc.receivedQuantity + item.receivedQuantity,
    sellableQuantity: acc.sellableQuantity + item.sellableQuantity,
    damagedQuantity: acc.damagedQuantity + item.damagedQuantity,
    missingQuantity: acc.missingQuantity + item.missingQuantity,
  }), { expectedQuantity: 0, receivedQuantity: 0, sellableQuantity: 0, damagedQuantity: 0, missingQuantity: 0 });
  let outcome = "accepted";
  if (totals.receivedQuantity === 0) outcome = "rejected";
  else if (totals.damagedQuantity > 0 && totals.sellableQuantity === 0 && totals.missingQuantity === 0) outcome = "damaged";
  else if (totals.missingQuantity > 0 || totals.damagedQuantity > 0) outcome = "incomplete";
  return { ok: true, items: classified, totals, outcome };
}

export function verifiedCollectedAmounts(order = {}) {
  const paymentMethod = clean(order.paymentMethod || order.payment_method);
  const amountPaid = money(order.amountPaid ?? order.amount_paid);
  const codDue = money(order.codDue ?? order.cod_due);
  const totalAmount = money(order.totalAmount ?? order.total_amount);
  const paymentStatus = clean(order.paymentStatus || order.payment_status);
  const collectedCod = Boolean(order.codCollectedAt || order.cod_collected_at)
    || (paymentStatus === "Paid" && paymentMethod.includes("COD"));
  if (paymentMethod === "Full Online") {
    return { online: amountPaid, cod: 0, collectedCod: false };
  }
  if (paymentMethod === "Partial COD") {
    return { online: amountPaid, cod: collectedCod ? codDue : 0, collectedCod };
  }
  if (paymentMethod === "Full COD") {
    const collected = collectedCod ? money(amountPaid || totalAmount) : 0;
    return { online: 0, cod: collected, collectedCod };
  }
  return { online: 0, cod: 0, collectedCod: false };
}

export function calculateReturnRefund({
  order = {},
  items = [],
  inspectionItems = [],
  alreadyRefunded = 0,
  alreadyRefundedOnline = null,
  alreadyRefundedCod = null,
} = {}) {
  const paymentMethod = clean(order.paymentMethod || order.payment_method);
  const totalAmount = money(order.totalAmount ?? order.total_amount);
  const collected = verifiedCollectedAmounts(order);
  const priorOnline = alreadyRefundedOnline == null
    ? (paymentMethod === "Full COD" ? 0 : money(alreadyRefunded))
    : money(alreadyRefundedOnline);
  const priorCod = alreadyRefundedCod == null
    ? (paymentMethod === "Full Online" ? 0 : (paymentMethod === "Full COD" ? money(alreadyRefunded) : 0))
    : money(alreadyRefundedCod);
  const lines = [];
  let acceptedValue = 0;
  for (const inspection of inspectionItems) {
    const orderItem = items.find((item) => Number(item.id || item.orderItemId) === Number(inspection.orderItemId || inspection.order_item_id));
    if (!orderItem) {
      return { ok: false, code: "REFUND_ITEM_NOT_FOUND", message: "Inspection item does not belong to the order." };
    }
    const orderedQty = Number(orderItem.quantity);
    const sellable = Number(inspection.sellableQuantity ?? inspection.sellable_quantity ?? 0);
    if (!Number.isInteger(orderedQty) || orderedQty < 1 || !Number.isInteger(sellable) || sellable < 0 || sellable > orderedQty) {
      return { ok: false, code: "REFUND_QUANTITY_INVALID", message: "Refund quantity is invalid." };
    }
    const lineTotal = money(orderItem.lineTotal ?? orderItem.line_total ?? (Number(orderItem.price) * orderedQty));
    const lineRefund = money((lineTotal * sellable) / orderedQty);
    acceptedValue = money(acceptedValue + lineRefund);
    lines.push({
      orderItemId: Number(orderItem.id || orderItem.orderItemId),
      sellableQuantity: sellable,
      lineRefund,
    });
  }
  const remainingOnline = money(Math.max(0, collected.online - priorOnline));
  const remainingCod = money(Math.max(0, collected.cod - priorCod));
  let razorpayAmount = 0;
  let codAmount = 0;
  if (paymentMethod === "Full Online") {
    razorpayAmount = money(Math.min(acceptedValue, remainingOnline, totalAmount || remainingOnline));
  } else if (paymentMethod === "Partial COD") {
    razorpayAmount = money(Math.min(acceptedValue, remainingOnline));
    const leftover = money(Math.max(0, acceptedValue - razorpayAmount));
    codAmount = money(Math.min(leftover, remainingCod));
  } else if (paymentMethod === "Full COD") {
    codAmount = money(Math.min(acceptedValue, remainingCod));
  } else {
    return { ok: false, code: "REFUND_PAYMENT_METHOD_UNSUPPORTED", message: "Refunds support Full Online, Full COD, and Partial COD only." };
  }
  const eligibleAmount = money(razorpayAmount + codAmount);
  const alreadyRefundedTotal = money(priorOnline + priorCod);
  const refundKind = eligibleAmount <= 0
    ? "none"
    : (acceptedValue >= money(totalAmount) && alreadyRefundedTotal === 0 ? "full" : "partial");
  return {
    ok: true,
    paymentMethod,
    refundKind,
    acceptedValue,
    eligibleAmount,
    razorpayAmount,
    codAmount,
    alreadyRefunded: alreadyRefundedTotal,
    alreadyRefundedOnline: priorOnline,
    alreadyRefundedCod: priorCod,
    verifiedOnlineCollected: collected.online,
    verifiedCodCollected: collected.cod,
    lines,
    requiresRazorpay: razorpayAmount > 0,
    requiresCodRefund: codAmount > 0,
  };
}

export function evaluateReturnApproval({ request = {}, order = {}, nextStatus = "" } = {}) {
  const protectedCheck = assertProtectedReturnMutation({
    orderNumber: order.orderNumber || order.order_number,
    returnRequestId: request.id,
  });
  if (!protectedCheck.ok) return protectedCheck;
  const current = clean(request.status);
  const wanted = clean(nextStatus);
  const type = clean(request.request_type || request.requestType);
  if (!["Return", "Replacement"].includes(type)) {
    return { ok: false, code: "RETURN_TYPE_INVALID", message: "Return type must be Return or Replacement." };
  }
  if (current !== "Requested" || wanted !== "Approved") {
    return { ok: false, code: "RETURN_APPROVAL_TRANSITION_INVALID", message: "Only a Requested return or replacement can be approved." };
  }
  if (clean(order.orderStatus || order.order_status) !== "Delivered") {
    return { ok: false, code: "RETURN_ORDER_NOT_DELIVERED", message: "Only a delivered order can be approved for return or replacement." };
  }
  return { ok: true, requestType: type, nextStatus: "Approved" };
}

function resolveRestoreLocation(order = {}, requestedLocation = "") {
  const original = clean(order.fulfillment_stock_source || order.fulfillmentStockSource).toLowerCase();
  const requested = clean(requestedLocation).toLowerCase();
  if (RETURN_RESTORE_LOCATIONS.includes(original)) {
    if (requested && requested !== original) {
      return { ok: false, code: "RESTORE_LOCATION_MISMATCH", message: "Receipt and restoration must use the original Shop or Warehouse location." };
    }
    return { ok: true, location: original };
  }
  if (!RETURN_RESTORE_LOCATIONS.includes(requested)) {
    return { ok: false, code: "RESTORE_LOCATION_REQUIRED", message: "Shop or Warehouse receipt location is required." };
  }
  return { ok: true, location: requested };
}

async function loadReturnContext(query, { returnRequestId, orderId, orderNumber } = {}) {
  const requestRows = returnRequestId
    ? await query("SELECT * FROM return_requests WHERE id = ? LIMIT 1", [returnRequestId])
    : [];
  const request = requestRows[0] || null;
  const resolvedOrderId = Number(orderId || request?.order_id || 0);
  const orderRows = resolvedOrderId
    ? await query(
      `SELECT id, order_number, order_status, payment_method, payment_status, amount_paid, cod_due, total_amount,
              razorpay_payment_id, fulfillment_stock_source, delivered_at, cod_collected_at
         FROM orders WHERE id = ? LIMIT 1`,
      [resolvedOrderId]
    )
    : (orderNumber
      ? await query(
        `SELECT id, order_number, order_status, payment_method, payment_status, amount_paid, cod_due, total_amount,
                razorpay_payment_id, fulfillment_stock_source, delivered_at, cod_collected_at
           FROM orders WHERE order_number = ? LIMIT 1`,
        [orderNumber]
      )
      : []);
  const order = orderRows[0] || null;
  const items = order
    ? await query("SELECT id, product_id, variant_id, product_name, quantity, price, line_total FROM order_items WHERE order_id = ?", [order.id])
    : [];
  return { request, order, items };
}

async function loadPriorItemQuantities(query, orderId, { excludeInspectionId = 0 } = {}) {
  const inspected = await query(
    `SELECT i.order_item_id,
            COALESCE(SUM(i.received_quantity), 0) AS received_quantity,
            COALESCE(SUM(i.sellable_quantity), 0) AS sellable_quantity
       FROM delhivery_return_inspection_items i
       INNER JOIN delhivery_return_inspections h ON h.id = i.inspection_id
      WHERE h.order_id = ? AND h.id <> ?
      GROUP BY i.order_item_id`,
    [orderId, excludeInspectionId]
  );
  const restored = await query(
    `SELECT i.order_item_id, COALESCE(SUM(i.sellable_quantity), 0) AS restored_quantity
       FROM delhivery_return_inspection_items i
       INNER JOIN delhivery_return_stock_operations s ON s.inspection_id = i.inspection_id
      WHERE s.order_id = ? AND s.operation_status IN ('reserved', 'succeeded')
        AND s.inspection_id <> ?
      GROUP BY i.order_item_id`,
    [orderId, excludeInspectionId]
  );
  const refunded = await query(
    `SELECT i.order_item_id, COALESCE(SUM(i.sellable_quantity), 0) AS refunded_quantity
       FROM delhivery_return_inspection_items i
       INNER JOIN delhivery_return_refund_operations r ON r.inspection_id = i.inspection_id
      WHERE r.order_id = ? AND r.operation_status IN ('reserved', 'requested', 'reconciliation_required', 'succeeded')
      GROUP BY i.order_item_id`,
    [orderId]
  );
  const byItem = new Map();
  const ensure = (orderItemId) => {
    const id = Number(orderItemId);
    if (!byItem.has(id)) {
      byItem.set(id, { receivedQuantity: 0, sellableQuantity: 0, restoredQuantity: 0, refundedQuantity: 0 });
    }
    return byItem.get(id);
  };
  for (const row of inspected) {
    const current = ensure(row.order_item_id);
    current.receivedQuantity = Number(row.received_quantity || 0);
    current.sellableQuantity = Number(row.sellable_quantity || 0);
  }
  for (const row of restored) ensure(row.order_item_id).restoredQuantity = Number(row.restored_quantity || 0);
  for (const row of refunded) ensure(row.order_item_id).refundedQuantity = Number(row.refunded_quantity || 0);
  return byItem;
}

async function loadPriorRefundAmounts(query, orderId) {
  const rows = await query(
    `SELECT COALESCE(SUM(razorpay_amount), 0) AS online_refunded,
            COALESCE(SUM(cod_amount), 0) AS cod_refunded
       FROM delhivery_return_refund_operations
      WHERE order_id = ? AND operation_status IN ('reserved', 'requested', 'reconciliation_required', 'succeeded')`,
    [orderId]
  );
  return {
    online: money(rows[0]?.online_refunded || 0),
    cod: money(rows[0]?.cod_refunded || 0),
  };
}

async function lockOrderReturnRows(query, orderId) {
  await query("SELECT id FROM orders WHERE id = ? LIMIT 1 FOR UPDATE", [orderId]);
  await query("SELECT id FROM order_items WHERE order_id = ? FOR UPDATE", [orderId]);
}

async function runLockedOrderMutation(deps, orderId, work) {
  if (typeof deps.withTransaction === "function") {
    return deps.withTransaction(async (txQuery) => {
      await lockOrderReturnRows(txQuery, orderId);
      return work(txQuery);
    });
  }
  const query = deps.query;
  await lockOrderReturnRows(query, orderId);
  return work(query);
}

export function variantLevelStockPostingSupported() {
  return false;
}

export async function evaluateReturnStockIdentity(query, item = {}, deps = {}) {
  const variantId = Number(item.variant_id || item.variantId || 0);
  if (variantId > 0 && !variantLevelStockPostingSupported()) {
    return {
      ok: false,
      code: "VARIANT_STOCK_POSTING_UNSUPPORTED",
      message: "Variant-level stock restoration is blocked until a compatible stock identity model exists.",
    };
  }
  const productId = Number(item.product_id || item.productId || 0);
  if (!productId) {
    return { ok: false, code: "RESTORE_PRODUCT_REQUIRED", message: "A verified product identity is required before stock restoration." };
  }
  const loadUom = deps.loadProductInventoryUom || loadProductInventoryUom;
  let productUom;
  try {
    productUom = await loadUom(query, productId);
  } catch {
    return { ok: false, code: "UNIT_IDENTITY_UNSUPPORTED", message: "Verified unit identity is required before stock restoration." };
  }
  if (!productUom || productUom.blocked) {
    return { ok: false, code: "UNIT_IDENTITY_UNSUPPORTED", message: "Verified unit identity is required before stock restoration." };
  }
  if (!deps.loadProductInventoryUom) {
    let detection;
    try {
      detection = await detectInventorySchema(query);
    } catch {
      return { ok: false, code: "UNIT_IDENTITY_UNSUPPORTED", message: "Verified unit identity is required before stock restoration." };
    }
    if (detection?.kind === SCHEMA_KIND.STEP43) {
      return { ok: true, productUom };
    }
    if (detection?.kind !== SCHEMA_KIND.HISTORICAL || !clean(productUom.uom)) {
      return { ok: false, code: "UNIT_IDENTITY_UNSUPPORTED", message: "Verified unit identity is required before stock restoration." };
    }
  } else if (!clean(productUom.uom) && clean(productUom.source) !== "step43_item_map") {
    return { ok: false, code: "UNIT_IDENTITY_UNSUPPORTED", message: "Verified unit identity is required before stock restoration." };
  }
  return { ok: true, productUom };
}

function refundComponentsComplete(operation = {}) {
  const razorpayRequired = money(operation.razorpay_amount) > 0;
  const codRequired = money(operation.cod_amount) > 0;
  const razorpayDone = !razorpayRequired || clean(operation.razorpay_component_status) === "succeeded";
  const codDone = !codRequired || (
    clean(operation.cod_component_status) === "succeeded" && Boolean(clean(operation.cod_payout_reference))
  );
  return razorpayDone && codDone;
}

export async function approveReturnOrReplacement(input = {}, deps = {}) {
  const query = deps.query;
  if (input.confirm !== true) {
    return { ok: false, code: "RETURN_CONFIRMATION_REQUIRED", ...returnOperationSafetyFlags() };
  }
  if (!(Number(deps.adminId) > 0)) {
    return { ok: false, code: "ADMIN_UNAUTHORIZED", ...returnOperationSafetyFlags() };
  }
  try {
    const context = await loadReturnContext(query, { returnRequestId: Number(input.returnRequestId) });
    if (!context.request) return { ok: false, code: "RETURN_NOT_FOUND", ...returnOperationSafetyFlags() };
    const decision = evaluateReturnApproval({
      request: context.request,
      order: context.order || {},
      nextStatus: "Approved",
    });
    if (!decision.ok) return { ...decision, ...returnOperationSafetyFlags() };
    await query("UPDATE return_requests SET status = ? WHERE id = ? AND status = 'Requested'", ["Approved", context.request.id]);
    await query(
      "INSERT INTO return_request_history (request_id, status, internal_remarks, changed_by) VALUES (?, 'Approved', ?, ?)",
      [context.request.id, clean(input.reason) || "Authorized approval", clean(deps.adminEmail) || "Admin"]
    );
    return {
      ok: true,
      returnRequestId: context.request.id,
      status: "Approved",
      requestType: decision.requestType,
      ...returnOperationSafetyFlags(),
    };
  } catch (error) {
    if (isMissingSchema(error)) return { ok: false, code: "RETURN_SCHEMA_MISSING", ...returnOperationSafetyFlags() };
    throw error;
  }
}

export async function reconcileRtoFromStoredTracking(input = {}, deps = {}) {
  const query = deps.query;
  const shipmentId = Number(input.shipmentId);
  if (!(Number(deps.adminId) > 0) && deps.systemReconcile !== true) {
    return { ok: false, code: "ADMIN_UNAUTHORIZED", stockRestored: false, refunded: false };
  }
  try {
    const shipments = await query(
      `SELECT s.id, s.order_id, s.order_number, s.awb_number, s.booking_status, s.provider_status, s.shipment_type
         FROM delhivery_shipments s WHERE s.id = ? LIMIT 1`,
      [shipmentId]
    );
    const shipment = shipments[0];
    if (!shipment) return { ok: false, code: "SHIPMENT_NOT_FOUND", stockRestored: false, refunded: false };
    const protectedCheck = assertProtectedReturnMutation({
      orderNumber: shipment.order_number,
      awb: shipment.awb_number,
    });
    if (!protectedCheck.ok) return { ...protectedCheck, stockRestored: false, refunded: false };
    const events = await query(
      `SELECT raw_status, status_type, scanned_at
         FROM delhivery_tracking_events WHERE awb_number = ? ORDER BY scanned_at DESC, id DESC LIMIT 1`,
      [shipment.awb_number]
    );
    const latest = events[0] || {};
    const tracking = {
      statusType: latest.status_type || shipment.provider_status,
      rawStatus: latest.raw_status || "",
      returnedDate: /rto delivered|returned to origin|dto delivered/i.test(clean(latest.raw_status)) ? latest.scanned_at : "",
    };
    const phase = refineRtoPhase(tracking);
    const classified = classifyRto(tracking);
    if (phase.phase === "not_rto" && classified.phase === "not_rto") {
      return {
        ok: true,
        phase: "not_rto",
        persisted: false,
        inspectionRequired: false,
        stockRestored: false,
        refunded: false,
      };
    }
    const inspectionRequired = phase.phase === "rto_delivered" || classified.phase === "rto_delivered_to_origin";
    await query(
      `INSERT INTO delhivery_rto_records
        (shipment_id, order_number, awb_number, phase, provider_status, returned_date, reconciliation_status, inspection_required)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         shipment_id = VALUES(shipment_id),
         order_number = VALUES(order_number),
         phase = VALUES(phase),
         provider_status = VALUES(provider_status),
         returned_date = VALUES(returned_date),
         reconciliation_status = VALUES(reconciliation_status),
         inspection_required = VALUES(inspection_required)`,
      [
        shipment.id,
        shipment.order_number,
        shipment.awb_number,
        phase.phase,
        clean(latest.raw_status || shipment.provider_status),
        tracking.returnedDate || null,
        inspectionRequired ? "awaiting_physical_receipt" : "in_transit",
        inspectionRequired ? 1 : 0,
      ]
    );
    return {
      ok: true,
      phase: phase.phase,
      persisted: true,
      inspectionRequired,
      customerDelivery: false,
      stockRestored: false,
      refunded: false,
    };
  } catch (error) {
    if (isMissingSchema(error)) return { ok: false, code: "RTO_SCHEMA_MISSING", stockRestored: false, refunded: false };
    throw error;
  }
}

export async function recordPhysicalReturnReceipt(input = {}, deps = {}) {
  const query = deps.query;
  if (input.confirm !== true) return { ok: false, code: "RECEIPT_CONFIRMATION_REQUIRED", ...returnOperationSafetyFlags() };
  if (input.physicalReceived !== true) {
    return { ok: false, code: "PHYSICAL_RECEIPT_REQUIRED", message: "Physical return receipt must be verified.", ...returnOperationSafetyFlags() };
  }
  if (!(Number(deps.adminId) > 0)) return { ok: false, code: "ADMIN_UNAUTHORIZED", ...returnOperationSafetyFlags() };
  try {
    let rtoRecordId = Number(input.rtoRecordId) || 0;
    let returnRequestId = Number(input.returnRequestId) || 0;
    let orderId = Number(input.orderId) || 0;
    let rto = null;
    if (!rtoRecordId && !returnRequestId) {
      return { ok: false, code: "RETURN_IDENTITY_REQUIRED", message: "A return request or RTO record is required.", ...returnOperationSafetyFlags() };
    }
    if (rtoRecordId) {
      const rtoRows = await query("SELECT * FROM delhivery_rto_records WHERE id = ? LIMIT 1", [rtoRecordId]);
      rto = rtoRows[0];
      if (!rto) return { ok: false, code: "RTO_NOT_FOUND", ...returnOperationSafetyFlags() };
      const rtoProtected = assertProtectedReturnMutation({
        orderNumber: rto.order_number,
        awb: rto.awb_number,
      });
      if (!rtoProtected.ok) return { ...rtoProtected, ...returnOperationSafetyFlags() };
      if (Number(rto.inspection_required) !== 1 && clean(rto.phase) !== "rto_delivered") {
        return { ok: false, code: "RTO_RECEIPT_NOT_READY", message: "Physical RTO receipt requires origin delivery.", ...returnOperationSafetyFlags() };
      }
      if (!orderId && rto.order_number) {
        const orderRows = await query("SELECT id FROM orders WHERE order_number = ? LIMIT 1", [rto.order_number]);
        orderId = Number(orderRows[0]?.id || 0);
      }
    }
    const context = await loadReturnContext(query, {
      returnRequestId,
      orderId,
    });
    const protectedCheck = assertProtectedReturnMutation({
      orderNumber: context.order?.order_number,
      returnRequestId: context.request?.id || returnRequestId,
    });
    if (!protectedCheck.ok) return { ...protectedCheck, ...returnOperationSafetyFlags() };
    if (!context.order) return { ok: false, code: "ORDER_NOT_FOUND", ...returnOperationSafetyFlags() };
    if (rto && clean(rto.order_number) && clean(rto.order_number) !== clean(context.order.order_number)) {
      return { ok: false, code: "RTO_ORDER_MISMATCH", message: "RTO record does not belong to this order.", ...returnOperationSafetyFlags() };
    }
    if (context.request && rto && Number(context.request.order_id) !== Number(context.order.id)) {
      return { ok: false, code: "RETURN_ORDER_MISMATCH", message: "Return request does not belong to this order.", ...returnOperationSafetyFlags() };
    }
    if (context.request && !["Approved", "Return Scheduled", "Pickup Scheduled", "Picked Up"].includes(clean(context.request.status))) {
      return { ok: false, code: "RETURN_NOT_APPROVED", message: "Physical receipt requires an approved return or replacement.", ...returnOperationSafetyFlags() };
    }
    const locationDecision = resolveRestoreLocation(context.order, input.restoreLocation);
    if (!locationDecision.ok) return { ...locationDecision, ...returnOperationSafetyFlags() };
    const existing = await query(
      `SELECT id, physical_received FROM delhivery_return_inspections
        WHERE physical_received = 1
          AND (
            (return_request_id <=> ? AND order_id = ?)
            OR (rto_record_id <=> ? AND ? > 0)
          )
        ORDER BY id DESC LIMIT 1`,
      [context.request?.id || null, context.order.id, rtoRecordId || null, rtoRecordId]
    );
    if (existing[0]?.physical_received) {
      return { ok: false, code: "RECEIPT_DUPLICATE", inspectionId: existing[0].id, ...returnOperationSafetyFlags() };
    }
    try {
      const result = await query(
        `INSERT INTO delhivery_return_inspections
          (return_request_id, order_id, rto_record_id, physical_received, received_at, inspection_status, restore_location, created_by)
         VALUES (?, ?, ?, 1, NOW(), 'received', ?, ?)`,
        [context.request?.id || null, context.order.id, rtoRecordId || null, locationDecision.location, deps.adminId]
      );
      return {
        ok: true,
        inspectionId: result.insertId,
        physicalReceived: true,
        restoreLocation: locationDecision.location,
        inspectionComplete: false,
        ...returnOperationSafetyFlags(),
      };
    } catch (error) {
      if (isDuplicateKey(error)) return { ok: false, code: "RECEIPT_DUPLICATE", ...returnOperationSafetyFlags() };
      throw error;
    }
  } catch (error) {
    if (isMissingSchema(error)) return { ok: false, code: "INSPECTION_SCHEMA_MISSING", ...returnOperationSafetyFlags() };
    throw error;
  }
}

export async function persistItemWiseInspection(input = {}, deps = {}) {
  const query = deps.query;
  if (input.confirm !== true) return { ok: false, code: "INSPECTION_CONFIRMATION_REQUIRED", ...returnOperationSafetyFlags() };
  if (!(Number(deps.adminId) > 0)) return { ok: false, code: "ADMIN_UNAUTHORIZED", ...returnOperationSafetyFlags() };
  const summary = summarizeInspectionItems(input.items || []);
  if (!summary.ok) return { ...summary, ...returnOperationSafetyFlags() };
  try {
    const inspections = await query("SELECT * FROM delhivery_return_inspections WHERE id = ? LIMIT 1", [Number(input.inspectionId)]);
    const inspection = inspections[0];
    if (!inspection) return { ok: false, code: "INSPECTION_NOT_FOUND", ...returnOperationSafetyFlags() };
    if (Number(inspection.physical_received) !== 1) {
      return { ok: false, code: "PHYSICAL_RECEIPT_REQUIRED", ...returnOperationSafetyFlags() };
    }
    const orderRows = await query("SELECT id, order_number, fulfillment_stock_source FROM orders WHERE id = ? LIMIT 1", [inspection.order_id]);
    const protectedCheck = assertProtectedReturnMutation({
      orderNumber: orderRows[0]?.order_number,
      returnRequestId: inspection.return_request_id,
    });
    if (!protectedCheck.ok) return { ...protectedCheck, ...returnOperationSafetyFlags() };
    if (inspection.rto_record_id) {
      const rtoRows = await query("SELECT id, order_number, awb_number FROM delhivery_rto_records WHERE id = ? LIMIT 1", [inspection.rto_record_id]);
      if (!rtoRows[0] || clean(rtoRows[0].order_number) !== clean(orderRows[0]?.order_number)) {
        return { ok: false, code: "RTO_ORDER_MISMATCH", ...returnOperationSafetyFlags() };
      }
    }
    const locationDecision = resolveRestoreLocation(orderRows[0] || {}, inspection.restore_location);
    if (!locationDecision.ok) return { ...locationDecision, ...returnOperationSafetyFlags() };
    if (clean(inspection.inspection_status) !== "received") {
      return { ok: false, code: "INSPECTION_DUPLICATE", ...returnOperationSafetyFlags() };
    }
    return runLockedOrderMutation(deps, inspection.order_id, async (lockedQuery) => {
      const lockedInspections = await lockedQuery("SELECT * FROM delhivery_return_inspections WHERE id = ? LIMIT 1 FOR UPDATE", [inspection.id]);
      const lockedInspection = lockedInspections[0];
      if (!lockedInspection || clean(lockedInspection.inspection_status) !== "received") {
        return { ok: false, code: "INSPECTION_DUPLICATE", ...returnOperationSafetyFlags() };
      }
      const orderItems = await lockedQuery(
        "SELECT id, product_id, variant_id, quantity FROM order_items WHERE order_id = ?",
        [inspection.order_id]
      );
      const prior = await loadPriorItemQuantities(lockedQuery, inspection.order_id, { excludeInspectionId: inspection.id });
      const boundItems = [];
      for (const item of summary.items) {
        const orderItemId = Number(item.orderItemId || item.order_item_id);
        const orderItem = orderItems.find((row) => Number(row.id) === orderItemId);
        if (!orderItem) {
          return { ok: false, code: "INSPECTION_ITEM_NOT_FOUND", message: "Inspection item does not belong to the order.", ...returnOperationSafetyFlags() };
        }
        const submittedProductId = Number(item.productId || item.product_id || 0);
        const submittedVariantId = Number(item.variantId || item.variant_id || 0);
        if (submittedProductId && submittedProductId !== Number(orderItem.product_id)) {
          return { ok: false, code: "INSPECTION_PRODUCT_MISMATCH", message: "Inspection product does not match the ordered product.", ...returnOperationSafetyFlags() };
        }
        if (submittedVariantId && submittedVariantId !== Number(orderItem.variant_id || 0)) {
          return { ok: false, code: "INSPECTION_VARIANT_MISMATCH", message: "Inspection variant does not match the ordered variant.", ...returnOperationSafetyFlags() };
        }
        const remaining = Number(orderItem.quantity) - Number(prior.get(orderItemId)?.receivedQuantity || 0);
        if (remaining < 1) {
          return { ok: false, code: "INSPECTION_QUANTITY_EXHAUSTED", message: "This order item has no remaining returnable quantity.", ...returnOperationSafetyFlags() };
        }
        if (Number(item.expectedQuantity) !== remaining) {
          return { ok: false, code: "INSPECTION_EXPECTED_MISMATCH", message: "Expected quantity must match the remaining ordered quantity.", ...returnOperationSafetyFlags() };
        }
        if (Number(item.receivedQuantity) > remaining || Number(item.sellableQuantity) > remaining) {
          return { ok: false, code: "INSPECTION_QUANTITY_EXCEEDS_ORDER", message: "Inspected quantity cannot exceed the remaining ordered quantity.", ...returnOperationSafetyFlags() };
        }
        boundItems.push({
          ...item,
          orderItemId,
          productId: orderItem.product_id,
          variantId: orderItem.variant_id || null,
        });
      }
      const claimed = await lockedQuery(
        `UPDATE delhivery_return_inspections
            SET inspection_status = 'inspecting'
          WHERE id = ? AND inspection_status = 'received' AND physical_received = 1`,
        [inspection.id]
      );
      if (!Number(claimed?.affectedRows)) {
        return { ok: false, code: "INSPECTION_DUPLICATE", ...returnOperationSafetyFlags() };
      }
      try {
        for (const item of boundItems) {
          await lockedQuery(
            `INSERT INTO delhivery_return_inspection_items
              (inspection_id, order_item_id, product_id, variant_id, expected_quantity, received_quantity, sellable_quantity, damaged_quantity, missing_quantity)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
              inspection.id,
              item.orderItemId,
              item.productId || null,
              item.variantId || null,
              item.expectedQuantity,
              item.receivedQuantity,
              item.sellableQuantity,
              item.damagedQuantity,
              item.missingQuantity,
            ]
          );
        }
      } catch (error) {
        if (isDuplicateKey(error)) return { ok: false, code: "INSPECTION_DUPLICATE", ...returnOperationSafetyFlags() };
        throw error;
      }
      await lockedQuery(
        `UPDATE delhivery_return_inspections
            SET inspection_status = ?, sellable_quantity = ?, damaged_quantity = ?, missing_quantity = ?
          WHERE id = ? AND inspection_status = 'inspecting'`,
        [summary.outcome, summary.totals.sellableQuantity, summary.totals.damagedQuantity, summary.totals.missingQuantity, inspection.id]
      );
      return {
        ok: true,
        inspectionId: inspection.id,
        outcome: summary.outcome,
        totals: summary.totals,
        inspectionComplete: true,
        refundEligible: summary.totals.sellableQuantity > 0,
        stockRestoreEligible: summary.totals.sellableQuantity > 0,
        ...returnOperationSafetyFlags(),
      };
    });
  } catch (error) {
    if (isDuplicateKey(error)) return { ok: false, code: "INSPECTION_DUPLICATE", ...returnOperationSafetyFlags() };
    if (isMissingSchema(error)) return { ok: false, code: "INSPECTION_SCHEMA_MISSING", ...returnOperationSafetyFlags() };
    throw error;
  }
}

async function loadCompletedInspection(query, inspectionId) {
  const inspections = await query("SELECT * FROM delhivery_return_inspections WHERE id = ? LIMIT 1", [inspectionId]);
  const inspection = inspections[0];
  if (!inspection) return { ok: false, code: "INSPECTION_NOT_FOUND" };
  if (Number(inspection.physical_received) !== 1) return { ok: false, code: "PHYSICAL_RECEIPT_REQUIRED" };
  if (!["accepted", "damaged", "incomplete", "rejected"].includes(clean(inspection.inspection_status))) {
    return { ok: false, code: "INSPECTION_REQUIRED" };
  }
  const items = await query("SELECT * FROM delhivery_return_inspection_items WHERE inspection_id = ?", [inspectionId]);
  return { ok: true, inspection, items };
}

async function verifyInspectionIdentity(query, inspection, items) {
  const orderItems = await query(
    "SELECT id, product_id, variant_id, quantity FROM order_items WHERE order_id = ?",
    [inspection.order_id]
  );
  for (const item of items) {
    const orderItem = orderItems.find((row) => Number(row.id) === Number(item.order_item_id));
    if (!orderItem) {
      return { ok: false, code: "INSPECTION_ITEM_NOT_FOUND", message: "Inspection item does not belong to the order." };
    }
    if (Number(item.product_id || 0) !== Number(orderItem.product_id || 0)) {
      return { ok: false, code: "INSPECTION_PRODUCT_MISMATCH", message: "Inspection product does not match the ordered product." };
    }
    if (Number(item.variant_id || 0) !== Number(orderItem.variant_id || 0)) {
      return { ok: false, code: "INSPECTION_VARIANT_MISMATCH", message: "Inspection variant does not match the ordered variant." };
    }
  }
  return { ok: true, orderItems };
}

export async function restoreInspectedSellableStock(input = {}, deps = {}) {
  const query = deps.query;
  const env = deps.env || process.env;
  const writeStock = deps.writePhysicalStock || writePhysicalStock;
  if (input.confirm !== true) return { ok: false, code: "RESTORE_CONFIRMATION_REQUIRED", ...returnOperationSafetyFlags() };
  if (!(Number(deps.adminId) > 0)) return { ok: false, code: "ADMIN_UNAUTHORIZED", ...returnOperationSafetyFlags() };
  try {
    const loaded = await loadCompletedInspection(query, Number(input.inspectionId));
    if (!loaded.ok) return { ...loaded, ...returnOperationSafetyFlags() };
    const orderRows = await query(
      "SELECT id, order_number, fulfillment_stock_source FROM orders WHERE id = ? LIMIT 1",
      [loaded.inspection.order_id]
    );
    const order = orderRows[0];
    const protectedCheck = assertProtectedReturnMutation({
      orderNumber: order?.order_number,
      returnRequestId: loaded.inspection.return_request_id,
    });
    if (!protectedCheck.ok) return { ...protectedCheck, ...returnOperationSafetyFlags() };
    const identity = await verifyInspectionIdentity(query, loaded.inspection, loaded.items);
    if (!identity.ok) return { ...identity, ...returnOperationSafetyFlags() };
    const locationDecision = resolveRestoreLocation(order || {}, loaded.inspection.restore_location);
    if (!locationDecision.ok) return { ...locationDecision, ...returnOperationSafetyFlags() };
    const location = locationDecision.location;
    if (input.restoreLocation && clean(input.restoreLocation).toLowerCase() !== location) {
      return { ok: false, code: "RESTORE_LOCATION_MISMATCH", message: "Stock must be restored to the original Shop or Warehouse receipt location.", ...returnOperationSafetyFlags() };
    }
    const sellableItems = loaded.items.filter((item) => Number(item.sellable_quantity) > 0);
    if (!sellableItems.length) {
      return { ok: false, code: "NO_SELLABLE_QUANTITY", message: "Damaged or missing quantities are not restored.", ...returnOperationSafetyFlags() };
    }
    for (const item of sellableItems) {
      const identityCheck = await evaluateReturnStockIdentity(query, item, deps);
      if (!identityCheck.ok) return { ...identityCheck, ...returnOperationSafetyFlags() };
    }
    const reservation = await runLockedOrderMutation(deps, loaded.inspection.order_id, async (lockedQuery) => {
      const prior = await loadPriorItemQuantities(lockedQuery, loaded.inspection.order_id, { excludeInspectionId: loaded.inspection.id });
      for (const item of sellableItems) {
        const orderItem = identity.orderItems.find((row) => Number(row.id) === Number(item.order_item_id));
        const alreadyRestored = Number(prior.get(Number(item.order_item_id))?.restoredQuantity || 0);
        if (alreadyRestored + Number(item.sellable_quantity) > Number(orderItem.quantity)) {
          return { ok: false, code: "RESTORE_QUANTITY_EXCEEDS_ORDER", message: "Restored quantity cannot exceed the ordered quantity.", ...returnOperationSafetyFlags() };
        }
      }
      if (!isReturnStockExecutionEnabled(env)) {
        return {
          ok: false,
          code: "STOCK_RESTORE_EXECUTION_DISABLED",
          reserved: false,
          restoreLocation: location,
          gates: evaluateReturnStockExecutionGates({ env }),
          gateClosure: describeControlledReturnStockGateClosure(),
          ...returnOperationSafetyFlags(),
        };
      }
      const existingOps = await lockedQuery(
        `SELECT id, operation_status, posted_quantity FROM delhivery_return_stock_operations
          WHERE inspection_id = ? ORDER BY id DESC LIMIT 1`,
        [loaded.inspection.id]
      );
      const existing = existingOps[0];
      if (existing && clean(existing.operation_status) === "succeeded") {
        return { ok: false, code: "STOCK_RESTORE_DUPLICATE", ...returnOperationSafetyFlags() };
      }
      if (!existing || clean(existing.operation_status) !== "reserved") {
        try {
          await lockedQuery(
            `INSERT INTO delhivery_return_stock_operations
              (inspection_id, return_request_id, order_id, restore_location, sellable_quantity, posted_quantity, operation_status, created_by)
             VALUES (?, ?, ?, ?, ?, 0, 'reserved', ?)`,
            [
              loaded.inspection.id,
              loaded.inspection.return_request_id,
              loaded.inspection.order_id,
              location,
              sellableItems.reduce((sum, item) => sum + Number(item.sellable_quantity), 0),
              deps.adminId,
            ]
          );
        } catch (error) {
          if (isDuplicateKey(error)) return { ok: false, code: "STOCK_RESTORE_DUPLICATE", ...returnOperationSafetyFlags() };
          throw error;
        }
      }
      return { ok: true, reserved: true };
    });
    if (!reservation.ok) return reservation;
    requireInternalStockWrite("adjustment", env);
    const posted = [];
    let postedQuantity = 0;
    try {
      for (const item of sellableItems) {
        const result = await writeStock(query, {
          productId: item.product_id,
          variantId: item.variant_id || undefined,
          bucket: location,
          mode: "delta",
          action: "increase",
          quantity: Number(item.sellable_quantity),
          reason: "return_inspection_restore",
          requestId: `return-restore:${loaded.inspection.id}:${item.order_item_id}`,
          actorId: deps.adminId,
          actor: clean(deps.adminEmail) || "Admin",
        });
        posted.push(result);
        postedQuantity += Number(item.sellable_quantity);
        await query(
          `UPDATE delhivery_return_stock_operations
              SET posted_quantity = ?
            WHERE inspection_id = ? AND operation_status = 'reserved'`,
          [postedQuantity, loaded.inspection.id]
        );
      }
    } catch (error) {
      await query(
        `UPDATE delhivery_return_stock_operations
            SET error_code = ?, posted_quantity = ?
          WHERE inspection_id = ? AND operation_status = 'reserved'`,
        ["STOCK_WRITE_PARTIAL", postedQuantity, loaded.inspection.id]
      );
      if (error?.status === 409) {
        return { ok: false, code: "STOCK_WRITE_GATE_CLOSED", message: error.message, postedQuantity, ...returnOperationSafetyFlags() };
      }
      return {
        ok: false,
        code: "STOCK_WRITE_PARTIAL",
        message: "Stock restoration stopped after a partial write. Resume uses the same posting identities.",
        postedQuantity,
        reserved: true,
        ...returnOperationSafetyFlags(),
      };
    }
    await query(
      `UPDATE delhivery_return_stock_operations
          SET operation_status = 'succeeded', ledger_identity = ?, posted_quantity = ?, error_code = NULL
        WHERE inspection_id = ? AND operation_status = 'reserved'`,
      [posted[0]?.postingIdentity || `return-restore:${loaded.inspection.id}`, postedQuantity, loaded.inspection.id]
    );
    return {
      ok: true,
      stockRestored: true,
      inventoryWrite: true,
      restoreLocation: location,
      posted,
      refunded: false,
    };
  } catch (error) {
    if (isMissingSchema(error)) return { ok: false, code: "STOCK_SCHEMA_MISSING", ...returnOperationSafetyFlags() };
    if (error?.status === 409) return { ok: false, code: "STOCK_WRITE_GATE_CLOSED", message: error.message, ...returnOperationSafetyFlags() };
    throw error;
  }
}

async function requestRazorpayRefund({ paymentId, amountPaise, fetchImpl, keyId, keySecret }) {
  return requestRazorpayOrder({
    fetchImpl,
    path: `/payments/${encodeURIComponent(paymentId)}/refund`,
    method: "POST",
    body: JSON.stringify({ amount: amountPaise }),
    keyId,
    keySecret,
  });
}

async function listRazorpayPaymentRefunds({ paymentId, fetchImpl, keyId, keySecret }) {
  return requestRazorpayOrder({
    fetchImpl,
    path: `/payments/${encodeURIComponent(paymentId)}/refunds`,
    method: "GET",
    keyId,
    keySecret,
  });
}

export async function executeAuthorizedReturnRefund(input = {}, deps = {}) {
  const query = deps.query;
  const env = deps.env || process.env;
  if (input.confirm !== true) return { ok: false, code: "REFUND_CONFIRMATION_REQUIRED", ...returnOperationSafetyFlags() };
  if (!(Number(deps.adminId) > 0)) return { ok: false, code: "ADMIN_UNAUTHORIZED", ...returnOperationSafetyFlags() };
  try {
    const loaded = await loadCompletedInspection(query, Number(input.inspectionId));
    if (!loaded.ok) return { ...loaded, ...returnOperationSafetyFlags() };
    const context = await loadReturnContext(query, {
      returnRequestId: loaded.inspection.return_request_id,
      orderId: loaded.inspection.order_id,
    });
    const protectedCheck = assertProtectedReturnMutation({
      orderNumber: context.order?.order_number,
      returnRequestId: loaded.inspection.return_request_id,
    });
    if (!protectedCheck.ok) return { ...protectedCheck, ...returnOperationSafetyFlags() };
    const identity = await verifyInspectionIdentity(query, loaded.inspection, loaded.items);
    if (!identity.ok) return { ...identity, ...returnOperationSafetyFlags() };
    const reservation = await runLockedOrderMutation(deps, context.order.id, async (lockedQuery) => {
      const activeRefunds = await lockedQuery(
        `SELECT id, operation_status FROM delhivery_return_refund_operations
          WHERE inspection_id = ? AND operation_status IN ('reserved', 'requested', 'reconciliation_required', 'succeeded')
          ORDER BY id DESC LIMIT 1`,
        [loaded.inspection.id]
      );
      if (activeRefunds[0] && isReturnRefundExecutionEnabled(env)) {
        return { ok: false, code: "REFUND_DUPLICATE", operationId: activeRefunds[0].id, ...returnOperationSafetyFlags() };
      }
      const priorItems = await loadPriorItemQuantities(lockedQuery, context.order.id, { excludeInspectionId: loaded.inspection.id });
      for (const item of loaded.items) {
        const orderItem = identity.orderItems.find((row) => Number(row.id) === Number(item.order_item_id));
        const alreadyRefundedQty = Number(priorItems.get(Number(item.order_item_id))?.refundedQuantity || 0);
        if (alreadyRefundedQty + Number(item.sellable_quantity || 0) > Number(orderItem.quantity)) {
          return { ok: false, code: "REFUND_QUANTITY_EXCEEDS_ORDER", message: "Refunded quantity cannot exceed the ordered quantity.", ...returnOperationSafetyFlags() };
        }
      }
      const prior = await loadPriorRefundAmounts(lockedQuery, context.order.id);
      const calculation = calculateReturnRefund({
        order: context.order,
        items: context.items,
        inspectionItems: loaded.items,
        alreadyRefundedOnline: prior.online,
        alreadyRefundedCod: prior.cod,
      });
      if (!calculation.ok) return { ...calculation, ...returnOperationSafetyFlags() };
      if (calculation.eligibleAmount <= 0) {
        return { ok: false, code: "REFUND_NOT_ELIGIBLE", calculation, ...returnOperationSafetyFlags() };
      }
      if (!isReturnRefundExecutionEnabled(env)) {
        return {
          ok: false,
          code: "REFUND_EXECUTION_DISABLED",
          reserved: false,
          calculation,
          gates: evaluateReturnRefundExecutionGates({ env }),
          gateClosure: describeControlledReturnRefundGateClosure(),
          ...returnOperationSafetyFlags(),
        };
      }
      try {
        const inserted = await lockedQuery(
          `INSERT INTO delhivery_return_refund_operations
            (return_request_id, inspection_id, order_id, order_number, payment_method, refund_kind,
             eligible_amount, razorpay_amount, cod_amount, operation_status, razorpay_component_status, cod_component_status, created_by)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?, ?)`,
          [
            loaded.inspection.return_request_id,
            loaded.inspection.id,
            context.order.id,
            context.order.order_number,
            calculation.paymentMethod,
            calculation.refundKind,
            calculation.eligibleAmount,
            calculation.razorpayAmount,
            calculation.codAmount,
            calculation.requiresRazorpay ? "reserved" : "not_required",
            calculation.requiresCodRefund ? "reserved" : "not_required",
            deps.adminId,
          ]
        );
        return { ok: true, reserved: true, operationId: inserted.insertId, calculation };
      } catch (error) {
        if (isDuplicateKey(error)) return { ok: false, code: "REFUND_DUPLICATE", ...returnOperationSafetyFlags() };
        throw error;
      }
    });
    if (!reservation.ok) return reservation;
    const calculation = reservation.calculation;
    let operationId = reservation.operationId;
    let providerReference = "";
    if (calculation.requiresRazorpay) {
      const paymentId = clean(context.order.razorpay_payment_id);
      if (!paymentId) {
        await query(
          "UPDATE delhivery_return_refund_operations SET operation_status = 'failed', razorpay_component_status = 'failed', error_code = ? WHERE id = ?",
          ["RAZORPAY_PAYMENT_ID_MISSING", operationId]
        );
        return { ok: false, code: "RAZORPAY_PAYMENT_ID_MISSING", operationId, ...returnOperationSafetyFlags() };
      }
      try {
        const refund = await requestRazorpayRefund({
          paymentId,
          amountPaise: paise(calculation.razorpayAmount),
          fetchImpl: deps.fetchImpl,
          keyId: deps.keyId || env.RAZORPAY_KEY_ID,
          keySecret: deps.keySecret || env.RAZORPAY_KEY_SECRET,
        });
        providerReference = clean(refund.id);
        if (!providerReference) {
          await query(
            `UPDATE delhivery_return_refund_operations
                SET operation_status = 'reconciliation_required', razorpay_component_status = 'reconciliation_required',
                    cod_component_status = ?, error_code = ?
              WHERE id = ?`,
            [calculation.requiresCodRefund ? "reconciliation_required" : "not_required", "REFUND_RESPONSE_AMBIGUOUS", operationId]
          );
          return {
            ok: false,
            code: "REFUND_RESPONSE_AMBIGUOUS",
            operationId,
            reconciliationRequired: true,
            razorpayRequested: true,
            calculation,
            ...returnOperationSafetyFlags(),
          };
        }
      } catch (error) {
        const ambiguous = isAmbiguousProviderError(error);
        await query(
          `UPDATE delhivery_return_refund_operations
              SET operation_status = ?, razorpay_component_status = ?, error_code = ?
            WHERE id = ?`,
          [
            ambiguous ? "reconciliation_required" : "failed",
            ambiguous ? "reconciliation_required" : "failed",
            clean(error?.code) || "RAZORPAY_REFUND_FAILED",
            operationId,
          ]
        );
        return {
          ok: false,
          code: ambiguous ? "REFUND_RESPONSE_AMBIGUOUS" : (clean(error?.code) || "RAZORPAY_REFUND_FAILED"),
          operationId,
          reconciliationRequired: ambiguous,
          razorpayRequested: true,
          calculation,
          ...returnOperationSafetyFlags(),
        };
      }
    }
    await query(
      `UPDATE delhivery_return_refund_operations
          SET operation_status = 'reconciliation_required',
              provider_reference = ?,
              razorpay_component_status = ?,
              cod_component_status = ?
        WHERE id = ?`,
      [
        providerReference || null,
        calculation.requiresRazorpay ? "reconciliation_required" : "not_required",
        calculation.requiresCodRefund ? "reconciliation_required" : "not_required",
        operationId,
      ]
    );
    return {
      ok: true,
      operationId,
      acknowledged: calculation.requiresRazorpay,
      refunded: false,
      razorpayRequested: calculation.requiresRazorpay,
      providerReference,
      calculation,
      stockRestored: false,
      reconciliationRequired: true,
      codPayoutRequired: calculation.requiresCodRefund,
    };
  } catch (error) {
    if (isMissingSchema(error)) return { ok: false, code: "REFUND_SCHEMA_MISSING", ...returnOperationSafetyFlags() };
    throw error;
  }
}

export async function reconcileAuthorizedReturnRefund(operationId, deps = {}) {
  const query = deps.query;
  const env = deps.env || process.env;
  if (!(Number(deps.adminId) > 0)) return { ok: false, code: "ADMIN_UNAUTHORIZED", refunded: false };
  try {
    const rows = await query("SELECT * FROM delhivery_return_refund_operations WHERE id = ? LIMIT 1", [Number(operationId)]);
    const operation = rows[0];
    if (!operation) return { ok: false, code: "REFUND_NOT_FOUND", refunded: false };
    const protectedCheck = assertProtectedReturnMutation({
      orderNumber: operation.order_number,
      returnRequestId: operation.return_request_id,
    });
    if (!protectedCheck.ok) return { ...protectedCheck, refunded: false };
    if (clean(operation.operation_status) === "succeeded" && refundComponentsComplete(operation)) {
      return { ok: true, refunded: true, duplicate: true, operationId: operation.id };
    }
    if (!isReturnRefundExecutionEnabled(env)) {
      return {
        ok: false,
        code: "REFUND_EXECUTION_DISABLED",
        refunded: false,
        operationId: operation.id,
      };
    }
    let razorpayStatus = clean(operation.razorpay_component_status) || (money(operation.razorpay_amount) > 0 ? "reconciliation_required" : "not_required");
    let providerReference = clean(operation.provider_reference);
    let providerStatus = "";
    if (money(operation.razorpay_amount) > 0 && razorpayStatus !== "succeeded") {
      const orderRows = await query("SELECT razorpay_payment_id FROM orders WHERE id = ? LIMIT 1", [operation.order_id]);
      const paymentId = clean(orderRows[0]?.razorpay_payment_id);
      if (!providerReference) {
        if (!paymentId) {
          return { ok: false, code: "REFUND_REFERENCE_MISSING", refunded: false, operationId: operation.id };
        }
        const listed = await listRazorpayPaymentRefunds({
          paymentId,
          fetchImpl: deps.fetchImpl,
          keyId: deps.keyId || env.RAZORPAY_KEY_ID,
          keySecret: deps.keySecret || env.RAZORPAY_KEY_SECRET,
        });
        const matches = [].concat(listed.items || listed.refunds || []).filter((row) => Number(row.amount) === paise(operation.razorpay_amount));
        if (matches.length !== 1) {
          await query(
            "UPDATE delhivery_return_refund_operations SET operation_status = 'reconciliation_required', error_code = ? WHERE id = ?",
            ["REFUND_RESPONSE_AMBIGUOUS", operation.id]
          );
          return {
            ok: false,
            code: "REFUND_RESPONSE_AMBIGUOUS",
            refunded: false,
            operationId: operation.id,
            reconciliationRequired: true,
          };
        }
        providerReference = clean(matches[0].id);
        providerStatus = matches[0].status || "";
        razorpayStatus = clean(providerStatus).toLowerCase() === "processed" ? "succeeded" : "reconciliation_required";
      } else {
        const refund = await requestRazorpayOrder({
          fetchImpl: deps.fetchImpl,
          path: `/refunds/${encodeURIComponent(providerReference)}`,
          method: "GET",
          keyId: deps.keyId || env.RAZORPAY_KEY_ID,
          keySecret: deps.keySecret || env.RAZORPAY_KEY_SECRET,
        });
        providerStatus = refund.status || "";
        razorpayStatus = clean(providerStatus).toLowerCase() === "processed" ? "succeeded" : "reconciliation_required";
      }
    }
    const nextOperation = {
      ...operation,
      provider_reference: providerReference,
      razorpay_component_status: razorpayStatus,
    };
    const complete = refundComponentsComplete(nextOperation);
    await query(
      `UPDATE delhivery_return_refund_operations
          SET operation_status = ?, provider_reference = ?, razorpay_component_status = ?
        WHERE id = ?`,
      [complete ? "succeeded" : "reconciliation_required", providerReference || null, razorpayStatus, operation.id]
    );
    return {
      ok: complete,
      refunded: complete,
      operationId: operation.id,
      providerReference,
      providerStatus,
      razorpayComponentStatus: razorpayStatus,
      codComponentStatus: clean(operation.cod_component_status) || (money(operation.cod_amount) > 0 ? "reconciliation_required" : "not_required"),
      reconciliationRequired: !complete,
      stockRestored: false,
    };
  } catch (error) {
    if (isMissingSchema(error)) return { ok: false, code: "REFUND_SCHEMA_MISSING", refunded: false };
    throw error;
  }
}

export async function recordCodRefundPayout(input = {}, deps = {}) {
  const query = deps.query;
  const env = deps.env || process.env;
  if (input.confirm !== true) return { ok: false, code: "COD_PAYOUT_CONFIRMATION_REQUIRED", ...returnOperationSafetyFlags() };
  if (!(Number(deps.adminId) > 0)) return { ok: false, code: "ADMIN_UNAUTHORIZED", ...returnOperationSafetyFlags() };
  const payoutReference = clean(input.payoutReference || input.codPayoutReference);
  if (!payoutReference) {
    return { ok: false, code: "COD_PAYOUT_EVIDENCE_REQUIRED", message: "COD refund success requires payout evidence.", ...returnOperationSafetyFlags() };
  }
  if (!isReturnRefundExecutionEnabled(env)) {
    return { ok: false, code: "REFUND_EXECUTION_DISABLED", reserved: false, ...returnOperationSafetyFlags() };
  }
  try {
    const rows = await query("SELECT * FROM delhivery_return_refund_operations WHERE id = ? LIMIT 1", [Number(input.operationId)]);
    const operation = rows[0];
    if (!operation) return { ok: false, code: "REFUND_NOT_FOUND", ...returnOperationSafetyFlags() };
    const protectedCheck = assertProtectedReturnMutation({
      orderNumber: operation.order_number,
      returnRequestId: operation.return_request_id,
    });
    if (!protectedCheck.ok) return { ...protectedCheck, ...returnOperationSafetyFlags() };
    if (money(operation.cod_amount) <= 0) {
      return { ok: false, code: "COD_PAYOUT_NOT_REQUIRED", ...returnOperationSafetyFlags() };
    }
    if (clean(operation.cod_payout_reference) && clean(operation.cod_component_status) === "succeeded") {
      return { ok: true, duplicate: true, refunded: refundComponentsComplete(operation), operationId: operation.id, ...returnOperationSafetyFlags() };
    }
    const nextOperation = {
      ...operation,
      cod_component_status: "succeeded",
      cod_payout_reference: payoutReference,
    };
    const complete = refundComponentsComplete(nextOperation);
    await query(
      `UPDATE delhivery_return_refund_operations
          SET cod_component_status = 'succeeded',
              cod_payout_reference = ?,
              operation_status = ?
        WHERE id = ?`,
      [payoutReference, complete ? "succeeded" : "reconciliation_required", operation.id]
    );
    return {
      ok: true,
      operationId: operation.id,
      refunded: complete,
      reconciliationRequired: !complete,
      codPayoutReference: payoutReference,
      stockRestored: false,
    };
  } catch (error) {
    if (isMissingSchema(error)) return { ok: false, code: "REFUND_SCHEMA_MISSING", ...returnOperationSafetyFlags() };
    throw error;
  }
}

export async function listReturnOperationHistory(query, { limit = 50 } = {}) {
  const capped = Math.min(Math.max(Number(limit) || 50, 1), 100);
  try {
    const rto = await query(
      `SELECT id, shipment_id, order_number, awb_number, phase, reconciliation_status, inspection_required
         FROM delhivery_rto_records ORDER BY id DESC LIMIT ${capped}`
    );
    const inspections = await query(
      `SELECT id, return_request_id, order_id, physical_received, inspection_status, restore_location,
              sellable_quantity, damaged_quantity, missing_quantity
         FROM delhivery_return_inspections ORDER BY id DESC LIMIT ${capped}`
    );
    const refunds = await query(
      `SELECT id, return_request_id, inspection_id, order_number, payment_method, refund_kind,
              eligible_amount, razorpay_amount, cod_amount, operation_status, provider_reference,
              razorpay_component_status, cod_component_status, cod_payout_reference
         FROM delhivery_return_refund_operations ORDER BY id DESC LIMIT ${capped}`
    );
    const restorations = await query(
      `SELECT id, inspection_id, return_request_id, order_id, restore_location, sellable_quantity,
              posted_quantity, operation_status, ledger_identity, error_code
         FROM delhivery_return_stock_operations ORDER BY id DESC LIMIT ${capped}`
    );
    return { schemaReady: true, rto, inspections, refunds, restorations };
  } catch (error) {
    if (isMissingSchema(error)) {
      return { schemaReady: false, rto: [], inspections: [], refunds: [], restorations: [] };
    }
    throw error;
  }
}

export function describeReturnOperationGates(env = process.env) {
  const refund = evaluateReturnRefundExecutionGates({ env });
  const stock = evaluateReturnStockExecutionGates({ env });
  return Object.freeze({
    refundSourceGateEnabled: refund.sourceEnabled,
    refundRuntimeEnabled: refund.runtimeEnabled,
    refundGateClosed: refund.killSwitchClosed,
    refundExecutionEnabled: refund.refundExecutionEnabled,
    stockSourceGateEnabled: stock.sourceEnabled,
    stockRuntimeEnabled: stock.runtimeEnabled,
    stockGateClosed: stock.killSwitchClosed,
    stockExecutionEnabled: stock.stockExecutionEnabled,
    refundGateClosure: describeControlledReturnRefundGateClosure(),
    stockGateClosure: describeControlledReturnStockGateClosure(),
    automaticRefundEnabled: false,
    automaticStockRestorationEnabled: false,
  });
}
