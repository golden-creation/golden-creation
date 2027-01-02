import assert from "node:assert/strict";
import test from "node:test";

import { availabilityLabel, listingWebsiteStock, productAvailability } from "../src/lib/availableOnRequest.js";

test("in-stock products stay purchasable even when the request toggle is on", () => {
  assert.equal(productAvailability({ stock: 4, availableOnRequest: true }), "in_stock");
  assert.equal(availabilityLabel("in_stock"), "");
});

test("zero stock with toggle off is out of stock", () => {
  assert.equal(productAvailability({ stock: 0, availableOnRequest: false }), "out_of_stock");
  assert.equal(availabilityLabel("out_of_stock"), "Out of Stock");
});

test("zero stock with toggle on is available on request", () => {
  assert.equal(productAvailability({ stock: 0, availableOnRequest: true }), "available_on_request");
  assert.equal(availabilityLabel("available_on_request"), "Available on Request");
});

test("listing uses variant stock when variants exist", () => {
  assert.equal(
    listingWebsiteStock({
      stock: 9,
      variantCount: 2,
      variantStock: 0,
    }),
    0
  );
  assert.equal(
    productAvailability({
      stock: 9,
      variantCount: 2,
      variantStock: 0,
      availableOnRequest: true,
    }),
    "available_on_request"
  );
});

test("product detail uses the selected variant stock", () => {
  assert.equal(productAvailability({ availableOnRequest: true, stock: 0 }, 5), "in_stock");
  assert.equal(productAvailability({ availableOnRequest: true, stock: 8 }, 0), "available_on_request");
  assert.equal(productAvailability({ availableOnRequest: false, stock: 8 }, 0), "out_of_stock");
});

test("product detail keeps zero-stock variants selectable when request is enabled", async () => {
  const { readFileSync } = await import("node:fs");
  const source = readFileSync(new URL("../src/pages/ConnectedProductDetail.jsx", import.meta.url), "utf8");
  assert.match(source, /Number\(variant\.stock \|\| 0\) <= 0 && !isAvailableOnRequestFlag/);
});
