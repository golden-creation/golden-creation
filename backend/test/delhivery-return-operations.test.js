/**
 * RTO, return, inspection, refund, and stock-restoration operational completion.
 * Fake DB and fixtures only. No production refund or stock write.
 */
import assert from "node:assert/strict";
import test from "node:test";
import {
  DELHIVERY_RETURN_REFUND_EXECUTION_ENABLED,
  isReturnRefundExecutionEnabled,
} from "../services/delhivery-return-refund-execution-gate.js";
import {
  DELHIVERY_RETURN_STOCK_EXECUTION_ENABLED,
  isReturnStockExecutionEnabled,
} from "../services/delhivery-return-stock-execution-gate.js";
import {
  assertProtectedReturnMutation,
  calculateReturnRefund,
  classifyInspectionQuantities,
  evaluateReturnApproval,
  executeAuthorizedReturnRefund,
  persistItemWiseInspection,
  reconcileRtoFromStoredTracking,
  recordPhysicalReturnReceipt,
  restoreInspectedSellableStock,
  summarizeInspectionItems,
} from "../services/delhivery-return-operations.js";
import {
  DELHIVERY_RETURNS_FINANCIAL_WRITES_ENABLED,
  DELHIVERY_RETURNS_INVENTORY_WRITES_ENABLED,
  describeReturnsLifecycleGates,
} from "../services/delhivery-returns-operations-f80.js";
import { isPickupExecutionEnabled } from "../services/delhivery-pickup.js";
import { isNdrExecutionEnabled } from "../services/delhivery-ndr-execution-gate.js";
import { isCancellationExecutionEnabled } from "../services/delhivery-cancellation-execution-gate.js";
import { isReverseExecutionEnabled } from "../services/delhivery-reverse-execution-gate.js";

test("refund and stock source are prepared while runtime stays off", () => {
  assert.equal(DELHIVERY_RETURN_REFUND_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_RETURN_STOCK_EXECUTION_ENABLED, true);
  assert.equal(isReturnRefundExecutionEnabled({}), false);
  assert.equal(isReturnStockExecutionEnabled({}), false);
  assert.equal(isReturnRefundExecutionEnabled({ DELHIVERY_RETURN_REFUND_RUNTIME_ENABLED: "true" }), true);
  assert.equal(isReturnRefundExecutionEnabled({
    DELHIVERY_RETURN_REFUND_RUNTIME_ENABLED: "true",
    DELHIVERY_RETURN_REFUND_GATE_CLOSED: "true",
  }), false);
  assert.equal(DELHIVERY_RETURNS_FINANCIAL_WRITES_ENABLED, false);
  assert.equal(DELHIVERY_RETURNS_INVENTORY_WRITES_ENABLED, false);
  const gates = describeReturnsLifecycleGates({});
  assert.equal(gates.refundExecutionEnabled, false);
  assert.equal(gates.stockExecutionEnabled, false);
  assert.equal(gates.automaticRefundEnabled, false);
  assert.equal(gates.automaticStockRestorationEnabled, false);
  assert.equal(isPickupExecutionEnabled({}), false);
  assert.equal(isNdrExecutionEnabled({}), false);
  assert.equal(isCancellationExecutionEnabled({}), false);
  assert.equal(isReverseExecutionEnabled({}), false);
});

test("orders 106 and 108 and return request 8 stay protected", () => {
  assert.equal(assertProtectedReturnMutation({ orderNumber: "106" }).code, "ORDER_106_BLOCKED");
  assert.equal(assertProtectedReturnMutation({ orderNumber: "108" }).code, "PROTECTED_LIVE_SHIPMENT");
  assert.equal(assertProtectedReturnMutation({ awb: "48351010003194" }).code, "PROTECTED_LIVE_SHIPMENT");
  assert.equal(assertProtectedReturnMutation({ returnRequestId: 8 }).code, "RETURN_REQUEST_8_PROTECTED");
  assert.equal(evaluateReturnApproval({
    request: { id: 8, status: "Requested", request_type: "Replacement" },
    order: { order_number: "200", order_status: "Delivered" },
    nextStatus: "Approved",
  }).code, "RETURN_REQUEST_8_PROTECTED");
});

