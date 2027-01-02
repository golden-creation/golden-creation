import assert from "node:assert/strict";
import test from "node:test";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { ADJUSTMENT_STATES, adjustmentGates } from "../services/busy-adjustment.service.js";
import { SELLABLE_POLICIES, websiteSyncGates } from "../services/website-stock-sync.service.js";
import { INVENTORY_REPORTS } from "../services/inventory-reports.service.js";
import { sanitizeExcelValue, omitPurchaseCost } from "../services/inventory-excel.js";
import { isolatedOperationalApplicationEnabled } from "../services/physical-count.service.js";

test("KLM schema helper refuses production and local catalog databases", () => {
  assert.throws(() => refuseInventorySchemaTarget("goldencreation_db"));
  assert.throws(() => refuseInventorySchemaTarget("goldencreation_local"));
  assert.equal(refuseInventorySchemaTarget("gc_ci"), "gc_ci");
  assert.equal(refuseInventorySchemaTarget("gc_43klm_itest"), "gc_43klm_itest");
});

test("adjustment and website sync production gates stay off", () => {
  assert.equal(adjustmentGates().busyApiEnabled, false);
  assert.equal(adjustmentGates().officialBusyImportFormat, false);
  assert.equal(websiteSyncGates({ GC_ISOLATED_TEST: "", DB_NAME: "gc_ci" }).productionActivation, false);
  assert.equal(isolatedOperationalApplicationEnabled({ GC_ISOLATED_TEST: "", DB_NAME: "gc_ci" }), false);
  assert.equal(ADJUSTMENT_STATES.includes("posted_and_verified"), true);
  assert.equal(SELLABLE_POLICIES[0], "pending_owner_approval");
});

test("inventory reports cover the required set and omit purchase cost", () => {
  assert.equal(INVENTORY_REPORTS.length, 19);
  assert.equal(INVENTORY_REPORTS.some((report) => report.key === "monthly_stock_reconciliation"), true);
  assert.equal(sanitizeExcelValue("=1+1"), "'=1+1");
  assert.equal(omitPurchaseCost({ item_code: "001242", cost_price: 10 }, { role: "Staff", permissions: ["inventory"] }).cost_price, undefined);
});
