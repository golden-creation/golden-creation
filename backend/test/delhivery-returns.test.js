import assert from "node:assert/strict";
import test from "node:test";
import { createDelhiveryAdminHandlers, requireShippingAccess } from "../controllers/delhivery-admin.controller.js";
import { buildNdrAction, classifyRto, returnExpense, reverseEligibility, submitNdrAction } from "../services/delhivery-returns.js";

const env = { NODE_ENV: "test", DELHIVERY_ENABLED: "true", DELHIVERY_ENV: "staging", DELHIVERY_STAGING_API_TOKEN: "staging-secret", DELHIVERY_STAGING_BASE_URL: "https://staging-express.delhivery.com" };
const order = { orderStatus: "delivered", deliveryMethod: "Standard" };

test("NDR actions stay within the documented set and are not retried", async () => {
  const payload = buildNdrAction({ action: "RE-ATTEMPT", awb: "AWB1", statusCode: "EOD-74", attemptCount: 1, shipmentStatus: "Pending" });
  assert.deepEqual(payload, { data: [{ waybill: "AWB1", act: "RE-ATTEMPT" }] });
  assert.throws(() => buildNdrAction({ action: "RTO", awb: "AWB1", attemptCount: 1 }), /not documented/);
  assert.throws(() => buildNdrAction({ action: "EDIT_DETAILS", awb: "AWB1", attemptCount: 1 }), /not documented/);
  assert.throws(() => buildNdrAction({ action: "RE-ATTEMPT", awb: "AWB1", statusCode: "UNKNOWN", attemptCount: 1 }), /does not allow/);
  assert.throws(() => buildNdrAction({ action: "RE-ATTEMPT", awb: "AWB1", statusCode: "EOD-74", attemptCount: 1, pendingOpenAction: true }), /unresolved/);
  let calls = 0;
  const uncertain = await submitNdrAction({ action: "RE-ATTEMPT", awb: "AWB1", statusCode: "EOD-74", attemptCount: 1, shipmentStatus: "Pending" }, { env, fetchImpl: async () => { calls += 1; throw Object.assign(new Error("aborted"), { name: "AbortError" }); } });
  assert.equal(calls, 1);
  assert.equal(uncertain.outcome, "reconciliation_required");
  assert.equal(uncertain.notifiesCustomer, false);
  const disabled = await submitNdrAction({ action: "RE-ATTEMPT", awb: "AWB1", statusCode: "EOD-74", attemptCount: 1, shipmentStatus: "Pending" }, { env: { ...env, DELHIVERY_ENABLED: "false" }, fetchImpl: () => { throw new Error("network"); } });
  assert.equal(disabled.outcome, "not_sent");
});

test("RTO in transit is not a completed return and stock stays unchanged", () => {
  const moving = classifyRto({ statusType: "RTO" });
  assert.equal(moving.phase, "rto_in_transit");
  assert.equal(moving.stockRestored, false);
  const done = classifyRto({ statusType: "RTO", returnedDate: "2026-12-06T10:00:00" });
  assert.equal(done.phase, "rto_delivered_to_origin");
  assert.equal(done.inspectionRequired, true);
  assert.equal(done.refunded, false);
  assert.equal(classifyRto({ statusType: "ZZ" }).phase, "not_rto");
});

test("reverse quantities and return cost stay inside the original delivery", () => {
  const eligible = reverseEligibility({ order, adminApproved: true, pickupAddress: "12 Road", returnLocation: "Warehouse", items: [{ quantity: 1, deliveredQuantity: 2, reservedQuantity: 0 }] });
  assert.equal(eligible.eligible, true);
  assert.equal(eligible.authorizesBooking, false);
  assert.equal(reverseEligibility({ order, adminApproved: true, pickupAddress: "12 Road", returnLocation: "Warehouse", items: [{ quantity: 2, deliveredQuantity: 2, reservedQuantity: 1 }] }).eligible, false);
  assert.equal(reverseEligibility({ order: { ...order, deliveryMethod: "Porter" }, adminApproved: true, pickupAddress: "12 Road", returnLocation: "Warehouse", items: [{ quantity: 1, deliveredQuantity: 1 }] }).eligible, false);
  assert.equal(reverseEligibility({ order, adminApproved: false, pickupAddress: "", returnLocation: "Warehouse", items: [{ quantity: 1, deliveredQuantity: 1 }] }).blocks.length > 0, true);
  const cost = returnExpense({ forward: 99, rto: 40, reverse: 30, rtoIncludesForward: true });
  assert.equal(cost.estimated, 70);
  assert.equal(cost.chargesCustomer, false);
  assert.equal(returnExpense({ forward: 99, rto: null }).estimated, null);
});

test("return previews do not authorize stock or refunds", async () => {
  const denied = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json() { return this; } };
  requireShippingAccess({ admin: null }, denied, () => {});
  assert.equal(denied.statusCode, 401);
  const handlers = createDelhiveryAdminHandlers({ env: { DELHIVERY_ENABLED: "false" }, query: async () => [] });
  const preview = { body: null, status() { return this; }, json(body) { this.body = body; return this; } };
  await handlers.returnsPreview({ admin: { id: 1, role: "super admin" }, body: { ndr: { action: "RE-ATTEMPT", awb: "AWB1", statusCode: "EOD-74", attemptCount: 1, shipmentStatus: "Pending" }, tracking: { statusType: "RTO" }, reverse: { order, adminApproved: true, pickupAddress: "12 Road", returnLocation: "Warehouse", items: [{ quantity: 1, deliveredQuantity: 1 }] }, cost: { forward: 99, rto: 40, rtoIncludesForward: false } } }, preview);
  assert.equal(preview.body.stockRestored, false);
  assert.equal(preview.body.refunded, false);
  assert.equal(preview.body.providerRequest, false);
  assert.equal(preview.body.ndr.act, "RE-ATTEMPT");
  assert.equal(preview.body.ndr.data[0].act, "RE-ATTEMPT");
});
