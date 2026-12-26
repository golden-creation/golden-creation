import assert from "node:assert/strict";
import test from "node:test";
import {
  catalogOrderSql,
  dashboardStockStatusFilter,
} from "../services/inventory-dashboard.js";
import {
  convertDashboardQuantity,
  createMemoryStockStore,
  dashboardPostingIdentity,
  writePhysicalStock,
} from "../services/inventory-stock-write.js";
import { POSTING_GATES } from "../services/inventory-posting-engine.js";
import { isolatedPostingEnabled } from "../services/inventory-posting-engine.js";

test("dashboard posting identity is durable and not stored only in reason text", () => {
  const identity = dashboardPostingIdentity({
    requestId: "step51-request-001",
    bucket: "shop",
    productId: 11,
  });
  assert.match(identity, /^led:step51-request-001:stock_adjustment:shop:11:0:0$/);
  assert.doesNotMatch(identity, /reason|Opening/);
});

test("catalog still supports barcode fallback and physical stock filters", () => {
  assert.equal(catalogOrderSql("barcode", "asc", { barcodeReady: false }), "p.sku ASC, p.id DESC");
  assert.match(dashboardStockStatusFilter("shop_uncounted"), /shop_stock.id IS NULL/);
  assert.match(dashboardStockStatusFilter("warehouse_out_of_stock"), /warehouse_stock/);
});

test("memory stock writes reject stale concurrent balances and variant posting", async () => {
  const store = createMemoryStockStore({
    products: [{ id: 21, reorder_level: 1 }],
    stock: [{ id: 1, productId: 21, bucket: "shop", stock_on_hand: 4, reorder_level: 1 }],
  });
  await assert.rejects(
    () => writePhysicalStock(store.query, {
      productId: 21,
      bucket: "shop",
      action: "add",
      quantity: 1,
      reason: "Concurrent add",
      requestId: "step51-stale-001",
      expectedStockOnHand: 9,
    }),
    /Stock changed/
  );
  assert.equal(store.snapshot(21, "shop").stock_on_hand, 4);
  await assert.rejects(
    () => writePhysicalStock(store.query, {
      productId: 21,
      variantId: 7,
      bucket: "shop",
      action: "add",
      quantity: 1,
      reason: "Variant add",
      requestId: "step51-variant-001",
    }),
    /Variant-level posting is blocked/
  );
});

test("piece quantities stay on the existing UOM architecture when conversion tables are absent", async () => {
  const store = createMemoryStockStore({
    products: [{ id: 22, reorder_level: 0 }],
    stock: [{ id: 2, productId: 22, bucket: "warehouse", stock_on_hand: 1.5, reorder_level: 0 }],
  });
  const converted = await convertDashboardQuantity(store.query, {
    productId: 22,
    quantity: 0.25,
    uom: "Pcs.",
  });
  assert.equal(converted.quantity, 0.25);
  const added = await writePhysicalStock(store.query, {
    productId: 22,
    bucket: "warehouse",
    action: "add",
    quantity: 0.25,
    uom: "Pcs.",
    reason: "Fractional receipt",
    requestId: "step51-frac-001",
  });
  assert.equal(added.stockOnHand, 1.75);
});

test("production posting gates stay off and isolated posting requires an isolated database", () => {
  assert.equal(POSTING_GATES.productionPostingEnabled, false);
  assert.equal(POSTING_GATES.websiteStockWrites, false);
  assert.equal(isolatedPostingEnabled({ GC_ISOLATED_TEST: "false", DB_NAME: "goldencreation_db" }), false);
  assert.equal(isolatedPostingEnabled({ GC_ISOLATED_TEST: "true", DB_NAME: "gc_51_itest" }), true);
});
