import assert from "node:assert/strict";
import test from "node:test";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { BTC_REASONS, validateAllocations } from "../services/btc-reconciliation.service.js";

test("BTC schema helper refuses production and local catalog databases", () => {
  assert.throws(() => refuseInventorySchemaTarget("goldencreation_db"));
  assert.throws(() => refuseInventorySchemaTarget("goldencreation_local"));
  assert.equal(refuseInventorySchemaTarget("gc_ci"), "gc_ci");
});

test("quantity-wise allocations must cover the absolute difference", () => {
  assert.deepEqual(BTC_REASONS.includes("bill_to_cut"), true);
  const allocated = validateAllocations(5, [
    { reasonCategory: "damaged", quantity: 2 },
    { reasonCategory: "bill_to_cut", quantity: 3 },
  ]);
  assert.equal(allocated.length, 2);
  assert.throws(() => validateAllocations(5, [{ reasonCategory: "damaged", quantity: 1 }]), /equal the absolute/);
  assert.throws(() => validateAllocations(-2, [{ reasonCategory: "damaged", quantity: 2 }]), /positive differences/);
  assert.deepEqual(validateAllocations(0, []), []);
});
