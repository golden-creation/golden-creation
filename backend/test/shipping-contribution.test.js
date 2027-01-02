import test from "node:test";
import assert from "node:assert/strict";
import {
  applyShippingContribution,
  calculateApprovedCustomerShipping,
  resolveShippingSettings,
  splitConfirmedShippingContribution,
} from "../services/delhivery-shipping-policy.js";
import { nextTrackingState } from "../services/delhivery-shipment-lifecycle.js";

const rows = [
  [500, 80, 80, 0],
  [800, 150, 150, 0],
  [800, 60, 60, 0],
  [999.99, 150, 150, 0],
  [1000, 150, 150, 0],
  [1000.01, 150, 51, 99],
  [1500, 80, 0, 80],
  [1500, 200, 101, 99],
  [2000, 200, 101, 99],
  [3080, 1076.71, 977.71, 99],
];

test("confirmed contribution split is authoritative for Surface charges", () => {
  for (const [merchandise, courier, customer, contribution] of rows) {
    const result = applyShippingContribution({ merchandise, courierCharge: courier });
    assert.equal(Number(result.customerShipping), customer);
    assert.equal(Number(result.gcContribution), contribution);
    assert.equal(
      Number(result.customerShipping) + Number(result.gcContribution),
      Number(result.courierCharge)
    );
    assert.ok(Number(result.gcContribution) <= 99);
    assert.equal(result.booksShipment, false);
  }
  const freeCourier = applyShippingContribution({ merchandise: 500, courierCharge: 0 });
  assert.equal(freeCourier.customerShipping, "0.00");
  assert.equal(freeCourier.gcContribution, "0.00");
  const coupon = applyShippingContribution({ merchandise: 500, courierCharge: 80, couponShippingOff: true });
  assert.equal(coupon.customerShipping, "80.00");
  assert.equal(coupon.gcContribution, "0.00");
  const saved = resolveShippingSettings({ maximumContribution: "50.00" });
  const reloaded = resolveShippingSettings(saved);
  assert.equal(
    applyShippingContribution({ merchandise: 1500, courierCharge: 150, settings: reloaded }).gcContribution,
    "50.00"
  );
  assert.equal(
    applyShippingContribution({ merchandise: 800, courierCharge: 150, settings: reloaded }).customerShipping,
    "150.00"
  );
  assert.equal(resolveShippingSettings({ maximumContribution: "150.00" }).maximumContribution, "99.00");
});

test("express uses the verified express charge and the same contribution cap", () => {
  const below = calculateApprovedCustomerShipping({
    merchandise: "800.00",
    mode: "express",
    surfaceCost: "150.00",
    expressCost: "220.00",
    codHandlingSeparated: true,
    paymentMode: "prepaid",
    serviceable: true,
  });
  assert.equal(below.customerShipping, "220.00");
  assert.equal(below.gcContribution, "0.00");
  assert.equal(below.expressSurcharge, "70.00");
  assert.equal(below.expressAvailable, true);

  const above = calculateApprovedCustomerShipping({
    merchandise: "1500.00",
    mode: "express",
    surfaceCost: "150.00",
    expressCost: "220.00",
    codHandlingSeparated: true,
    paymentMode: "prepaid",
    serviceable: true,
  });
  assert.equal(above.gcContribution, "99.00");
  assert.equal(above.customerShipping, "121.00");

  const cheaper = calculateApprovedCustomerShipping({
    merchandise: "1500.00",
    mode: "express",
    surfaceCost: "80.00",
    expressCost: "70.00",
    codHandlingSeparated: true,
    paymentMode: "prepaid",
    serviceable: true,
  });
  assert.equal(cheaper.gcContribution, "70.00");
  assert.equal(cheaper.customerShipping, "0.00");
});

test("threshold helper uses merchandise after discount and never exceeds ₹99", () => {
  assert.deepEqual(
    splitConfirmedShippingContribution({ merchandise: "1000.00", shippingCharge: "1076.71" }),
    {
      shippingCharge: "1076.71",
      customerShipping: "1076.71",
      gcContribution: "0.00",
      contributionApplied: false,
      merchandiseAtOrBelowThreshold: true,
    }
  );
  assert.equal(
    splitConfirmedShippingContribution({ merchandise: "1000.01", shippingCharge: "1076.71" }).gcContribution,
    "99.00"
  );
});

test("a delivered shipment records a later RTO correction without reversing the order", () => {
  const existing = [{ awb: "MOCK-1", rawStatus: "Delivered", statusType: "DL", scannedAt: "2026-12-07T10:00:00", location: "Delhi" }];
  const rto = nextTrackingState(existing, [{ awb: "MOCK-1", rawStatus: "RTO", statusType: "RTO", scannedAt: "2026-12-07T11:00:00", location: "Delhi" }]);
  assert.equal(rto.ok, true);
  assert.equal(rto.reconciliationRequired, true);
  assert.equal(rto.reversesOrder, false);
  assert.equal(rto.applied.current.rawStatus, "RTO");
});
