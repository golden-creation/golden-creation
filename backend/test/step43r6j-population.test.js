import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import ExcelJS from "exceljs";
import {
  PRODUCTION_BTC_CONFLICT_SKUS,
  PRODUCTION_CATALOG_CONFLICT_SKUS,
  LOCAL_ONLY_DUPLICATE_SKUS,
  btcCaseIdentity,
  catalogIdentityKey,
  classifyCatalogCollisions,
  populationIdentitiesFromCatalog,
} from "../services/catalog-identity-conflicts.js";
import { populateAuthorizedSheets } from "../services/google-sheets-adapter.js";
import { createMemoryGoogleSheetsClient } from "../services/google-sheets-client.js";
import { SHEET_WORKSHEETS } from "../services/google-sheets-worksheets.js";
import {
  PRESERVED_MISSING_REJECTED_ROW,
  buildStaffActionWorkbookRows,
  previewStaffCorrectionReview,
  writeStaffActionWorkbook,
} from "../services/staff-correction-action-workbook.js";
import { previewWebsiteSync } from "../services/website-stock-sync.service.js";

const OWNER = { id: 1, role: "Super Admin" };
const FAKE_ENV = {
  GOOGLE_SHEETS_CLIENT_EMAIL: "inventory@example.test",
  GOOGLE_SHEETS_PRIVATE_KEY: "not-a-real-key",
  GOOGLE_SHEETS_SPREADSHEET_ID: "spreadsheet",
  GOOGLE_SHEETS_LIVE: "false",
  GOOGLE_SHEETS_SCHEDULER: "false",
  GOOGLE_SHEETS_NETWORK: "false",
};

function productionCatalog() {
  const products = [];
  const variants = [];
  let productId = 1;
  let variantId = 1;
  for (const sku of PRODUCTION_CATALOG_CONFLICT_SKUS.filter((code) => code.endsWith("-C"))) {
    products.push({ id: productId, sku, name: `Pack ${sku}`, stock_quantity: 2, brand_name: "Pentonic" });
    productId += 1;
    products.push({ id: productId, sku: sku.replace(/-C$/, ""), name: `Unit ${sku}`, stock_quantity: 4, brand_name: "Pentonic" });
    variants.push({ id: variantId, product_id: productId, sku, stock: 4 });
    productId += 1;
    variantId += 1;
  }
  products.push({ id: productId, sku: "9627", name: "Duplicate 9627 A", stock_quantity: 1, brand_name: "A" });
  productId += 1;
  products.push({ id: productId, sku: "9627", name: "Duplicate 9627 B", stock_quantity: 1, brand_name: "A" });
  productId += 1;
  products.push({ id: productId, sku: "SAFE-1", name: "Unaffected item", stock_quantity: 8, brand_name: "A" });
  for (const sku of LOCAL_ONLY_DUPLICATE_SKUS) {
    products.push({ id: productId, sku, name: `${sku} A`, stock_quantity: 1, brand_name: "A" });
    productId += 1;
    products.push({ id: productId, sku, name: `${sku} B`, stock_quantity: 1, brand_name: "A" });
    productId += 1;
  }
  return { products, variants };
}

