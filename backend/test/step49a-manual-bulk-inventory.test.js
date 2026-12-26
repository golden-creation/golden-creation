import assert from "node:assert/strict";
import test from "node:test";
import { productionInventoryPermissions as requiredAdminPermissions } from "./step49e-production-permissions.js";
import { TRANSACTION_GATES } from "../services/inventory-transaction-engine.js";
import { MOVEMENT_GATES } from "../services/inventory-movement-engine.js";
import { websiteSyncGates } from "../services/website-stock-sync.service.js";
import {
  MANUAL_ENTRY_GATES,
  isBlankCount,
  isExplicitZero,
  parseClipboardGrid,
  reviewManualEntryRows,
  transferConservesCompanyStock,
  validateManualEntryRow,
} from "../services/inventory-manual-entry.js";
import { normalizeInventoryTransaction } from "../services/inventory-transaction-engine.js";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { submitManualEntryBatch } from "../services/inventory-manual-entry.service.js";

const catalog = {
  productId: 11,
  variantId: 0,
  itemCode: "SKU-11",
  inventoryUom: "Pcs.",
  matchStatus: "mapped",
};

test("manual entry routes require inventory permission", () => {
  assert.deepEqual(requiredAdminPermissions("/inventory/manual-entry/catalog"), ["inventory"]);
  assert.deepEqual(requiredAdminPermissions("/inventory/manual-entry/draft"), ["inventory"]);
  assert.deepEqual(requiredAdminPermissions("/inventory/manual-entry/submit"), ["inventory"]);
});

test("blank counts stay Not Counted and zero is explicit", () => {
  assert.equal(isBlankCount(""), true);
  assert.equal(isBlankCount(null), true);
  assert.equal(isExplicitZero(0), true);
  assert.equal(isExplicitZero("0"), true);
  const blank = validateManualEntryRow("shop", { productId: 11, itemCode: "SKU-11", newCount: "", countDate: "2026-12-25" }, catalog);
  assert.equal(blank.status, "pending");
  assert.equal(blank.label, "Not Counted");
  const zero = validateManualEntryRow("shop", { productId: 11, itemCode: "SKU-11", newCount: "0", uom: "Pcs.", countDate: "2026-12-25" }, catalog);
  assert.equal(zero.status, "accepted");
});

test("verified UOM is required and factor 1 is never assumed", () => {
  const missing = validateManualEntryRow("warehouse", {
    productId: 11,
    itemCode: "SKU-11",
    newCount: "4",
    countDate: "2026-12-25",
  }, { ...catalog, inventoryUom: "" });
  assert.equal(missing.status, "rejected");
  assert.match(missing.errors.join(" "), /Verified UOM/);
  const mismatch = validateManualEntryRow("transfer", {
    productId: 11,
    itemCode: "SKU-11",
    quantity: "2",
    uom: "Box",
    sourceBucket: "shop",
    destinationBucket: "warehouse",
    transferDate: "2026-12-25",
  }, catalog);
  assert.equal(mismatch.status, "rejected");
  assert.equal(MANUAL_ENTRY_GATES.assumedFactorOne, false);
});

test("duplicate voucher and count identities are rejected", () => {
  const counts = reviewManualEntryRows("shop", [
    { productId: 11, variantId: 0, itemCode: "SKU-11", newCount: "3", uom: "Pcs.", countDate: "2026-12-25", catalogMatch: catalog },
    { productId: 11, variantId: 0, itemCode: "SKU-11", newCount: "5", uom: "Pcs.", countDate: "2026-12-25", catalogMatch: catalog },
  ]);
  assert.equal(counts.rejected, 1);
  const vouchers = reviewManualEntryRows("purchase", [
    { productId: 11, itemCode: "SKU-11", voucherNo: "P-1", voucherLineId: "1", voucherDate: "2026-12-25", party: "Supplier", quantity: "2", uom: "Pcs.", catalogMatch: catalog },
    { productId: 11, itemCode: "SKU-11", voucherNo: "P-1", voucherLineId: "1", voucherDate: "2026-12-25", party: "Supplier", quantity: "2", uom: "Pcs.", catalogMatch: catalog },
  ]);
  assert.equal(vouchers.rejected, 1);
});

test("manual purchase rows keep a stable voucher identity and manual source", () => {
  const tx = normalizeInventoryTransaction({
    importType: "purchase",
    itemCode: "SKU-11",
    voucherNo: "P-99",
    voucherLineId: "3",
    transactionDate: "2026-12-25",
    quantity: "4",
    uom: "Pcs.",
  }, { source: "manual" });
  assert.equal(tx.source, "manual");
  assert.equal(tx.stableVoucherLineIdentity, "purchase|P-99|3|SKU-11");
});

test("clipboard paste keeps tab-separated rows", () => {
  const rows = parseClipboardGrid("SKU-11\tPcs.\t4\nSKU-12\tPcs.\t0");
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[1], ["SKU-12", "Pcs.", "0"]);
});

test("transfers stay limited to Shop and Warehouse and conserve combined stock", () => {
  const same = validateManualEntryRow("transfer", {
    productId: 11,
    itemCode: "SKU-11",
    quantity: "1",
    uom: "Pcs.",
    sourceBucket: "shop",
    destinationBucket: "shop",
    transferDate: "2026-12-25",
  }, catalog);
  assert.equal(same.status, "rejected");
  assert.equal(transferConservesCompanyStock({ combinedBefore: "10", combinedAfter: "10" }), true);
  assert.equal(transferConservesCompanyStock({ combinedBefore: "10", combinedAfter: "9" }), false);
});

test("adjustments require reasons and BTC keeps authorized reasons", () => {
  const adjustment = validateManualEntryRow("adjustment", {
    productId: 11,
    itemCode: "SKU-11",
    quantity: "1",
    uom: "Pcs.",
    evidence: "photo-1",
  }, catalog);
  assert.equal(adjustment.status, "rejected");
  const btc = validateManualEntryRow("btc", { caseId: "9", reason: "bill_to_cut", quantity: "2" });
  assert.equal(btc.status, "accepted");
  const unknown = validateManualEntryRow("btc", { caseId: "9", reason: "invented", quantity: "2" });
  assert.equal(unknown.status, "rejected");
});

test("review sections refuse arbitrary stock editing", () => {
  const overview = validateManualEntryRow("overview", { quantity: "1" });
  assert.equal(overview.status, "rejected");
  const sync = validateManualEntryRow("website-sync", { quantity: "1" });
  assert.equal(sync.status, "rejected");
});

test("final submission requires confirmation and does not post stock", async () => {
  await assert.rejects(
    () => submitManualEntryBatch(async () => [], { section: "shop", confirm: false, rows: [] }, { id: 1, role: "Staff" }),
    /Confirmation is required/
  );
});

test("production posting and sync gates stay off", () => {
  assert.equal(TRANSACTION_GATES.postingEnabled, false);
  assert.equal(MOVEMENT_GATES.transferExecutionEnabled, false);
  assert.equal(MOVEMENT_GATES.adjustmentExecutionEnabled, false);
  assert.equal(MANUAL_ENTRY_GATES.postingEnabled, false);
  assert.equal(MANUAL_ENTRY_GATES.websiteStockWrites, false);
  assert.equal(websiteSyncGates({ GC_ISOLATED_TEST: "", DB_NAME: "gc_ci" }).productionActivation, false);
  assert.throws(() => refuseInventorySchemaTarget("goldencreation_db"));
});
