import assert from "node:assert/strict";
import test from "node:test";
import {
  lastSyncLabel,
  populationApplyEnabled,
  sheetsConnectionLabel,
  sheetsLiveLabel,
  sheetsSchedulerLabel,
  showOwnerSheetControls,
  showSyntheticSheetControls,
} from "./googleSheetsAdminUi.js";

test("Google Sheets admin labels keep live execution and scheduler off", () => {
  assert.equal(sheetsConnectionLabel({ serverConfig: { configured: true } }), "configured");
  assert.equal(sheetsConnectionLabel({}), "pending owner setup");
  assert.equal(sheetsLiveLabel(), "off");
  assert.equal(sheetsSchedulerLabel(), "off");
  assert.equal(showSyntheticSheetControls({ isolatedFakeControls: false }), false);
  assert.equal(showSyntheticSheetControls({ isolatedFakeControls: true }), true);
  assert.equal(showOwnerSheetControls({ ownerControls: true }), true);
  assert.equal(showOwnerSheetControls({}), false);
  assert.equal(lastSyncLabel({}), "No synchronization yet");
  assert.equal(lastSyncLabel({ lastSync: { sync_ref: "SYN-1", worksheet_key: "shop_physical", status: "preview" } }), "SYN-1 · shop_physical · preview");
  assert.equal(populationApplyEnabled({ previewOnly: true, applied: false }), true);
  assert.equal(populationApplyEnabled({ previewOnly: false, applied: true }), false);
});
