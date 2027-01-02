import assert from "node:assert/strict";
import test from "node:test";
import { productionInventoryPermissions as requiredAdminPermissions } from "./step49e-production-permissions.js";
import { POSTING_GATES, isolatedPostingEnabled, resolveInventoryQuantity } from "../services/inventory-posting-engine.js";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";

test("posting routes require inventory permission", () => {
  assert.deepEqual(requiredAdminPermissions("/inventory/posting/gates"), ["inventory"]);
  assert.deepEqual(requiredAdminPermissions("/inventory/posting/transactions"), ["inventory"]);
  assert.deepEqual(requiredAdminPermissions("/inventory/posting/reverse"), ["inventory"]);
});

test("production posting gates stay off", () => {
  assert.equal(POSTING_GATES.productionPostingEnabled, false);
  assert.equal(POSTING_GATES.websiteStockWrites, false);
  assert.equal(POSTING_GATES.busyBookStockWrites, false);
  assert.equal(POSTING_GATES.assumedFactorOne, false);
  assert.equal(isolatedPostingEnabled({ GC_ISOLATED_TEST: "false", DB_NAME: "goldencreation_db" }), false);
  assert.equal(isolatedPostingEnabled({ GC_ISOLATED_TEST: "true", DB_NAME: "gc_49b_itest" }), true);
  assert.equal(refuseInventorySchemaTarget("gc_49b_itest"), "gc_49b_itest");
});

test("UOM conversion never assumes factor 1", () => {
  const same = resolveInventoryQuantity({ quantity: 5, uom: "Pcs.", verifiedUom: "Pcs." });
  assert.equal(same.ok, true);
  assert.equal(same.quantity, 5);
  const missing = resolveInventoryQuantity({ quantity: 2, uom: "Carton", verifiedUom: "Pcs." });
  assert.equal(missing.ok, false);
  assert.equal(missing.assumedFactorOne, false);
  const converted = resolveInventoryQuantity({
    quantity: 2,
    uom: "Carton",
    verifiedUom: "Pcs.",
    factorToBase: 12,
    factorSource: "product_unit_conversions.factor_to_base",
  });
  assert.equal(converted.ok, true);
  assert.equal(converted.quantity, 24);
});
