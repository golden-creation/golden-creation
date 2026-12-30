/**
 * Automatic forward pickup activation-ready gates.
 * Runtime stays OFF by default. No production pickup, migration, refund, or stock write.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DELHIVERY_AUTOMATIC_PICKUP_ENABLED,
  DELHIVERY_AUTOMATIC_PICKUP_RUNTIME_ENABLED_ENV,
  DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE,
  DELHIVERY_PICKUP_EXECUTION_ENABLED,
  DELHIVERY_PICKUP_GATE_CLOSED_ENV,
  DELHIVERY_PICKUP_LATER_DATE_WHILE_UNRESOLVED_VERIFIED,
  DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV,
  assertControlledPickupActivationScope,
  classifyPickupResponse,
  evaluatePickupExecutionGates,
  isAutomaticPickupEnabled,
  isPickupExecutionEnabled,
} from "../services/delhivery-pickup.js";
import {
  isEligibleAutomaticPickupShipment,
  runAutomaticPickupCycle,
  startProductionDelhiveryPickupScheduler,
} from "../services/delhivery-pickup-scheduler.js";
import { createDelhiveryAdminHandlers } from "../controllers/delhivery-admin.controller.js";
import { evaluateSubmitPickupUi } from "../../saas-panel/src/lib/delhiveryAdminUi.js";
import {
  DELHIVERY_CANCELLATION_EXECUTION_ENABLED,
  isCancellationExecutionEnabled,
} from "../services/delhivery-shipment-lifecycle.js";
import { isReverseExecutionEnabled } from "../services/delhivery-returns-operations-f80.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("pickup source is prepared while runtime and automatic execution stay OFF", () => {
  assert.equal(DELHIVERY_PICKUP_EXECUTION_ENABLED, true);
  assert.equal(DELHIVERY_AUTOMATIC_PICKUP_ENABLED, true);
  assert.equal(DELHIVERY_PICKUP_LATER_DATE_WHILE_UNRESOLVED_VERIFIED, true);
  const gates = evaluatePickupExecutionGates({ env: {} });
  assert.equal(gates.sourceEnabled, true);
  assert.equal(gates.runtimeEnabled, false);
  assert.equal(gates.killSwitchClosed, false);
  assert.equal(gates.pickupExecutionEnabled, false);
  assert.equal(isPickupExecutionEnabled({}), false);
  assert.equal(isAutomaticPickupEnabled({}), false);
  assert.equal(isPickupExecutionEnabled({ [DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV]: "true" }), true);
  assert.equal(isAutomaticPickupEnabled({
    [DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV]: "true",
    [DELHIVERY_AUTOMATIC_PICKUP_RUNTIME_ENABLED_ENV]: "true",
  }), true);
  assert.equal(isPickupExecutionEnabled({
    [DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV]: "true",
    [DELHIVERY_PICKUP_GATE_CLOSED_ENV]: "true",
  }), false);
  assert.equal(isAutomaticPickupEnabled({
    [DELHIVERY_PICKUP_RUNTIME_ENABLED_ENV]: "true",
    [DELHIVERY_AUTOMATIC_PICKUP_RUNTIME_ENABLED_ENV]: "true",
    pickupExecutionEnabled: true,
  }), true);
});

test("request bodies cannot open the pickup runtime gate", () => {
  const ui = evaluateSubmitPickupUi({
    pickupExecutionEnabled: false,
    pickupFacilityMatched: true,
    pickupDate: "2026-12-31",
    pickupTime: "13:00:00",
    manifestReference: "GC-MF-1",
    selectedShipments: [{ id: 9 }],
  });
  assert.equal(ui.disabled, true);
  const handlers = createDelhiveryAdminHandlers({
    env: { NODE_ENV: "production", DELHIVERY_ENV: "production" },
    query: async () => [],
  });
  const res = { body: null, json(body) { this.body = body; return this; } };
  handlers.status({ admin: { id: 1, role: "super admin" }, body: { DELHIVERY_PICKUP_RUNTIME_ENABLED: "true" } }, res);
  assert.equal(res.body.pickupSourceGateEnabled, true);
  assert.equal(res.body.pickupRuntimeEnabled, false);
  assert.equal(res.body.pickupExecutionEnabled, false);
  assert.equal(res.body.automaticPickupEnabled, false);
  assert.equal(res.body.pickupLaterDateWhileUnresolvedVerified, true);
  assert.equal(res.body.heldPickupRequestReference, DELHIVERY_HELD_PICKUP_REQUEST_REFERENCE);
});

test("order 106 stays blocked and order 108 remains on HOLD", () => {
  const blocked = assertControlledPickupActivationScope({
    manifestReference: "GC-MF-1",
    pickupDate: "2026-12-31",
    pickupTime: "13:00:00",
    shipmentIds: [6],
    shipments: [{ id: 6, orderNumber: "106", awbNumber: "AWB106", bookingStatus: "booked" }],
  });
  assert.equal(blocked.code, "ORDER_106_BLOCKED");
  const held = assertControlledPickupActivationScope({
    manifestReference: "GC-MF-20261216T09250",
    pickupDate: "2026-12-31",
    pickupTime: "13:00:00",
    shipmentIds: [4],
    shipments: [{ id: 4, orderNumber: "108", awbNumber: "48351010003194", bookingStatus: "booked" }],
  });
  assert.equal(held.code, "PICKUP_HISTORICAL_HOLD");
  assert.equal(isEligibleAutomaticPickupShipment({
    orderNumber: "106",
    awbNumber: "AWB106",
    bookingStatus: "booked",
    packingSaved: true,
    manifestReference: "GC-MF-1",
  }), false);
  assert.equal(isEligibleAutomaticPickupShipment({
    orderNumber: "108",
    awbNumber: "48351010003194",
    bookingStatus: "booked",
    packingSaved: true,
    manifestReference: "GC-MF-20261216T09250",
  }), false);
});

test("duplicate pickup_id is not a new pickup and ambiguous responses stay unresolved", () => {
  const duplicate = classifyPickupResponse({
    error: { code: 669, message: "A Pickup Request Already Exist" },
    pickup_id: 161363,
    pr_exist: true,
    success: false,
  });
  assert.equal(duplicate.outcome, "duplicate");
  assert.equal(duplicate.created, false);
  const ambiguous = classifyPickupResponse({ success: true });
  assert.equal(ambiguous.outcome, "reconciliation_required");
});

test("automatic scheduler stays stopped while pickup runtime is OFF", async () => {
  const gated = await runAutomaticPickupCycle({});
  assert.equal(gated.code, "AUTOMATIC_PICKUP_DISABLED");
  assert.equal(gated.providerRequest, false);
  assert.equal(gated.retriedHeldPickup, false);
  assert.equal(startProductionDelhiveryPickupScheduler({ env: {} }).started, false);
  assert.equal(startProductionDelhiveryPickupScheduler({ env: {} }).reason, "disabled");
});

test("cancellation and reverse source gates stay independent of pickup runtime", () => {
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);
  assert.equal(isCancellationExecutionEnabled({}), false);
  assert.equal(isReverseExecutionEnabled({}), false);
  const source = fs.readFileSync(path.join(__dirname, "../services/delhivery-pickup-execution-gate.js"), "utf8");
  assert.match(source, /DELHIVERY_PICKUP_RUNTIME_ENABLED/);
  assert.match(source, /DELHIVERY_PICKUP_GATE_CLOSED/);
});