test("item-wise inspection requires physical classification totals", () => {
  assert.equal(classifyInspectionQuantities({
    expectedQuantity: 2,
    receivedQuantity: 2,
    sellableQuantity: 1,
    damagedQuantity: 1,
    missingQuantity: 0,
  }).ok, true);
  assert.equal(classifyInspectionQuantities({
    expectedQuantity: 2,
    receivedQuantity: 1,
    sellableQuantity: 1,
    damagedQuantity: 0,
    missingQuantity: 0,
  }).code, "INSPECTION_MISSING_MISMATCH");
  const summary = summarizeInspectionItems([
    { orderItemId: 1, expectedQuantity: 2, receivedQuantity: 1, sellableQuantity: 1, damagedQuantity: 0, missingQuantity: 1 },
  ]);
  assert.equal(summary.ok, true);
  assert.equal(summary.outcome, "incomplete");
  assert.equal(summary.totals.sellableQuantity, 1);
});

test("full and partial refunds split Full Online, COD, and Partial COD", () => {
  const items = [{ id: 11, quantity: 2, line_total: 200 }];
  const full = calculateReturnRefund({
    order: { payment_method: "Full Online", amount_paid: 200, total_amount: 200 },
    items,
    inspectionItems: [{ orderItemId: 11, sellableQuantity: 2 }],
  });
  assert.equal(full.refundKind, "full");
  assert.equal(full.razorpayAmount, 200);
  assert.equal(full.codAmount, 0);

  const partial = calculateReturnRefund({
    order: { payment_method: "Full Online", amount_paid: 200, total_amount: 200 },
    items,
    inspectionItems: [{ orderItemId: 11, sellableQuantity: 1 }],
  });
  assert.equal(partial.refundKind, "partial");
  assert.equal(partial.razorpayAmount, 100);

  const partialCod = calculateReturnRefund({
    order: {
      payment_method: "Partial COD",
      amount_paid: 80,
      cod_due: 120,
      total_amount: 200,
      payment_status: "Paid",
      cod_collected_at: "2026-12-20",
    },
    items,
    inspectionItems: [{ orderItemId: 11, sellableQuantity: 2 }],
  });
  assert.equal(partialCod.razorpayAmount, 80);
  assert.equal(partialCod.codAmount, 120);

  const cod = calculateReturnRefund({
    order: {
      payment_method: "Full COD",
      amount_paid: 200,
      total_amount: 200,
      payment_status: "Paid",
      cod_collected_at: "2026-12-20",
    },
    items,
    inspectionItems: [{ orderItemId: 11, sellableQuantity: 2 }],
  });
  assert.equal(cod.razorpayAmount, 0);
  assert.equal(cod.codAmount, 200);

  const uncollected = calculateReturnRefund({
    order: { payment_method: "Full COD", amount_paid: 0, total_amount: 200, payment_status: "COD Due" },
    items,
    inspectionItems: [{ orderItemId: 11, sellableQuantity: 2 }],
  });
  assert.equal(uncollected.eligibleAmount, 0);
});

