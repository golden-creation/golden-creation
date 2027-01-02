import assert from "node:assert/strict";
import test from "node:test";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { isolatedOperationalApplicationEnabled } from "../services/physical-count.service.js";
import { ORDER_LIFECYCLE_MATRIX, inspectExistingOrderLifecycle } from "../services/order-inventory-lifecycle.service.js";
import { createFakeSheetsTransport, proposedSheetStructure } from "../services/google-sheets-adapter.js";
import { preserveItemCode } from "../services/inventory-reconciliation.js";

test("HIJ schema helper refuses production and local catalog databases", () => {
  assert.throws(() => refuseInventorySchemaTarget("goldencreation_db"));
  assert.throws(() => refuseInventorySchemaTarget("goldencreation_local"));
  assert.equal(refuseInventorySchemaTarget("gc_ci"), "gc_ci");
  assert.equal(refuseInventorySchemaTarget("gc_43hij_itest"), "gc_43hij_itest");
});

test("operational transfer and lifecycle writes stay isolated", () => {
  assert.equal(isolatedOperationalApplicationEnabled({ GC_ISOLATED_TEST: "true", DB_NAME: "gc_ci" }), true);
  assert.equal(isolatedOperationalApplicationEnabled({ GC_ISOLATED_TEST: "", DB_NAME: "gc_ci" }), false);
});

test("order lifecycle matrix keeps website and physical stock separate", () => {
  assert.equal(ORDER_LIFECYCLE_MATRIX.find((row) => row.event === "Payment capture").website, "no_second_deduction");
  assert.equal(ORDER_LIFECYCLE_MATRIX.find((row) => row.event === "AWB booking").physical, "unchanged");
  assert.equal(inspectExistingOrderLifecycle({}).returnsAutoRestoreSellable, false);
  assert.equal(inspectExistingOrderLifecycle({}).productionActivation, false);
});

test("Google Sheets foundation preserves leading zeros and stays non-authoritative", async () => {
  const transport = createFakeSheetsTransport();
  assert.equal(transport.live, false);
  assert.equal(transport.credentialsExposed, false);
  assert.equal(preserveItemCode("001242"), "001242");
  assert.equal(proposedSheetStructure().every((sheet) => sheet.authoritativeLedger === false), true);
  await assert.rejects(() => transport.writeWorksheet(), /disabled/);
});
