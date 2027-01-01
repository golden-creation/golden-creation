import assert from "node:assert/strict";
import test from "node:test";
import { assertHistoricalOrderHold } from "../services/delhivery-finance-guards.js";
import { evaluateCancellationPrerequisites, DELHIVERY_CANCELLATION_EXECUTION_ENABLED } from "../services/delhivery-shipment-lifecycle.js";
import { buildInternalManifest } from "../services/delhivery-label.js";
import { normalizeCourierExpense } from "../services/courier-expenses.js";
import { customerShippingOffer, describeCheckoutShippingReadiness } from "../services/delhivery-shipping-policy.js";
import { createShipmentNotificationAdapters } from "../services/delhivery-notification-adapters.js";
import { isPickupExecutionEnabled } from "../services/delhivery-pickup.js";

const booked = {
  id: 21,
  orderId: 21,
  orderNumber: "9001",
  parcelReference: "1",
  awbNumber: "LIVEAWB9001",
  bookingStatus: "booked",
  paymentMode: "prepaid",
  codAmount: 0,
  shippingMode: "surface",
  pickupLocation: "Warehouse",
  packedWeightGrams: 500,
  shipmentType: "forward",
  rawStatus: "Manifested",
  providerStatus: "UD",
};

test("historical holds stay on cancel and new manifests while labels remain a separate read path", () => {
  assert.equal(assertHistoricalOrderHold({ orderNumber: "106" }).code, "ORDER_106_BLOCKED");
  assert.equal(assertHistoricalOrderHold({ orderNumber: "108", awbNumber: "48351010003194" }).code, "PROTECTED_LIVE_SHIPMENT");
  assert.equal(evaluateCancellationPrerequisites({ ...booked, orderNumber: "106" }, { confirm: true }).code, "ORDER_106_BLOCKED");
  assert.equal(evaluateCancellationPrerequisites({ ...booked, orderNumber: "108", awbNumber: "48351010003194" }, { confirm: true }).code, "PROTECTED_LIVE_SHIPMENT");
  assert.equal(evaluateCancellationPrerequisites(booked, { confirm: true }).ok, true);
  assert.equal(DELHIVERY_CANCELLATION_EXECUTION_ENABLED, true);
  assert.throws(() => buildInternalManifest([{ ...booked, orderNumber: "106" }]), { code: "ORDER_106_BLOCKED" });
  assert.throws(() => buildInternalManifest([{ ...booked, orderNumber: "108", awbNumber: "48351010003194" }]), { code: "PROTECTED_LIVE_SHIPMENT" });
  const manifest = buildInternalManifest([booked, { ...booked, id: 22, orderNumber: "9002", awbNumber: "LIVEAWB9002" }], { reference: "GC-MF-OPS" });
  assert.equal(manifest.totalParcels, 2);
  assert.equal(manifest.providerManifest, false);
});

test("confirmed contribution applies to verified charges while live checkout remains gated", () => {
  assert.equal(customerShippingOffer({ subtotal: "999.99", courierCharge: "40.00" }, {}).customerCharge, "40.00");
  assert.equal(customerShippingOffer({ subtotal: "1000.00", courierCharge: "40.00" }, {}).customerCharge, "40.00");
  assert.equal(customerShippingOffer({ subtotal: "1000.01", courierCharge: "40.00" }, {}).customerCharge, "0.00");
  const readiness = describeCheckoutShippingReadiness({}, {});
  assert.equal(readiness.checkoutShippingLiveEnabled, false);
  assert.equal(readiness.policy.maximumContribution, "99.00");
  assert.equal(readiness.policy.contributionThreshold, "1000.00");
});

test("protected live expense cannot reuse estimate or omit invoice, and pickup execution stays off", () => {
  const estimateReuse = normalizeCourierExpense({
    state: "Delhi",
    mode: "express",
    paymentMode: "cod",
    expenseDate: "2026-12-16",
    estimated: "89.21",
    actual: "89.21",
    orderNumber: "108",
    awbNumber: "48351010003194",
  });
  assert.equal(estimateReuse.ok, false);
  const missingInvoice = normalizeCourierExpense({
    state: "Delhi",
    mode: "express",
    paymentMode: "cod",
    expenseDate: "2026-12-16",
    estimated: "89.21",
    actual: "130.50",
    orderNumber: "108",
    awbNumber: "48351010003194",
  });
  assert.equal(missingInvoice.ok, false);
  assert.equal(isPickupExecutionEnabled({}), false);
  const adapters = createShipmentNotificationAdapters({ env: {} }).describeReadiness();
  assert.equal(adapters.nimbusSms.dltRequired, true);
  assert.equal(adapters.nimbusWhatsapp.ready, false);
  assert.equal(adapters.mailerCloud.preservesOtpAndOrderMail, true);
});
