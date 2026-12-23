import assert from "node:assert/strict";
import test from "node:test";
import {
  classifySheetTone,
  createServiceAccountSheetsTransport,
  initializeAuthorizedWorksheets,
  previewAuthorizedSheetSync,
  resetSheetBatchGuardForTests,
  SHEET_WORKSHEETS,
  stageSheetCounts,
  validateGoogleSheetsServerConfig,
  verifyGoogleSheetsConnection,
} from "../services/google-sheets-adapter.js";
import {
  createGoogleSheetsApiClient,
  createMemoryGoogleSheetsClient,
  redactGoogleSheetsSecrets,
} from "../services/google-sheets-client.js";
import { initializeGoogleSheetsWorksheets } from "../services/google-sheets-init.js";

const OWNER = { id: 1, role: "Super Admin" };
const STAFF = { id: 2, role: "Staff" };
const FAKE_ENV = {
  GOOGLE_SHEETS_CLIENT_EMAIL: "inventory@example.test",
  GOOGLE_SHEETS_PRIVATE_KEY: "not-a-real-key",
  GOOGLE_SHEETS_SPREADSHEET_ID: "spreadsheet",
  GOOGLE_SHEETS_LIVE: "true",
  GOOGLE_SHEETS_SCHEDULER: "true",
  GOOGLE_SHEETS_NETWORK: "false",
};

function stubQuery(overrides = {}) {
  return async (sql, values = []) => {
    if (sql.includes("FROM products")) {
      return overrides.products || [
        { id: 1, sku: "43R5-A", name: "Item A" },
        { id: 2, sku: "43R5-B", name: "Item B" },
        { id: 3, sku: "43R5-D", name: "Item D" },
      ];
    }
    if (sql.includes("FROM product_variants")) {
      return overrides.variants || [{ id: 9, product_id: 1, sku: "43R5-V" }];
    }
    if (sql.includes("FROM inventory_item_map")) {
      return overrides.maps || [
        { item_code: "43R5-A", product_id: 1, variant_id: null, inventory_uom: "PCS", mapping_status: "mapped" },
        { item_code: "43R5-V", product_id: 1, variant_id: 9, inventory_uom: "PCS", mapping_status: "mapped" },
        { item_code: "43R5-B", product_id: 2, variant_id: null, inventory_uom: "PCS", mapping_status: "mapped" },
        { item_code: "43R5-D", product_id: 3, variant_id: null, inventory_uom: "PCS", mapping_status: "mapped" },
      ];
    }
    if (sql.includes("FROM product_stock_counts")) {
      if (overrides.missingPhysical) return [];
      return [{ stock_on_hand: values[1] === "warehouse" ? 3 : 4 }];
    }
    if (sql.includes("FROM inventory_sheet_row_versions")) return overrides.versions || [];
    if (sql.includes("information_schema.TABLES")) return [{ n: 0 }];
    if (sql.includes("INSERT INTO inventory_sheet_sync_history")) return { insertId: 1 };
    return [];
  };
}

function seededClient(extra = {}) {
  return createMemoryGoogleSheetsClient({
    spreadsheetId: "spreadsheet",
    sheets: extra.sheets || [],
    values: extra.values || {},
    ...extra,
  });
}

test("R5-E Google Sheets config stays gated and never exposes credentials", async () => {
  const missing = validateGoogleSheetsServerConfig({});
  assert.equal(missing.configured, false);
  assert.equal(missing.liveExecution, false);
  assert.equal(missing.schedulerEnabled, false);
  assert.equal(missing.networkEnabled, false);
  assert.equal(missing.credentialsExposed, false);
  assert.equal(JSON.stringify(missing).includes("not-a-real-key"), false);
  assert.equal(Object.values(missing).includes(FAKE_ENV.GOOGLE_SHEETS_PRIVATE_KEY), false);
  const live = createServiceAccountSheetsTransport(FAKE_ENV);
  assert.equal(live.live, false);
  await assert.rejects(() => live.readWorksheet(), /disabled|stay disabled/);
  await assert.rejects(() => live.writeWorksheet(), /disabled/);
  assert.equal(classifySheetTone({ matched: true }), "green");
  assert.equal(classifySheetTone({ discrepancy: true }), "orange");
  assert.equal(classifySheetTone({ missing: true }), "red");
  const redacted = redactGoogleSheetsSecrets(`key ${FAKE_ENV.GOOGLE_SHEETS_PRIVATE_KEY} leaked`, FAKE_ENV);
  assert.equal(redacted.includes("not-a-real-key"), false);
});

