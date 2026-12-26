import assert from "node:assert/strict";
import test from "node:test";
import {
  MANUAL_ENTRY_SECTIONS,
  POSTING_WORKFLOW_SECTIONS,
  applyCatalogSelection,
  countLabel,
  emptyManualRow,
  pasteRowsFromClipboard,
} from "./inventoryManualEntryUi.js";

test("manual entry covers every data-entry inventory section", () => {
  for (const section of ["busy-import", "busy-correction", "shop", "warehouse", "btc", "purchase", "sales", "transfer", "adjustment"]) {
    assert.ok(MANUAL_ENTRY_SECTIONS[section]);
    assert.ok(MANUAL_ENTRY_SECTIONS[section].columns.length);
  }
});

test("blank counts display as Not Counted and catalog selection keeps verified UOM", () => {
  assert.equal(countLabel(""), "Not Counted");
  assert.equal(countLabel(0), "0");
  const row = applyCatalogSelection(emptyManualRow("shop"), {
    productId: 4,
    variantId: 8,
    itemCode: "SKU-4",
    productName: "Pen",
    recordedQty: null,
    inventoryUom: "Pcs.",
  });
  assert.equal(row.previousCount, "Not Counted");
  assert.equal(row.uom, "Pcs.");
  assert.equal(row.variantId, 8);
});

test("clipboard paste fills bulk rows without dropping later lines", () => {
  const next = pasteRowsFromClipboard("SKU-1\t2\nSKU-2\t0", "shop", 0, [emptyManualRow("shop")]);
  assert.equal(next.length, 2);
  assert.equal(next[0].itemCode, "SKU-1");
  assert.equal(next[1].newCount, "0");
  const fullRow = pasteRowsFromClipboard("SKU-3\tPen\t8\t4\tPcs.", "shop", 0, [emptyManualRow("shop")]);
  assert.equal(fullRow[0].itemCode, "SKU-3");
  assert.equal(fullRow[0].newCount, "4");
  assert.equal(fullRow[0].uom, "Pcs.");
});

test("posting workflow UI covers stock sections and keeps BUSY evidence separate", () => {
  assert.deepEqual(POSTING_WORKFLOW_SECTIONS, ["shop", "warehouse", "purchase", "sales", "transfer", "adjustment", "btc"]);
  assert.equal(POSTING_WORKFLOW_SECTIONS.includes("busy-import"), false);
  assert.ok(MANUAL_ENTRY_SECTIONS.btc.columns.some((column) => column.key === "itemCode"));
});
