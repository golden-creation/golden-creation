import assert from "node:assert/strict";
import test from "node:test";

import {
  brandListReturnState,
  captureBrandListState,
  readBrandListState,
} from "./brandListState.js";

test("STEP 39-O captureBrandListState normalizes brand filters", () => {
  assert.deepEqual(
    captureBrandListState({
      q: "parker",
      status: "Active",
      deleted: "0",
      sort: "updated",
      page: 2,
      scrollY: 220,
    }),
    {
      q: "parker",
      status: "Active",
      deleted: "0",
      sort: "updated",
      page: 2,
      scrollY: 220,
    }
  );
});

test("STEP 39-O readBrandListState restores from location.state", () => {
  const listState = captureBrandListState({ q: "cross", page: 3, scrollY: 40 });
  assert.deepEqual(readBrandListState({ listState }), listState);
  assert.equal(readBrandListState(null), null);
  assert.deepEqual(brandListReturnState({ listState }), { listState });
});
