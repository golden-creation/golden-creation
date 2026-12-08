import test from "node:test";
import assert from "node:assert/strict";
import { applyShippingContribution, resolveShippingSettings } from "../services/delhivery-shipping-policy.js";
import { nextTrackingState } from "../services/delhivery-shipment-lifecycle.js";

const rows = [
  [500, 80, 0, 80],
  [999, 150, 0, 150],
  [1000, 150, 99, 51],
  [1500, 80, 80, 0],
  [2000, 200, 99, 101],
  [5000, 350, 99, 251],
];

test("shipping contribution follows the courier charge and order value", () => {
  for (const [merchandise, courier, contribution, customer] of rows) {
    const result = applyShippingContribution({ merchandise, courierCharge: courier });
    assert.equal(Number(result.gcContribution), contribution);
    assert.equal(Number(result.customerShipping), customer);
    assert.equal(result.booksShipment, false);
  }
  const free = applyShippingContribution({ merchandise: 500, courierCharge: 0 });
  assert.equal(free.customerShipping, "0.00");
  const coupon = applyShippingContribution({ merchandise: 500, courierCharge: 80, couponShippingOff: true });
  assert.equal(coupon.customerShipping, "0.00");
  assert.equal(coupon.gcContribution, "0.00");
  const saved = resolveShippingSettings({ maximumContribution: "50.00" });
  const reloaded = resolveShippingSettings(saved);
  assert.equal(applyShippingContribution({ merchandise: 1500, courierCharge: 150, settings: reloaded }).gcContribution, "50.00");
});

test("a delivered shipment cannot move to RTO", () => {
  const existing = [{ awb: "MOCK-1", rawStatus: "Delivered", statusType: "DL", scannedAt: "2026-12-07T10:00:00", location: "Delhi" }];
  const rto = nextTrackingState(existing, [{ awb: "MOCK-1", rawStatus: "RTO", statusType: "RTO", scannedAt: "2026-12-07T11:00:00", location: "Delhi" }]);
  assert.equal(rto.ok, false);
});
