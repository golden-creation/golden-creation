/**
 * Isolated reverse pickup booking checks.
 * Fake DB and sandbox fixtures only. No production orders, refunds, or stock writes.
 */
import assert from "node:assert/strict";
import test from "node:test";
import { createDelhiveryAdminHandlers, requireShippingAccess } from "../controllers/delhivery-admin.controller.js";
import {
  ISOLATED_FAKE_REVERSE,
  classifyReverseCreateResponse,
  createReverseShipment,
} from "../services/delhivery-returns.js";
import {
  DELHIVERY_REVERSE_EXECUTION_ENABLED,
  isReverseExecutionEnabled,
} from "../services/delhivery-returns-operations-f80.js";
import {
  executeAuthorizedReverseBooking,
  previewAuthorizedReverseBooking,
} from "../services/delhivery-reverse-booking.js";
import { TRACKING_REPOSITORY_SQL } from "../services/delhivery-tracking-repository.js";

const reverseSuccess = {
  success: true,
  package_count: 1,
  pickups_count: 1,
  packages: [{
    payment: "Pickup",
    refnum: "RVP-9001-7",
    status: "Success",
    waybill: "86579810000022",
    serviceable: false,
    sort_code: null,
  }],
};

function createFakeStore(overrides = {}) {
  const state = {
    returns: [{
      id: 7,
      order_id: 21,
      request_type: "Return",
      status: "Approved",
      reason: "Size issue",
      order_number: "9001",
      order_status: "Delivered",
      delivery_method: "Standard",
      customer_name: "Asha",
      customer_phone: "9999999999",
      street_address: "12 Market Road",
      city: "Delhi",
      state: "DL",
      zip_code: "110001",
      ...overrides.returnRow,
    }],
    items: overrides.items || [{ id: 31, product_name: "Kurta", quantity: 2 }],
    shipments: overrides.shipments || [{
      id: 41,
      order_id: 21,
      order_number: "9001",
      awb_number: "48351010009999",
      booking_status: "booked",
      shipment_type: "forward",
      packed_weight_grams: 800,
      length_cm: 20,
      width_cm: 15,
      height_cm: 10,
      shipping_mode: "surface",
      payment_mode: "prepaid",
      cod_amount: 0,
      pickup_location: "Golden Creation Warehouse",
      parcel_reference: "P1",
    }],
    reverseRequests: [],
    reverseItems: [],
    reverseAttempts: [],
    nextReverseId: 1,
    nextAttemptId: 1,
    nextShipmentId: 50,
    schemaMissing: overrides.schemaMissing === true,
  };

  const query = async (sql, params = []) => {
    const text = String(sql).replace(/\s+/g, " ");
    if (state.schemaMissing && /delhivery_reverse_/.test(text)) {
      const error = new Error("Table missing");
      error.code = "ER_NO_SUCH_TABLE";
      throw error;
    }
    if (text.includes("FROM return_requests WHERE id") && text.includes("FOR UPDATE")) {
      const row = state.returns.find((item) => Number(item.id) === Number(params[0]));
      return row ? [{ order_id: row.order_id }] : [];
    }
    if (text.includes("FROM orders WHERE id") && text.includes("FOR UPDATE")) {
      return [{ id: params[0] }];
    }
    if (text.includes("FROM order_items WHERE order_id") && text.includes("FOR UPDATE")) {
      return state.items.map((row) => ({ id: row.id }));
    }
    if (text.includes("FROM return_requests rr")) {
      return state.returns.filter((row) => Number(row.id) === Number(params[0]));
    }
    if (text.includes("FROM order_items WHERE order_id")) {
      return state.items;
    }
    if (text.includes("FROM delhivery_shipments") && text.includes("shipment_type = 'forward'")) {
      return state.shipments.filter((row) => Number(row.order_id) === Number(params[0]) && row.booking_status === "booked" && (row.shipment_type === "forward" || row.shipment_type == null));
    }
    if (text.includes("FROM delhivery_reverse_requests") && text.includes("WHERE order_id")) {
      return state.reverseRequests.filter((row) => Number(row.order_id) === Number(params[0]));
    }
    if (text.includes("FROM delhivery_reverse_items i")) {
      const reserved = new Map();
      for (const item of state.reverseItems) {
        const request = state.reverseRequests.find((row) => row.id === item.reverse_request_id);
        if (!request || !["booking_pending", "booked", "reconciliation_required"].includes(request.request_status)) continue;
        reserved.set(item.order_item_id, (reserved.get(item.order_item_id) || 0) + item.quantity);
      }
      return [...reserved.entries()].map(([order_item_id, reserved_quantity]) => ({ order_item_id, reserved_quantity }));
    }
    if (text.includes("FROM delhivery_shipments WHERE awb_number IS NOT NULL AND awb_number")) {
      return state.shipments.filter((row) => row.awb_number === params[0]).map((row) => ({ id: row.id }));
    }
    if (text.includes("FROM delhivery_shipments WHERE awb_number =")) {
      return state.shipments.filter((row) => row.awb_number === params[0]).map((row) => ({ id: row.id }));
    }
    if (text.includes("FROM delhivery_reverse_requests WHERE reverse_awb")) {
      return state.reverseRequests.filter((row) => row.reverse_awb === params[0] && row.id !== params[1]).map((row) => ({ id: row.id }));
    }
    if (text.includes("INSERT INTO delhivery_reverse_requests")) {
      const row = {
        id: state.nextReverseId++,
        order_id: params[0],
        return_request_id: params[1],
        forward_awb: params[2],
        reverse_reference: params[3],
        reverse_awb: null,
        approval_status: "approved",
        request_status: "reconciliation_required",
        created_by: params[4],
      };
      state.reverseRequests.push(row);
      return { insertId: row.id };
    }
    if (text.includes("INSERT INTO delhivery_reverse_items")) {
      state.reverseItems.push({ reverse_request_id: params[0], order_item_id: params[1], quantity: params[2] });
      return { insertId: state.reverseItems.length };
    }
    if (text.includes("INSERT INTO delhivery_reverse_attempts")) {
      const row = { id: state.nextAttemptId++, reverse_request_id: params[0], attempt_status: "in_flight", error_code: "", created_by: params[1] };
      state.reverseAttempts.push(row);
      return { insertId: row.id };
    }
    if (text.includes("UPDATE delhivery_reverse_requests SET reverse_awb")) {
      const row = state.reverseRequests.find((item) => item.id === params[1] && item.request_status === "reconciliation_required" && !item.reverse_awb);
      if (row) {
        row.reverse_awb = params[0];
        row.request_status = "booked";
      }
      return { affectedRows: row ? 1 : 0 };
    }
    if (text.includes("UPDATE delhivery_reverse_requests SET request_status")) {
      const status = params.length === 1 ? "reconciliation_required" : params[0];
      const id = params.length === 1 ? params[0] : params[1];
      const row = state.reverseRequests.find((item) => item.id === id);
      if (row) row.request_status = status;
      return { affectedRows: row ? 1 : 0 };
    }
    if (text.includes("INSERT INTO delhivery_shipments")) {
      const row = {
        id: state.nextShipmentId++,
        order_id: params[0],
        order_number: params[1],
        booking_reference: params[2],
        awb_number: params[3],
        parcel_reference: params[4],
        shipping_mode: params[5],
        payment_mode: params[6],
        shipment_type: "reverse",
        booking_status: "booked",
      };
      state.shipments.push(row);
      return { insertId: row.id };
    }
    if (text.includes("UPDATE delhivery_reverse_attempts SET attempt_status = 'booked'")) {
      const row = state.reverseAttempts.find((item) => item.reverse_request_id === params[1] && item.attempt_status === "in_flight");
      if (row) {
        row.attempt_status = "booked";
        row.provider_reference = params[0];
      }
      return { affectedRows: row ? 1 : 0 };
    }
    if (text.includes("UPDATE delhivery_reverse_attempts SET attempt_status = 'reconciliation_required'")) {
      const row = state.reverseAttempts.find((item) => item.reverse_request_id === params[0] && item.attempt_status === "in_flight");
      if (row) {
        row.attempt_status = "reconciliation_required";
        row.error_code = "REVERSE_AWB_DUPLICATE";
      }
      return { affectedRows: row ? 1 : 0 };
    }
    if (text.includes("UPDATE delhivery_reverse_attempts SET attempt_status = ?")) {
      const row = state.reverseAttempts.find((item) => item.reverse_request_id === params[2] && item.attempt_status === "in_flight");
      if (row) {
        row.attempt_status = params[0];
        row.error_code = params[1];
      }
      return { affectedRows: row ? 1 : 0 };
    }
    throw new Error(`Unexpected SQL: ${text}`);
  };

  return {
    state,
    query,
    runTransaction: async (work) => work(query),
    readConfig: () => ({ pickupLocation: "Golden Creation Warehouse", originPin: "110020" }),
  };
}

