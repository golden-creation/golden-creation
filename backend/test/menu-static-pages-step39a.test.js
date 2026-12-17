/**
 * STEP 39-A — Shop Bundles / Corporate Orders must be selectable page destinations.
 */
import assert from "node:assert/strict";
import test from "node:test";

import { getStaticPages, resolveMenuUrl } from "../services/menu.service.js";

test("STEP 39-A static pages include Shop Bundles and Corporate Orders destinations", () => {
  const pages = getStaticPages();
  const byKey = Object.fromEntries(pages.map((page) => [page.key, page.url]));
  assert.equal(byKey.bundles, "/bundles");
  assert.equal(byKey["shop-bundles"], "/bundles");
  assert.equal(byKey["bundle-kits"], "/bundles");
  assert.equal(byKey["corporate-orders"], "/corporate-orders");
  assert.equal(byKey["corporate-order"], "/corporate-orders");
});

test("STEP 39-A resolveMenuUrl maps page keys and keeps absolute paths", async () => {
  assert.equal(await resolveMenuUrl({ type: "page", url: "bundles" }), "/bundles");
  assert.equal(await resolveMenuUrl({ type: "page", url: "corporate-orders" }), "/corporate-orders");
  assert.equal(await resolveMenuUrl({ type: "page", url: "/bundles" }), "/bundles");
  assert.equal(await resolveMenuUrl({ type: "custom", url: "/corporate-orders" }), "/corporate-orders");
});
