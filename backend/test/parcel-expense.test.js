import test from "node:test";
import assert from "node:assert/strict";
import { presentOrderShipping } from "../services/order-shipping-snapshot.js";

test("two genuine parcels count once for customer shipping and a duplicate does not", () => {
  const order = { order_number: "GC1", state: "Delhi", zip_code: "110001", shipping_mode: "surface", estimated_courier_charge: 150, shipping_contribution: 99, shipping_fee: 51, shipping_threshold: 1000, shipping_cap: 99 };
  const expenses = [
    { id: 1, shipmentId: 11, orderNumber: "GC1", actual: 100 },
    { id: 2, shipmentId: 12, orderNumber: "GC1", actual: 80 },
    { id: 3, shipmentId: 11, orderNumber: "GC1", actual: 100 },
  ];
  const result = presentOrderShipping(order, expenses);
  assert.equal(result.actualCourierExpense, 180);
  assert.equal(result.estimateDifference, 30);
  assert.equal(result.customerShipping, 51);
  assert.equal(result.gcContribution, 99);
  assert.equal(result.netBorne, 129);
});

test("NULL shipping columns read the stored snapshot without adding courier and customer charges together", () => {
  const result = presentOrderShipping({
    order_number: "138",
    state: "Haryana",
    zip_code: "122001",
    shipping_fee: 42.01,
    shipping_mode: null,
    estimated_courier_charge: null,
    shipping_contribution: null,
    quote_snapshot: {
      shippingSnapshot: {
        mode: "surface",
        courierTotal: "42.01",
        gcContribution: "0.00",
        customerShipping: "42.01",
      },
    },
  }, []);
  assert.equal(result.estimatedCourierCharge, 42.01);
  assert.equal(result.customerShippingCollected, 42.01);
  assert.equal(result.gcContribution, 0);
  assert.equal(result.doubleCountedShipping, false);
  assert.equal(result.unavailable, false);
});
