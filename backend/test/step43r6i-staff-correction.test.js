import assert from "node:assert/strict";
import test from "node:test";
import ExcelJS from "exceljs";
import {
  classifyStaffRemark,
  extractMentionedSkus,
  readCorrectionWorkbook,
  reconcileCorrectionCounts,
  reviewStaffCorrections,
} from "../services/busy-staff-correction-review.js";
import {
  detectDuplicateCatalogIdentities,
  populationIdentitiesFromCatalog,
} from "../services/catalog-identity-conflicts.js";
import { populateAuthorizedSheets } from "../services/google-sheets-adapter.js";
import { createMemoryGoogleSheetsClient } from "../services/google-sheets-client.js";
import { SHEET_WORKSHEETS } from "../services/google-sheets-worksheets.js";

const OWNER = { id: 1, role: "Super Admin" };
const FAKE_ENV = {
  GOOGLE_SHEETS_CLIENT_EMAIL: "inventory@example.test",
  GOOGLE_SHEETS_PRIVATE_KEY: "not-a-real-key",
  GOOGLE_SHEETS_SPREADSHEET_ID: "spreadsheet",
  GOOGLE_SHEETS_LIVE: "false",
  GOOGLE_SHEETS_SCHEDULER: "false",
  GOOGLE_SHEETS_NETWORK: "false",
};

async function workbookBuffer({ summaryRejected, rows }) {
  const workbook = new ExcelJS.Workbook();
  const summary = workbook.addWorksheet("Summary");
  summary.addRow(["Metric", "Count", "Staff filter"]);
  summary.addRow(["Total source rows", 10, ""]);
  summary.addRow(["Accepted", 7, ""]);
  summary.addRow(["Rejected", summaryRejected, ""]);
  summary.addRow(["Warning-only", rows.filter((row) => row.Classification === "Warning-only").length, ""]);
  const sheet = workbook.addWorksheet("Correction");
  sheet.addRow(["Classification", "Row", "Item Code", "Item Name", "Opening Qty", "Closing Qty", "UOM", "Inventory UOM", "Status", "Errors", "Warnings", "Negative Qty", "Duplicate Rows", "Ambiguous Candidates", "Proposed correction", "Staff remarks", "Verification status"]);
  for (const row of rows) {
    sheet.addRow([
      row.Classification, row.Row, row["Item Code"], row["Item Name"], 0, row["Closing Qty"] ?? 1, "Pcs.", "pcs",
      row.Status, row.Errors || "", "", "", row["Duplicate Rows"] || "", "", "", row["Staff remarks"] || "", "pending_staff_review",
    ]);
  }
  return workbook.xlsx.writeBuffer();
}

test("staff remarks classify into review buckets and never become approved mappings", () => {
  assert.equal(classifyStaffRemark("item code mentioned").primaryClass, "corrected_busy_item_code");
  assert.equal(classifyStaffRemark("SKU match with item code").primaryClass, "existing_website_sku_mapping");
  assert.equal(classifyStaffRemark("already exist in website with sku 8536//two item code in busy due to mrp diff").primaryClass, "multiple_busy_codes_mrp_difference");
  assert.equal(classifyStaffRemark("already exist in website with sku 11896//double item created in busy").primaryClass, "duplicate_busy_items");
  assert.equal(classifyStaffRemark("item not created in website").primaryClass, "product_not_created_on_website");
  assert.equal(classifyStaffRemark("busy item code 16383 and website sku 16383-gc01/gc02 in variant").primaryClass, "product_variant_mapping");
  assert.equal(classifyStaffRemark("this item is exist in website with sku 16572 but in busy that sku belongs to color green of this refill").primaryClass, "colour_or_specification_mismatch");
  assert.equal(classifyStaffRemark("").primaryClass, "unresolved_corrections");
  assert.equal(classifyStaffRemark("SKU match with item code").approvedMapping, false);
  assert.deepEqual(extractMentionedSkus("already exist in website with sku 8536//two item code in busy due to mrp diff"), ["8536"]);
});

test("summary rejected count is reconciled against actual correction rows", async () => {
  const reviewed = await readCorrectionWorkbook(await workbookBuffer({
    summaryRejected: 266,
    rows: [
      { Classification: "Rejected", Row: "4382", "Item Code": "11587", "Item Name": "IONIC 3895", Status: "duplicate", "Staff remarks": "SKU match with item code" },
      { Classification: "Warning-only", Row: "26", "Item Code": "19107", "Item Name": "Negative", Status: "mapped" },
    ],
  }));
  const counts = reconcileCorrectionCounts(reviewed);
  assert.equal(counts.summaryRejected, 266);
  assert.equal(counts.correctionRejected, 1);
  assert.equal(counts.rejectedDiscrepancy, 265);
  assert.equal(counts.rejectedCountAgrees, false);
});