function memoryStore() {
  const state = {
    orders: [{
      id: 20,
      order_number: "200",
      order_status: "Delivered",
      payment_method: "Full Online",
      payment_status: "Paid",
      amount_paid: 200,
      cod_due: 0,
      total_amount: 200,
      razorpay_payment_id: "pay_test",
      fulfillment_stock_source: "shop",
    }],
    requests: [{ id: 9, order_id: 20, request_type: "Return", status: "Approved" }],
    rtoRecords: [{ id: 71, shipment_id: 30, order_number: "200", awb_number: "LIVEAWB200", phase: "rto_delivered" }],
    items: [{ id: 11, order_id: 20, product_id: 5, quantity: 2, price: 100, line_total: 200 }],
    shipments: [{ id: 30, order_id: 20, order_number: "200", awb_number: "LIVEAWB200", booking_status: "booked", provider_status: "RT", shipment_type: "forward" }],
    events: [{ awb_number: "LIVEAWB200", raw_status: "RTO Delivered", status_type: "RT", scanned_at: "2026-12-29 10:00:00" }],
    rto: [],
    inspections: [],
    inspectionItems: [],
    refunds: [],
    restorations: [],
    history: [],
  };
  return {
    state,
    async query(sql, params = []) {
      const text = String(sql);
      if (text.includes("FROM return_requests WHERE id")) return state.requests.filter((row) => row.id === params[0]);
      if (text.includes("FROM orders WHERE id")) return state.orders.filter((row) => row.id === params[0]);
      if (text.includes("FROM orders WHERE order_number")) return state.orders.filter((row) => row.order_number === params[0]);
      if (text.includes("SELECT id FROM orders WHERE order_number")) return state.orders.filter((row) => row.order_number === params[0]).map((row) => ({ id: row.id }));
      if (text.includes("FROM delhivery_rto_records WHERE id")) return state.rtoRecords.filter((row) => row.id === params[0]);
      if (text.includes("FROM order_items WHERE order_id")) return state.items.filter((row) => row.order_id === params[0]);
      if (text.includes("FROM delhivery_shipments")) return state.shipments.filter((row) => row.id === params[0]);
      if (text.includes("FROM delhivery_tracking_events")) return state.events.filter((row) => row.awb_number === params[0]);
      if (text.startsWith("INSERT INTO delhivery_rto_records") || text.includes("INSERT INTO delhivery_rto_records")) {
        state.rto.push({ awb: params[2], phase: params[3] });
        return { insertId: 1 };
      }
      if (text.includes("FROM delhivery_return_inspections") && text.includes("return_request_id")) return state.inspections.filter((row) => row.return_request_id === params[0] && row.order_id === params[1]);
      if (text.includes("FROM delhivery_return_inspections WHERE id")) return state.inspections.filter((row) => row.id === params[0]);
      if (text.includes("INSERT INTO delhivery_return_inspections")) {
        const row = {
          id: 41,
          return_request_id: params[0],
          order_id: params[1],
          physical_received: 1,
          inspection_status: "received",
          restore_location: params[3],
        };
        state.inspections.push(row);
        return { insertId: 41 };
      }
      if (text.includes("INSERT INTO delhivery_return_inspection_items")) {
        state.inspectionItems.push({
          inspection_id: params[0],
          order_item_id: params[1],
          product_id: params[2],
          expected_quantity: params[3],
          received_quantity: params[4],
          sellable_quantity: params[5],
          damaged_quantity: params[6],
          missing_quantity: params[7],
        });
        return { insertId: state.inspectionItems.length };
      }
      if (text.includes("UPDATE delhivery_return_inspections")) {
        state.inspections[0].inspection_status = params[0];
        state.inspections[0].sellable_quantity = params[1];
        return { affectedRows: 1 };
      }
      if (text.includes("UPDATE return_requests SET status")) {
        state.requests[0].status = params[0];
        return { affectedRows: 1 };
      }
      if (text.includes("FROM delhivery_return_inspection_items")) return state.inspectionItems.filter((row) => row.inspection_id === params[0]);
      if (text.includes("FROM delhivery_return_refund_operations") && text.includes("SUM")) return [{ refunded: 0 }];
      if (text.includes("INSERT INTO delhivery_return_refund_operations")) {
        if (state.refunds.length) {
          const error = new Error("dup");
          error.code = "ER_DUP_ENTRY";
          throw error;
        }
        state.refunds.push({ id: 51, operation_status: "reserved" });
        return { insertId: 51 };
      }
      if (text.includes("INSERT INTO delhivery_return_stock_operations")) {
        if (state.restorations.length) {
          const error = new Error("dup");
          error.code = "ER_DUP_ENTRY";
          throw error;
        }
        state.restorations.push({ id: 61, operation_status: "reserved" });
        return { insertId: 61 };
      }
      if (text.startsWith("UPDATE")) return { affectedRows: 1 };
      if (text.startsWith("INSERT INTO return_request_history")) {
        state.history.push(params);
        return { insertId: 1 };
      }
      return [];
    },
  };
}

test("RTO reconciliation records origin delivery without restoring stock or refunding", async () => {
  const store = memoryStore();
  const result = await reconcileRtoFromStoredTracking({ shipmentId: 30 }, { query: store.query.bind(store), adminId: 4 });
  assert.equal(result.ok, true);
  assert.equal(result.phase, "rto_delivered");
  assert.equal(result.inspectionRequired, true);
  assert.equal(result.stockRestored, false);
  assert.equal(result.refunded, false);
});

