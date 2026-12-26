import test from "node:test";
import assert from "node:assert/strict";
import {
  calculateBtcDifference,
  classifyPhysicalCount,
  classifyReconciliationStatus,
  classifySkuMapping,
  preserveItemCode,
} from "../services/inventory-reconciliation.js";
import {
  loadInventoryReconciliation,
  mapReconciliationSourceRow,
  reconciliationExportRows,
} from "../services/inventory-reconciliation-query.js";
import {
  displayBusyStock,
  displayPhysicalCount,
  INVENTORY_MODULES,
} from "../../saas-panel/src/lib/inventoryReconciliationUi.js";

test("website sellable stock is never used as missing BUSY stock", () => {
  const classified = classifyReconciliationStatus({
    itemCode: "JK-A4",
    mapped: true,
    busyBookStock: null,
    inventoryUom: "ream",
    busyUom: "ream",
    shopRecorded: true,
    shopStock: 22,
    shopVerified: true,
    warehouseRecorded: true,
    warehouseStock: 210,
    warehouseVerified: true,
  });
  assert.equal(classified.busyBookStock, null);
  assert.equal(classified.busyLabel, "Not Imported");
  assert.equal(classified.btcDifference, null);
  assert.equal(classified.reconciliationStatus, "red");
  assert.equal(displayBusyStock(null), "Not Imported");
});

test("leading zeros in item codes are preserved as text", () => {
  assert.equal(preserveItemCode("001242"), "001242");
  assert.equal(preserveItemCode(1242), "1242");
  const mapped = mapReconciliationSourceRow({
    product_id: 1,
    item_code: "001242",
    product_name: "Zero SKU",
    website_stock: 4,
    shop_id: 1,
    shop_stock: 2,
    warehouse_id: 2,
    warehouse_stock: 2,
    shop_verified: 1,
    warehouse_verified: 1,
  }, new Map([["001242", { count: 1 }]]));
  assert.equal(mapped.itemCode, "001242");
});

test("missing physical counts stay not recorded and are not replaced with zero", () => {
  const missing = classifyPhysicalCount({ recorded: false, quantity: 0, verified: true });
  assert.equal(missing.quantity, null);
  assert.equal(missing.label, "Not Recorded");
  assert.equal(displayPhysicalCount(null, "Not Recorded"), "Not Recorded");
});

test("verified zero stays distinct from an unverified seeded zero", () => {
  const unverified = classifyPhysicalCount({ recorded: true, quantity: 0, verified: false });
  const verified = classifyPhysicalCount({ recorded: true, quantity: 0, verified: true });
  assert.equal(unverified.status, "unverified_zero");
  assert.equal(unverified.label, "Unverified zero");
  assert.equal(verified.status, "verified_zero");
  assert.equal(verified.quantity, 0);
});

test("variant rows do not inherit product-level physical counts", () => {
  const mapped = mapReconciliationSourceRow({
    product_id: 9,
    variant_id: 3,
    variant_pending: 1,
    item_code: "PEN-BLUE",
    product_name: "Pen",
    variant_title: "PEN-BLUE",
    website_stock: 5,
    shop_id: 11,
    shop_stock: 22,
    warehouse_id: 12,
    warehouse_stock: 210,
    shop_verified: 1,
    warehouse_verified: 1,
  }, new Map([["PEN-BLUE", { count: 1 }]]));
  assert.equal(mapped.shopStock, null);
  assert.equal(mapped.warehouseStock, null);
  assert.equal(mapped.totalPhysicalStock, null);
  assert.equal(mapped.variantPending, true);
  assert.equal(mapped.reconciliationStatus, "red");
  assert.equal(mapped.countVerification, "Variant count pending");
});

test("synthetic BTC calculations cover positive, negative, and zero differences", () => {
  const base = {
    countsVerified: true,
    skuMapped: true,
    uomCompatible: true,
    shopCount: 22,
    warehouseCount: 210,
  };
  assert.equal(calculateBtcDifference({ ...base, busyBookStock: 242 }), 10);
  assert.equal(calculateBtcDifference({ ...base, busyBookStock: 232 }), 0);
  assert.equal(calculateBtcDifference({ ...base, busyBookStock: 220 }), -12);
});

test("GREEN ORANGE and RED status logic uses verified counts and BUSY book stock", () => {
  const ready = {
    itemCode: "JK-A4",
    mapped: true,
    inventoryUom: "ream",
    busyUom: "ream",
    shopRecorded: true,
    shopStock: 22,
    shopVerified: true,
    warehouseRecorded: true,
    warehouseStock: 210,
    warehouseVerified: true,
  };
  assert.equal(classifyReconciliationStatus({ ...ready, busyBookStock: 232 }).reconciliationStatus, "green");
  assert.equal(classifyReconciliationStatus({ ...ready, busyBookStock: 242 }).reconciliationStatus, "orange");
  assert.equal(classifyReconciliationStatus({ ...ready, busyBookStock: null }).reconciliationStatus, "red");
  assert.equal(classifyReconciliationStatus({
    ...ready,
    busyBookStock: 232,
    shopStock: 0,
    shopVerified: false,
  }).reconciliationStatus, "red");
  assert.equal(classifySkuMapping({ itemCode: "", mapped: false }).status, "unmapped");
  assert.equal(classifySkuMapping({ itemCode: "DUP", mapped: true, ambiguous: true }).status, "ambiguous");
});

