import assert from "node:assert/strict";
import test from "node:test";
import { POSTING_GATES, isolatedPostingEnabled } from "../services/inventory-posting-engine.js";
import {
  anyInternalTransferGateEnabled,
  internalInventoryGates,
  internalStockWriteAllowed,
  requireInternalStockWrite,
  requireInternalTransferCompletion,
  transferDirectionAllowed,
} from "../services/inventory-internal-gates.js";

const productionOff = {
  GC_ISOLATED_TEST: "",
  DB_NAME: "goldencreation_db",
};

const productionIsolatedFlag = {
  GC_ISOLATED_TEST: "true",
  DB_NAME: "goldencreation_db",
};

test("internal inventory gates stay default OFF on production configuration", () => {
  const gates = internalInventoryGates(productionOff);
  assert.equal(gates.internalPhysicalInventoryEnabled, false);
  assert.equal(gates.stockAdjustmentEnabled, false);
  assert.equal(gates.bulkStockEnabled, false);
  assert.equal(gates.excelStockImportEnabled, false);
  assert.equal(gates.transferShopToWarehouseEnabled, false);
  assert.equal(gates.transferWarehouseToShopEnabled, false);
  assert.equal(gates.transferCompletionEnabled, false);
  assert.equal(gates.stockHistoryWritesEnabled, false);
  assert.equal(gates.websiteStockWrites, false);
  assert.equal(gates.busyApiNetworkEnabled, false);
  assert.equal(gates.googleSheetsSyncEnabled, false);
  assert.equal(gates.busyBookStockWrites, false);
  assert.equal(POSTING_GATES.productionPostingEnabled, false);
  assert.equal(POSTING_GATES.websiteStockWrites, false);
  assert.equal(isolatedPostingEnabled(productionOff), false);
  assert.equal(isolatedPostingEnabled(productionIsolatedFlag), false);
  assert.equal(internalStockWriteAllowed("adjustment", productionOff), false);
  assert.equal(internalStockWriteAllowed("bulk", productionOff), false);
  assert.equal(internalStockWriteAllowed("excel", productionOff), false);
  assert.equal(internalStockWriteAllowed("adjustment", productionIsolatedFlag), false);
  assert.equal(transferDirectionAllowed("shop", "warehouse", productionOff), false);
  assert.equal(anyInternalTransferGateEnabled(productionOff), false);
  assert.throws(() => requireInternalStockWrite("adjustment", productionOff), /disabled/);
  assert.throws(() => requireInternalTransferCompletion("shop", "warehouse", productionOff), /disabled/);
});

test("per-operation internal gates require the master flag and history writes", () => {
  const masterOnly = {
    ...productionOff,
    INTERNAL_PHYSICAL_INVENTORY_ENABLED: "true",
  };
  const adjustmentWithoutHistory = {
    ...masterOnly,
    INTERNAL_STOCK_ADJUSTMENT_ENABLED: "true",
  };
  const adjustmentReady = {
    ...adjustmentWithoutHistory,
    INTERNAL_STOCK_HISTORY_WRITES_ENABLED: "true",
  };
  const bulkReady = {
    ...masterOnly,
    INTERNAL_BULK_STOCK_ENABLED: "true",
    INTERNAL_STOCK_HISTORY_WRITES_ENABLED: "true",
  };
  const excelReady = {
    ...masterOnly,
    INTERNAL_EXCEL_STOCK_IMPORT_ENABLED: "true",
    INTERNAL_STOCK_HISTORY_WRITES_ENABLED: "true",
  };
  const transferReady = {
    ...masterOnly,
    INTERNAL_TRANSFER_COMPLETION_ENABLED: "true",
    INTERNAL_TRANSFER_SHOP_TO_WAREHOUSE_ENABLED: "true",
    INTERNAL_STOCK_HISTORY_WRITES_ENABLED: "true",
  };

  assert.equal(internalStockWriteAllowed("adjustment", masterOnly), false);
  assert.equal(internalStockWriteAllowed("adjustment", adjustmentWithoutHistory), false);
  assert.equal(internalStockWriteAllowed("adjustment", adjustmentReady), true);
  assert.equal(internalStockWriteAllowed("bulk", adjustmentReady), false);
  assert.equal(internalStockWriteAllowed("excel", adjustmentReady), false);
  assert.equal(internalStockWriteAllowed("bulk", bulkReady), true);
  assert.equal(internalStockWriteAllowed("excel", excelReady), true);
  assert.equal(transferDirectionAllowed("shop", "warehouse", transferReady), true);
  assert.equal(transferDirectionAllowed("warehouse", "shop", transferReady), false);
  assert.equal(anyInternalTransferGateEnabled(transferReady), true);
  assert.equal(internalInventoryGates(adjustmentReady).websiteStockWrites, false);
});

test("isolated synthetic databases keep existing isolated write access", () => {
  const isolated = { GC_ISOLATED_TEST: "true", DB_NAME: "gc_ci" };
  const isolatedItest = { GC_ISOLATED_TEST: "true", DB_NAME: "gc_internal_itest" };
  assert.equal(internalStockWriteAllowed("adjustment", isolated), true);
  assert.equal(internalStockWriteAllowed("excel", isolatedItest), true);
  assert.equal(transferDirectionAllowed("warehouse", "shop", isolated), true);
  assert.equal(isolatedPostingEnabled(isolated), true);
  assert.equal(POSTING_GATES.productionPostingEnabled, false);
});
