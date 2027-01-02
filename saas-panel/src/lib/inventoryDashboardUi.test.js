import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import {
  actionLabel,
  combinedPhysical,
  locationLabel,
  mapStockAction,
  normalizeLocation,
  pasteStockRows,
  filterToneKey,
  physicalLabel,
  displayInventoryBusyStock,
  productMatchesQuery,
  stockStatusKey,
  proposedBalance,
  requireReason,
  validateStockImportRow,
  adjustmentUomOptions,
  defaultAdjustmentUom,
  baseAdjustmentUom,
  bulkUnitConfigItems,
  emptyBulkRow,
  resolveRowUom,
  stockSaveError,
  uomFactor,
} from "./inventoryDashboardUi.js";

test("bulk and Excel rows use the verified product unit and factor", () => {
  const summary = {
    ready: true,
    inventoryUom: "BOX",
    baseUnit: "Pcs.",
    units: [
      { label: "Pcs.", code: "PCS", aliases: ["pcs"], factorToBase: "1.0000000000" },
      { label: "BOX", code: "BOX", aliases: ["box"], factorToBase: "12.0000000000" },
    ],
  };
  assert.equal(emptyBulkRow().uom, "");
  assert.equal(validateStockImportRow({ SKU: "A", Location: "Shop", Action: "Add", Quantity: 1, Reason: "Opening" }, 0).uom, "");
  assert.deepEqual(resolveRowUom(summary, "", "A"), { ok: true, uom: "BOX", factor: 12 });
  assert.equal(resolveRowUom(summary, "pcs", "A").uom, "Pcs.");
  assert.match(resolveRowUom(summary, "GRO", "A").message, /Use Pcs\., BOX/);
  assert.match(resolveRowUom({ ready: false, units: [] }, "", "A").message, /Super Admin/);
  assert.equal(resolveRowUom(null, "", "A").uom, "Pcs.");
  assert.equal(baseAdjustmentUom(summary), "Pcs.");
  assert.equal(proposedBalance({ action: "add", current: 2, quantity: 1.5, factor: uomFactor(summary, "BOX") }).proposed, 20);
});

test("bulk unit configuration only includes explicitly chosen units", () => {
  assert.deepEqual(bulkUnitConfigItems({ 1: "", 2: "5", 3: undefined }), [{ productId: 2, unitId: 5 }]);
  assert.match(stockSaveError(new Error("Failed to update product stock")), /Reload the inventory/);
  assert.equal(stockSaveError(new Error("Enter a valid stock quantity")), "Enter a valid stock quantity");
});

test("Godown is treated as Warehouse", () => {
  assert.equal(normalizeLocation("Godown"), "warehouse");
  assert.equal(locationLabel("godown"), "Warehouse");
});

test("add edit and remove map to increase set and decrease", () => {
  assert.equal(mapStockAction("Add Stock"), "increase");
  assert.equal(mapStockAction("Edit"), "set");
  assert.equal(mapStockAction("Remove Stock"), "decrease");
  assert.equal(actionLabel("remove"), "Remove Stock");
});

test("uncounted stock stays distinct from zero stock", () => {
  assert.equal(physicalLabel(null), "Not Counted");
  assert.equal(physicalLabel(0, false), "Unverified zero");
  assert.equal(physicalLabel(0, true), "Verified zero");
  assert.equal(combinedPhysical(null, 2), null);
  assert.equal(combinedPhysical(2, 3), 5);
});

test("stock status colors follow recorded quantity without changing labels", () => {
  assert.equal(stockStatusKey(null), "not_recorded");
  assert.equal(stockStatusKey(4, { verified: false, reorderLevel: 2 }), "unverified");
  assert.equal(stockStatusKey(1, { verified: false, reorderLevel: 2 }), "low_stock");
  assert.equal(stockStatusKey(0, { verified: true, reorderLevel: 2 }), "out_of_stock");
  assert.equal(stockStatusKey(2, { verified: true, reorderLevel: 2 }), "low_stock");
  assert.equal(stockStatusKey(5, { verified: true, reorderLevel: 2 }), "in_stock");
  assert.equal(physicalLabel(5, true), "5");
  assert.equal(filterToneKey("shop_low_stock"), "low_stock");
  assert.equal(filterToneKey("warehouse_out_of_stock"), "out_of_stock");
  assert.equal(filterToneKey("shop_uncounted"), "not_recorded");
  assert.equal(filterToneKey(""), "listed");
});