test("incompatible UOM and invalid quantities stay RED", () => {
  assert.equal(classifyReconciliationStatus({
    itemCode: "JK-A4",
    mapped: true,
    busyBookStock: 232,
    inventoryUom: "ream",
    busyUom: "pcs",
    shopRecorded: true,
    shopStock: 22,
    shopVerified: true,
    warehouseRecorded: true,
    warehouseStock: 210,
    warehouseVerified: true,
  }).reconciliationStatus, "red");
  assert.equal(classifyReconciliationStatus({
    itemCode: "JK-A4",
    mapped: true,
    busyBookStock: 232,
    inventoryUom: "ream",
    busyUom: "ream",
    shopRecorded: true,
    shopStock: -1,
    shopVerified: true,
    warehouseRecorded: true,
    warehouseStock: 210,
    warehouseVerified: true,
  }).reconciliationStatus, "red");
});

function fixtureQuery(rowsBySql) {
  return async (sql, values = []) => {
    const text = String(sql);
    if (text.includes("information_schema.tables")) {
      if (values[0] === "product_categories") return [];
      return [{ present: 1 }];
    }
    if (text.includes("FROM products WHERE deleted_at IS NULL AND sku")) {
      return rowsBySql.productSkus;
    }
    if (text.includes("FROM product_variants WHERE sku")) return rowsBySql.variantSkus;
    if (text.includes("inventory_items")) {
      const q = String(values[0] || "").replaceAll("%", "").toLowerCase();
      if (!q) return rowsBySql.items;
      return rowsBySql.items.filter((item) =>
        [item.item_code, item.product_name, item.brand_name].some((value) => String(value || "").toLowerCase().includes(q))
      );
    }
    return [];
  };
}

test("server-side pagination and filters stay on the mapped item list", async () => {
  const items = [
    {
      product_id: 1,
      variant_id: null,
      variant_pending: 0,
      item_code: "JK-A4",
      product_name: "JK A4 Paper",
      brand_name: "JK",
      category_id: 4,
      brand_id: 8,
      website_stock: 10,
      reorder_level: 2,
      shop_id: 1,
      shop_stock: 4,
      warehouse_id: 2,
      warehouse_stock: 6,
      shop_verified: 1,
      warehouse_verified: 1,
    },
    {
      product_id: 2,
      variant_id: null,
      variant_pending: 0,
      item_code: "PEN-1",
      product_name: "Parker Pen",
      brand_name: "Parker",
      category_id: 5,
      brand_id: 9,
      website_stock: 1,
      reorder_level: 2,
      shop_id: null,
      shop_stock: null,
      warehouse_id: null,
      warehouse_stock: null,
      shop_verified: 0,
      warehouse_verified: 0,
    },
  ];
  const query = fixtureQuery({
    productSkus: [{ sku: "JK-A4" }, { sku: "PEN-1" }],
    variantSkus: [],
    items,
  });
  const page = await loadInventoryReconciliation(query, { page: 1, limit: 1, q: "JK" });
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].itemCode, "JK-A4");
  assert.equal(page.pagination.total, 1);
  assert.equal(page.readOnly, true);
  const missing = await loadInventoryReconciliation(query, { stockStatus: "missing_counts" });
  assert.equal(missing.items.length, 1);
  assert.equal(missing.items[0].itemCode, "PEN-1");
  assert.equal(missing.summary.missingBusyStock, 1);
});

test("export rows keep missing labels and omit purchase cost fields", () => {
  const rows = reconciliationExportRows([
    mapReconciliationSourceRow({
      product_id: 1,
      item_code: "0011",
      product_name: "Sample",
      website_stock: 3,
      shop_id: null,
      warehouse_id: null,
    }, new Map([["0011", { count: 1 }]])),
  ]);
  assert.equal(rows[0].item_code, "0011");
  assert.equal(rows[0].busy_book_stock, "Not Imported");
  assert.equal(rows[0].shop_stock, "Not Counted");
  assert.equal(Object.keys(rows[0]).some((key) => /cost|purchase|margin/i.test(key)), false);
});

test("pending inventory modules are labelled and not presented as active", () => {
  const pending = INVENTORY_MODULES.filter((module) => module.status !== "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "busy-import").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "transfer").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "sheets").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "history").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "reports").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "adjustment").status, "active");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "website-sync").status, "active");
  assert.equal(pending.some((module) => module.status === "coming_soon"), false);
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "shop").view, "shop");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "warehouse").view, "warehouse");
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "godown"), undefined);
  assert.equal(INVENTORY_MODULES.find((module) => module.key === "warehouse").label, "Warehouse Stock");
});

test("stale or conflicting verified counts stay RED", () => {
  const ready = {
    itemCode: "JK-A4",
    mapped: true,
    inventoryUom: "ream",
    busyUom: "ream",
    busyBookStock: 232,
    shopRecorded: true,
    shopStock: 22,
    shopVerified: true,
    warehouseRecorded: true,
    warehouseStock: 210,
    warehouseVerified: true,
  };
  assert.equal(classifyReconciliationStatus(ready).reconciliationStatus, "green");
  assert.equal(classifyReconciliationStatus({ ...ready, countStale: true }).reconciliationStatus, "red");
  assert.equal(classifyReconciliationStatus({ ...ready, countConflict: true }).reconciliationStatus, "red");
});
