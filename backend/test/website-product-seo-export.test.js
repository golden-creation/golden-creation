import assert from "node:assert/strict";
import test from "node:test";

import db from "../config/db.js";
import { mapWebsiteProductSeo } from "../controllers/expansion.controller.js";

test.after(() => new Promise((resolve, reject) => {
  db.end((error) => (error ? reject(error) : resolve()));
}));

const longText = `Premium "pens" & notebooks — size 0.5mm, ₹100, café`;

test("complete SEO values stay on the same product fields", () => {
  const mapped = mapWebsiteProductSeo({
    id: 9,
    sku: "SKU-9",
    meta_title: "SEO Title",
    meta_description: longText,
    search_keywords: "pen, notebook",
    focus_keyword: "fountain pen",
    seo_description: longText,
    slug: "fountain-pen",
    canonical_url: "https://goldencreation.in/product/fountain-pen",
    robots_directive: "index,follow",
    og_image: "https://cdn.example/pen.jpg",
    schema_override_json: "{\"@type\":\"Product\"}",
  });

  assert.equal(mapped.seo_title, "SEO Title");
  assert.equal(mapped.meta_description, longText);
  assert.equal(mapped.meta_keywords, "pen, notebook");
  assert.equal(mapped.focus_keyword, "fountain pen");
  assert.equal(mapped.seo_description, longText);
  assert.equal(mapped.seo_slug, "fountain-pen");
  assert.equal(mapped.canonical_url, "https://goldencreation.in/product/fountain-pen");
  assert.equal(mapped.robots_directive, "index,follow");
  assert.equal(mapped.og_image, "https://cdn.example/pen.jpg");
  assert.equal(mapped.schema_override, "{\"@type\":\"Product\"}");
});

test("missing SEO values export as empty cells", () => {
  const mapped = mapWebsiteProductSeo({ id: 1, sku: "GC-1" });
  assert.deepEqual(mapped, {
    seo_title: "",
    meta_description: "",
    meta_keywords: "",
    focus_keyword: "",
    seo_description: "",
    seo_slug: "",
    canonical_url: "",
    robots_directive: "",
    og_image: "",
    schema_override: "",
  });
});

test("partial SEO keeps the supplied value and leaves the rest empty", () => {
  const mapped = mapWebsiteProductSeo({ slug: "gc-pen", meta_title: null, focus_keyword: "pen" });
  assert.equal(mapped.seo_slug, "gc-pen");
  assert.equal(mapped.seo_title, "");
  assert.equal(mapped.focus_keyword, "pen");
});
