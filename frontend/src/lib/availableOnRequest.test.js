import assert from "node:assert/strict";
import test from "node:test";

import { availabilityLabel, listingWebsiteStock, productAvailability } from "./availableOnRequest.js";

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

test("listing stock follows website rules for Hidden-only, mixed, and no-variant products", () => {
  assert.equal(
    listingWebsiteStock({
      stock: 1,
      variantCount: 1,
      variantStock: 0,
      visibleVariantCount: 0,
    }),
    1
  );
  assert.equal(
    listingWebsiteStock({
      stock: 1,
      variants: [{ stock: 1, status: "Active", visibility: "Hidden" }],
    }),
    1
  );
  assert.equal(
    listingWebsiteStock({
      stock: 9,
      variants: [
        { stock: 2, status: "Active", visibility: "Visible" },
        { stock: 0, status: "Active", visibility: "Visible" },
        { stock: 8, status: "Active", visibility: "Hidden" },
      ],
    }),
    2
  );
  assert.equal(listingWebsiteStock({ stock: 4, variantCount: 0, visibleVariantCount: 0 }), 4);
  assert.equal(
    productAvailability({
      stock: 0,
      visibleVariantCount: 0,
      variantCount: 1,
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
