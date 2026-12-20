/**
 * STEP 39-E — getProducts({ limit }) must stay an array shape for Bundle/Corporate pages.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { asProductArray, shouldIncludeProductsMeta } from "./productListShape.js";

test("STEP 39-E bare limit does not force { products, pagination } meta shape", () => {
  assert.equal(shouldIncludeProductsMeta({ limit: 120 }), false);
  assert.equal(shouldIncludeProductsMeta({ limit: 100 }), false);
  assert.equal(shouldIncludeProductsMeta({ q: "pen", limit: 12 }), false);
});

test("STEP 39-E explicit pagination / branded-pens still request meta", () => {
  assert.equal(shouldIncludeProductsMeta({ withMeta: true, limit: 24 }), true);
  assert.equal(shouldIncludeProductsMeta({ paginate: true, limit: 24 }), true);
  assert.equal(shouldIncludeProductsMeta({ page: 2, limit: 24 }), true);
  assert.equal(shouldIncludeProductsMeta({ view: "branded-pens", limit: 24 }), true);
});

test("STEP 39-E asProductArray normalizes both array and meta payloads", () => {
  assert.deepEqual(asProductArray([{ id: 1 }]), [{ id: 1 }]);
  assert.deepEqual(asProductArray({ products: [{ id: 2 }], pagination: { total: 1 } }), [{ id: 2 }]);
  assert.deepEqual(asProductArray(null), []);
  assert.deepEqual(asProductArray({}), []);
});
