import assert from "node:assert/strict";
import test from "node:test";
import {
  populateAuthorizedSheets,
  SHEET_WORKSHEETS,
} from "../services/google-sheets-adapter.js";
import { createMemoryGoogleSheetsClient } from "../services/google-sheets-client.js";
import { initializeGoogleSheetsWorksheets } from "../services/google-sheets-init.js";
import { reviewSheetPersistenceMigrationRequest } from "../scripts/inventory-sheet-persistence-migration-runner.js";

const OWNER = { id: 1, role: "Super Admin" };
const STAFF = { id: 2, role: "Staff" };
const FAKE_ENV = {
  GOOGLE_SHEETS_CLIENT_EMAIL: "inventory@example.test",
  GOOGLE_SHEETS_PRIVATE_KEY: "not-a-real-key",
  GOOGLE_SHEETS_SPREADSHEET_ID: "spreadsheet",
  GOOGLE_SHEETS_LIVE: "false",
  GOOGLE_SHEETS_SCHEDULER: "false",
  GOOGLE_SHEETS_NETWORK: "false",
};

function stubQuery(overrides = {}) {
  return async (sql, values = []) => {
    if (sql.includes("information_schema.COLUMNS") || sql.includes("information_schema.columns")) {
      return [{ n: 0 }];
    }
    if (sql.includes("information_schema.TABLES") || sql.includes("information_schema.tables")) {
      const table = String(values[0] || "");
      const present = Boolean(overrides.persistence) && table.startsWith("inventory_sheet_");
      return [{ n: present ? 1 : 0, present: present ? 1 : 0 }];
    }
    if (sql.includes("FROM products p") || sql.includes("FROM products")) {
      return overrides.products || [
        { id: 1, sku: "43R6-A", name: "Item A", stock_quantity: 9, brand_name: "Parker" },
        { id: 2, sku: "43R6-B", name: "Item B", stock_quantity: 4, brand_name: "Parker" },
      ];
    }
    if (sql.includes("FROM product_variants")) {
      return overrides.variants || [{ id: 9, product_id: 1, sku: "43R6-V" }];
    }
    if (sql.includes("FROM inventory_item_map")) {
      return overrides.maps || [
        { item_code: "43R6-V", product_id: 1, variant_id: 9, inventory_uom: "PCS" },
        { item_code: "43R6-B", product_id: 2, variant_id: null, inventory_uom: "PCS" },
      ];
    }
    if (sql.includes("FROM product_stock_counts") && values[0] === "warehouse") {
      return [{ product_id: 2, stock_on_hand: 6 }];
    }
    if (sql.includes("FROM product_stock_counts")) return [];
    if (sql.includes("FROM inventory_verified_product_counts")) return [];
    if (sql.includes("FROM busy_stock_snapshot")) return [];
    if (sql.includes("FROM bill_to_cut_records")) return [];
    if (sql.includes("FROM inventory_transfer_lines")) return [];
    if (sql.includes("INSERT INTO inventory_sheet_sync_history")) return { insertId: 1 };
    if (sql.includes("INSERT INTO inventory_sheet_row_versions")) return { insertId: 1 };
    return [];
  };
}

function summaryIndex(client, _unused) {
  return client.spreadsheet.values["Inventory Summary"][0].indexOf("Shop Physical Stock");
}

function seededClient(extra = {}) {
  return createMemoryGoogleSheetsClient({
    spreadsheetId: "spreadsheet",
    title: "Golden Creation Inventory",
    sheets: extra.sheets || [],
    values: extra.values || {},
    ...extra,
  });
}

test("R6-A sheet persistence migration stays prepared and unexecuted", () => {
  assert.throws(() => reviewSheetPersistenceMigrationRequest({}), /prepared and not executed/);
});

test("R6-A initialization upgrades empty legacy Item Master headers and preserves staff data rows", async () => {
  const emptyLegacy = seededClient({
    sheets: [{
      properties: { sheetId: 1, title: "Item Master", gridProperties: { frozenRowCount: 1 } },
      protectedRanges: [],
      conditionalFormats: [],
    }],
    values: {
      "Item Master": [
        ["Item Code", "Product Name", "BUSY Book Stock", "Website Sellable Stock", "Approved Physical", "Verification Status", "Row Hash"],
      ],
    },
  });
  const preview = await initializeGoogleSheetsWorksheets(emptyLegacy, { apply: false });
  const itemMaster = preview.worksheets.find((sheet) => sheet.key === "item_master");
  assert.equal(itemMaster.headerConflict, false);
  const applied = await initializeGoogleSheetsWorksheets(emptyLegacy, { apply: true });
  assert.equal(applied.applied, true);
  assert.deepEqual(
    emptyLegacy.spreadsheet.values["Item Master"][0],
    SHEET_WORKSHEETS.find((sheet) => sheet.key === "item_master").headers
  );

  const withStaff = seededClient({
    sheets: [{
      properties: { sheetId: 1, title: "Item Master", gridProperties: { frozenRowCount: 1 } },
      protectedRanges: [],
      conditionalFormats: [],
    }],
    values: {
      "Item Master": [
        ["Item Code", "Product Name", "BUSY Book Stock", "Website Sellable Stock", "Approved Physical", "Verification Status", "Row Hash"],
        ["43R6-B", "Item B", "", 4, "", "", ""],
      ],
    },
  });
  await initializeGoogleSheetsWorksheets(withStaff, { apply: true });
  assert.deepEqual(
    withStaff.spreadsheet.values["Item Master"][0],
    ["Item Code", "Product Name", "BUSY Book Stock", "Website Sellable Stock", "Approved Physical", "Verification Status", "Row Hash"]
  );
  assert.equal(withStaff.spreadsheet.values["Item Master"][1][3], 4);
});

