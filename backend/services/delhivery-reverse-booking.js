/**
 * Controlled reverse pickup booking.
 * Reuses reverse eligibility, payload builder, and the verified sandbox classifier.
 * Execution stays OFF unless the effective runtime gate is open, or an isolated fake is injected for tests.
 * Physical receipt, refunds, and stock restoration stay separate and OFF.
 * Reverse pickup is scheduled by the create API; this flow never calls /fm/request/new/.
 */

import {
  ISOLATED_FAKE_REVERSE,
  buildReverseShipmentPayload,
  classifyReverseCreateResponse,
  createReverseShipment,
  reverseEligibility,
} from "./delhivery-returns.js";
import {
  DELHIVERY_RETURNS_FINANCIAL_WRITES_ENABLED,
  DELHIVERY_RETURNS_INVENTORY_WRITES_ENABLED,
  assertNotProtectedProductionMutation,
  isReverseExecutionEnabled,
} from "./delhivery-returns-operations-f80.js";
import { readDelhiveryConfig } from "./delhivery-client.js";

const APPROVED_RETURN_STATUSES = new Set(["Approved", "Return Scheduled"]);
const OPEN_REVERSE_STATUSES = new Set(["booking_pending", "booked", "reconciliation_required"]);

function clean(value) {
  return String(value ?? "").trim();
}

function asInt(value) {
  const number = Number(value);
  return Number.isInteger(number) ? number : 0;
}

function isMissingSchema(error) {
  const code = clean(error?.code);
  return code === "ER_NO_SUCH_TABLE" || code === "ER_BAD_FIELD_ERROR";
}

function isDuplicateKey(error) {
  return clean(error?.code) === "ER_DUP_ENTRY" || /duplicate/i.test(clean(error?.message));
}

export function isReverseExecutionAuthorized(options = {}) {
  if (options.isolatedFakeReverse === ISOLATED_FAKE_REVERSE) return true;
  return isReverseExecutionEnabled(options.env || process.env);
}

export function reverseBookingSafetyFlags() {
  return {
    physicalReceiptRequired: false,
    physicalReceiptVerified: false,
    inspectionRequired: true,
    refunded: false,
    stockRestored: false,
    financialWritesEnabled: DELHIVERY_RETURNS_FINANCIAL_WRITES_ENABLED === true,
    inventoryWritesEnabled: DELHIVERY_RETURNS_INVENTORY_WRITES_ENABLED === true,
    pickupRequestRequired: false,
    pickupRequested: false,
    changesForwardShipment: false,
    retrySameAwb: false,
  };
}

