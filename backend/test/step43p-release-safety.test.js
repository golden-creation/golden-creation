import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { isolatedOperationalApplicationEnabled } from "../services/physical-count.service.js";
import { confirmGodownWarehouseImport } from "../services/godown-warehouse-preview.js";
import { classifyReconciliationStatus } from "../services/inventory-reconciliation.js";
import { completeTransfer } from "../services/stock-transfer.service.js";
import { applyWebsiteSync } from "../services/website-stock-sync.service.js";
import { applyIsolatedLifecycleEvent } from "../services/order-inventory-lifecycle.service.js";
import { reviewInventoryMigrationRequest } from "../scripts/inventory-production-migration-runner.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

test("startup and production migration stay off the application boot path", () => {
  const server = fs.readFileSync(path.join(root, "server.js"), "utf8");
  const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.equal(server.includes("inventory-production-migration-runner"), false);
  assert.equal(server.includes("ensureBusyInventorySchema"), false);
  assert.equal(app.includes("inventory-production-migration-runner"), false);
  assert.throws(() => reviewInventoryMigrationRequest({}), /not executed/);
});

test("Phase 2 operational paths stay blocked outside isolated synthetic databases", async () => {
  assert.equal(isolatedOperationalApplicationEnabled({ GC_ISOLATED_TEST: "", DB_NAME: "goldencreation_db" }), false);
  assert.equal(isolatedOperationalApplicationEnabled({ GC_ISOLATED_TEST: "true", DB_NAME: "goldencreation_local" }), false);
  await assert.rejects(() => confirmGodownWarehouseImport(), /staging-only/);
  await assert.rejects(
    () => completeTransfer(1, { role: "Super Admin" }, { GC_ISOLATED_TEST: "", DB_NAME: "gc_ci" }),
    /disabled outside isolated tests/
  );
  await assert.rejects(
    () => applyWebsiteSync(1, { role: "Super Admin" }, {}, { GC_ISOLATED_TEST: "", DB_NAME: "gc_ci" }),
    /disabled outside isolated tests/
  );
  await assert.rejects(
    () => applyIsolatedLifecycleEvent(async () => [], { orderId: 1 }, { role: "Super Admin" }, { GC_ISOLATED_TEST: "", DB_NAME: "gc_ci" }),
    /disabled outside isolated tests/
  );
});

test("missing shop counts stay Not Counted and Godown remains unverified", () => {
  const classified = classifyReconciliationStatus({
    itemCode: "001242",
    mapped: true,
    inventoryUom: "Pcs.",
    busyUom: "Pcs.",
    busyBookStock: 4,
    shopRecorded: false,
    warehouseRecorded: true,
    warehouseStock: 2,
    warehouseVerified: false,
  });
  assert.equal(classified.countVerification, "Not Counted");
  const godown = fs.readFileSync(path.join(root, "services/godown-warehouse-preview.js"), "utf8");
  assert.equal(godown.includes("unverified_recorded_balance"), true);
  const mapping = fs.readFileSync(path.join(root, "services/inventory-spreadsheet-mapping.js"), "utf8");
  assert.equal(mapping.includes("combined_busy_book_stock"), true);
});