test("multi-code MRP proposals preserve quantities and refuse automatic approval", async () => {
  const reviewed = await readCorrectionWorkbook(await workbookBuffer({
    summaryRejected: 1,
    rows: [{
      Classification: "Rejected",
      Row: "10",
      "Item Code": "9001",
      "Item Name": "PEN MRP 10",
      "Closing Qty": 4,
      Status: "unmatched",
      "Staff remarks": "already exist in website with sku 8001//two item code in busy due to mrp diff",
    }],
  }));
  const review = reviewStaffCorrections({
    reviewed,
    originalCorrection: { rows: [{ sourceRow: "10", Row: "10", "Item Code": "9001" }] },
    busyRows: [
      { rowNumber: 10, itemCode: "9001", itemName: "PEN MRP 10", closingQty: 4, uom: "Pcs.", mrp: 10 },
      { rowNumber: 11, itemCode: "9002", itemName: "PEN MRP 12", closingQty: 7, uom: "Pcs.", mrp: 12 },
    ],
    catalog: { products: [{ id: 1, sku: "8001", name: "PEN" }], variants: [] },
    populationIdentities: [],
  });
  assert.equal(review.approvedMappings, 0);
  assert.equal(review.multiCodeProposals.length, 1);
  assert.equal(review.multiCodeProposals[0].quantitiesSummed, false);
  assert.equal(review.multiCodeProposals[0].doubleCountingPrevented, true);
  assert.equal(review.multiCodeProposals[0].approvedMapping, false);
  assert.equal(review.multiCodeProposals[0].status, "pending_owner_verification");
  assert.deepEqual(review.multiCodeProposals[0].preservedLines.map((line) => line.quantity), [4, 7]);
  assert.equal(review.classifiedRows[0].verificationStatus, "pending_staff_review");
});

test("parent and variant original SKUs stay distinct and BUSY mapping stays quarantined", async () => {
  const identities = populationIdentitiesFromCatalog({
    products: [
      { id: 1, sku: "PACK", name: "Pack" },
      { id: 2, sku: "UNIT", name: "Unit" },
    ],
    variants: [{ id: 9, product_id: 2, sku: "PACK" }],
  });
  const duplicates = detectDuplicateCatalogIdentities(identities);
  assert.equal(duplicates.length, 1);
  assert.equal(duplicates[0].identity, "PACK");
  assert.equal(duplicates[0].parentVariantCollision, true);
  assert.equal(duplicates[0].quarantined, true);
  assert.equal(duplicates[0].approvedMapping, false);

  const query = async (sql, values = []) => {
    if (sql.includes("information_schema.COLUMNS") || sql.includes("information_schema.columns")) return [{ n: 0 }];
    if (sql.includes("information_schema.TABLES") || sql.includes("information_schema.tables")) {
      return [{ n: String(values[0] || "").startsWith("inventory_sheet_") ? 1 : 0 }];
    }
    if (sql.includes("FROM products p") || sql.includes("FROM products")) {
      return [
        { id: 1, sku: "PACK", name: "Pack", stock_quantity: 2, brand_name: "A" },
        { id: 2, sku: "UNIT", name: "Unit", stock_quantity: 3, brand_name: "A" },
      ];
    }
    if (sql.includes("FROM product_variants")) return [{ id: 9, product_id: 2, sku: "PACK", stock: 3 }];
    if (sql.includes("FROM inventory_item_map")) return [];
    if (sql.includes("FROM product_stock_counts")) return [];
    if (sql.includes("INSERT INTO inventory_sheet_sync_history")) return { insertId: 1 };
    if (sql.includes("INSERT INTO inventory_sheet_row_versions")) return { insertId: 1 };
    return [];
  };
  const client = createMemoryGoogleSheetsClient({
    spreadsheetId: "spreadsheet",
    title: "Golden Creation Inventory",
    sheets: SHEET_WORKSHEETS.map((sheet, index) => ({
      properties: { sheetId: index + 1, title: sheet.title, gridProperties: { frozenRowCount: 1 } },
    })),
    values: {},
  });
  const preview = await populateAuthorizedSheets(query, OWNER, { confirm: true, apply: false }, { env: FAKE_ENV, client });
  assert.equal(preview.parentVariantCollisions.length, 1);
  assert.equal(preview.duplicateCatalogIdentities.length, 0);
  const applied = await populateAuthorizedSheets(query, OWNER, { confirm: true, apply: true }, { env: FAKE_ENV, client });
  assert.equal(applied.applied, true);
  assert.equal(applied.operationalStockChanged, false);
  const itemMaster = client.spreadsheet.values["Item Master"].filter((row, index) => index > 0 && row[0] === "PACK");
  assert.equal(itemMaster.length, 2);
  assert.equal(itemMaster.every((row) => row[0] === "PACK"), true);
});