async function loadReturnContext(query, { returnRequestId, orderNumber }) {
  const requestId = asInt(returnRequestId);
  if (requestId <= 0) {
    return { ok: false, code: "RETURN_REQUEST_REQUIRED", message: "An approved return request id is required." };
  }
  const requests = await query(
    `SELECT rr.id, rr.order_id, rr.request_type, rr.status, rr.reason, o.order_number, o.order_status,
            o.delivery_method, o.customer_name, o.customer_phone, o.street_address, o.city, o.state, o.zip_code
       FROM return_requests rr
       JOIN orders o ON o.id = rr.order_id
      WHERE rr.id = ?
      LIMIT 1`,
    [requestId]
  );
  const request = requests[0];
  if (!request) return { ok: false, code: "RETURN_REQUEST_NOT_FOUND", message: "Return request was not found." };
  if (clean(request.request_type) !== "Return") {
    return { ok: false, code: "RETURN_TYPE_UNSUPPORTED", message: "Only an approved customer return can book reverse pickup." };
  }
  if (!APPROVED_RETURN_STATUSES.has(clean(request.status))) {
    return { ok: false, code: "RETURN_NOT_APPROVED", message: "Reverse pickup requires an approved customer return." };
  }
  if (orderNumber && clean(orderNumber) !== clean(request.order_number)) {
    return { ok: false, code: "RETURN_ORDER_MISMATCH", message: "The return request does not belong to that order." };
  }
  if (clean(request.order_status).toLowerCase() !== "delivered") {
    return { ok: false, code: "ORDER_NOT_DELIVERED", message: "Only a delivered order can start a reverse pickup." };
  }

  const items = await query(
    "SELECT id, product_name, quantity FROM order_items WHERE order_id = ?",
    [request.order_id]
  );
  const forwardRows = await query(
    `SELECT id, awb_number, booking_status, shipment_type, packed_weight_grams, length_cm, width_cm, height_cm,
            shipping_mode, payment_mode, cod_amount, pickup_location, parcel_reference
       FROM delhivery_shipments
      WHERE order_id = ?
        AND booking_status = 'booked'
        AND awb_number IS NOT NULL
        AND TRIM(awb_number) <> ''
        AND (shipment_type = 'forward' OR shipment_type IS NULL)
      ORDER BY id ASC`,
    [request.order_id]
  );
  const forward = forwardRows[0];
  if (!forward?.awb_number) {
    return { ok: false, code: "FORWARD_AWB_MISSING", message: "A booked forward AWB is required before reverse pickup." };
  }

  let reverseRows = [];
  let reservedRows = [];
  try {
    reverseRows = await query(
      `SELECT id, reverse_reference, reverse_awb, request_status, forward_awb, return_request_id
         FROM delhivery_reverse_requests
        WHERE order_id = ?
        ORDER BY id ASC`,
      [request.order_id]
    );
    reservedRows = await query(
      `SELECT i.order_item_id, SUM(i.quantity) AS reserved_quantity
         FROM delhivery_reverse_items i
         JOIN delhivery_reverse_requests r ON r.id = i.reverse_request_id
        WHERE r.order_id = ?
          AND r.request_status IN ('booking_pending', 'booked', 'reconciliation_required')
        GROUP BY i.order_item_id`,
      [request.order_id]
    );
  } catch (error) {
    if (isMissingSchema(error)) {
      return {
        ok: false,
        code: "REVERSE_SCHEMA_MISSING",
        message: "Reverse booking storage is not installed. Apply the additive reverse booking migration after approval.",
      };
    }
    throw error;
  }

  return {
    ok: true,
    request,
    items: Array.isArray(items) ? items : [],
    forward,
    reverseRows: Array.isArray(reverseRows) ? reverseRows : [],
    reservedRows: Array.isArray(reservedRows) ? reservedRows : [],
  };
}

function requestedItemsFromBody(bodyItems, orderItems, reservedRows) {
  const reserved = new Map(
    (Array.isArray(reservedRows) ? reservedRows : []).map((row) => [asInt(row.order_item_id), asInt(row.reserved_quantity)])
  );
  const byId = new Map((Array.isArray(orderItems) ? orderItems : []).map((row) => [asInt(row.id), row]));
  const requested = Array.isArray(bodyItems) ? bodyItems : [];
  if (!requested.length) {
    return { ok: false, code: "RETURN_ITEMS_REQUIRED", message: "Select at least one returned product." };
  }
  const items = [];
  for (const row of requested) {
    const orderItemId = asInt(row.orderItemId || row.order_item_id || row.id);
    const quantity = asInt(row.quantity);
    const orderItem = byId.get(orderItemId);
    if (!orderItem) {
      return { ok: false, code: "RETURN_ITEM_UNKNOWN", message: "Returned products must belong to the delivered order." };
    }
    items.push({
      orderItemId,
      productName: clean(orderItem.product_name),
      quantity,
      deliveredQuantity: asInt(orderItem.quantity),
      reservedQuantity: reserved.get(orderItemId) || 0,
    });
  }
  return { ok: true, items };
}

function pickupAddressFromOrder(order) {
  return [order.street_address, order.city, order.state, order.zip_code].map(clean).filter(Boolean).join(", ");
}

