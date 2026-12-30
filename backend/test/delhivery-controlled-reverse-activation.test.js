/**
 * Controlled reverse pickup activation.
 * Fake DB and fixtures only. No production returns, reverse AWBs, refunds, or stock writes.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDelhiveryAdminHandlers, requireShippingAccess } from "../controllers/delhivery-admin.controller.js";
import {
  DELHIVERY_REVERSE_EXECUTION_ENABLED,
  DELHIVERY_REVERSE_GATE_CLOSED_ENV,
  DELHIVERY_REVERSE_RUNTIME_ENABLED_ENV,
  DELHIVERY_RETURNS_FINANCIAL_WRITES_ENABLED,
  DELHIVERY_RETURNS_INVENTORY_WRITES_ENABLED,
  describeControlledReverseGateClosure,
  describeReturnsLifecycleGates,
  evaluateReverseExecutionGates,
  isReverseExecutionEnabled,
} from "../services/delhivery-returns-operations-f80.js";
import {
  executeAuthorizedReverseBooking,
  previewAuthorizedReverseBooking,
} from "../services/delhivery-reverse-booking.js";
import { ISOLATED_FAKE_REVERSE } from "../services/delhivery-returns.js";
import {
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
} from "../services/delhivery-pickup.js";
import { DELHIVERY_CANCELLATION_EXECUTION_ENABLED } from "../services/delhivery-shipment-lifecycle.js";
import { DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED } from "../services/delhivery-shipping-policy.js";
import { DELHIVERY_NOTIFICATION_WORKER_ENABLED } from "../services/delhivery-notification-integration.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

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
  };

  const query = async (sql, params = []) => {
    const text = String(sql);
    if (text.includes("FROM return_requests rr")) {
      return state.returns.filter((row) => row.id === params[0]);
    }
    if (text.includes("FROM order_items WHERE order_id")) return state.items;
    if (text.includes("FROM delhivery_shipments") && text.includes("booking_status = 'booked'")) {
      return state.shipments.filter((row) => row.order_id === params[0] && row.booking_status === "booked" && row.awb_number);
    }
    if (text.includes("FROM delhivery_reverse_requests") && text.includes("WHERE order_id")) {
      return state.reverseRequests.filter((row) => row.order_id === params[0]);
    }
    if (text.includes("SUM(i.quantity)")) return [];
    if (text.includes("SELECT order_id FROM return_requests WHERE id")) {
      const row = state.returns.find((item) => item.id === params[0]);
      return row ? [{ order_id: row.order_id }] : [];
    }
    if (text.includes("SELECT id FROM orders WHERE id")) return [{ id: params[0] }];
    if (text.includes("SELECT id FROM order_items WHERE order_id")) return state.items;
    if (text.includes("SELECT id FROM delhivery_shipments WHERE awb_number IS NOT NULL AND awb_number")) {
      return state.shipments.filter((row) => row.awb_number === params[0]).map((row) => ({ id: row.id }));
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
      };
      state.reverseRequests.push(row);
      return { insertId: row.id };
    }
    if (text.includes("INSERT INTO delhivery_reverse_items")) {
      state.reverseItems.push({ reverse_request_id: params[0], order_item_id: params[1], quantity: params[2] });
      return { insertId: state.reverseItems.length };
    }
    if (text.includes("INSERT INTO delhivery_reverse_attempts")) {
      state.reverseAttempts.push({
        id: state.nextAttemptId++,
        reverse_request_id: params[0],
        attempt_status: "in_flight",
        error_code: "",
      });
      return { insertId: state.reverseAttempts.length };
    }
    if (text.includes("SELECT id FROM delhivery_shipments WHERE awb_number =")) {
      return state.shipments.filter((row) => row.awb_number === params[0]).map((row) => ({ id: row.id }));
    }
    if (text.includes("FROM delhivery_reverse_requests WHERE reverse_awb")) {
      return state.reverseRequests.filter((row) => row.reverse_awb === params[0] && row.id !== params[1]);
    }
    if (text.includes("UPDATE delhivery_reverse_requests SET reverse_awb")) {
      const row = state.reverseRequests.find((item) => item.id === params[1]);
      if (row) {
        row.reverse_awb = params[0];
        row.request_status = "booked";
      }
      return { affectedRows: row ? 1 : 0 };
    }
    if (text.includes("INSERT INTO delhivery_shipments")) {
      const row = {
        id: state.nextShipmentId++,
        order_id: params[0],
        order_number: params[1],
        awb_number: params[3],
        booking_status: "booked",
        shipment_type: "reverse",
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
    if (text.includes("UPDATE delhivery_reverse_requests SET request_status")) {
      const row = state.reverseRequests.find((item) => item.id === params[1]);
      if (row) row.request_status = params[0];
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

test("reverse source is prepared while runtime and effective execution stay default OFF", () => {
  assert.equal(DELHIVERY_REVERSE_EXECUTION_ENABLED, true);
  assert.equal(isReverseExecutionEnabled({}), false);
  assert.equal(isReverseExecutionEnabled({ [DELHIVERY_REVERSE_RUNTIME_ENABLED_ENV]: "true" }), true);
  assert.equal(isReverseExecutionEnabled({
    [DELHIVERY_REVERSE_RUNTIME_ENABLED_ENV]: "true",
    [DELHIVERY_REVERSE_GATE_CLOSED_ENV]: "true",
  }), false);
  const closed = describeReturnsLifecycleGates({});
  assert.equal(closed.reverseExecutionEnabled, false);
  assert.equal(closed.reverseSourceGateEnabled, true);
  assert.equal(closed.reverseRuntimeEnabled, false);
  assert.equal(closed.automaticRefundEnabled, false);
  assert.equal(closed.automaticStockRestorationEnabled, false);
  assert.equal(DELHIVERY_RETURNS_FINANCIAL_WRITES_ENABLED, false);
  assert.equal(DELHIVERY_RETURNS_INVENTORY_WRITES_ENABLED, false);
});

test("effective reverse gate requires source, runtime, and a clear kill-switch", () => {
  assert.equal(evaluateReverseExecutionGates({
    sourceEnabled: true,
    env: { [DELHIVERY_REVERSE_RUNTIME_ENABLED_ENV]: "true" },
  }).reverseExecutionEnabled, true);
  assert.equal(evaluateReverseExecutionGates({
    sourceEnabled: true,
    env: {},
  }).reverseExecutionEnabled, false);
  assert.equal(evaluateReverseExecutionGates({
    sourceEnabled: false,
    env: { [DELHIVERY_REVERSE_RUNTIME_ENABLED_ENV]: "true" },
  }).reverseExecutionEnabled, false);
  assert.equal(isReverseExecutionEnabled({}), false);
  assert.equal(evaluateReverseExecutionGates({
    sourceEnabled: true,
    env: {
      [DELHIVERY_REVERSE_RUNTIME_ENABLED_ENV]: "true",
      [DELHIVERY_REVERSE_GATE_CLOSED_ENV]: "true",
    },
  }).reverseExecutionEnabled, false);
  const closure = describeControlledReverseGateClosure();
  assert.match(closure.immediate, /DELHIVERY_REVERSE_GATE_CLOSED/);
  assert.match(closure.durable, /DELHIVERY_REVERSE_EXECUTION_ENABLED = false/);
  assert.equal(closure.independentOfRefund, true);
  assert.equal(closure.independentOfStockRestoration, true);
  assert.equal(closure.independentOfPhysicalReceipt, true);
});

test("request bodies cannot open reverse execution and closed gate never calls the provider", async () => {
  const fake = createFakeStore();
  let calls = 0;
  const result = await executeAuthorizedReverseBooking({
    ...bookingInput,
    reverseExecutionEnabled: true,
    DELHIVERY_REVERSE_RUNTIME_ENABLED: "true",
  }, {
    ...fake,
    env: {},
    createReverse: async () => {
      calls += 1;
      return { outcome: "booked", awbs: ["86579810000022"], requests: 1 };
    },
  });
  assert.equal(result.code, "REVERSE_EXECUTION_DISABLED");
  assert.equal(result.providerRequest, false);
  assert.equal(calls, 0);
  assert.equal(fake.state.reverseRequests.length, 0);
});

test("kill-switch overrides runtime even when the source gate is prepared", async () => {
  const fake = createFakeStore();
  let calls = 0;
  const result = await executeAuthorizedReverseBooking(bookingInput, {
    ...fake,
    env: {
      [DELHIVERY_REVERSE_RUNTIME_ENABLED_ENV]: "true",
      [DELHIVERY_REVERSE_GATE_CLOSED_ENV]: "true",
    },
    createReverse: async () => {
      calls += 1;
      return { outcome: "booked", awbs: ["86579810000022"], requests: 1 };
    },
  });
  assert.equal(result.code, "REVERSE_EXECUTION_DISABLED");
  assert.equal(calls, 0);
  assert.equal(fake.state.reverseRequests.length, 0);
});

test("return request 8 shape stays ineligible: Replacement and Requested", async () => {
  const replacement = createFakeStore({
    returnRow: { id: 8, request_type: "Replacement", status: "Requested", order_id: 28, order_number: "28" },
  });
  const preview = await previewAuthorizedReverseBooking({
    returnRequestId: 8,
    orderNumber: "28",
    items: [{ orderItemId: 31, quantity: 1 }],
  }, replacement);
  assert.equal(preview.code, "RETURN_TYPE_UNSUPPORTED");
  const booked = await executeAuthorizedReverseBooking({
    returnRequestId: 8,
    orderNumber: "28",
    items: [{ orderItemId: 31, quantity: 1 }],
    confirm: true,
    reason: "should not book",
  }, replacement);
  assert.equal(booked.code, "REVERSE_EXECUTION_DISABLED");
  assert.equal(replacement.state.reverseRequests.length, 0);
  const isolated = await executeAuthorizedReverseBooking({
    returnRequestId: 8,
    orderNumber: "28",
    items: [{ orderItemId: 31, quantity: 1 }],
    confirm: true,
    reason: "should not book",
  }, {
    ...replacement,
    isolatedFakeReverse: ISOLATED_FAKE_REVERSE,
    providerResponse: reverseSuccess,
  });
  assert.equal(isolated.code, "RETURN_TYPE_UNSUPPORTED");
  assert.equal(replacement.state.reverseRequests.length, 0);
});

test("approved return, delivered order, quantities, confirmation, and shipping access remain required", async () => {
  const pending = createFakeStore({ returnRow: { status: "Requested" } });
  assert.equal((await previewAuthorizedReverseBooking(bookingInput, pending)).code, "RETURN_NOT_APPROVED");

  const undelivered = createFakeStore({ returnRow: { order_status: "Dispatched" } });
  assert.equal((await previewAuthorizedReverseBooking(bookingInput, undelivered)).code, "ORDER_NOT_DELIVERED");

  const overflow = createFakeStore();
  assert.equal((await previewAuthorizedReverseBooking({
    ...bookingInput,
    items: [{ orderItemId: 31, quantity: 3 }],
  }, overflow)).ok, false);

  const unconfirmed = await executeAuthorizedReverseBooking({ ...bookingInput, confirm: false }, createFakeStore());
  assert.equal(unconfirmed.code, "REVERSE_CONFIRMATION_REQUIRED");

  const denied = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  requireShippingAccess({ admin: { id: 4, role: "staff", permissions: [] } }, denied, () => {});
  assert.equal(denied.statusCode, 403);
});

test("isolated reverse booking still keeps refunds, stock, receipt, and second pickup OFF", async () => {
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
  assert.equal(result.refunded, false);
  assert.equal(result.stockRestored, false);
  assert.equal(result.physicalReceiptVerified, false);
  assert.equal(result.pickupRequested, false);
  const duplicate = await executeAuthorizedReverseBooking(bookingInput, {
    ...fake,
    isolatedFakeReverse: ISOLATED_FAKE_REVERSE,
    providerResponse: reverseSuccess,
  });
  assert.equal(duplicate.code, "REVERSE_DUPLICATE");
});

test("admin status reports the effective reverse runtime gate", async () => {
  const closed = createDelhiveryAdminHandlers({
    env: { DELHIVERY_ENABLED: "false" },
    query: async () => [],
  });
  const closedRes = { body: null, json(body) { this.body = body; return this; } };
  closed.status({ admin: { id: 1, role: "super admin" } }, closedRes);
  assert.equal(closedRes.body.reverseExecutionEnabled, false);
  assert.equal(closedRes.body.reverseSourceGateEnabled, true);
  assert.equal(closedRes.body.reverseRuntimeEnabled, false);
  assert.equal(closedRes.body.reverseGateClosed, false);
  assert.equal(closedRes.body.returnsLifecycleGates.reverseExecutionEnabled, false);

  const runtimeOnly = createDelhiveryAdminHandlers({
    env: {
      DELHIVERY_ENABLED: "false",
      [DELHIVERY_REVERSE_RUNTIME_ENABLED_ENV]: "true",
    },
    query: async () => [],
  });
  const runtimeRes = { body: null, json(body) { this.body = body; return this; } };
  runtimeOnly.status({ admin: { id: 1, role: "super admin" } }, runtimeRes);
  assert.equal(runtimeRes.body.reverseExecutionEnabled, true);
  assert.equal(runtimeRes.body.reverseRuntimeEnabled, true);

  const killed = createDelhiveryAdminHandlers({
    env: {
      DELHIVERY_ENABLED: "false",
      [DELHIVERY_REVERSE_RUNTIME_ENABLED_ENV]: "true",
      [DELHIVERY_REVERSE_GATE_CLOSED_ENV]: "true",
    },
    query: async () => [],
  });
  const killedRes = { body: null, json(body) { this.body = body; return this; } };
  killed.status({ admin: { id: 1, role: "super admin" } }, killedRes);
  assert.equal(killedRes.body.reverseExecutionEnabled, false);
  assert.equal(killedRes.body.reverseGateClosed, true);
});

test("other production gates and holds stay closed", () => {
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_WORKER_ENABLED, false);
  const source = fs.readFileSync(path.join(__dirname, "../services/delhivery-returns-operations-f80.js"), "utf8");
  assert.match(source, /DELHIVERY_PROTECTED_LIVE_ORDER_NUMBER = "108"/);
  assert.match(source, /DELHIVERY_BLOCKED_ORDER_NUMBER = "106"/);
  const ui = fs.readFileSync(path.join(__dirname, "../../saas-panel/src/pages/DelhiveryManagement.jsx"), "utf8");
  assert.match(ui, /status\?\.reverseExecutionEnabled \? "ON" : "OFF"/);
  assert.match(ui, /status\?\.reverseRuntimeEnabled \? "ON" : "OFF"/);
  assert.match(ui, /status\?\.reverseGateClosed \? "CLOSED" : "clear"/);
});
