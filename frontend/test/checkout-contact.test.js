import test from "node:test";
import assert from "node:assert/strict";
import {
  checkoutContactError,
  normalizeIndianCheckoutPin,
  normalizeIndianMobile,
} from "../src/lib/checkoutContact.js";

test("storefront accepts a normalized Indian mobile and a six-digit PIN", () => {
  assert.equal(normalizeIndianMobile("+91 98111 11111").mobile, "9811111111");
  assert.equal(normalizeIndianMobile("09811111111").mobile, "9811111111");
  assert.equal(normalizeIndianMobile("5811111111").ok, false);
  assert.equal(normalizeIndianMobile("981111111").ok, false);
  assert.equal(normalizeIndianCheckoutPin("122011").pin, "122011");
  assert.equal(normalizeIndianCheckoutPin("12201").ok, false);
  assert.equal(normalizeIndianCheckoutPin("012345").ok, false);
  assert.equal(checkoutContactError({ phoneNumber: "9811111111", zipCode: "122011" }), "");
  assert.match(checkoutContactError({ phoneNumber: "9811111111", zipCode: "1220" }), /6-digit PIN/);
});
