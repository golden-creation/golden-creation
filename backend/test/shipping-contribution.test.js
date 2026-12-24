import test from "node:test";
import assert from "node:assert/strict";
import {
  applyShippingContribution,
  calculateApprovedCustomerShipping,
  resolveShippingSettings,
} from "../services/delhivery-shipping-policy.js";
import { nextTrackingState } from "../services/delhivery-shipment-lifecycle.js";

// F81-A: customer payable is ₹99 / free — never courier − ₹99 cap.
// Rows: [merchandise, courier, customerShipping, gcResidual=courier−customer]
const rows = [
  [500, 80, 99, -19],
  [800, 150, 99, 51],
  [800, 60, 99, -39],
  [999, 150, 99, 51],
  [1000, 150, 0, 150],
  [1500, 80, 0, 80],
  [1500, 200, 0, 200],
  [2000, 200, 0, 200],
];

test("approved customer shipping ignores courier amount and ₹99 contribution cap", () => {
  for (const [merchandise, courier, customer, residual] of rows) {
    const result = applyShippingContribution({ merchandise, courierCharge: courier });
    assert.equal(Number(result.customerShipping), customer);
    assert.equal(Number(result.gcContribution), residual);
    assert.equal(
      Number(result.customerShipping) + Number(result.gcContribution),
      Number(result.courierCharge)
    );
    assert.equal(result.booksShipment, false);
  }
  const freeCourier = applyShippingContribution({ merchandise: 500, courierCharge: 0 });
  assert.equal(freeCourier.customerShipping, "99.00");
  assert.equal(freeCourier.gcContribution, "-99.00");
  const coupon = applyShippingContribution({ merchandise: 500, courierCharge: 80, couponShippingOff: true });
  assert.equal(coupon.customerShipping, "0.00");
  assert.equal(coupon.gcContribution, "80.00");
  // Settings maximumContribution must not affect customer billing.
  const saved = resolveShippingSettings({ maximumContribution: "50.00" });
  const reloaded = resolveShippingSettings(saved);
  assert.equal(
    applyShippingContribution({ merchandise: 1500, courierCharge: 150, settings: reloaded }).customerShipping,
    "0.00"
  );
  assert.equal(
    applyShippingContribution({ merchandise: 800, courierCharge: 150, settings: reloaded }).customerShipping,
    "99.00"
  );
});

test("express customer charge is standard plus positive surface/express difference", () => {
  const below = calculateApprovedCustomerShipping({
    merchandise: "800.00",
    mode: "express",
    surfaceCost: "150.00",
    expressCost: "220.00",
    codHandlingSeparated: true,
    paymentMode: "prepaid",
    serviceable: true,
  });
  assert.equal(below.standardCharge, "99.00");
  assert.equal(below.expressSurcharge, "70.00");
  assert.equal(below.customerShipping, "169.00");
  assert.equal(below.expressAvailable, true);

  const free = calculateApprovedCustomerShipping({
    merchandise: "1500.00",
    mode: "express",
    surfaceCost: "150.00",
    expressCost: "220.00",
    codHandlingSeparated: true,
    paymentMode: "prepaid",
    serviceable: true,
  });
  assert.equal(free.standardCharge, "0.00");
  assert.equal(free.expressSurcharge, "70.00");
  assert.equal(free.customerShipping, "70.00");

  const cheaper = calculateApprovedCustomerShipping({
    merchandise: "1500.00",
    mode: "express",
    surfaceCost: "80.00",
    expressCost: "70.00",
    codHandlingSeparated: true,
    paymentMode: "prepaid",
    serviceable: true,
  });
  assert.equal(cheaper.expressSurcharge, "0.00");
  assert.equal(cheaper.customerShipping, "0.00");
});

test("a delivered shipment records a later RTO correction without reversing the order", () => {
  const existing = [{ awb: "MOCK-1", rawStatus: "Delivered", statusType: "DL", scannedAt: "2026-12-07T10:00:00", location: "Delhi" }];
  const rto = nextTrackingState(existing, [{ awb: "MOCK-1", rawStatus: "RTO", statusType: "RTO", scannedAt: "2026-12-07T11:00:00", location: "Delhi" }]);
  assert.equal(rto.ok, true);
  assert.equal(rto.reconciliationRequired, true);
  assert.equal(rto.reversesOrder, false);
  assert.equal(rto.applied.current.rawStatus, "RTO");
});
