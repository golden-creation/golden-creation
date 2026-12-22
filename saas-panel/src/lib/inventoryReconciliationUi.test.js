import assert from "node:assert/strict";
import test from "node:test";
import {
  displayBusyStock,
  displayPhysicalCount,
  INVENTORY_MODULES,
  moduleStatusLabel,
  reconciliationTone,
} from "./inventoryReconciliationUi.js";

test("missing BUSY and physical values keep explicit labels", () => {
  assert.equal(displayBusyStock(null), "Not Imported");
  assert.equal(displayBusyStock(0), "0");
  assert.equal(displayPhysicalCount(null), "Not Recorded");
  assert.equal(displayPhysicalCount(0), "0");
});

test("reconciliation tones follow GREEN ORANGE RED", () => {
  assert.match(reconciliationTone("green"), /green/);
  assert.match(reconciliationTone("orange"), /orange/);
  assert.match(reconciliationTone("red"), /red/);
});

test("future inventory modules stay pending", () => {
  assert.equal(moduleStatusLabel("coming_soon"), "Coming Soon");
  assert.equal(moduleStatusLabel("pending_configuration"), "Pending Configuration");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "busy-import").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "shop").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "warehouse").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "godown").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "btc").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "purchase").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "sales").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "transfer").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "sheets").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "history").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "lifecycle").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "adjustment").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "website-sync").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "reports").status, "active");
});