test("proposed balances reject negative remove and missing reason", () => {
  assert.equal(proposedBalance({ action: "add", current: 4, quantity: 2 }).proposed, 6);
  assert.equal(proposedBalance({ action: "edit", current: 4, quantity: 1 }).proposed, 1);
  assert.equal(proposedBalance({ action: "remove", current: 4, quantity: 1 }).proposed, 3);
  assert.equal(proposedBalance({ action: "remove", current: 1, quantity: 2 }).ok, false);
  assert.equal(requireReason("ok").ok, false);
  assert.equal(requireReason("Cycle count").ok, true);
});

test("inventory BUSY stock shows verified quantity or Not Synced", () => {
  assert.equal(displayInventoryBusyStock({ busyStockSynced: true, verifiedBusyStock: 0 }), "0");
  assert.equal(displayInventoryBusyStock({ busyStockSynced: true, verifiedBusyStock: 4.5 }), "4.5");
  assert.equal(displayInventoryBusyStock({ busyStockSynced: false, verifiedBusyStock: null, websiteStock: 9 }), "Not Synced");
  assert.equal(displayInventoryBusyStock({ busyStock: 0, websiteStock: 0 }), "Not Synced");
});

test("search matches name SKU barcode brand and category", () => {
  const product = { name: "Parker Pen", sku: "PEN-1", barcode: "8901", brand_name: "Parker", category_name: "Pens" };
  assert.equal(productMatchesQuery(product, "parker"), true);
  assert.equal(productMatchesQuery(product, "pen-1"), true);
  assert.equal(productMatchesQuery(product, "8901"), true);
  assert.equal(productMatchesQuery(product, "pens"), true);
  assert.equal(productMatchesQuery(product, "notebook"), false);
});

test("clipboard paste and Excel validation keep bulk rows", () => {
  const rows = pasteStockRows("PEN-1\tWarehouse\tAdd\t3\tOpening", 0, []);
  assert.equal(rows[0].sku, "PEN-1");
  assert.equal(rows[0].location, "warehouse");
  assert.equal(rows[0].action, "increase");
  assert.equal(rows[0].reason, "Opening");
  const withUom = pasteStockRows("PEN-1\tShop\tAdd\t2\tBox\tReceipt", 0, []);
  assert.equal(withUom[0].uom, "Box");
  assert.equal(withUom[0].reason, "Receipt");
  const valid = validateStockImportRow({ SKU: "PEN-1", Location: "Shop", Action: "Remove", Quantity: 1, UOM: "Pcs.", Reason: "Damaged" }, 0);
  assert.equal(valid.ok, true);
  assert.equal(valid.uom, "Pcs.");
  const invalid = validateStockImportRow({ SKU: "", Location: "Shop", Action: "Add", Quantity: 1, Reason: "Damaged" }, 0);
  assert.equal(invalid.ok, false);
});

test("adjustment UOM defaults to the verified product unit and hides invented units when mapping is missing", () => {
  const configured = {
    historical: true,
    ready: true,
    blocked: false,
    inventoryUom: "SET",
    units: [{ label: "SET" }, { label: "Pcs." }],
  };
  assert.deepEqual(adjustmentUomOptions(configured), ["SET", "Pcs."]);
  assert.equal(defaultAdjustmentUom(configured), "SET");
  const missing = { historical: true, ready: false, blocked: true, inventoryUom: "", units: [] };
  assert.deepEqual(adjustmentUomOptions(missing), []);
  assert.equal(defaultAdjustmentUom(missing), "");
});

test("Inventory Management table shows the simplified stock columns only", () => {
  const source = readFileSync(new URL("../pages/InventoryDashboard.jsx", import.meta.url), "utf8");
  for (const header of ["Item Name", "SKU", "Shop Stock", "Warehouse Stock", "BUSY Stock", "Website Stock", "Edit"]) {
    assert.match(source, new RegExp(`>${header}<`));
  }
  assert.match(source, /All brands/);
  assert.match(source, /Search Item Name or SKU/);
  assert.match(source, /displayInventoryBusyStock/);
  assert.match(source, /Stock History/);
  assert.match(source, /Transfer Stock/);
  assert.match(source, /Import Excel/);
  assert.match(source, /Export XLSX/);
  const table = source.slice(source.indexOf("inventory-table-scroll"), source.indexOf("Showing page"));
  assert.doesNotMatch(table, />Image</);
  assert.doesNotMatch(table, />Barcode</);
  assert.doesNotMatch(table, />Brand</);
  assert.doesNotMatch(table, />Category</);
  assert.doesNotMatch(table, />Variant</);
  assert.doesNotMatch(table, /Combined physical/);
});
