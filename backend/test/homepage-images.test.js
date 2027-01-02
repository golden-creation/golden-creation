/**
 * STEP 40-A — homepage hero / curated image configuration.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  HOMEPAGE_IMAGE_SLOT_KEYS,
  HOMEPAGE_IMAGE_SLOTS,
  isSafeHomepageImageUrl,
  resolveHomepageImageSlot,
  validateHomepageImageDimensions,
} from "../services/homepage-images.service.js";
import {
  inspectHomepageImage,
  isHomepageImageFolder,
} from "../services/product-image-content.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function minimalPng(width, height) {
  // 1x1 PNG; dimensions in IHDR — rewrite for requested size when needed via inspect
  // For dimension tests we call validateHomepageImageDimensions directly.
  void width;
  void height;
  return Buffer.from(
    "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082",
    "hex"
  );
}

test("STEP 40-A resolves hero-banner and curated-bundles slots", () => {
  assert.deepEqual(HOMEPAGE_IMAGE_SLOT_KEYS, ["hero-banner", "curated-bundles"]);
  assert.equal(HOMEPAGE_IMAGE_SLOTS["hero-banner"].settingKey, "homepage_hero_banner_image");
  assert.equal(
    HOMEPAGE_IMAGE_SLOTS["curated-bundles"].settingKey,
    "homepage_curated_bundles_image"
  );
  assert.equal(resolveHomepageImageSlot("hero-banner")?.folder, "homepage/hero-banner");
  assert.equal(resolveHomepageImageSlot("unknown"), null);
});

test("STEP 40-A rejects unsafe image URLs and undersized dimensions", () => {
  assert.equal(isSafeHomepageImageUrl("https://cdn.example.com/a.webp"), true);
  assert.equal(isSafeHomepageImageUrl("/images/local.webp"), true);
  assert.equal(isSafeHomepageImageUrl("javascript:alert(1)"), false);
  assert.equal(isSafeHomepageImageUrl("data:image/png;base64,aaa"), false);
  assert.match(
    validateHomepageImageDimensions(HOMEPAGE_IMAGE_SLOTS["hero-banner"], 100, 100) || "",
    /at least 800/i
  );
  assert.equal(
    validateHomepageImageDimensions(HOMEPAGE_IMAGE_SLOTS["curated-bundles"], 800, 800),
    null
  );
});

test("STEP 40-A homepage image inspector accepts PNG and rejects GIF", () => {
  assert.equal(isHomepageImageFolder("homepage/hero-banner"), true);
  assert.equal(isHomepageImageFolder("products"), false);
  const png = minimalPng(1, 1);
  const inspected = inspectHomepageImage(png, "hero.png", "image/png");
  assert.equal(inspected.format, "png");
  assert.equal(inspected.mimeType, "image/png");
  assert.throws(
    () =>
      inspectHomepageImage(
        Buffer.from("GIF89a\x01\x00\x01\x00\x00\x00\x00;"),
        "x.gif",
        "image/gif"
      ),
    /JPEG, PNG, or WebP/i
  );
});

test("STEP 40-A wires image routes without new schema tables", () => {
  const adminRoutes = fs.readFileSync(path.join(root, "routes/admin.routes.js"), "utf8");
  const merchRoutes = fs.readFileSync(path.join(root, "routes/merchandising.routes.js"), "utf8");
  const service = fs.readFileSync(path.join(root, "services/homepage-images.service.js"), "utf8");
  assert.match(adminRoutes, /\/homepage\/images\/:slotKey/);
  assert.match(adminRoutes, /\/homepage\/images\/:slotKey\/upload/);
  assert.match(adminRoutes, /\/homepage\/images\/library/);
  assert.match(merchRoutes, /\/homepage\/images/);
  assert.match(service, /store_settings/);
  assert.doesNotMatch(service, /CREATE TABLE/);
  // Product section architecture remains untouched
  assert.match(
    fs.readFileSync(path.join(root, "services/homepage-sections.service.js"), "utf8"),
    /our-bestsellers/
  );
});