test("R6-A population preview and apply preserve staff counts and never invent zeros", async () => {
  const shopHeaders = SHEET_WORKSHEETS.find((sheet) => sheet.key === "shop_physical").headers;
  const client = seededClient({
    sheets: SHEET_WORKSHEETS.map((sheet, index) => ({
      properties: { sheetId: index + 1, title: sheet.title, gridProperties: { frozenRowCount: 1 } },
    })),
    values: {
      "Shop Physical Stock": [
        shopHeaders,
        ["43R6-B", "p2:v0:43R6-B", 7, "PCS", "2026-12-20", "counted", "", "verified", ""],
      ],
    },
  });
  await assert.rejects(
    () => populateAuthorizedSheets(stubQuery(), STAFF, { confirm: true, apply: false }, { env: FAKE_ENV, client }),
    /Super Admin/
  );
  await assert.rejects(
    () => populateAuthorizedSheets(stubQuery(), OWNER, { apply: false }, { env: FAKE_ENV, client }),
    /explicit owner confirmation/
  );
  await assert.rejects(
    () => populateAuthorizedSheets(stubQuery({ persistence: true }), OWNER, { confirm: true, apply: true }, { env: FAKE_ENV }),
    /network gate|disabled/
  );
  await assert.rejects(
    () => populateAuthorizedSheets(stubQuery(), OWNER, { confirm: true, apply: false }, { env: FAKE_ENV, client }),
    /persistence tables/
  );
  await assert.rejects(
    () => populateAuthorizedSheets(stubQuery(), OWNER, { confirm: true, apply: true }, { env: FAKE_ENV, client }),
    /persistence tables/
  );
  const preview = await populateAuthorizedSheets(stubQuery({ persistence: true }), OWNER, { confirm: true, apply: false }, { env: FAKE_ENV, client });
  assert.equal(preview.previewOnly, true);
  assert.equal(preview.shopPhysicalFromBusyMinusWarehouse, false);
  assert.equal(preview.missingCountsBecomeZero, false);
  assert.equal(preview.currentBusyStockReadable, false);
  assert.equal(preview.operationalStockChanged, false);
  const applied = await populateAuthorizedSheets(stubQuery({ persistence: true }), OWNER, { confirm: true, apply: true }, { env: FAKE_ENV, client });
  assert.equal(applied.applied, true);
  assert.equal(applied.liveExecution, false);
  assert.equal(applied.schedulerEnabled, false);
  const shop = client.spreadsheet.values["Shop Physical Stock"];
  const preserved = shop.find((row) => row[0] === "43R6-B");
  assert.equal(preserved[shop[0].indexOf("Counted Quantity")], 7);
  const blank = shop.find((row) => row[0] === "43R6-V");
  assert.equal(blank[shop[0].indexOf("Counted Quantity")], "");
  const itemMaster = client.spreadsheet.values["Item Master"];
  assert.equal(itemMaster[0].includes("Brand"), true);
  assert.equal(itemMaster[0].includes("Verified UOM"), true);
  const warehouse = client.spreadsheet.values["Warehouse Physical Stock"];
  assert.equal(warehouse[0].includes("Recorded Balance"), true);
  const warehouseRow = warehouse.find((row) => row[0] === "43R6-B");
  assert.equal(warehouseRow[warehouse[0].indexOf("Counted Quantity")], "");
  assert.equal(warehouseRow[warehouse[0].indexOf("Recorded Balance")], 6);
  const summary = client.spreadsheet.values["Inventory Summary"].find((row) => row[0] === "43R6-B");
  assert.equal(summary[summaryIndex(client, "Shop Physical Stock")], "");
  const second = await populateAuthorizedSheets(stubQuery({ persistence: true }), OWNER, { confirm: true, apply: true }, { env: FAKE_ENV, client });
  assert.equal(second.applied, true);
  assert.equal(client.spreadsheet.values["Shop Physical Stock"].find((row) => row[0] === "43R6-B")[shop[0].indexOf("Counted Quantity")], 7);
});

test("R6-A population apply refuses duplicate sheet identities", async () => {
  const shopHeaders = SHEET_WORKSHEETS.find((sheet) => sheet.key === "shop_physical").headers;
  const client = seededClient({
    sheets: SHEET_WORKSHEETS.map((sheet, index) => ({
      properties: { sheetId: index + 1, title: sheet.title, gridProperties: { frozenRowCount: 1 } },
    })),
    values: {
      "Shop Physical Stock": [
        shopHeaders,
        ["43R6-B", "p2:v0:43R6-B", 7, "PCS", "2026-12-20", "counted", "", "verified", ""],
        ["43R6-B", "p2:v0:43R6-B", 3, "PCS", "2026-12-21", "duplicate", "", "verified", ""],
      ],
    },
  });
  await assert.rejects(
    () => populateAuthorizedSheets(stubQuery({ persistence: true }), OWNER, { confirm: true, apply: true }, { env: FAKE_ENV, client }),
    /duplicate/i
  );
});
