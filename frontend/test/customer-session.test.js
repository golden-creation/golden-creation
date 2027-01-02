import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { changedContacts } from "../src/lib/customerCart.js";

const read = (file) => fs.readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");

test("only real contact changes require verification", () => {
  const user = { email: "Buyer@Example.com", phone: "9876500001" };
  assert.deepEqual(changedContacts(user, { email: " buyer@example.com ", phone: "+91 98765 00001" }), []);
  assert.deepEqual(changedContacts(user, { email: "new@example.com", phone: "9876500001" }), ["email"]);
  assert.deepEqual(changedContacts(user, { email: "", phone: "9876500002" }), ["email", "phone"]);
  assert.deepEqual(changedContacts({ phone: "9876500001" }, { email: "", phone: "9876500001" }), []);
});

test("expired customer sessions clear storefront state and orders stay authenticated", () => {
  const api = read("lib/api.js");
  const context = read("context/AppContext.jsx");
  assert.match(api, /dispatchEvent\(new Event\(CUSTOMER_SESSION_EXPIRED_EVENT\)\)/);
  assert.match(api, /recoverCustomerSession\(session\?\.accessToken\)/);
  assert.match(api, /SESSION_REFRESH_STALE/);
  assert.match(api, /latest\?\.refreshToken && latest\.refreshToken !== session\.refreshToken/);
  assert.match(api, /refreshExpiresAt <= Date\.now\(\)/);
  assert.doesNotMatch(api, /: "\/orders"/);
  assert.match(context, /addEventListener\(CUSTOMER_SESSION_EXPIRED_EVENT, endSession\)/);
  assert.match(context, /hasCustomerSession\(\)/);
});

test("client-side catalog and product navigation refreshes document titles", () => {
  const listing = read("pages/WritingEssentials.jsx");
  const product = read("pages/ProductDetail.jsx");
  assert.match(listing, /document\.title = `\$\{catalogTitle\} \| Golden Creation`/);
  assert.match(product, /document\.title = product\.metaTitle \|\| product\.meta_title \|\| `\$\{product\.name \|\| "Product"\} \| Golden Creation`/);
});

test("customer review submissions include the product review reCAPTCHA token", () => {
  const api = read("lib/api.js");
  assert.match(api, /getRecaptchaToken\(\s*"product_review"\s*\)/);
  assert.match(api, /`\/customer\/products\/\$\{productId\}\/reviews`/);
  assert.match(api, /recaptchaToken/);
});
