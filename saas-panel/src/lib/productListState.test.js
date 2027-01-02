import assert from "node:assert/strict";
import test from "node:test";

import {
  captureProductListState,
  productListReturnState,
  readProductListState,
} from "./productListState.js";

test("STEP 39-N captureProductListState normalizes filters and page", () => {
  const state = captureProductListState({
    search: "parker",
    categoryFilter: 12,
    brandFilter: 8,
    activeFilter: "In Stock",
    activePage: 3,
    scrollY: 640,
  });
  assert.deepEqual(state, {
    search: "parker",
    categoryFilter: "12",
    brandFilter: "8",
    activeFilter: "In Stock",
    activePage: 3,
    scrollY: 640,
  });
});

test("STEP 39-N readProductListState restores from location.state", () => {
  const listState = captureProductListState({
    search: "gel",
    categoryFilter: "4",
    brandFilter: "",
    activeFilter: "All",
    activePage: 2,
    scrollY: 120,
  });
  assert.deepEqual(readProductListState({ listState }), listState);
  assert.equal(readProductListState(null), null);
  assert.deepEqual(productListReturnState({ listState }), { listState });
  assert.equal(productListReturnState({}), undefined);
});
