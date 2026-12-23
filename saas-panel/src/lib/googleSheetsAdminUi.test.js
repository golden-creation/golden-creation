import assert from "node:assert/strict";
import test from "node:test";
import {
  lastSyncLabel,
  parseHistoryError,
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
  assert.equal(populationApplyEnabled({ previewOnly: true, applied: false, duplicateCatalogIdentities: [{ identity: "DUP-1" }] }), true);
  assert.equal(populationApplyEnabled({ previewOnly: true, applied: false, conflicts: [{ identity: "DUP-1", error: "Duplicate row identity", blocking: true }] }), false);
  assert.equal(populationApplyEnabled({ previewOnly: false, applied: true }), false);
  assert.equal(parseHistoryError({ error_json: { informational: { unsupported: { purchase: "x" } }, blockingConflicts: [], quarantinedItems: [] } }).notice, "");
  assert.equal(parseHistoryError({ error_json: { blockingConflicts: [{ identity: "A" }] } }).notice.includes("blocking"), true);
  assert.equal(parseHistoryError({ error_json: { quarantinedItems: ["30928"] } }).notice.includes("quarantined"), true);
});
