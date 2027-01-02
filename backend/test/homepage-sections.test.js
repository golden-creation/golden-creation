/**
 * STEP 39-O2 — multi-section homepage product management.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  HOMEPAGE_SECTION_KEYS,
  HOMEPAGE_SECTIONS,
  normalizeHomepageSectionProductIds,
  resolveHomepageSection,
  validateHomepageSectionPublish,
} from "../services/homepage-sections.service.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("STEP 39-O2 resolves four reserved section slugs including our-bestsellers", () => {
  assert.deepEqual(HOMEPAGE_SECTION_KEYS, ["bestsellers", "writing", "desk", "art"]);
  assert.equal(HOMEPAGE_SECTIONS.bestsellers.slug, "our-bestsellers");
  assert.equal(HOMEPAGE_SECTIONS.writing.slug, "homepage-writing-essentials");
  assert.equal(HOMEPAGE_SECTIONS.desk.slug, "homepage-desk-supplies");
  assert.equal(HOMEPAGE_SECTIONS.art.slug, "homepage-art-craft-picks");
  assert.equal(resolveHomepageSection("desk")?.slug, "homepage-desk-supplies");
  assert.equal(resolveHomepageSection("our-bestsellers")?.key, "bestsellers");
});

test("STEP 39-O2 publish gate is section-local and rejects duplicates", () => {
  assert.match(
    validateHomepageSectionPublish({
      visible: true,
      productIds: [1, 2, 3],
      sectionName: "Desk supplies for productive work",
    }) || "",
    /exactly 5/i
  );
  assert.match(
    validateHomepageSectionPublish({
      visible: true,
      productIds: [1, 2, 3, 4, 1],
      sectionName: "Art and craft picks",
    }) || "",
    /Duplicate/i
  );
  assert.equal(
    validateHomepageSectionPublish({
      visible: true,
      productIds: [1, 2, 3, 4, 5],
      sectionName: "Writing",
    }),
    null
  );
  assert.deepEqual(normalizeHomepageSectionProductIds([9, 9, 8, 7, 6, 5, 4]), [9, 8, 7, 6, 5]);
});

test("STEP 39-O2 wires section routes without schema migration", () => {
  const adminRoutes = fs.readFileSync(path.join(root, "routes/admin.routes.js"), "utf8");
  const merchRoutes = fs.readFileSync(path.join(root, "routes/merchandising.routes.js"), "utf8");
  const service = fs.readFileSync(path.join(root, "services/homepage-sections.service.js"), "utf8");
  assert.match(adminRoutes, /\/homepage\/sections\/:sectionKey/);
  assert.match(merchRoutes, /\/homepage\/sections/);
  assert.match(merchRoutes, /\/homepage\/bestsellers/);
  assert.match(service, /collection_products/);
  assert.doesNotMatch(service, /CREATE TABLE/);
});
