import test from "node:test";
import assert from "node:assert/strict";
import { filterCourierExpenses, normalizeCourierExpense, expenseReportRows } from "../services/courier-expenses.js";
import { customerShippingOffer } from "../services/delhivery-shipping-policy.js";

test("verified courier expenses filter and report without changing customer shipping", () => {
  assert.equal(normalizeCourierExpense({ state: "Delhi", mode: "surface", paymentMode: "cod", actual: "-1", verified: true }).ok, false);
  const saved = normalizeCourierExpense({ state: "Delhi", pin: "110001", mode: "surface", paymentMode: "cod", actual: "40.00", estimated: "35.00", invoiceReference: "INV-GC1", codHandling: "10.00", gst: "5.00", gstIncluded: true, customerShipping: "99.00", expenseDate: "2026-12-07", orderNumber: "GC1", source: "manual", verified: true });
  assert.equal(saved.ok, true);
  const rows = [saved.row, { ...saved.row, state: "Karnataka", mode: "express", verified: true }];
  assert.equal(filterCourierExpenses(rows, { state: "Delhi", mode: "surface", pin: "110001", orderNumber: "GC1", from: "2026-12-01", to: "2026-12-07" }).length, 1);
  const [report] = expenseReportRows(filterCourierExpenses(rows, { state: "Delhi" }));
  assert.equal(report.gst, "0.00");
  assert.equal(report.codHandling, "10.00");
  assert.equal(report.shippingSurplus, "49.00");
  assert.equal(customerShippingOffer({ subtotal: "800.00" }, {}).customerCharge, null);
  assert.equal(customerShippingOffer({ subtotal: "800.00", courierCharge: "40.00" }, {}).customerCharge, "40.00");
  assert.equal(customerShippingOffer({ subtotal: "1000.00", courierCharge: "40.00" }, {}).customerCharge, "40.00");
  const protectedEstimate = normalizeCourierExpense({
    state: "Delhi", mode: "express", paymentMode: "cod", expenseDate: "2026-12-16",
    estimated: "89.21", actual: "89.21", orderNumber: "108", awbNumber: "48351010003194",
  });
  assert.equal(protectedEstimate.ok, false);
  const verifiedEqual = normalizeCourierExpense({
    state: "Delhi", mode: "surface", paymentMode: "cod", expenseDate: "2026-12-16",
    estimated: "89.21", actual: "89.21", invoiceReference: "INV-EQUAL-1",
    orderNumber: "200", awbNumber: "TESTAWB200",
  });
  assert.equal(verifiedEqual.ok, true);
});