const bookingInput = {
  returnRequestId: 7,
  orderNumber: "9001",
  items: [{ orderItemId: 31, quantity: 1 }],
  confirm: true,
  reason: "Approved customer return",
};

test("reverse execution stays closed by default and tracking due rows keep shipment type", () => {
  assert.equal(DELHIVERY_REVERSE_EXECUTION_ENABLED, true);
  assert.equal(isReverseExecutionEnabled({}), false);
  assert.match(TRACKING_REPOSITORY_SQL.dueShipments, /s\.shipment_type/);
});

test("database preview uses approved return data and does not require physical receipt", async () => {
  const fake = createFakeStore();
  const preview = await previewAuthorizedReverseBooking(bookingInput, fake);
  assert.equal(preview.ok, true);
  assert.equal(preview.forwardAwb, "48351010009999");
  assert.equal(preview.physicalReceiptRequired, false);
  assert.equal(preview.providerRequest, false);
  assert.equal(preview.refunded, false);
  assert.equal(preview.stockRestored, false);
  assert.equal(preview.reversePayload.pickupRequestRequired, false);
  assert.equal(preview.reversePayload.shipments[0].payment_mode, "Pickup");
});

test("quantity overflow, unapproved returns, and protected orders are blocked", async () => {
  const overflow = createFakeStore();
  const tooMany = await previewAuthorizedReverseBooking({ ...bookingInput, items: [{ orderItemId: 31, quantity: 3 }] }, overflow);
  assert.equal(tooMany.ok, false);

  const pending = createFakeStore({ returnRow: { status: "Requested" } });
  const unapproved = await previewAuthorizedReverseBooking(bookingInput, pending);
  assert.equal(unapproved.code, "RETURN_NOT_APPROVED");

  const held = createFakeStore({ returnRow: { order_number: "108" }, shipments: [{
    id: 41, order_id: 21, awb_number: "48351010003194", booking_status: "booked", shipment_type: "forward",
    packed_weight_grams: 800, length_cm: 20, width_cm: 15, height_cm: 10, shipping_mode: "surface", payment_mode: "prepaid",
    cod_amount: 0, pickup_location: "Golden Creation Warehouse", parcel_reference: "P1",
  }] });
  const blocked = await previewAuthorizedReverseBooking({ ...bookingInput, orderNumber: "108" }, held);
  assert.equal(blocked.code, "PROTECTED_LIVE_SHIPMENT");
});