test("receipt, inspection, refund and restore stay gated and duplicate-safe", async () => {
  const store = memoryStore();
  const receipt = await recordPhysicalReturnReceipt({
    returnRequestId: 9,
    confirm: true,
    physicalReceived: true,
    restoreLocation: "shop",
  }, { query: store.query.bind(store), adminId: 4 });
  assert.equal(receipt.ok, true);
  assert.equal(receipt.stockRestored, false);

  const duplicateReceipt = await recordPhysicalReturnReceipt({
    returnRequestId: 9,
    confirm: true,
    physicalReceived: true,
    restoreLocation: "shop",
  }, { query: store.query.bind(store), adminId: 4 });
  assert.equal(duplicateReceipt.code, "RECEIPT_DUPLICATE");

  const inspection = await persistItemWiseInspection({
    inspectionId: 41,
    confirm: true,
    items: [{ orderItemId: 11, productId: 5, expectedQuantity: 2, receivedQuantity: 2, sellableQuantity: 2, damagedQuantity: 0, missingQuantity: 0 }],
  }, { query: store.query.bind(store), adminId: 4 });
  assert.equal(inspection.ok, true);
  assert.equal(inspection.refundEligible, true);

  const refund = await executeAuthorizedReturnRefund({ inspectionId: 41, confirm: true }, {
    query: store.query.bind(store),
    adminId: 4,
    env: {},
  });
  assert.equal(refund.code, "REFUND_EXECUTION_DISABLED");
  assert.equal(refund.reserved, false);
  assert.equal(refund.refunded, false);
  assert.equal(refund.razorpayRequested, false);
  assert.equal(store.state.refunds.length, 0);

  store.state.refunds.push({ id: 51, operation_status: "reserved" });
  const duplicateRefund = await executeAuthorizedReturnRefund({ inspectionId: 41, confirm: true }, {
    query: store.query.bind(store),
    adminId: 4,
    env: { DELHIVERY_RETURN_REFUND_RUNTIME_ENABLED: "true" },
  });
  assert.equal(duplicateRefund.code, "REFUND_DUPLICATE");

  const restore = await restoreInspectedSellableStock({ inspectionId: 41, confirm: true, restoreLocation: "shop" }, {
    query: store.query.bind(store),
    adminId: 4,
    env: {},
  });
  assert.equal(restore.code, "STOCK_RESTORE_EXECUTION_DISABLED");
  assert.equal(restore.reserved, false);
  assert.equal(restore.stockRestored, false);
  assert.equal(store.state.restorations.length, 0);

  const wrongLocation = await restoreInspectedSellableStock({ inspectionId: 41, confirm: true, restoreLocation: "warehouse" }, {
    query: store.query.bind(store),
    adminId: 4,
    env: { DELHIVERY_RETURN_STOCK_RUNTIME_ENABLED: "true" },
  });
  assert.equal(wrongLocation.code, "RESTORE_LOCATION_MISMATCH");

  store.state.restorations.push({ id: 61, operation_status: "reserved" });
  const duplicateRestore = await restoreInspectedSellableStock({ inspectionId: 41, confirm: true, restoreLocation: "shop" }, {
    query: store.query.bind(store),
    adminId: 4,
    env: { DELHIVERY_RETURN_STOCK_RUNTIME_ENABLED: "true" },
  });
  assert.equal(duplicateRestore.code, "STOCK_RESTORE_DUPLICATE");
});

test("physical receipt requires approval and RTO receipt does not restore stock", async () => {
  const store = memoryStore();
  store.state.requests[0].status = "Requested";
  const blocked = await recordPhysicalReturnReceipt({
    returnRequestId: 9,
    confirm: true,
    physicalReceived: true,
    restoreLocation: "shop",
  }, { query: store.query.bind(store), adminId: 4 });
  assert.equal(blocked.code, "RETURN_NOT_APPROVED");

  const rtoReceipt = await recordPhysicalReturnReceipt({
    rtoRecordId: 71,
    confirm: true,
    physicalReceived: true,
    restoreLocation: "shop",
  }, { query: store.query.bind(store), adminId: 4 });
  assert.equal(rtoReceipt.ok, true);
  assert.equal(rtoReceipt.stockRestored, false);
  assert.equal(rtoReceipt.refunded, false);
});
