import assert from "node:assert/strict";
import test from "node:test";
import {
  catalogOrderSql,
  dashboardStockStatusFilter,
  displayPhysicalQuantity,
  mapStockAction,
  normalizeStockLocation,
  planDashboardStockWrite,
  proposedStockBalance,
} from "../services/inventory-dashboard.js";
import { createMemoryStockStore, writePhysicalStock } from "../services/inventory-stock-write.js";
import { POSTING_GATES } from "../services/inventory-posting-engine.js";
import { physicalStockFilter } from "../services/inventory-status.js";

test("dashboard stock actions map add edit and remove without deleting products", () => {
  assert.equal(mapStockAction("add"), "increase");
  assert.equal(mapStockAction("edit"), "set");
  assert.equal(mapStockAction("remove"), "decrease");
  assert.equal(normalizeStockLocation("Godown"), "warehouse");
  assert.equal(proposedStockBalance({ mode: "increase", current: 5, quantity: 2 }).proposed, 7);
  assert.equal(proposedStockBalance({ mode: "set", current: 5, stockOnHand: 3 }).proposed, 3);
  assert.equal(proposedStockBalance({ mode: "decrease", current: 5, quantity: 2 }).proposed, 3);
});

test("uncounted stock stays distinct from zero and website stock stays unused", () => {
  assert.equal(displayPhysicalQuantity(null), "Not Counted");
  assert.equal(displayPhysicalQuantity(0, false), "Unverified zero");
  assert.equal(displayPhysicalQuantity(0, true), "Verified zero");
  assert.match(physicalStockFilter("shop_stock", "uncounted"), /shop_stock.id IS NULL/);
  assert.match(physicalStockFilter("warehouse_stock", "zero"), /warehouse_stock.stock_on_hand = 0/);
  assert.match(dashboardStockStatusFilter("shop_out_of_stock"), /shop_stock/);
  assert.match(dashboardStockStatusFilter("warehouse_low_stock"), /warehouse_stock/);
  assert.doesNotMatch(dashboardStockStatusFilter("shop_low_stock"), /website_stock|stock_quantity/);
});

test("catalog sorting stays on an allow-list", () => {
  assert.equal(catalogOrderSql("name", "asc"), "p.name ASC, p.id DESC");
  assert.equal(catalogOrderSql("sku;drop", "asc"), "p.updated_at DESC, p.id DESC");
  assert.equal(catalogOrderSql("sku;drop", "asc", { updatedReady: false }), "p.id DESC");
  assert.equal(catalogOrderSql("barcode", "asc", { barcodeReady: false }), "p.sku ASC, p.id DESC");
  assert.match(catalogOrderSql("combined", "desc"), /shop_stock.stock_on_hand/);
});

test("stock writes require a reason and reject negative quantities", () => {
  assert.equal(planDashboardStockWrite({ bucket: "shop", mode: "increase", quantity: 1, reason: "ok" }).ok, false);
  assert.equal(planDashboardStockWrite({ bucket: "website", mode: "set", stockOnHand: 1, reason: "Cycle count" }).ok, false);
  assert.equal(planDashboardStockWrite({ bucket: "shop", mode: "set", stockOnHand: -1, reason: "Cycle count" }).ok, false);
  assert.equal(proposedStockBalance({ mode: "decrease", current: 1, quantity: 2 }).ok, false);
});

test("memory stock posting adds edits removes and ignores duplicate request ids", async () => {
  const store = createMemoryStockStore({
    products: [{ id: 11, reorder_level: 2 }],
    stock: [{ id: 1, productId: 11, bucket: "shop", stock_on_hand: 5, reorder_level: 2 }],
  });

  const added = await writePhysicalStock(store.query, {
    productId: 11,
    bucket: "shop",
    action: "add",
    quantity: 3,
    reason: "Opening receipt",
    requestId: "step50-add-001",
    actor: "STEP50 Tester",
  });
  assert.equal(added.previousStock, 5);
  assert.equal(added.stockOnHand, 8);

  const duplicate = await writePhysicalStock(store.query, {
    productId: 11,
    bucket: "shop",
    action: "add",
    quantity: 3,
    reason: "Opening receipt",
    requestId: "step50-add-001",
    actor: "STEP50 Tester",
  });
  assert.equal(duplicate.duplicate, true);
  assert.equal(store.snapshot(11, "shop").stock_on_hand, 8);

  const edited = await writePhysicalStock(store.query, {
    productId: 11,
    bucket: "shop",
    action: "edit",
    stockOnHand: 4,
    reason: "Cycle count correction",
    requestId: "step50-edit-001",
    actor: "STEP50 Tester",
  });
  assert.equal(edited.stockOnHand, 4);

  const removed = await writePhysicalStock(store.query, {
    productId: 11,
    bucket: "shop",
    action: "remove",
    quantity: 1,
    reason: "Damaged unit",
    requestId: "step50-remove-001",
    actor: "STEP50 Tester",
  });
  assert.equal(removed.previousStock, 4);
  assert.equal(removed.stockOnHand, 3);
  assert.equal(store.audit.length, 3);
  assert.equal(store.audit[0].actor, "STEP50 Tester");
  assert.match(store.audit[0].reason, /Opening receipt/);
});

test("memory stock posting refuses a remove that would go negative", async () => {
  const store = createMemoryStockStore({
    products: [{ id: 12, reorder_level: 1 }],
    stock: [{ id: 2, productId: 12, bucket: "warehouse", stock_on_hand: 1, reorder_level: 1 }],
  });
  await assert.rejects(
    () => writePhysicalStock(store.query, {
      productId: 12,
      bucket: "warehouse",
      action: "remove",
      quantity: 2,
      reason: "Over-issue",
      requestId: "step50-neg-001",
    }),
    /below zero|negative/
  );
  assert.equal(store.snapshot(12, "warehouse").stock_on_hand, 1);
});

test("production posting and website stock writes stay off", () => {
  assert.equal(POSTING_GATES.productionPostingEnabled, false);
  assert.equal(POSTING_GATES.websiteStockWrites, false);
  assert.equal(POSTING_GATES.busyApiNetworkEnabled, false);
  assert.equal(POSTING_GATES.googleSheetsSyncEnabled, false);
});