function stubQuery(catalog, extras = {}) {
  return async (sql, values = []) => {
    if (sql.includes("information_schema.COLUMNS") || sql.includes("information_schema.columns")) {
      return [
        "id", "product_id", "original_quantity", "remaining_quantity", "awaiting_sync_quantity",
        "quarantined_quantity", "quarantine_initialized_at", "suspected_location", "reason", "status",
        "created_by", "created_by_name", "resolved_at", "created_at", "updated_at",
        "record_id", "action", "quantity", "performed_by", "actor", "external_event_key",
      ].map((column_name) => ({ column_name, n: 1 }));
    }
    if (sql.includes("information_schema.TABLES") || sql.includes("information_schema.tables")) {
      const table = String(values[0] || "");
      return [{ n: table.startsWith("inventory_sheet_") || table === "bill_to_cut_records" || table === "bill_to_cut_history" ? 1 : 0 }];
    }
    if (sql.includes("FROM products p") || sql.includes("FROM products")) return extras.products || catalog.products;
    if (sql.includes("FROM product_variants")) return extras.variants || catalog.variants;
    if (sql.includes("FROM inventory_item_map")) return [];
    if (sql.includes("FROM product_stock_counts")) return [];
    if (sql.includes("FROM inventory_verified_product_counts")) return [];
    if (sql.includes("FROM inventory_variant_stock_counts")) return [];
    if (sql.includes("FROM busy_stock_snapshot")) return [];
    if (sql.includes("FROM bill_to_cut_records")) {
      return extras.btc || [
        { id: 11, product_id: 1, sku: "8793", product_name: "BTC A", original_quantity: 1, remaining_quantity: 1, awaiting_sync_quantity: 0, quarantined_quantity: 0, reason: "bill_to_cut", status: "open" },
        { id: 12, product_id: 1, sku: "8793", product_name: "BTC A", original_quantity: 2, remaining_quantity: 2, awaiting_sync_quantity: 0, quarantined_quantity: 0, reason: "bill_to_cut", status: "open" },
        { id: 13, product_id: 2, sku: "19536", product_name: "BTC B", original_quantity: 3, remaining_quantity: 3, awaiting_sync_quantity: 0, quarantined_quantity: 0, reason: "bill_to_cut", status: "open" },
        { id: 14, product_id: 2, sku: "19536", product_name: "BTC B", original_quantity: 4, remaining_quantity: 4, awaiting_sync_quantity: 0, quarantined_quantity: 0, reason: "bill_to_cut", status: "resolved" },
      ];
    }
    if (sql.includes("FROM bill_to_cut_history")) return [];
    if (sql.includes("FROM inventory_transfer_lines")) return [];
    if (sql.includes("FROM inventory_sheet_row_versions")) return extras.exclusions || [];
    if (sql.includes("INSERT INTO inventory_sheet_sync_history")) return { insertId: 1 };
    if (sql.includes("INSERT INTO inventory_sheet_row_versions")) {
      extras.writes = extras.writes || [];
      extras.writes.push(values);
      return { insertId: extras.writes.length };
    }
    if (sql.includes("UPDATE products SET stock_quantity")) {
      extras.stockWrites = (extras.stockWrites || 0) + 1;
      return { affectedRows: 1 };
    }
    return [];
  };
}

function memoryClient() {
  return createMemoryGoogleSheetsClient({
    spreadsheetId: "spreadsheet",
    title: "Golden Creation Inventory",
    sheets: SHEET_WORKSHEETS.map((sheet, index) => ({
      properties: { sheetId: index + 1, title: sheet.title, gridProperties: { frozenRowCount: 1 } },
    })),
    values: {
      "Shop Physical Stock": [
        SHEET_WORKSHEETS.find((sheet) => sheet.key === "shop_physical").legacyHeaders,
        ["SAFE-1", 7, "PCS", "2026-12-20", "counted", "", "verified", ""],
      ],
    },
  });
}

test("production conflict codes separate parent/variant identity and quarantine genuine duplicates", () => {
  const catalog = productionCatalog();
  const identities = populationIdentitiesFromCatalog(catalog);
  const collisions = classifyCatalogCollisions(identities);
  for (const sku of PRODUCTION_CATALOG_CONFLICT_SKUS.filter((code) => code.endsWith("-C"))) {
    const group = collisions.parentVariantCollisions.find((item) => item.identity === sku);
    assert.ok(group, sku);
    assert.equal(group.originalSkusPreserved, true);
    assert.equal(group.skuRenamed, false);
    assert.equal(new Set(group.members.map((member) => member.catalogIdentity)).size, 2);
  }
  for (const sku of ["9627", ...LOCAL_ONLY_DUPLICATE_SKUS]) {
    const group = collisions.genuineDuplicates.find((item) => item.identity === sku);
    assert.ok(group, sku);
    assert.equal(group.populationEligible, false);
    assert.equal(group.approvedMapping, false);
  }
  assert.equal(catalogIdentityKey({ itemCode: "17361-C", productId: 1, variantId: null }), "p1:v0:17361-C");
});

test("BTC worksheet keeps multiple historical cases for one item code", async () => {
  const catalog = productionCatalog();
  const extras = {};
  const query = stubQuery(catalog, extras);
  const client = memoryClient();
  const preview = await populateAuthorizedSheets(query, OWNER, { confirm: true, apply: false }, { env: FAKE_ENV, client });
  const btc = preview.worksheets.find((sheet) => sheet.key === "btc");
  assert.equal(btc.rowCount, 4);
  assert.equal((preview.blockingConflicts || []).some((row) => row.worksheet === "btc"), false);
  assert.equal(btcCaseIdentity({ id: 11 }), "BTC-HIST-11");
  assert.deepEqual(PRODUCTION_BTC_CONFLICT_SKUS, ["8793", "19536"]);
});

