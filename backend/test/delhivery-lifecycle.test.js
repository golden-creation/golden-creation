import test from "node:test";
import assert from "node:assert/strict";
import { lifecyclePreview, notificationKey, notificationPreview, trackingUrl } from "../services/delhivery-lifecycle.js";

const order = { orderStatus: "Processing", deliveryMethod: "Standard", codDue: "400.00" };

test("booking, pickup scheduling and AWB allocation do not deduct stock", () => {
  for (const event of ["shipment_booked", "pickup_requested"]) {
    const preview = lifecyclePreview({ event, order });
    assert.equal(preview.stockDeducted, false);
    assert.equal(preview.proposedStatus, null);
    assert.equal(preview.applied, false);
  }
});

test("confirmed pickup proposes dispatch; preview itself does not apply", () => {
  const preview = lifecyclePreview({ event: "pickup_confirmed", order });
  assert.equal(preview.proposedStatus, "Dispatched");
  assert.equal(preview.stockDeducted, false);
  assert.equal(preview.applied, false);
  assert.equal(preview.syncEnabled, true);
});

test("unknown, stale, cancelled and Porter events do not change the order", () => {
  assert.equal(lifecyclePreview({ event: "mystery", order }).proposedStatus, null);
  assert.ok(lifecyclePreview({ event: "in_transit", order, eventSequence: 1, appliedSequence: 2 }).warnings.includes("stale_event"));
  assert.equal(lifecyclePreview({ event: "delivered", order: { ...order, orderStatus: "Cancelled" } }).proposedStatus, null);
  assert.ok(lifecyclePreview({ event: "delivered", order: { ...order, deliveryMethod: "Porter" } }).warnings.includes("porter"));
});

test("one delivered parcel does not complete a multi-parcel order", () => {
  const preview = lifecyclePreview({ event: "delivered", order, parcels: [{ status: "delivered" }, { status: "in_transit" }] });
  assert.equal(preview.proposedStatus, null);
  assert.ok(preview.warnings.includes("partial_delivery"));
});

test("RTO and reverse pickup do not restore stock or refund", () => {
  for (const event of ["rto_completed", "reverse_pickup"]) {
    const preview = lifecyclePreview({ event, order: { ...order, orderStatus: "Delivered" } });
    assert.equal(preview.stockRestored, false);
    assert.equal(preview.refunded, false);
    assert.equal(preview.paymentChanged, false);
    assert.equal(preview.commissionChanged, false);
    assert.equal(preview.orderNumberChanged, false);
    assert.equal(preview.codDue, "400.00");
  }
});

test("a later event cannot reverse completed progress", () => {
  const preview = lifecyclePreview({ event: "in_transit", order: { ...order, orderStatus: "Delivered" } });
  assert.equal(preview.proposedStatus, null);
  assert.ok(preview.warnings.includes("would_reverse_progress"));
});

test("notifications stay unsent and reject unapproved tracking links", () => {
  const preview = notificationPreview({ event: "tracking", orderNumber: "GC1", customerName: "Asha", awb: "TESTAWB1", channel: "email" });
  assert.equal(preview.sent, false);
  assert.equal(preview.emailSent, false);
  assert.equal(preview.smsSent, false);
  assert.equal(preview.whatsappSent, false);
  assert.equal(preview.workerEnabled, false);
  assert.equal(trackingUrl("TESTAWB1").startsWith("https://track.delhivery.com/"), true);
  assert.throws(() => trackingUrl("https://evil.example/track"), /not valid/);
  assert.equal(notificationKey({ orderId: 1, shipmentId: 2, event: "delivered", channel: "sms" }), notificationKey({ orderId: 1, shipmentId: 2, event: "delivered", channel: "sms" }));
});
