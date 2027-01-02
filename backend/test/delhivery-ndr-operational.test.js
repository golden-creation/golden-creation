/**
 * Delhivery NDR operational completion.
 * Fake DB and fixtures only. No production NDR, refund, or stock write.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { requireShippingAccess } from "../controllers/delhivery-admin.controller.js";
import {
  DELHIVERY_NDR_EXECUTION_ENABLED,
  DELHIVERY_NDR_GATE_CLOSED_ENV,
  DELHIVERY_NDR_RUNTIME_ENABLED_ENV,
  evaluateNdrExecutionGates,
  isNdrExecutionEnabled,
} from "../services/delhivery-ndr-execution-gate.js";
import {
  evaluateNdrPrerequisites,
  executeAuthorizedNdrAction,
  extractNdrStatusCode,
  listNdrAuditHistory,
  reconcileAuthorizedNdrAction,
} from "../services/delhivery-ndr-operations.js";
import { classifyNdrResponse, classifyNdrStatusResponse } from "../services/delhivery-returns.js";
import { isPickupExecutionEnabled } from "../services/delhivery-pickup.js";
import { isCancellationExecutionEnabled } from "../services/delhivery-cancellation-execution-gate.js";
import { isReverseExecutionEnabled } from "../services/delhivery-reverse-execution-gate.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const pendingShipment = {
  id: 9,
  orderNumber: "9001",
  bookingStatus: "booked",
  awbNumber: "LIVEAWB9001",
  rawStatus: "Pending EOD-74",
  statusCode: "EOD-74",
  attemptCount: 1,
};

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(body),
  };
}

function memoryStore() {
  const cases = [];
  const actions = [];
  return {
    cases,
    actions,
    async query(sql, params = []) {
      const text = String(sql);
      if (text.includes("INSERT INTO delhivery_ndr_cases")) {
        const row = {
          id: cases.length + 1,
          shipment_id: params[0],
          order_number: params[1],
          awb_number: params[2],
          status_code: params[4],
          attempt_count: params[6],
        };
        cases.push(row);
        return { insertId: row.id };
      }
      if (text.includes("INSERT INTO delhivery_ndr_actions")) {
        if (actions.some((row) => row.awb_number === params[2] && ["requested", "reconciliation_required"].includes(row.action_status))) {
          const error = new Error("duplicate");
          error.code = "ER_DUP_ENTRY";
          throw error;
        }
        const row = {
          id: actions.length + 1,
          ndr_case_id: params[0],
          shipment_id: params[1],
          awb_number: params[2],
          action_code: params[3],
          action_status: "requested",
          provider_reference: null,
          error_code: null,
          final_success: 0,
          created_by: params[4],
        };
        actions.push(row);
        return { insertId: row.id };
      }
      if (text.includes("UPDATE delhivery_ndr_actions") && text.includes("provider_reference")) {
        const row = actions.find((item) => item.id === params[3]);
        if (row) {
          row.action_status = params[0];
          row.provider_reference = params[1];
          row.error_code = params[2];
          row.final_success = 0;
        }
        return { affectedRows: 1 };
      }
      if (text.includes("UPDATE delhivery_ndr_actions")) {
        const row = actions.find((item) => item.id === params[3]);
        if (row) {
          row.action_status = params[0];
          row.error_code = params[1];
          row.final_success = params[2];
        }
        return { affectedRows: 1 };
      }
      if (text.includes("FROM delhivery_ndr_actions a")) {
        const row = actions.find((item) => item.id === Number(params[0]));
        return row ? [{
          id: row.id,
          shipmentId: row.shipment_id,
          awbNumber: row.awb_number,
          providerReference: row.provider_reference,
          actionStatus: row.action_status,
          orderNumber: "9001",
        }] : [];
      }
      if (text.includes("FROM delhivery_ndr_actions a") || text.includes("FROM delhivery_ndr_actions")) {
        return actions.map((row) => ({ ...row, ndr_case_id: row.ndr_case_id }));
      }
      return [];
    },
  };
}

test("NDR source is prepared while runtime and effective execution stay default OFF", () => {
  assert.equal(DELHIVERY_NDR_EXECUTION_ENABLED, true);
  assert.equal(isNdrExecutionEnabled({}), false);
  assert.equal(isNdrExecutionEnabled({ [DELHIVERY_NDR_RUNTIME_ENABLED_ENV]: "true" }), true);
  assert.equal(isNdrExecutionEnabled({
    [DELHIVERY_NDR_RUNTIME_ENABLED_ENV]: "true",
    [DELHIVERY_NDR_GATE_CLOSED_ENV]: "true",
  }), false);
  const closed = evaluateNdrExecutionGates({ env: {} });
  assert.equal(closed.sourceEnabled, true);
  assert.equal(closed.runtimeEnabled, false);
  assert.equal(isPickupExecutionEnabled({}), false);
  assert.equal(isCancellationExecutionEnabled({}), false);
  assert.equal(isReverseExecutionEnabled({}), false);
});

test("request bodies cannot open the NDR runtime gate", async () => {
  const blocked = await executeAuthorizedNdrAction(pendingShipment, {
    action: "RE-ATTEMPT",
    confirm: true,
    adminId: 4,
    DELHIVERY_NDR_RUNTIME_ENABLED: "true",
  }, { env: {}, query: async () => [] });
  assert.equal(blocked.code, "NDR_EXECUTION_DISABLED");
  assert.equal(blocked.providerRequest, false);
  assert.equal(blocked.finalSuccess, false);
});

test("NDR eligibility uses persisted AWB and current shipment status", () => {
  assert.equal(extractNdrStatusCode("Pending EOD-74"), "EOD-74");
  const ok = evaluateNdrPrerequisites(pendingShipment, { action: "RE-ATTEMPT", confirm: true });
  assert.equal(ok.ok, true);
  assert.equal(ok.payload.data[0].waybill, "LIVEAWB9001");
  assert.equal(evaluateNdrPrerequisites(pendingShipment, { action: "RE-ATTEMPT", confirm: true, awb: "OTHER" }).code, "CLIENT_AWB_REJECTED");
  assert.equal(evaluateNdrPrerequisites({ ...pendingShipment, orderNumber: "106" }, { action: "RE-ATTEMPT", confirm: true }).code, "ORDER_106_BLOCKED");
  assert.equal(evaluateNdrPrerequisites({ ...pendingShipment, orderNumber: "108", awbNumber: "48351010003194" }, { action: "RE-ATTEMPT", confirm: true }).code, "PROTECTED_LIVE_SHIPMENT");
  assert.equal(evaluateNdrPrerequisites({ ...pendingShipment, rawStatus: "In Transit" }, { action: "RE-ATTEMPT", confirm: true }).ok, false);
  const reschedule = evaluateNdrPrerequisites({
    ...pendingShipment,
    rawStatus: "Cancelled EOD-21",
    statusCode: "EOD-21",
  }, { action: "PICKUP_RESCHEDULE", confirm: true });
  assert.equal(reschedule.ok, true);
});

test("submission acknowledgement is not final success and UPL is persisted", async () => {
  const store = memoryStore();
  const env = {
    NODE_ENV: "test",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "staging",
    DELHIVERY_STAGING_API_TOKEN: "ndr-test-token",
    [DELHIVERY_NDR_RUNTIME_ENABLED_ENV]: "true",
  };
  const submitted = await executeAuthorizedNdrAction(pendingShipment, {
    action: "RE-ATTEMPT",
    confirm: true,
    adminId: 4,
  }, {
    env,
    query: store.query.bind(store),
    fetchImpl: async () => jsonResponse({ message: "Request submitted successfully!", request_id: "UPL-FIXTURE-1" }),
  });
  assert.equal(submitted.code, "NDR_ACKNOWLEDGED");
  assert.equal(submitted.acknowledged, true);
  assert.equal(submitted.finalSuccess, false);
  assert.equal(submitted.providerReference, "UPL-FIXTURE-1");
  assert.equal(store.actions[0].provider_reference, "UPL-FIXTURE-1");
  assert.equal(store.actions[0].action_status, "reconciliation_required");

  const duplicate = await executeAuthorizedNdrAction({ ...pendingShipment, openNdrAction: true }, {
    action: "RE-ATTEMPT",
    confirm: true,
    adminId: 4,
  }, { env, query: store.query.bind(store), fetchImpl: async () => jsonResponse({}) });
  assert.equal(duplicate.code, "NDR_DUPLICATE");

  const failed = await reconcileAuthorizedNdrAction(1, {
    env,
    query: store.query.bind(store),
    adminId: 4,
    fetchImpl: async () => jsonResponse({
      status: "Failure",
      remark: "Zero waybills affected",
      request_id: "UPL-FIXTURE-1",
      success_wbns: [],
      failed_wbns: [{ action: "RE-ATTEMPT", message: "Package in incorrect status", waybill: "LIVEAWB9001" }],
    }),
  });
  assert.equal(failed.finalSuccess, false);
  assert.equal(failed.actionStatus, "failed");
  assert.equal(classifyNdrResponse({ request_id: "UPL-FIXTURE-1" }).finalSuccess, false);
  assert.equal(classifyNdrStatusResponse({
    status: "Failure",
    success_wbns: [],
    failed_wbns: [{ waybill: "LIVEAWB9001" }],
  }, "LIVEAWB9001").outcome, "failed");
});

test("ambiguous NDR responses stay reconciliation_required and shipping access is required", async () => {
  const store = memoryStore();
  const env = {
    NODE_ENV: "test",
    DELHIVERY_ENABLED: "true",
    DELHIVERY_ENV: "staging",
    DELHIVERY_STAGING_API_TOKEN: "ndr-test-token",
    [DELHIVERY_NDR_RUNTIME_ENABLED_ENV]: "true",
  };
  const ambiguous = await executeAuthorizedNdrAction(pendingShipment, {
    action: "RE-ATTEMPT",
    confirm: true,
    adminId: 4,
  }, {
    env,
    query: store.query.bind(store),
    fetchImpl: async () => jsonResponse({ message: "accepted" }),
  });
  assert.equal(ambiguous.finalSuccess, false);
  assert.equal(store.actions[0].action_status, "reconciliation_required");
  const denied = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  requireShippingAccess({ admin: { id: 4, role: "staff", permissions: [] } }, denied, () => {});
  assert.equal(denied.statusCode, 403);
  const missing = await listNdrAuditHistory(async () => {
    const error = new Error("missing");
    error.code = "ER_NO_SUCH_TABLE";
    throw error;
  });
  assert.equal(missing.code, "NDR_SCHEMA_MISSING");
  const source = fs.readFileSync(path.join(__dirname, "../services/delhivery-ndr-execution-gate.js"), "utf8");
  assert.match(source, /DELHIVERY_NDR_RUNTIME_ENABLED/);
  assert.match(source, /DELHIVERY_NDR_GATE_CLOSED/);
});