test("R5-E connection verification is owner-only and uses mocked Google responses", async () => {
  await assert.rejects(() => verifyGoogleSheetsConnection(STAFF, { env: FAKE_ENV, client: seededClient() }), /Super Admin/);
  await assert.rejects(() => verifyGoogleSheetsConnection(OWNER, { env: {} }), /Missing Google Sheets configuration/);
  await assert.rejects(
    () => verifyGoogleSheetsConnection(OWNER, { env: FAKE_ENV }),
    /disabled until owner-approved verification/
  );
  const connected = await verifyGoogleSheetsConnection(OWNER, {
    env: FAKE_ENV,
    client: seededClient({
      sheets: [{ properties: { sheetId: 1, title: "Item Master", gridProperties: { frozenRowCount: 1 } } }],
    }),
  });
  assert.equal(connected.connected, true);
  assert.equal(connected.liveExecution, false);
  assert.equal(connected.credentialsExposed, false);
  assert.equal(JSON.stringify(connected).includes("not-a-real-key"), false);
  const denied = seededClient({ permissionDenied: true });
  await assert.rejects(() => verifyGoogleSheetsConnection(OWNER, { env: FAKE_ENV, client: denied }), /permission denied/);
  const quota = seededClient({ quotaExceeded: true });
  await assert.rejects(() => verifyGoogleSheetsConnection(OWNER, { env: FAKE_ENV, client: quota }), /quota exceeded/);
  const auth = seededClient({ authFailed: true });
  await assert.rejects(() => verifyGoogleSheetsConnection(OWNER, { env: FAKE_ENV, client: auth }), /authentication failed/);
});

test("R5-E mocked HTTP client maps quota and permission errors without real Google calls", async () => {
  const calls = [];
  const client = createGoogleSheetsApiClient({
    env: { ...FAKE_ENV, GOOGLE_SHEETS_NETWORK: "true" },
    getAccessToken: async () => "mock-token",
    fetchImpl: async (url) => {
      calls.push(String(url));
      return {
        ok: false,
        status: 429,
        json: async () => ({ error: { message: "Quota exceeded" } }),
      };
    },
  });
  await assert.rejects(() => client.getSpreadsheet(), /quota exceeded/);
  assert.equal(calls.length, 1);
  assert.match(calls[0], /sheets.googleapis.com/);
});

