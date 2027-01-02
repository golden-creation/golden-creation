import assert from "node:assert/strict";
import test from "node:test";
import {
  displayBusyStock,
  displayPhysicalCount,
  displayPhysicalEvidence,
  displayStockEvidence,
  INVENTORY_MODULES,
  PRIMARY_INVENTORY_MODULES,
  SECONDARY_INVENTORY_MODULES,
  moduleStatusLabel,
  reconciliationTone,
} from "./inventoryReconciliationUi.js";

test("missing BUSY and physical values keep explicit labels", () => {
  assert.equal(displayBusyStock(null), "Not Imported");
  assert.equal(displayBusyStock(0), "0");
  assert.equal(displayPhysicalCount(null), "Not Recorded");
  assert.equal(displayPhysicalCount(0), "0");
  assert.equal(displayStockEvidence(null), "Not Counted");
  assert.equal(displayStockEvidence(0, { verified: false }), "Unverified zero");
  assert.equal(displayStockEvidence(0, { verified: true }), "Verified zero");
  assert.equal(displayStockEvidence(4, { verified: true }), "4");
  assert.equal(displayStockEvidence(4, { verified: false }), "4 · Unverified");
  assert.equal(displayPhysicalEvidence(null, false), "Not Counted");
  assert.equal(displayPhysicalEvidence(0, false), "Unverified zero");
  assert.equal(displayPhysicalEvidence(0, true), "Verified zero");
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
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "busy-correction").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "shop").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "warehouse").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "godown"), undefined);
  assert.equal(INVENTORY_MODULES.filter((module) => module.view === "warehouse").length, 1);
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "btc").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "purchase").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "sales").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "busy-api").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "transfer").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "sheets").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "history").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "lifecycle").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "adjustment").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "website-sync").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "reports").status, "active");
  assert.equal(PRIMARY_INVENTORY_MODULES.some((module) => module.key === "dashboard"), true);
  assert.equal(PRIMARY_INVENTORY_MODULES.some((module) => module.key === "busy-api"), false);
  assert.equal(PRIMARY_INVENTORY_MODULES.some((module) => module.key === "operational"), false);
  assert.equal(PRIMARY_INVENTORY_MODULES.some((module) => module.key === "warehouse"), true);
  assert.equal(PRIMARY_INVENTORY_MODULES.some((module) => module.key === "history"), true);
  assert.equal(PRIMARY_INVENTORY_MODULES.some((module) => module.key === "website-sync"), false);
  assert.equal(SECONDARY_INVENTORY_MODULES.some((module) => module.key === "website-sync"), true);
  assert.equal(SECONDARY_INVENTORY_MODULES.some((module) => module.key === "overview"), true);
});
