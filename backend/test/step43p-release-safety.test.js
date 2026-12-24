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
import { ensureIsolatedInventoryEnvFile, inventoryIsolatedListenPort } from "./isolated-admin-api-runtime.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

test("inventory isolated servers keep a free port on the VPS gc_ci profile", () => {
  const port = inventoryIsolatedListenPort({
    GC_ISOLATED_TEST: "true",
    DB_HOST: "127.0.0.1",
    DB_NAME: "gc_ci",
  });
  assert.equal(port === 5001, false);
  assert.equal(port >= 18100 && port < 18900, true);
  assert.equal(inventoryIsolatedListenPort({
    GC_ISOLATED_TEST: "true",
    DB_HOST: "127.0.0.1",
    DB_NAME: "gc_43d_itest",
  }), 5001);
  const files = [
    "busy-stock-import-isolated.test.js",
    "busy-register-preview-isolated.test.js",
    "busy-register-staging-isolated.test.js",
    "btc-reconciliation-isolated.test.js",
    "physical-count-isolated.test.js",
    "inventory-reconciliation-isolated.test.js",
    "inventory-hij-isolated.test.js",
    "inventory-klm-isolated.test.js",
  ];
  for (const file of files) {
    const source = fs.readFileSync(path.join(here, file), "utf8");
    assert.match(source, /inventoryIsolatedListenPort/);
    assert.doesNotMatch(source, /\? 5001/);
  }
  const previous = process.env.DOTENV_CONFIG_PATH;
  process.env.DOTENV_CONFIG_PATH = "C:/tmp/.env.vps-isolated-port-5001";
  try {
    const inventoryEnv = fs.readFileSync(ensureIsolatedInventoryEnvFile(), "utf8");
    assert.equal(inventoryEnv.includes("PORT=5001"), false);
    assert.equal(path.basename(ensureIsolatedInventoryEnvFile()) === ".env", false);
  } finally {
    if (previous === undefined) delete process.env.DOTENV_CONFIG_PATH;
    else process.env.DOTENV_CONFIG_PATH = previous;
  }
});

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