test("R5-E worksheet initialization is idempotent and preserves staff data", async () => {
  const client = seededClient({
    sheets: [{
      properties: { sheetId: 1, title: "Shop Physical Stock", gridProperties: { frozenRowCount: 0 } },
      protectedRanges: [],
      conditionalFormats: [],
    }],
    values: {
      "Shop Physical Stock": [
        ["Item Code", "Counted Quantity", "UOM", "Count Date", "Staff Remarks", "Adjustment Request", "Verification Status", "Row Hash"],
        ["43R5-A", 7, "PCS", "2026-12-20", "counted", "", "", ""],
      ],
    },
  });
  await assert.rejects(() => initializeAuthorizedWorksheets(STAFF, { confirm: true }, { env: FAKE_ENV, client }), /Super Admin/);
  await assert.rejects(() => initializeAuthorizedWorksheets(OWNER, {}, { env: FAKE_ENV, client }), /explicit owner confirmation/);
  const first = await initializeGoogleSheetsWorksheets(client, { apply: true });
  assert.equal(first.applied, true);
  assert.equal(first.worksheets.length, 10);
  assert.equal(first.staffDataDeleted, false);
  assert.equal(SHEET_WORKSHEETS.length, 10);
  const shop = client.spreadsheet.sheets.find((sheet) => sheet.properties.title === "Shop Physical Stock");
  assert.equal(Number(shop.properties.gridProperties.frozenRowCount) >= 1, true);
  assert.ok(shop.basicFilter);
  const protectedColumns = (shop.protectedRanges || []).map((range) => range.range.startColumnIndex);
  assert.equal(protectedColumns.includes(0), true);
  assert.equal(protectedColumns.includes(2), false);
  assert.deepEqual(client.spreadsheet.values["Shop Physical Stock"][1], ["43R5-A", 7, "PCS", "2026-12-20", "counted", "", "", ""]);
  const second = await initializeGoogleSheetsWorksheets(client, { apply: true });
  assert.equal(second.created.length, 0);
  assert.deepEqual(client.spreadsheet.values["Shop Physical Stock"][1][1], 7);
  const preview = await initializeAuthorizedWorksheets(OWNER, { confirm: true, apply: false }, { env: FAKE_ENV, client });
  assert.equal(preview.previewOnly, true);
  assert.equal(preview.neverOverwritesStaffData, true);
});

test("R5-E initialization recovers after a failed write without deleting staff data", async () => {
  const client = seededClient({
    failNextWrite: true,
    sheets: [{
      properties: { sheetId: 1, title: "Shop Physical Stock", gridProperties: { frozenRowCount: 1 } },
    }],
    values: {
      "Shop Physical Stock": [
        SHEET_WORKSHEETS.find((sheet) => sheet.key === "shop_physical").headers,
        ["43R5-A", "p1:v0:43R5-A", 5, "PCS", "", "", "", "", ""],
      ],
    },
  });
  await assert.rejects(() => initializeGoogleSheetsWorksheets(client, { apply: true }), /write failed/);
  assert.equal(client.spreadsheet.values["Shop Physical Stock"][1][2], 5);
  const recovered = await initializeGoogleSheetsWorksheets(client, { apply: true });
  assert.equal(recovered.applied, true);
  assert.equal(client.spreadsheet.values["Shop Physical Stock"][1][2], 5);
});