export async function previewAuthorizedReverseBooking(input = {}, deps = {}) {
  const query = deps.query;
  if (typeof query !== "function") {
    return { ok: false, code: "QUERY_REQUIRED", providerRequest: false, ...reverseBookingSafetyFlags() };
  }
  const loaded = await loadReturnContext(query, input);
  if (!loaded.ok) return { ...loaded, providerRequest: false, ...reverseBookingSafetyFlags() };
  const protectedCheck = assertNotProtectedProductionMutation({
    orderNumber: loaded.request.order_number,
    awb: loaded.forward.awb_number,
  });
  if (!protectedCheck.ok) {
    return { ...protectedCheck, providerRequest: false, ...reverseBookingSafetyFlags() };
  }
  const itemsResult = requestedItemsFromBody(input.items, loaded.items, loaded.reservedRows);
  if (!itemsResult.ok) return { ...itemsResult, providerRequest: false, ...reverseBookingSafetyFlags() };
  const config = (deps.readConfig || readDelhiveryConfig)(deps.env || process.env);
  const eligibilityInput = {
    order: {
      orderStatus: loaded.request.order_status,
      deliveryMethod: loaded.request.delivery_method,
      orderNumber: loaded.request.order_number,
      customerName: loaded.request.customer_name,
      phone: loaded.request.customer_phone,
      pin: loaded.request.zip_code,
      city: loaded.request.city,
      state: loaded.request.state,
    },
    adminApproved: true,
    pickupAddress: pickupAddressFromOrder(loaded.request),
    returnLocation: clean(config.pickupLocation),
    returnPin: clean(config.originPin),
    customerName: loaded.request.customer_name,
    pickupPin: loaded.request.zip_code,
    pickupCity: loaded.request.city,
    pickupState: loaded.request.state,
    pickupPhone: loaded.request.customer_phone,
    forwardAwb: loaded.forward.awb_number,
    items: itemsResult.items,
    reverseOrderId: `RVP-${clean(loaded.request.order_number)}-${asInt(loaded.request.id)}`,
    productsDesc: itemsResult.items.map((item) => `${item.productName} x${item.quantity}`).join(", "),
  };
  const eligibility = reverseEligibility(eligibilityInput);
  const open = loaded.reverseRows.find((row) => OPEN_REVERSE_STATUSES.has(clean(row.request_status)));
  const existingAwb = loaded.reverseRows.find((row) => clean(row.reverse_awb));
  let reversePayload = null;
  if (eligibility.eligible && !open && !existingAwb) {
    reversePayload = buildReverseShipmentPayload(eligibilityInput);
  }
  return {
    ok: eligibility.eligible === true && !open && !existingAwb,
    code: open || existingAwb ? "REVERSE_DUPLICATE" : (eligibility.eligible ? "" : "REVERSE_INELIGIBLE"),
    message: open || existingAwb
      ? "An open or booked reverse pickup already exists for this order."
      : (eligibility.blocks[0] || ""),
    eligibility,
    reversePayload,
    returnRequestId: asInt(loaded.request.id),
    orderNumber: loaded.request.order_number,
    forwardAwb: loaded.forward.awb_number,
    items: itemsResult.items,
    reverseIdentitySeparate: true,
    executionEnabled: isReverseExecutionEnabled(deps.env || process.env),
    providerRequest: false,
    authorizesBooking: false,
    ...reverseBookingSafetyFlags(),
  };
}

