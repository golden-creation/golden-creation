import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ORDER_PRINT_MAX_BULK,
  bulkPrintState,
  packingSlipOmitsFinancials,
  parsePrintIds,
  printPreviewPath,
  selectVisibleOrders,
  toggleSelectedOrder,
  visibleSelectionState,
} from "./orderPrint.js";

const here = path.dirname(fileURLToPath(import.meta.url));

test("order print selection supports row, select-all-visible, count, and clear", () => {
  let selected = new Set();
  selected = toggleSelectedOrder(selected, 11);
  selected = toggleSelectedOrder(selected, 12);
  assert.equal(selected.size, 2);
  selected = selectVisibleOrders([11, 12, 13], selected, true);
  const state = visibleSelectionState([11, 12, 13], selected);
  assert.equal(state.allVisibleSelected, true);
  assert.equal(state.selectedCount, 3);
  selected = selectVisibleOrders([11, 12, 13], selected, false);
  assert.equal(selected.size, 0);
});

test("bulk print rejects empty selection and more than 25 orders", () => {
  assert.equal(bulkPrintState(new Set()).ok, false);
  const tooMany = new Set(Array.from({ length: ORDER_PRINT_MAX_BULK + 1 }, (_, index) => index + 1));
  assert.match(bulkPrintState(tooMany).message, /maximum of 25/);
  assert.equal(bulkPrintState(new Set([4, 5])).ok, true);
});

test("print preview paths keep a single order on the detail print route", () => {
  assert.equal(printPreviewPath({ ids: [9], documentType: "packing-slip" }), "/orders/9/print?doc=packing-slip");
  assert.equal(printPreviewPath({ ids: [9, 10] }), "/orders/print?ids=9,10&doc=order-sheet");
  assert.deepEqual(parsePrintIds("9,9,10"), [9, 10]);
  assert.equal(packingSlipOmitsFinancials("packing-slip"), true);
});

test("orders list and detail expose print actions without replacing existing documents", () => {
  const orders = fs.readFileSync(path.join(here, "../pages/Orders.jsx"), "utf8");
  const detail = fs.readFileSync(path.join(here, "../pages/OrderDetail.jsx"), "utf8");
  const app = fs.readFileSync(path.join(here, "../App.jsx"), "utf8");
  const preview = fs.readFileSync(path.join(here, "../pages/OrderPrint.jsx"), "utf8");
  assert.match(orders, /Bulk Print selected orders/);
  assert.match(orders, /Select all visible orders/);
  assert.match(orders, /Clear selection/);
  assert.match(orders, />\s*Print\s*</);
  assert.match(detail, /Print Order/);
  assert.match(detail, /Print A4 Label/);
  assert.match(detail, /Print Thermal Label/);
  assert.match(app, /\/orders\/print/);
  assert.match(app, /printPreview && !isSalesman/);
  assert.match(preview, /Download PDF/);
  assert.match(preview, /window\.print/);
  assert.match(preview, /Packing Slip|ORDER_PRINT_DOCUMENTS/);
});