test("R5-E authorized preview matches exact SKUs, stages nothing operational, and rejects bad rows", async () => {
  resetSheetBatchGuardForTests();
  const headers = SHEET_WORKSHEETS.find((sheet) => sheet.key === "shop_physical").headers;
  const client = seededClient({
    sheets: [{ properties: { sheetId: 1, title: "Shop Physical Stock", gridProperties: { frozenRowCount: 1 } } }],
    values: {
      "Shop Physical Stock": [
        headers,
        ["43R5-A", "p2:v0:43R5-A", 4, "PCS", "2026-12-20", "", "", "", ""],
        ["43R5-V", "p1:v9:43R5-V", 6, "PCS", "2026-12-20", "", "", "", ""],
        ["43R5-A", "p2:v0:43R5-A", 8, "PCS", "2026-12-20", "", "", "", ""],
        ["MISSING", "", 1, "PCS", "", "", "", "", ""],
        ["43R5-B", "p3:v0:43R5-B", "", "PCS", "", "", "", "", ""],
        ["43R5-D", "p4:v0:43R5-D", 2, "BOX", "", "", "", "", ""],
      ],
    },
  });
  const preview = await previewAuthorizedSheetSync(stubQuery(), OWNER, {
    spreadsheetId: "spreadsheet",
    worksheetKey: "shop_physical",
    batchIdentity: "BATCH-R5E-1",
  }, { env: FAKE_ENV, client });
  assert.equal(preview.previewOnly, true);
  assert.equal(preview.operationalStockChanged, false);
  assert.equal(preview.liveExecution, false);
  assert.equal(preview.accepted.some((row) => row.itemCode === "43R5-A" && row.tone === "green"), true);
  assert.equal(preview.accepted.some((row) => row.itemCode === "43R5-V" && row.matchKind === "verified_variant_sku" && row.tone === "orange"), true);
  assert.equal(preview.rejected.some((row) => /Duplicate row identity/.test(row.error)), true);
  assert.equal(preview.rejected.some((row) => /exact catalog SKU/.test(row.error)), true);
  assert.equal(preview.rejected.some((row) => /blank is not treated as zero/.test(row.error)), true);
  assert.equal(preview.rejected.some((row) => /UOM does not match/.test(row.error)), true);
  await assert.rejects(
    () => previewAuthorizedSheetSync(stubQuery(), OWNER, {
      spreadsheetId: "spreadsheet",
      worksheetKey: "shop_physical",
      batchIdentity: "BATCH-R5E-1",
    }, { env: FAKE_ENV, client }),
    /Duplicate synchronization batch/
  );
  await assert.rejects(
    () => previewAuthorizedSheetSync(stubQuery(), OWNER, {
      spreadsheetId: "spreadsheet",
      worksheetKey: "shop_physical",
      expectedSnapshot: "stale-token",
    }, { env: FAKE_ENV, client }),
    /Stale spreadsheet snapshot/
  );
  const missingPhysical = await previewAuthorizedSheetSync(stubQuery({ missingPhysical: true }), OWNER, {
    spreadsheetId: "spreadsheet",
    worksheetKey: "shop_physical",
    batchIdentity: "BATCH-R5E-2",
  }, { env: FAKE_ENV, client });
  assert.equal(missingPhysical.accepted.find((row) => row.itemCode === "43R5-A").tone, "red");
  assert.equal(missingPhysical.accepted.find((row) => row.itemCode === "43R5-A").approvedPhysical, null);
  await assert.rejects(
    () => previewAuthorizedSheetSync(stubQuery(), OWNER, {
      spreadsheetId: "spreadsheet",
      worksheetKey: "shop_physical",
      bucket: "godown",
    }, { env: FAKE_ENV, client }),
    /Warehouse and Godown/
  );
  await assert.rejects(
    () => stageSheetCounts(async () => [], preview, { bucket: "godown", admin: OWNER }),
    /preview-only|Warehouse and Godown|isolated/
  );
});

test("R5-E hash conflicts stay orange and do not change operational stock", async () => {
  resetSheetBatchGuardForTests();
  const headers = SHEET_WORKSHEETS.find((sheet) => sheet.key === "warehouse_physical").headers;
  const client = seededClient({
    sheets: [{ properties: { sheetId: 2, title: "Warehouse Physical Stock", gridProperties: { frozenRowCount: 1 } } }],
    values: {
      "Warehouse Physical Stock": [
        headers,
        ["43R5-A", "p2:v0:43R5-A", 3, "PCS", "2026-12-20", "", "", "", ""],
      ],
    },
  });
  const first = await previewAuthorizedSheetSync(stubQuery(), OWNER, {
    spreadsheetId: "spreadsheet",
    worksheetKey: "warehouse_physical",
    batchIdentity: "BATCH-R5E-WH-1",
  }, { env: FAKE_ENV, client });
  assert.equal(first.accepted[0].tone, "green");
  const conflicted = await previewAuthorizedSheetSync(stubQuery({
    versions: [{ row_version: 1, row_hash: "different-hash" }],
  }), OWNER, {
    spreadsheetId: "spreadsheet",
    worksheetKey: "warehouse_physical",
    batchIdentity: "BATCH-R5E-WH-2",
  }, { env: FAKE_ENV, client });
  assert.equal(conflicted.conflicts.some((row) => /stored hash/.test(row.error) && row.tone === "orange"), true);
  assert.equal(conflicted.operationalStockChanged, false);
});
