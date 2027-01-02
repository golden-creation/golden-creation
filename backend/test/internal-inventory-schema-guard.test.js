import assert from "node:assert/strict";
import test from "node:test";
import {
  createIsolatedInventorySchemaName,
  refuseProductionInventorySchema,
} from "./internal-inventory-schema-guard.js";

test("isolated inventory schema names stay disposable and reject production databases", () => {
  const name = createIsolatedInventorySchemaName(1700000000000, 4242);
  assert.equal(name, "gc_internal_4242_1700000000000_itest");
  assert.equal(refuseProductionInventorySchema(name), name);
  for (const blocked of [
    "",
    "goldencreation_db",
    "goldencreation_local",
    "gc_ci",
    "gc_internal_itest",
    "mysql",
  ]) {
    assert.throws(() => refuseProductionInventorySchema(blocked), /Refusing inventory schema target/);
  }
});
