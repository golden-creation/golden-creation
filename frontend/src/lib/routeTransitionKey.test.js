/**
 * STEP 39-I — storefront must not remount on search-only URL changes.
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
  routeTransitionKey,
  shouldScrollToTopOnLocationChange,
} from "./routeTransitionKey.js";

test("STEP 39-I route key ignores search and hash so filters do not remount the tree", () => {
  assert.equal(routeTransitionKey({ pathname: "/writing-essentials", search: "?brands=parker&page=2" }), "/writing-essentials");
  assert.equal(routeTransitionKey({ pathname: "/product/12", search: "?variant=44" }), "/product/12");
  assert.equal(
    routeTransitionKey({ pathname: "/writing-essentials", search: "?brands=parker" }),
    routeTransitionKey({ pathname: "/writing-essentials", search: "?brands=cross&page=3" })
  );
});

test("STEP 39-I route key changes only when the pathname changes", () => {
  assert.notEqual(
    routeTransitionKey({ pathname: "/cart", search: "" }),
    routeTransitionKey({ pathname: "/checkout", search: "" })
  );
  assert.equal(routeTransitionKey({ pathname: "", search: "?x=1" }), "/");
});

test("STEP 39-I scroll-to-top runs on pathname changes only", () => {
  assert.equal(shouldScrollToTopOnLocationChange("/writing-essentials", "/writing-essentials"), false);
  assert.equal(shouldScrollToTopOnLocationChange("/writing-essentials", "/cart"), true);
  assert.equal(shouldScrollToTopOnLocationChange("/", "/product/9"), true);
});
