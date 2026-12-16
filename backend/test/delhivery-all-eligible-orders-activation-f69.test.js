/**
 * STEP 29-F69 — All-eligible manual booking activation (fake-only).
 * Reuses B107 booking harness coverage; this file locks activation gates,
 * kill-switch, production deps composition, and admin UI permission helpers.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED,
  DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER,
  DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS,
  DELHIVERY_BOOKING_GATE_CLOSED_ENV,
  DELHIVERY_LIVE_BOOKING_ENABLED,
  DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED,
  describeAllEligibleBookingGateClosure,
  isAllEligibleOrdersBookingEnabled,
  isBookingGateClosed,
  isProductionBookingPathOpen,
} from "../services/delhivery-live-booking-adapter.js";
import {
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
} from "../services/delhivery-pickup.js";
import {
  DELHIVERY_TRACKING_PERSIST_ENABLED,
  DELHIVERY_TRACKING_SCHEDULER_ENABLED,
  DELHIVERY_ORDER_STATUS_SYNC_ENABLED,
  DELHIVERY_NOTIFICATION_DISPATCH_ENABLED,
} from "../services/delhivery-lifecycle.js";
import { DELHIVERY_ACCOUNTS_POSTING_ENABLED } from "../services/delhivery-accounts.js";
import { DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, checkoutEnabled } from "../services/delhivery-shipping-policy.js";
import { DELHIVERY_CANCELLATION_EXECUTION_ENABLED } from "../services/delhivery-shipment-lifecycle.js";
import { DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, DELHIVERY_INVENTORY_ON_AWB_ENABLED } from "../services/delhivery-release-candidate.js";
import { createDelhiveryAdminHandlers } from "../controllers/delhivery-admin.controller.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("F69 activation gates: ALL=true SINGLE=false BLOCKED=[106] pickup and automation closed", () => {
  assert.equal(DELHIVERY_LIVE_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED, true);
  assert.equal(DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED, false);
  assert.equal(DELHIVERY_AUTHORIZED_BOOKING_ORDER_NUMBER, "108");
  assert.deepEqual([...DELHIVERY_BLOCKED_PRODUCTION_BOOKING_ORDER_NUMBERS], ["106"]);
  assert.equal(isAllEligibleOrdersBookingEnabled({}), true);
  assert.equal(isProductionBookingPathOpen({}), true);
  assert.equal(isBookingGateClosed({}), false);

  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, false);
  assert.equal(DELHIVERY_TRACKING_PERSIST_ENABLED, false);
  assert.equal(DELHIVERY_TRACKING_SCHEDULER_ENABLED, false);
  assert.equal(DELHIVERY_ORDER_STATUS_SYNC_ENABLED, false);
  assert.equal(DELHIVERY_NOTIFICATION_DISPATCH_ENABLED, false);
  assert.equal(DELHIVERY_ACCOUNTS_POSTING_ENABLED, false);
  assert.equal(DELHIVERY_INVENTORY_ON_AWB_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED, false);
  assert.equal(DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED, false);
  assert.equal(checkoutEnabled({}), false);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, false);

  const closure = describeAllEligibleBookingGateClosure();
  assert.match(closure.immediate, new RegExp(DELHIVERY_BOOKING_GATE_CLOSED_ENV));
  assert.match(closure.durable, /DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED = false/);
  assert.equal(closure.reopenRequiresOwnerApproval, true);
});

test("F69 admin status exposes open path and kill-switch closure", () => {
  const openHandlers = createDelhiveryAdminHandlers({
    env: { NODE_ENV: "production", DELHIVERY_ENV: "production" },
    query: async () => [],
  });
  const openRes = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(p) { this.body = p; return this; } };
  openHandlers.status({}, openRes);
  assert.equal(openRes.body.allEligibleOrdersBookingEnabled, true);
  assert.equal(openRes.body.singleOrderBookingEnabled, false);
  assert.equal(openRes.body.productionBookingPathOpen, true);
  assert.equal(openRes.body.bookingGateClosed, false);
  assert.deepEqual(openRes.body.blockedBookingOrderNumbers, ["106"]);
  assert.equal(openRes.body.pickupExecutionEnabled, false);
  const byName = Object.fromEntries((openRes.body.futureModules || []).map((m) => [m.name, m.status]));
  assert.equal(byName["AWB and shipment booking"], "active");
  assert.equal(byName["Pickup scheduling"], "implemented_gated");

  const closedHandlers = createDelhiveryAdminHandlers({
    env: { NODE_ENV: "production", DELHIVERY_ENV: "production", [DELHIVERY_BOOKING_GATE_CLOSED_ENV]: "true" },
    query: async () => [],
  });
  const closedRes = { statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(p) { this.body = p; return this; } };
  closedHandlers.status({}, closedRes);
  assert.equal(closedRes.body.bookingGateClosed, true);
  assert.equal(closedRes.body.allEligibleOrdersBookingEnabled, false);
  assert.equal(closedRes.body.productionBookingPathOpen, false);
  const closedByName = Object.fromEntries((closedRes.body.futureModules || []).map((m) => [m.name, m.status]));
  assert.equal(closedByName["AWB and shipment booking"], "implemented_gated");
});

test("F69 admin UI pages permit all-eligible booking without single-order-only wording when path is open", () => {
  const management = fs.readFileSync(path.join(__dirname, "../../saas-panel/src/pages/DelhiveryManagement.jsx"), "utf8");
  const orderDetail = fs.readFileSync(path.join(__dirname, "../../saas-panel/src/pages/OrderDetail.jsx"), "utf8");
  assert.match(management, /allEligibleBookingEnabled \? "Real booking is enabled for eligible genuine customer orders only\."/);
  assert.match(management, /evaluateBookShipmentUi/);
  assert.match(management, /bookShipmentUi\.reason|bookShipmentDisabled/);
  assert.match(orderDetail, /allEligibleOrdersBookingEnabled === true/);
  assert.match(orderDetail, /Books this eligible genuine customer order after server validation/);
  assert.match(management, /manual Book Shipment is enabled for eligible genuine customer orders/);
});
