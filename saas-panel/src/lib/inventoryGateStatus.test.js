import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  manualEntryPostingNote,
  stockWriteAllowed,
  stockWriteStatus,
  transferAllowed,
  transferPreviewStatus,
  transferStatus,
} from "./inventoryGateStatus.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(here, "..", file), "utf8");

const allOn = {
  internalPhysicalInventoryEnabled: true,
  stockAdjustmentEnabled: true,
  bulkStockEnabled: true,
  excelStockImportEnabled: true,
  transferShopToWarehouseEnabled: true,
  transferWarehouseToShopEnabled: true,
  transferCompletionEnabled: true,
  stockHistoryWritesEnabled: true,
};
const allOff = Object.fromEntries(Object.keys(allOn).map((key) => [key, false]));
const gates = (internalInventory, extra = {}) => ({ isolatedOperationalApplication: false, internalInventory, ...extra });

test("transfer preview follows the backend gate for the selected direction", () => {
  assert.match(transferPreviewStatus(gates(allOn), "shop", "warehouse"), /internal transfer posting ON/);
  assert.match(transferPreviewStatus(gates(allOn), "warehouse", "shop"), /internal transfer posting ON/);
  assert.match(transferPreviewStatus(gates(allOff), "shop", "warehouse"), /internal transfer posting OFF/);

  const oneWay = gates({ ...allOn, transferWarehouseToShopEnabled: false });
  assert.match(transferPreviewStatus(oneWay, "shop", "warehouse"), /posting ON/);
  assert.match(transferPreviewStatus(oneWay, "warehouse", "shop"), /posting OFF/);
  assert.equal(transferStatus(oneWay), "enabled (Shop to Warehouse only)");
  assert.match(transferPreviewStatus(gates(allOn), "shop", "shop"), /posting OFF/);
});

test("gate status requires the same companion gates as the backend", () => {
  assert.equal(transferAllowed(gates({ ...allOn, transferCompletionEnabled: false }), "shop", "warehouse"), false);
  assert.equal(transferAllowed(gates({ ...allOn, stockHistoryWritesEnabled: false }), "warehouse", "shop"), false);
  assert.equal(stockWriteAllowed(gates({ ...allOn, stockHistoryWritesEnabled: false }), "bulk"), false);
  assert.equal(stockWriteAllowed(gates({ ...allOff, stockHistoryWritesEnabled: true, excelStockImportEnabled: true }), "excel"), true);
  assert.equal(stockWriteStatus(gates(allOn), "ON", "OFF"), "ON");
  assert.equal(stockWriteStatus(gates(allOff), "ON", "OFF"), "OFF");
  assert.equal(transferStatus(gates(allOn), "enabled after approval", "OFF"), "enabled after approval");
  assert.equal(transferStatus(gates(allOff), "enabled after approval", "OFF"), "OFF");
});

test("loading, failed and isolated gate responses are labelled distinctly", () => {
  assert.match(transferPreviewStatus(null, "shop", "warehouse"), /checking/);
  assert.match(transferPreviewStatus({ isolatedOperationalApplication: false }, "shop", "warehouse"), /unavailable/);
  assert.equal(stockWriteStatus({}), "unavailable");
  assert.match(transferPreviewStatus(gates(allOff, { isolatedOperationalApplication: true }), "shop", "warehouse"), /isolated transfer posting ON/);
});

test("manual entry note describes its own approval workflow", () => {
  assert.match(manualEntryPostingNote("transfer", { productionPostingEnabled: false }), /production posting is off.*transfer form below/);
  assert.match(manualEntryPostingNote("shop", {}), /Inventory tab actions/);
  assert.doesNotMatch(manualEntryPostingNote("purchase", {}), /Inventory tab/);
  assert.match(manualEntryPostingNote("sales", { productionPostingEnabled: true }), /production posting is on/);
});

test("inventory pages read gate status dynamically", () => {
  const transfer = read("pages/StockTransferWorkspace.jsx");
  assert.doesNotMatch(transfer, /production posting OFF|isolated preview only/);
  assert.match(transfer, /transferPreviewStatus\(gates, preview\.sourceBucket, preview\.destinationBucket\)/);
  assert.match(transfer, /sourceBucket: detail\.transfer\.sourceBucket/);
  for (const label of ["Save draft", "Submit", "Approve", "Mark in transit", "Receive"]) {
    assert.match(transfer, new RegExp(`>\\s*${label}\\s*</button>`));
  }

  const history = read("pages/StockMovementHistory.jsx");
  assert.doesNotMatch(history, /Production execution stays OFF/);
  assert.match(history, /getInventoryGates\(\)/);

  const management = read("pages/InventoryManagement.jsx");
  assert.match(management, /stockWriteStatus\(gates\)/);
  assert.match(management, /transferStatus\(gates\)/);
  assert.match(management, /border-amber-200 bg-amber-50/);

  assert.doesNotMatch(read("components/InventoryManualEntryGrid.jsx"), /Production posting: off/);
});