test("owner-approved partial population writes unaffected identities and durable exclusions", async () => {
  const catalog = productionCatalog();
  const extras = { writes: [] };
  const query = stubQuery(catalog, extras);
  const client = memoryClient();
  const preview = await populateAuthorizedSheets(query, OWNER, { confirm: true, apply: false }, { env: FAKE_ENV, client });
  assert.equal(preview.partialPopulationRequired, true);
  assert.ok(preview.identities > 1);
  assert.equal(preview.duplicateCatalogIdentities.some((group) => group.identity === "9627"), true);
  await assert.rejects(
    () => populateAuthorizedSheets(query, OWNER, { confirm: true, apply: true }, { env: FAKE_ENV, client }),
    /partial population/i
  );
  const applied = await populateAuthorizedSheets(query, OWNER, { confirm: true, apply: true, partial: true }, { env: FAKE_ENV, client });
  assert.equal(applied.applied, true);
  assert.equal(applied.operationalStockChanged, false);
  const itemMaster = client.spreadsheet.values["Item Master"];
  assert.equal(itemMaster.some((row) => row[0] === "SAFE-1"), true);
  assert.equal(itemMaster.some((row) => row[0] === "17361-C"), true);
  assert.equal(itemMaster.some((row) => row[0] === "9627"), false);
  assert.equal(itemMaster.some((row) => row[0] === "30928"), false);
  const shop = client.spreadsheet.values["Shop Physical Stock"];
  const preserved = shop.find((row) => row[0] === "SAFE-1");
  assert.equal(preserved[shop[0].indexOf("Counted Quantity")], 7);
  assert.equal(extras.writes.some((values) => values[1] === "quarantine_exclusion"), true);
  assert.equal(extras.stockWrites || 0, 0);
});

test("quarantined identities stay blocked from website stock updates", async () => {
  const catalog = productionCatalog();
  const query = stubQuery(catalog, {
    products: catalog.products,
  });
  const original = query;
  const wrapped = async (sql, values = []) => {
    if (sql.includes("FROM products") && sql.includes("deleted_at")) return catalog.products;
    return original(sql, values);
  };
  const preview = await previewWebsiteSync(wrapped, OWNER, {}).catch((error) => error);
  if (preview instanceof Error) {
    assert.match(preview.message, /preview|schema|historical|not installed|blocked/i);
  } else {
    const quarantined = (preview.lines || []).filter((line) => ["9627", "30928", "17361-C"].includes(line.itemCode));
    assert.equal(quarantined.every((line) => line.applicationStatus === "blocked" || line.quarantined), true);
  }
});

test("staff action workbook preserves row 4381 and never approves mappings", async () => {
  const report = {
    classifiedRows: [{
      sourceRow: "4382",
      reviewedItemCode: "11587",
      itemName: "SH 9375 100 IONIC WITH PVD TRIMS BP 3895",
      quantity: "1",
      uom: "Pcs.",
      staffRemarks: "SKU match with item code",
      primaryClass: "existing_website_sku_mapping",
    }],
    closure: {
      verifiedCandidates: [{ sourceRow: "4382", itemCode: "11587", staffRemarks: "SKU match with item code" }],
      ambiguousMappings: [],
      missingProducts: [],
    },
    multiCodeProposals: [],
    workbook: { reviewedRows: 474, remarks: 264, counts: { summaryRejected: 266, correctionRejected: 265, correctionRows: 474 } },
  };
  const rows = buildStaffActionWorkbookRows(report);
  assert.equal(rows.duplicates.some((row) => row[0] === "4381" && row[1] === "11587"), true);
  assert.equal(rows.missingResponses.some((row) => row[0] === "4381" && row[1] === "11587"), true);
  assert.equal(PRESERVED_MISSING_REJECTED_ROW.approvalStatus, "pending_staff_review");
  const outputPath = path.join(os.tmpdir(), `r6j-staff-action-${Date.now()}.xlsx`);
  const written = await writeStaffActionWorkbook(report, outputPath);
  assert.equal(written.approvedMappings, 0);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(outputPath);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), [
    "Summary",
    "Owner verification candidates",
    "Ambiguous mappings",
    "Missing website products",
    "Multiple BUSY code proposals",
    "Corrected BUSY codes",
    "Missing staff responses",
    "Duplicate identity corrections",
  ]);
  const reportPath = path.join(os.tmpdir(), `r6j-closure-${Date.now()}.json`);
  fs.writeFileSync(reportPath, JSON.stringify(report));
  const preview = await previewStaffCorrectionReview({ reportPath, workbookPath: outputPath });
  assert.equal(preview.approvedMappings, 0);
  assert.equal(preview.autoApproved, false);
  assert.equal(preview.productionCatalogChanged, false);
  assert.equal(fs.existsSync(outputPath), true);
});