test("closed execution gate never calls the provider", async () => {
  const fake = createFakeStore();
  let calls = 0;
  const result = await executeAuthorizedReverseBooking(bookingInput, {
    ...fake,
    createReverse: async () => {
      calls += 1;
      return classifyReverseCreateResponse(reverseSuccess);
    },
  });
  assert.equal(result.code, "REVERSE_EXECUTION_DISABLED");
  assert.equal(result.providerRequest, false);
  assert.equal(calls, 0);
  assert.equal(fake.state.reverseRequests.length, 0);
});

test("isolated reverse booking persists a separate AWB and does not request a second pickup", async () => {
  const fake = createFakeStore();
  const result = await executeAuthorizedReverseBooking(bookingInput, {
    ...fake,
    isolatedFakeReverse: ISOLATED_FAKE_REVERSE,
    providerResponse: reverseSuccess,
    adminId: 1,
  });
  assert.equal(result.ok, true);
  assert.equal(result.reverseAwb, "86579810000022");
  assert.equal(result.forwardAwb, "48351010009999");
  assert.equal(result.pickupRequested, false);
  assert.equal(result.pickupRequestRequired, false);
  assert.equal(result.refunded, false);
  assert.equal(result.stockRestored, false);
  assert.equal(result.physicalReceiptVerified, false);
  assert.equal(fake.state.shipments.find((row) => row.shipment_type === "forward").awb_number, "48351010009999");
  assert.equal(fake.state.shipments.some((row) => row.shipment_type === "reverse" && row.awb_number === "86579810000022"), true);
  assert.equal(fake.state.reverseRequests[0].reverse_awb, "86579810000022");
  assert.equal(fake.state.reverseAttempts[0].attempt_status, "booked");

  const duplicate = await executeAuthorizedReverseBooking(bookingInput, {
    ...fake,
    isolatedFakeReverse: ISOLATED_FAKE_REVERSE,
    providerResponse: reverseSuccess,
  });
  assert.equal(duplicate.code, "REVERSE_DUPLICATE");
});

