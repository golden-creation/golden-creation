/**
 * Delhivery shipment cancellation operational completion.
 * Fake DB and fixtures only. No production cancellation, refund, or stock write.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createDelhiveryAdminHandlers, requireShippingAccess } from "../controllers/delhivery-admin.controller.js";
import {
  DELHIVERY_CANCELLATION_EXECUTION_ENABLED,
  DELHIVERY_CANCELLATION_GATE_CLOSED_ENV,
  DELHIVERY_CANCELLATION_RUNTIME_ENABLED_ENV,
  describeControlledCancellationGateClosure,
  evaluateCancellationExecutionGates,
  isCancellationExecutionEnabled,
} from "../services/delhivery-cancellation-execution-gate.js";
import {
  evaluateCancellationPrerequisites,
  interpretCancellationResponse,
  requestProviderCancellation,
  reserveDurableCancellation,
  runDurableProviderCancellation,
} from "../services/delhivery-shipment-lifecycle.js";
import {
  executeAuthorizedShipmentCancellation,
  listCancellationAuditHistory,
  loadCancellationShipment,
  reconcileCancellationTracking,
} from "../services/delhivery-cancellation-operations.js";
import { classifyProviderTrackingStatus } from "../services/delhivery-tracking-classification.js";
import { isReverseExecutionEnabled } from "../services/delhivery-reverse-execution-gate.js";
import { DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED } from "../services/delhivery-shipping-policy.js";
import { DELHIVERY_NOTIFICATION_WORKER_ENABLED } from "../services/delhivery-notification-integration.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const manifestedShipment = {
  id: 9,
  orderId: 4,
  orderNumber: "9001",
  bookingStatus: "booked",
  awbNumber: "LIVEAWB1",
  bookingReference: "GC-1",
  rawStatus: "Manifested",
  providerStatus: "UD",
  shipmentType: "forward",
};

function stagingEnv(overrides = {}) {
  return {
    NODE_ENV: "test",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "staging",
    DELHIVERY_STAGING_API_TOKEN: "cancellation-test-token",
    ...overrides,
  };
}

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

test("cancellation source is prepared while runtime and effective execution stay default OFF", () => {
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);
  assert.equal(isCancellationExecutionEnabled({}), false);
  assert.equal(isCancellationExecutionEnabled({ [DELHIVERY_CANCELLATION_RUNTIME_ENABLED_ENV]: "true" }), true);
  assert.equal(isCancellationExecutionEnabled({
    [DELHIVERY_CANCELLATION_RUNTIME_ENABLED_ENV]: "true",
    [DELHIVERY_CANCELLATION_GATE_CLOSED_ENV]: "true",
  }), false);
  const closed = evaluateCancellationExecutionGates({ env: {} });
  assert.equal(closed.sourceEnabled, true);
  assert.equal(closed.runtimeEnabled, false);
  assert.equal(closed.killSwitchClosed, false);
  assert.equal(closed.cancellationExecutionEnabled, false);
  const closure = describeControlledCancellationGateClosure();
  assert.match(closure.immediate, /DELHIVERY_CANCELLATION_GATE_CLOSED/);
  assert.equal(closure.acknowledgementIsNotTerminal, true);
  assert.equal(closure.independentOfRefund, true);
  assert.equal(closure.independentOfStockRestoration, true);
});

test("request bodies and source flag alone cannot open cancellation", async () => {
  let calls = 0;
  const closed = await requestProviderCancellation(manifestedShipment, {
    confirm: true,
    liveEnabled: true,
    activate: true,
    env: { ...stagingEnv(), DELHIVERY_CANCELLATION_EXECUTION_ENABLED: "true" },
    fetchImpl: async () => { calls += 1; throw new Error("network"); },
  });
  assert.equal(closed.code, "CANCELLATION_EXECUTION_DISABLED");
  assert.equal(closed.providerRequest, false);
  assert.equal(closed.cancelled, false);
  assert.equal(calls, 0);
});

test("Manifested eligibility uses tracking raw status and rejects later states", () => {
  assert.equal(evaluateCancellationPrerequisites(manifestedShipment, { confirm: true }).ok, true);
  assert.equal(evaluateCancellationPrerequisites({ ...manifestedShipment, rawStatus: "UD" }, { confirm: true }).code, "CANCELLATION_STATE_UNSUPPORTED");
  assert.equal(evaluateCancellationPrerequisites({ ...manifestedShipment, rawStatus: "", providerStatus: "" }, { confirm: true }).code, "CANCELLATION_STATE_UNRESOLVED");
  assert.equal(evaluateCancellationPrerequisites({ ...manifestedShipment, rawStatus: "In Transit" }, { confirm: true }).code, "CANCELLATION_STATE_UNSUPPORTED");
  assert.equal(evaluateCancellationPrerequisites({ ...manifestedShipment, orderNumber: "108", awbNumber: "48351010003194" }, { confirm: true }).ok, false);
  assert.equal(evaluateCancellationPrerequisites({ ...manifestedShipment, orderNumber: "106" }, { confirm: true }).ok, false);
});

test("identity loader uses latest tracking raw status instead of provider UD", async () => {
  const query = async (sql) => {
    const text = String(sql);
    if (text.includes("FROM delhivery_shipments")) {
      return [{
        id: 9,
        orderId: 4,
        orderNumber: "9001",
        awbNumber: "LIVEAWB1",
        bookingReference: "GC-1",
        bookingStatus: "booked",
        providerStatus: "UD",
        shipmentType: "forward",
      }];
    }
    if (text.includes("FROM delhivery_tracking_events")) return [{ rawStatus: "Manifested" }];
    if (text.includes("FROM delhivery_cancellation_operations")) return [];
    throw new Error(text);
  };
  const loaded = await loadCancellationShipment(query, 9);
  assert.equal(loaded.rawStatus, "Manifested");
  assert.equal(loaded.providerStatus, "UD");
  assert.equal(evaluateCancellationPrerequisites(loaded, { confirm: true }).ok, true);
});

test("acknowledgement is not terminal cancellation and tracking remains Manifested", async () => {
  const interpreted = interpretCancellationResponse(200, {
    status: true,
    remark: "Shipment has been cancelled.",
    waybill: "LIVEAWB1",
  }, "LIVEAWB1");
  assert.equal(interpreted.acknowledged, true);
  assert.equal(interpreted.cancelled, false);
  assert.equal(interpreted.confirmed, false);
  assert.equal(interpreted.terminalTracking, false);
  const tracking = classifyProviderTrackingStatus("UD", "Manifested");
  assert.notEqual(tracking.classification, "cancelled");
  const reconciled = reconcileCancellationTracking({
    acknowledged: true,
    rawStatus: "Manifested",
    statusType: "UD",
  });
  assert.equal(reconciled.cancelled, false);
  assert.equal(reconciled.confirmed, false);
  assert.equal(reconciled.stillManifested, true);
  assert.equal(reconciled.reconciliationRequired, true);
  assert.equal(reconciled.refundsPayment, false);
  assert.equal(reconciled.restoresStock, false);
});

test("durable cancellation stays closed without runtime and does not refund or restore stock", async () => {
  let calls = 0;
  let persistenceCalls = 0;
  const closed = await runDurableProviderCancellation(manifestedShipment, {
    confirm: true,
    adminId: 7,
    shipmentId: 9,
    env: stagingEnv(),
    persistence: { getConnection() { persistenceCalls += 1; } },
    fetchImpl: async () => { calls += 1; throw new Error("network"); },
  });
  assert.equal(closed.code, "CANCELLATION_EXECUTION_DISABLED");
  assert.equal(closed.reservationWritten, false);
  assert.equal(closed.refundsPayment, false);
  assert.equal(closed.restoresStock, false);
  assert.equal(calls, 0);
  assert.equal(persistenceCalls, 0);
});

test("authorized admin cancellation stays closed, shipping access is required, and audit fails closed without schema", async () => {
  const handlers = createDelhiveryAdminHandlers({
    query: async (sql) => {
      const text = String(sql);
      if (text.includes("FROM delhivery_shipments")) return [manifestedShipment];
      if (text.includes("FROM delhivery_tracking_events")) return [{ rawStatus: "Manifested" }];
      if (text.includes("FROM delhivery_cancellation_operations")) {
        const error = new Error("missing");
        error.code = "ER_NO_SUCH_TABLE";
        throw error;
      }
      return [manifestedShipment];
    },
    env: stagingEnv(),
    fetchImpl: async () => { throw new Error("network"); },
  });
  const statusRes = { body: null, json(body) { this.body = body; return this; } };
  handlers.status({}, statusRes);
  assert.equal(statusRes.body.cancellationExecutionEnabled, false);
  assert.equal(statusRes.body.cancellationSourceGateEnabled, true);
  assert.equal(statusRes.body.cancellationRuntimeEnabled, false);
  assert.equal(statusRes.body.cancellationGateClosed, false);
  assert.equal(statusRes.body.reverseExecutionEnabled, isReverseExecutionEnabled(stagingEnv()));

  const cancel = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await handlers.cancel({ params: { id: "9" }, body: { confirm: true, liveEnabled: true }, admin: { id: 7 } }, cancel);
  assert.equal(cancel.statusCode, 409);
  assert.equal(cancel.body.code, "CANCELLATION_EXECUTION_DISABLED");
  assert.equal(cancel.body.cancelled, false);
  assert.equal(cancel.body.refundsPayment, false);
  assert.equal(cancel.body.restoresStock, false);
  assert.equal(cancel.body.providerRequest, false);

  const history = await listCancellationAuditHistory(async () => {
    const error = new Error("missing");
    error.code = "ER_NO_SUCH_TABLE";
    throw error;
  });
  assert.equal(history.schemaReady, false);
  assert.equal(history.code, "CANCELLATION_SCHEMA_MISSING");
  assert.deepEqual(history.rows, []);

  const denied = { statusCode: 0, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  requireShippingAccess({ admin: { id: 3, role: "staff", permissions: [] } }, denied, () => {});
  assert.equal(denied.statusCode, 403);
});

test("runtime-enabled authorized cancellation still treats acknowledgement as non-terminal", async () => {
  const operations = [];
  const persistence = {
    getConnection(callback) {
      callback(null, {
        beginTransaction(cb) { cb(); },
        commit(cb) { cb(); },
        rollback(cb) { cb(); },
        release() {},
        destroy() {},
        query(sql, params, cb) {
          const text = String(sql).replace(/\s+/g, " ");
          if (text.includes("FROM delhivery_shipments")) {
            cb(null, [{
              id: 9,
              order_id: 4,
              awb_number: "LIVEAWB1",
              booking_reference: "GC-1",
              booking_status: "booked",
              provider_status: "UD",
              shipment_type: "forward",
            }]);
            return;
          }
          if (text.includes("FROM delhivery_tracking_events")) {
            cb(null, [{ raw_status: "Manifested" }]);
            return;
          }
          if (text.includes("FROM delhivery_pickup_shipments")) {
            cb(null, []);
            return;
          }
          if (text.includes("FROM delhivery_booking_attempts")) {
            cb(null, []);
            return;
          }
          if (text.includes("FROM delhivery_cancellation_operations") && text.includes("FOR UPDATE")) {
            cb(null, operations.filter((row) => ["reserved", "confirmed", "reconciliation_required"].includes(row.operation_status)));
            return;
          }
          if (text.includes("INSERT INTO delhivery_cancellation_operations")) {
            const row = {
              id: 1,
              shipment_id: 9,
              awb_number: "LIVEAWB1",
              booking_reference: "GC-1",
              owner_admin_id: 7,
              operation_status: "reserved",
            };
            operations.push(row);
            cb(null, { insertId: 1, affectedRows: 1 });
            return;
          }
          if (text.includes("FROM delhivery_cancellation_operations") && text.includes("WHERE id =")) {
            cb(null, operations.filter((row) => Number(row.id) === Number(params[0])));
            return;
          }
          if (text.includes("UPDATE delhivery_cancellation_operations")) {
            operations[0].operation_status = params[0];
            operations[0].provider_outcome = params[1];
            operations[0].error_code = params[2];
            cb(null, { affectedRows: 1 });
            return;
          }
          cb(new Error(text));
        },
      });
    },
  };
  let calls = 0;
  const result = await executeAuthorizedShipmentCancellation(manifestedShipment, {
    confirm: true,
    adminId: 7,
  }, {
    env: stagingEnv({ [DELHIVERY_CANCELLATION_RUNTIME_ENABLED_ENV]: "true" }),
    persistence,
    injectedTestExecution: true,
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ status: true, remark: "Shipment has been cancelled.", waybill: "LIVEAWB1" });
    },
  });
  assert.equal(result.code, "CANCELLATION_RECONCILIATION_REQUIRED");
  assert.equal(calls, 1);
  assert.equal(result.cancelled, false);
  assert.equal(result.confirmed, false);
  assert.equal(result.refundsPayment, false);
  assert.equal(result.restoresStock, false);
  assert.equal(result.stillManifested, true);
  assert.equal(result.reconciliationRequired, true);
});

function reservationFake(row) {
  return {
    getConnection(callback) {
      callback(null, {
        beginTransaction(cb) { cb(); },
        commit(cb) { cb(); },
        rollback(cb) { cb(); },
        release() {},
        destroy() {},
        query(sql, params, cb) {
          const text = String(sql).replace(/\s+/g, " ");
          if (text.includes("FROM delhivery_shipments")) {
            cb(null, [{ ...row }]);
            return;
          }
          if (text.includes("FROM delhivery_tracking_events")) {
            cb(null, [{ raw_status: "Manifested" }]);
            return;
          }
          if (text.includes("FROM delhivery_pickup_shipments")) {
            cb(null, []);
            return;
          }
          if (text.includes("FROM delhivery_booking_attempts")) {
            cb(null, []);
            return;
          }
          if (text.includes("FROM delhivery_cancellation_operations")) {
            cb(null, []);
            return;
          }
          if (text.includes("INSERT INTO delhivery_cancellation_operations")) {
            cb(null, { insertId: 1, affectedRows: 1 });
            return;
          }
          cb(new Error(text));
        },
      });
    },
  };
}

test("durable reservation reloads order number and AWB so orders 106 and 108 stay protected", async () => {
  const blocked106 = await reserveDurableCancellation({
    id: 106,
    orderId: 106,
    bookingStatus: "booked",
    awbNumber: "LIVEAWB106",
    bookingReference: "GC-106",
    rawStatus: "Manifested",
    providerStatus: "UD",
    shipmentType: "forward",
  }, { confirm: true, adminId: 7, shipmentId: 106 }, reservationFake({
    id: 106,
    order_id: 106,
    order_number: "106",
    awb_number: "LIVEAWB106",
    booking_reference: "GC-106",
    booking_status: "booked",
    provider_status: "UD",
    shipment_type: "forward",
  }));
  assert.equal(blocked106.code, "ORDER_106_BLOCKED");
  assert.equal(blocked106.reservationWritten, false);
  assert.equal(blocked106.providerRequest, false);

  const blocked108 = await reserveDurableCancellation({
    id: 108,
    orderId: 108,
    bookingStatus: "booked",
    awbNumber: "48351010003194",
    bookingReference: "GC-108",
    rawStatus: "Manifested",
    providerStatus: "UD",
    shipmentType: "forward",
  }, { confirm: true, adminId: 7, shipmentId: 108 }, reservationFake({
    id: 108,
    order_id: 108,
    order_number: "108",
    awb_number: "48351010003194",
    booking_reference: "GC-108",
    booking_status: "booked",
    provider_status: "UD",
    shipment_type: "forward",
  }));
  assert.equal(blocked108.code, "PROTECTED_LIVE_SHIPMENT");
  assert.equal(blocked108.reservationWritten, false);
  assert.equal(blocked108.providerRequest, false);
});

test("production cancellation ignores client synthetic confirmation and stays non-terminal", async () => {
  const handlers = createDelhiveryAdminHandlers({
    query: async (sql) => {
      const text = String(sql);
      if (text.includes("FROM delhivery_shipments")) return [manifestedShipment];
      if (text.includes("FROM delhivery_tracking_events")) return [{ rawStatus: "Manifested" }];
      if (text.includes("FROM delhivery_cancellation_operations")) return [];
      return [manifestedShipment];
    },
    env: stagingEnv(),
    fetchImpl: async () => { throw new Error("network"); },
  });
  const cancel = { statusCode: 200, body: null, status(code) { this.statusCode = code; return this; }, json(body) { this.body = body; return this; } };
  await handlers.cancel({
    params: { id: "9" },
    body: {
      confirm: true,
      syntheticTrustedResult: { source: "fake-only", confirmed: true },
      liveEnabled: true,
    },
    admin: { id: 7 },
  }, cancel);
  assert.equal(cancel.statusCode, 409);
  assert.equal(cancel.body.code, "CANCELLATION_EXECUTION_DISABLED");
  assert.equal(cancel.body.cancelled, false);
  assert.notEqual(cancel.body.confirmed, true);
  assert.equal(cancel.body.refundsPayment, false);
  assert.equal(cancel.body.restoresStock, false);
  assert.equal(cancel.body.providerRequest, false);
});

test("other production holds stay in place", () => {
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_WORKER_ENABLED, false);
  const ui = fs.readFileSync(path.join(__dirname, "../../saas-panel/src/pages/DelhiveryManagement.jsx"), "utf8");
  assert.match(ui, /status\?\.cancellationRuntimeEnabled \? "ON" : "OFF"/);
  assert.match(ui, /status\?\.cancellationGateClosed \? "CLOSED" : "clear"/);
  assert.match(ui, /status\?\.reverseExecutionEnabled \? "ON" : "OFF"/);
  const routes = fs.readFileSync(path.join(__dirname, "../routes/admin.routes.js"), "utf8");
  assert.match(routes, /router\.get\("\/delhivery\/cancellations", requireShippingAccess, listDelhiveryCancellations\)/);
});
