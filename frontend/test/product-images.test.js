import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import {
  PRODUCT_IMAGE_PLACEHOLDER,
  applyProductImageFallback,
  rememberProductImage,
  splitJoinedImageUrls,
} from "../src/lib/productImages.js";

function fakeImage(src) {
  const attrs = { src };
  return { tagName: "IMG", getAttribute: (key) => attrs[key], setAttribute: (key, value) => { attrs[key] = value; } };
}

test("joined gallery URLs are split and deduplicated", () => {
  assert.deepEqual(splitJoinedImageUrls("https://a.test/1.png%20|%20https://a.test/2.png"), ["https://a.test/1.png", "https://a.test/2.png"]);
  assert.deepEqual(splitJoinedImageUrls("/images/1.png"), ["/images/1.png"]);
});

test("failed product images fall back to the placeholder once", () => {
  const image = fakeImage(rememberProductImage("https://a.test/broken.png"));
  assert.equal(applyProductImageFallback(image), true);
  assert.equal(image.getAttribute("src"), PRODUCT_IMAGE_PLACEHOLDER);
  assert.equal(applyProductImageFallback(image), false);
  assert.equal(applyProductImageFallback(fakeImage("https://a.test/unrelated.png")), false);
});

test("catalog listing does not substitute sample images for missing product images", () => {
  const page = fs.readFileSync(new URL("../src/pages/WritingEssentials.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /fallbackImages/);
  assert.match(page, /PRODUCT_IMAGE_PLACEHOLDER/);
});