export async function executeAuthorizedReverseBooking(input = {}, deps = {}) {
  const safety = reverseBookingSafetyFlags();
  if (input.confirm !== true) {
    return { ok: false, code: "REVERSE_CONFIRMATION_REQUIRED", message: "Authorized reverse booking requires confirmation.", providerRequest: false, ...safety };
  }
  if (!clean(input.reason)) {
    return { ok: false, code: "REVERSE_REASON_REQUIRED", message: "A reverse booking reason is required.", providerRequest: false, ...safety };
  }
  if (!isReverseExecutionAuthorized(deps)) {
    return {
      ok: false,
      code: "REVERSE_EXECUTION_DISABLED",
      message: "Reverse booking execution is closed.",
      providerRequest: false,
      executionEnabled: false,
      ...safety,
    };
  }
  if (typeof deps.query !== "function" || typeof deps.runTransaction !== "function") {
    return { ok: false, code: "RESERVATION_REPOSITORY_REQUIRED", providerRequest: false, ...safety };
  }

  const preview = await previewAuthorizedReverseBooking(input, deps);
  if (!preview.ok) {
    return { ...preview, providerRequest: false, executionEnabled: isReverseExecutionAuthorized(deps) };
  }

  const reverseReference = `RVP-${clean(preview.orderNumber)}-${asInt(preview.returnRequestId)}`;
  let reservation;
  try {
    reservation = await deps.runTransaction(async (query) => {
      const requestLock = await query(
        "SELECT order_id FROM return_requests WHERE id = ? FOR UPDATE",
        [asInt(input.returnRequestId)]
      );
      if (!requestLock[0]?.order_id) {
        const error = new Error("Return request was not found.");
        error.code = "RETURN_REQUEST_NOT_FOUND";
        throw error;
      }
      await query("SELECT id FROM orders WHERE id = ? FOR UPDATE", [requestLock[0].order_id]);
      await query("SELECT id FROM order_items WHERE order_id = ? FOR UPDATE", [requestLock[0].order_id]);
      const locked = await loadReturnContext(query, input);
      if (!locked.ok) {
        const error = new Error(locked.message);
        error.code = locked.code;
        throw error;
      }
      const itemsResult = requestedItemsFromBody(input.items, locked.items, locked.reservedRows);
      if (!itemsResult.ok) {
        const error = new Error(itemsResult.message);
        error.code = itemsResult.code;
        throw error;
      }
      const eligibility = reverseEligibility({
        order: {
          orderStatus: locked.request.order_status,
          deliveryMethod: locked.request.delivery_method,
          orderNumber: locked.request.order_number,
        },
        adminApproved: true,
        pickupAddress: pickupAddressFromOrder(locked.request),
        returnLocation: clean(((deps.readConfig || readDelhiveryConfig)(deps.env || process.env)).pickupLocation),
        items: itemsResult.items,
      });
      if (!eligibility.eligible) {
        const error = new Error(eligibility.blocks[0] || "Reverse pickup is not eligible.");
        error.code = "REVERSE_INELIGIBLE";
        throw error;
      }
      const open = locked.reverseRows.find((row) => OPEN_REVERSE_STATUSES.has(clean(row.request_status)));
      if (open || locked.reverseRows.some((row) => clean(row.reverse_awb))) {
        const error = new Error("An open or booked reverse pickup already exists for this order.");
        error.code = "REVERSE_DUPLICATE";
        throw error;
      }
      const duplicateAwb = await query(
        "SELECT id FROM delhivery_shipments WHERE awb_number IS NOT NULL AND awb_number = ? LIMIT 1",
        [locked.forward.awb_number]
      );
      if (!duplicateAwb[0]) {
        const error = new Error("The original forward AWB could not be confirmed.");
        error.code = "FORWARD_AWB_MISSING";
        throw error;
      }
      const inserted = await query(
        `INSERT INTO delhivery_reverse_requests
          (order_id, return_request_id, forward_awb, reverse_reference, reverse_awb, approval_status, request_status, created_by)
         VALUES (?, ?, ?, ?, NULL, 'approved', 'reconciliation_required', ?)`,
        [locked.request.order_id, locked.request.id, locked.forward.awb_number, reverseReference, asInt(deps.adminId) || null]
      );
      const reverseRequestId = asInt(inserted?.insertId);
      if (reverseRequestId <= 0) {
        const error = new Error("Reverse booking claim persistence failed.");
        error.code = "REVERSE_PERSIST_FAILED";
        throw error;
      }
      for (const item of itemsResult.items) {
        await query(
          "INSERT INTO delhivery_reverse_items (reverse_request_id, order_item_id, quantity) VALUES (?, ?, ?)",
          [reverseRequestId, item.orderItemId, item.quantity]
        );
      }
      await query(
        `INSERT INTO delhivery_reverse_attempts (reverse_request_id, attempt_status, error_code, created_by)
         VALUES (?, 'in_flight', '', ?)`,
        [reverseRequestId, asInt(deps.adminId) || null]
      );
      return {
        reverseRequestId,
        orderId: locked.request.order_id,
        orderNumber: locked.request.order_number,
        forwardAwb: locked.forward.awb_number,
        forward: locked.forward,
        request: locked.request,
        items: itemsResult.items,
      };
    });
  } catch (error) {
    if (isMissingSchema(error)) {
      return {
        ok: false,
        code: "REVERSE_SCHEMA_MISSING",
        message: "Reverse booking storage is not installed. Apply the additive reverse booking migration after approval.",
        providerRequest: false,
        ...safety,
      };
    }
    if (isDuplicateKey(error) || error?.code === "REVERSE_DUPLICATE") {
      return { ok: false, code: "REVERSE_DUPLICATE", message: "An open or booked reverse pickup already exists for this order.", providerRequest: false, ...safety };
    }
    return { ok: false, code: error?.code || "REVERSE_RESERVE_FAILED", message: error.message, providerRequest: false, ...safety };
  }

  const config = (deps.readConfig || readDelhiveryConfig)(deps.env || process.env);
  const createInput = {
    order: {
      orderStatus: reservation.request.order_status,
      deliveryMethod: reservation.request.delivery_method,
      orderNumber: reservation.orderNumber,
      customerName: reservation.request.customer_name,
      phone: reservation.request.customer_phone,
      pin: reservation.request.zip_code,
      city: reservation.request.city,
      state: reservation.request.state,
    },
    adminApproved: true,
    pickupAddress: pickupAddressFromOrder(reservation.request),
    returnLocation: clean(config.pickupLocation),
    returnPin: clean(config.originPin),
    customerName: reservation.request.customer_name,
    pickupPin: reservation.request.zip_code,
    pickupCity: reservation.request.city,
    pickupState: reservation.request.state,
    pickupPhone: reservation.request.customer_phone,
    items: reservation.items,
    reverseOrderId: reverseReference,
    productsDesc: reservation.items.map((item) => `${item.productName} x${item.quantity}`).join(", "),
  };

  let classified;
  if (typeof deps.createReverse === "function") {
    classified = await deps.createReverse(createInput, deps);
  } else if (deps.isolatedFakeReverse === ISOLATED_FAKE_REVERSE && deps.providerResponse) {
    classified = {
      ...classifyReverseCreateResponse(deps.providerResponse),
      requests: 1,
      payload: buildReverseShipmentPayload(createInput),
    };
  } else {
    classified = await createReverseShipment(createInput, {
      env: deps.env || process.env,
      fetchImpl: deps.providerTransport,
      isolatedFakeReverse: deps.isolatedFakeReverse,
    });
  }

  const reverseAwb = clean(classified.awbs?.[0]);
  const booked = classified.outcome === "booked" && reverseAwb && reverseAwb !== reservation.forwardAwb;
  const failed = classified.outcome === "failed" || classified.outcome === "not_sent";
  const nextStatus = booked ? "booked" : failed ? "failed" : "reconciliation_required";
  const errorCode = booked ? "" : (classified.errorCode || (reverseAwb === reservation.forwardAwb ? "REVERSE_AWB_COLLIDES_FORWARD" : "REVERSE_RESPONSE_AMBIGUOUS"));

  try {
    await deps.runTransaction(async (query) => {
      if (booked) {
        const existing = await query(
          "SELECT id FROM delhivery_shipments WHERE awb_number = ? LIMIT 1",
          [reverseAwb]
        );
        const existingReverse = await query(
          "SELECT id FROM delhivery_reverse_requests WHERE reverse_awb = ? AND id <> ? LIMIT 1",
          [reverseAwb, reservation.reverseRequestId]
        );
        if (existing[0] || existingReverse[0]) {
          await query(
            "UPDATE delhivery_reverse_requests SET request_status = 'reconciliation_required' WHERE id = ? AND request_status = 'reconciliation_required'",
            [reservation.reverseRequestId]
          );
          await query(
            "UPDATE delhivery_reverse_attempts SET attempt_status = 'reconciliation_required', error_code = 'REVERSE_AWB_DUPLICATE' WHERE reverse_request_id = ? AND attempt_status = 'in_flight'",
            [reservation.reverseRequestId]
          );
          classified = { ...classified, outcome: "reconciliation_required", errorCode: "REVERSE_AWB_DUPLICATE", awbs: [reverseAwb] };
          return;
        }
        await query(
          "UPDATE delhivery_reverse_requests SET reverse_awb = ?, request_status = 'booked' WHERE id = ? AND request_status = 'reconciliation_required' AND reverse_awb IS NULL",
          [reverseAwb, reservation.reverseRequestId]
        );
        await query(
          `INSERT INTO delhivery_shipments
            (order_id, order_number, booking_reference, awb_number, parcel_reference, provider, shipping_mode, payment_mode,
             cod_amount, pickup_location, packed_weight_grams, length_cm, width_cm, height_cm, booking_status, provider_status,
             shipment_type, created_by, updated_by)
           VALUES (?, ?, ?, ?, ?, 'delhivery', ?, ?, ?, ?, ?, ?, ?, ?, 'booked', 'Manifested', 'reverse', ?, ?)`,
          [
            reservation.orderId,
            reservation.orderNumber,
            reverseReference,
            reverseAwb,
            `RVP-${asInt(input.returnRequestId)}`,
            clean(reservation.forward.shipping_mode) === "express" ? "express" : "surface",
            clean(reservation.forward.payment_mode) === "cod" ? "cod" : "prepaid",
            Number(reservation.forward.cod_amount) || 0,
            clean(config.pickupLocation) || clean(reservation.forward.pickup_location),
            asInt(reservation.forward.packed_weight_grams) || 1,
            Number(reservation.forward.length_cm) || 1,
            Number(reservation.forward.width_cm) || 1,
            Number(reservation.forward.height_cm) || 1,
            asInt(deps.adminId) || null,
            asInt(deps.adminId) || null,
          ]
        );
        await query(
          "UPDATE delhivery_reverse_attempts SET attempt_status = 'booked', provider_reference = ?, error_code = '' WHERE reverse_request_id = ? AND attempt_status = 'in_flight'",
          [reverseAwb, reservation.reverseRequestId]
        );
        return;
      }
      await query(
        "UPDATE delhivery_reverse_requests SET request_status = ? WHERE id = ? AND request_status = 'reconciliation_required'",
        [nextStatus, reservation.reverseRequestId]
      );
      await query(
        "UPDATE delhivery_reverse_attempts SET attempt_status = ?, error_code = ? WHERE reverse_request_id = ? AND attempt_status = 'in_flight'",
        [nextStatus === "failed" ? "failed" : "reconciliation_required", errorCode.slice(0, 80), reservation.reverseRequestId]
      );
    });
  } catch (error) {
    return {
      ok: false,
      code: "REVERSE_PERSIST_FAILED",
      message: "Reverse provider response was received but persistence needs reconciliation. Do not retry.",
      reverseRequestId: reservation.reverseRequestId,
      forwardAwb: reservation.forwardAwb,
      reverseAwb: reverseAwb || "",
      requestStatus: "reconciliation_required",
      providerRequest: classified.requests > 0,
      ...safety,
    };
  }

  const finalBooked = classified.outcome === "booked" && reverseAwb && classified.errorCode !== "REVERSE_AWB_DUPLICATE";
  return {
    ok: finalBooked,
    code: finalBooked ? "" : (classified.errorCode || errorCode),
    reverseRequestId: reservation.reverseRequestId,
    returnRequestId: asInt(input.returnRequestId),
    orderNumber: reservation.orderNumber,
    reverseReference,
    forwardAwb: reservation.forwardAwb,
    reverseAwb: finalBooked ? reverseAwb : (classified.awbs?.[0] || ""),
    requestStatus: finalBooked ? "booked" : (classified.outcome === "failed" || classified.outcome === "not_sent" ? "failed" : "reconciliation_required"),
    pickupScheduledAutomatically: classified.pickupScheduledAutomatically === true,
    providerRequest: classified.requests > 0,
    executionEnabled: isReverseExecutionAuthorized(deps),
    retried: false,
    ...safety,
    physicalReceiptVerified: false,
    refunded: false,
    stockRestored: false,
  };
}