test("timeout or ambiguous reverse responses require reconciliation and are not retried", async () => {
  const fake = createFakeStore();
  const timeout = await executeAuthorizedReverseBooking(bookingInput, {
    ...fake,
    isolatedFakeReverse: ISOLATED_FAKE_REVERSE,
    createReverse: async () => ({
      outcome: "reconciliation_required",
      awbs: [],
      errorCode: "DELHIVERY_TIMEOUT",
      requests: 1,
    }),
  });
  assert.equal(timeout.ok, false);
  assert.equal(timeout.requestStatus, "reconciliation_required");
  assert.equal(timeout.retried, false);
  assert.equal(fake.state.reverseRequests[0].request_status, "reconciliation_required");

  let calls = 0;
  const retry = await executeAuthorizedReverseBooking(bookingInput, {
    ...fake,
    isolatedFakeReverse: ISOLATED_FAKE_REVERSE,
    createReverse: async () => {
      calls += 1;
      return classifyReverseCreateResponse(reverseSuccess);
    },
  });
  assert.equal(retry.code, "REVERSE_DUPLICATE");
  assert.equal(calls, 0);
});

test("createReverseShipment stays closed without the runtime gate", async () => {
  let calls = 0;
  const blocked = await createReverseShipment({
    order: { orderStatus: "delivered", deliveryMethod: "Standard", orderNumber: "9001", customerName: "Asha", phone: "9999999999", pin: "110001", city: "Delhi", state: "DL" },
    adminApproved: true,
    pickupAddress: "12 Market Road",
    returnLocation: "Golden Creation Warehouse",
    items: [{ quantity: 1, deliveredQuantity: 1 }],
    reverseOrderId: "RVP-9001-7",
  }, {
    env: { NODE_ENV: "test", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "staging", DELHIVERY_STAGING_API_TOKEN: "staging-secret", DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com" },
    fetchImpl: async () => {
      calls += 1;
      return { ok: true, status: 200, json: async () => reverseSuccess, text: async () => JSON.stringify(reverseSuccess) };
    },
  });
  assert.equal(blocked.outcome, "not_sent");
  assert.equal(blocked.errorCode, "REVERSE_EXECUTION_DISABLED");
  assert.equal(calls, 0);
});

test("createReverseShipment posts only the reverse create path and never retries", async () => {
  const urls = [];
  const classified = await createReverseShipment({
    order: { orderStatus: "delivered", deliveryMethod: "Standard", orderNumber: "9001", customerName: "Asha", phone: "9999999999", pin: "110001", city: "Delhi", state: "DL" },
    adminApproved: true,
    pickupAddress: "12 Market Road",
    returnLocation: "Golden Creation Warehouse",
    items: [{ quantity: 1, deliveredQuantity: 1 }],
    reverseOrderId: "RVP-9001-7",
  }, {
    env: { NODE_ENV: "test", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "staging", DELHIVERY_STAGING_API_TOKEN: "staging-secret", DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com", DELHIVERY_REVERSE_RUNTIME_ENABLED: "true" },
    fetchImpl: async (url) => {
      urls.push(String(url));
      return {
        ok: true,
        status: 200,
        json: async () => reverseSuccess,
        text: async () => JSON.stringify(reverseSuccess),
      };
    },
  });
  assert.equal(classified.outcome, "booked");
  assert.equal(classified.awbs[0], "86579810000022");
  assert.equal(urls.length, 1);
  assert.match(urls[0], /\/api\/cmu\/create\.json/);
  assert.equal(urls.some((url) => url.includes("/fm/request/new/")), false);
});

test("admin reverse booking route stays shipping-gated and confirmation-gated", async () => {
  const denied = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  requireShippingAccess({ admin: null }, denied, () => {});
  assert.equal(denied.statusCode, 401);
  const forbidden = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  requireShippingAccess({ admin: { id: 9, role: "staff", permissions: ["orders"] } }, forbidden, () => {});
  assert.equal(forbidden.statusCode, 403);

  const handlers = createDelhiveryAdminHandlers({ env: { DELHIVERY_ENABLED: "false" }, query: async () => [] });
  const unconfirmed = { body: null, statusCode: 200, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await handlers.reverseBooking({ admin: { id: 1, role: "super admin" }, body: { returnRequestId: 7, confirm: false, reason: "x", items: [{ orderItemId: 31, quantity: 1 }] } }, unconfirmed);
  assert.equal(unconfirmed.body.code, "REVERSE_CONFIRMATION_REQUIRED");
  assert.equal(unconfirmed.body.providerRequest, false);
});
