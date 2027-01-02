import assert from "node:assert/strict";
import test from "node:test";
import {
  classifyReconciliationRow,
  parseStaffCount,
} from "../services/physical-count-workflow.service.js";

test("blank counts stay not counted and explicit zero is counted", () => {
  assert.deepEqual(parseStaffCount(""), { counted: false, qty: null, kind: "blank" });
  assert.deepEqual(parseStaffCount(null), { counted: false, qty: null, kind: "blank" });
  assert.deepEqual(parseStaffCount(0), { counted: true, qty: 0, kind: "zero" });
  assert.deepEqual(parseStaffCount("0"), { counted: true, qty: 0, kind: "zero" });
  assert.deepEqual(parseStaffCount(4), { counted: true, qty: 4, kind: "positive" });
  assert.equal(parseStaffCount(-1).error, "Negative physical counts are not allowed");
});

test("reconciliation never derives shop stock from BUSY minus warehouse", () => {
  const missing = classifyReconciliationRow({ shopCounted: false, warehouseCounted: true, warehouseQty: 2, busyVerified: true, busyQty: 5 });
  assert.equal(missing.category, "missing_counts");
  assert.equal(missing.tone, "red");
  const unverified = classifyReconciliationRow({ shopCounted: true, warehouseCounted: true, shopQty: 1, warehouseQty: 2, busyVerified: false });
  assert.equal(unverified.category, "unverified_busy");
  assert.equal(unverified.physicalTotal, 3);
  const balanced = classifyReconciliationRow({ shopCounted: true, warehouseCounted: true, shopQty: 1, warehouseQty: 2, busyVerified: true, busyQty: 3 });
  assert.equal(balanced.category, "balanced");
  assert.equal(balanced.tone, "green");
  const shortage = classifyReconciliationRow({ shopCounted: true, warehouseCounted: true, shopQty: 1, warehouseQty: 1, busyVerified: true, busyQty: 5 });
  assert.equal(shortage.category, "shortage");
  assert.equal(shortage.tone, "orange");
  const excess = classifyReconciliationRow({ shopCounted: true, warehouseCounted: true, shopQty: 4, warehouseQty: 3, busyVerified: true, busyQty: 5 });
  assert.equal(excess.category, "excess");
  assert.equal(excess.physicalTotal, 7);
});
