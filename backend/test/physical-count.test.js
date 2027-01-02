import assert from "node:assert/strict";
import test from "node:test";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import {
  canApproveCounts,
  integerCompatibleQuantity,
  isolatedOperationalApplicationEnabled,
} from "../services/physical-count.service.js";

test("count schema helper refuses production and local catalog databases", () => {
  assert.throws(() => refuseInventorySchemaTarget("goldencreation_db"));
  assert.throws(() => refuseInventorySchemaTarget("goldencreation_local"));
  assert.equal(refuseInventorySchemaTarget("gc_ci"), "gc_ci");
  assert.equal(refuseInventorySchemaTarget("gc_43d_itest"), "gc_43d_itest");
});

test("decimal counts are not treated as integer-compatible operational quantities", () => {
  assert.equal(integerCompatibleQuantity(0), true);
  assert.equal(integerCompatibleQuantity(22), true);
  assert.equal(integerCompatibleQuantity(1.75), false);
  assert.equal(integerCompatibleQuantity(-1), false);
});

test("operational application stays disabled outside isolated synthetic databases", () => {
  assert.equal(isolatedOperationalApplicationEnabled({ GC_ISOLATED_TEST: "true", DB_NAME: "gc_ci" }), true);
  assert.equal(isolatedOperationalApplicationEnabled({ GC_ISOLATED_TEST: "true", DB_NAME: "gc_43d_itest" }), true);
  assert.equal(isolatedOperationalApplicationEnabled({ GC_ISOLATED_TEST: "true", DB_NAME: "goldencreation_local" }), false);
  assert.equal(isolatedOperationalApplicationEnabled({ GC_ISOLATED_TEST: "", DB_NAME: "gc_ci" }), false);
});

test("count approval requires Super Admin or inventory_approve", () => {
  assert.equal(canApproveCounts({ role: "Super Admin" }), true);
  assert.equal(canApproveCounts({ role: "Staff", permissions: ["inventory"] }), false);
  assert.equal(canApproveCounts({ role: "Staff", permissions: ["inventory", "inventory_approve"] }), true);
});
