/**
 * STEP 39-M — Our Bestsellers config validation and slot rules.
 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  BESTSELLERS_SLOT_COUNT,
  BESTSELLERS_SLUG,
  normalizeBestsellersProductIds,
  validateBestsellersPublish,
} from "../services/homepage-bestsellers.service.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("STEP 39-M normalizes product ids to unique assigned products in order", () => {
  assert.deepEqual(normalizeBestsellersProductIds([10, 10, "11", 0, -1, 12, 13, 14, 15]), [
    10, 11, 12, 13, 14, 15,
  ]);
  assert.equal(BESTSELLERS_SLOT_COUNT, 5);
  assert.equal(BESTSELLERS_SLUG, "our-bestsellers");
});

test("STEP 39-M visible publish requires at least one unique product and rejects duplicates", () => {
  assert.equal(
    validateBestsellersPublish({ visible: true, productIds: [1, 2, 3] }),
    null
  );
  assert.match(
    validateBestsellersPublish({ visible: true, productIds: [] }) || "",
    /at least one/i
  );
  assert.match(
    validateBestsellersPublish({ visible: true, productIds: [1, 2, 3, 4, 1] }) || "",
    /Duplicate/i
  );
  assert.equal(
    validateBestsellersPublish({ visible: true, productIds: [1, 2, 3, 4, 5, 6] }),
    null
  );
  assert.equal(
    validateBestsellersPublish({ visible: false, productIds: [1, 2] }),
    null
  );
});

test("STEP 39-M wires admin and public routes without schema migration", () => {
  const adminRoutes = fs.readFileSync(path.join(root, "routes/admin.routes.js"), "utf8");
  const merchRoutes = fs.readFileSync(path.join(root, "routes/merchandising.routes.js"), "utf8");
  const service = fs.readFileSync(path.join(root, "services/homepage-sections.service.js"), "utf8");
  const compat = fs.readFileSync(path.join(root, "services/homepage-bestsellers.service.js"), "utf8");
  assert.match(adminRoutes, /\/homepage\/bestsellers/);
  assert.match(adminRoutes, /\["\/homepage", "collections"\]/);
  assert.match(merchRoutes, /\/homepage\/bestsellers/);
  assert.match(compat, /homepage-sections\.service/);
  assert.match(service, /collections/);
  assert.match(service, /collection_products/);
  assert.doesNotMatch(service, /CREATE TABLE/);
});
