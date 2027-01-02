import assert from "node:assert/strict";
import test from "node:test";
import { productionInventoryPermissions as requiredAdminPermissions } from "./step49e-production-permissions.js";
import { POSTING_GATES, isolatedPostingEnabled } from "../services/inventory-posting-engine.js";
import {
  POSTING_WORKFLOW_SECTIONS,
  POSTING_WORKFLOW_STATUSES,
  postingWorkflowGates,
} from "../services/inventory-posting-workflow.service.js";
import { canApproveCounts } from "../services/physical-count.service.js";

test("posting workflow routes require inventory permission", () => {
  assert.deepEqual(requiredAdminPermissions("/inventory/posting/workflow/preview"), ["inventory"]);
  assert.deepEqual(requiredAdminPermissions("/inventory/posting/workflow/submit"), ["inventory"]);
  assert.deepEqual(requiredAdminPermissions("/inventory/posting/workflow/approve"), ["inventory"]);
  assert.deepEqual(requiredAdminPermissions("/inventory/posting/workflow/reject"), ["inventory"]);
  assert.deepEqual(requiredAdminPermissions("/inventory/posting/workflow/reverse"), ["inventory"]);
  assert.deepEqual(requiredAdminPermissions("/inventory/posting/workflow/history"), ["inventory"]);
});

test("production posting gates stay off for the UI workflow", () => {
  const gates = postingWorkflowGates();
  assert.equal(gates.productionPostingEnabled, false);
  assert.equal(gates.websiteStockWrites, false);
  assert.equal(gates.busyBookStockWrites, false);
  assert.equal(gates.busyApiNetworkEnabled, false);
  assert.equal(gates.googleSheetsSyncEnabled, false);
  assert.equal(POSTING_GATES.productionPostingEnabled, false);
  assert.equal(isolatedPostingEnabled({ GC_ISOLATED_TEST: "false", DB_NAME: "goldencreation_db" }), false);
});

test("posting workflow covers the requested sections and statuses", () => {
  assert.deepEqual(POSTING_WORKFLOW_SECTIONS, [
    "shop",
    "warehouse",
    "purchase",
    "sales",
    "transfer",
    "adjustment",
    "btc",
  ]);
  assert.deepEqual(POSTING_WORKFLOW_STATUSES, [
    "draft",
    "submitted",
    "approved",
    "posted",
    "rejected",
    "reversed",
  ]);
});

test("staff without inventory_approve cannot post", () => {
  assert.equal(canApproveCounts({ role: "Staff", permissions: ["inventory"] }), false);
  assert.equal(canApproveCounts({ role: "Super Admin", permissions: ["inventory"] }), true);
  assert.equal(canApproveCounts({ role: "Staff", permissions: ["inventory", "inventory_approve"] }), true);
});
