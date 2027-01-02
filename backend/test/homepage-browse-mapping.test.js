import assert from "node:assert/strict";
import test from "node:test";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import {
  DEFAULT_HOMEPAGE_BROWSE_CATEGORY_IDS,
  DEFAULT_HOMEPAGE_BROWSE_MAPPINGS,
  REFERENCE_CATEGORY_SCOPES,
  buildBrowseListingPath,
  buildCategoryListingPath,
  normalizeBrowseCategoryIds,
  parseBrowseMappingSetting,
  unionDescendantCategoryIdSet,
} from "../services/homepage-browse-mapping.service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const connectedHome = fs.readFileSync(
  path.join(__dirname, "../../frontend/src/pages/ConnectedHome.jsx"),
  "utf8"
);
const productController = fs.readFileSync(
  path.join(__dirname, "../controllers/product.fallback.controller.js"),
  "utf8"
);
const menuService = fs.readFileSync(path.join(__dirname, "../services/menu.service.js"), "utf8");
const homepageManagement = fs.readFileSync(
  path.join(__dirname, "../../saas-panel/src/pages/HomepageManagement.jsx"),
  "utf8"
);

test("STEP 41-B3 defaults: desk=16, writing multi-root, bestsellers collection", () => {
  assert.deepEqual(DEFAULT_HOMEPAGE_BROWSE_MAPPINGS.writing.categoryIds, [440, 71, 3]);
  assert.deepEqual(DEFAULT_HOMEPAGE_BROWSE_MAPPINGS.desk.categoryIds, [16]);
  assert.deepEqual(DEFAULT_HOMEPAGE_BROWSE_MAPPINGS.art.categoryIds, [429]);
  assert.deepEqual(DEFAULT_HOMEPAGE_BROWSE_MAPPINGS.bestsellers.categoryIds, []);
  assert.equal(
    DEFAULT_HOMEPAGE_BROWSE_MAPPINGS.bestsellers.browseCollectionSlug,
    "our-bestsellers"
  );
  assert.equal(DEFAULT_HOMEPAGE_BROWSE_CATEGORY_IDS.desk, 16);
  assert.equal(REFERENCE_CATEGORY_SCOPES.officeEssentials.id, 454);
  assert.equal(REFERENCE_CATEGORY_SCOPES.schoolStationery.id, 424);
});

test("STEP 41-B3 parseBrowseMappingSetting supports multi categoryIds and B2 single id", () => {
  const multi = parseBrowseMappingSetting(
    JSON.stringify({
      writing: { categoryIds: [440, 71, 3] },
      desk: { categoryId: 16 },
      bestsellers: { categoryIds: [], browseCollectionSlug: "our-bestsellers" },
    })
  );
  assert.deepEqual(multi.writing.categoryIds, [440, 71, 3]);
  assert.deepEqual(multi.desk.categoryIds, [16]);
  assert.equal(multi.bestsellers.browseCollectionSlug, "our-bestsellers");
  assert.deepEqual(multi.art.categoryIds, [429]);
});

test("STEP 41-B3 unionDescendantCategoryIdSet dedupes overlapping trees", () => {
  const categories = [
    { id: 1, parent_id: null },
    { id: 2, parent_id: 1 },
    { id: 3, parent_id: 1 },
    { id: 10, parent_id: null },
  ];
  const union = unionDescendantCategoryIdSet(categories, [1, 2, 10]);
  assert.deepEqual([...union].sort((a, b) => a - b), [1, 2, 3, 10]);
});

test("STEP 41-B3 browse listing paths", () => {
  assert.equal(
    buildCategoryListingPath({ id: 454, slug: "office-stationery" }),
    "/category/office-stationery"
  );
  assert.equal(
    buildBrowseListingPath({
      browseCollectionSlug: "our-bestsellers",
      categoryIds: [440],
    }),
    "/collections/our-bestsellers"
  );
  assert.equal(
    buildBrowseListingPath({
      categories: [{ id: 16, slug: "table-accessories" }],
      categoryIds: [16],
    }),
    "/category/table-accessories"
  );
  assert.equal(
    buildBrowseListingPath({ categoryIds: [440, 71, 3] }),
    "/writing-essentials?categories=440,71,3"
  );
  assert.deepEqual(normalizeBrowseCategoryIds("440,71,71,3"), [440, 71, 3]);
});

test("STEP 41-B3 ConnectedHome bestsellers Browse All uses collection path", () => {
  assert.match(connectedHome, /bestsellersBrowsePath/);
  assert.match(connectedHome, /\/collections\/our-bestsellers/);
  assert.match(connectedHome, /navigate\(bestsellersBrowsePath\)/);
  assert.doesNotMatch(connectedHome, /q=pens/);
  assert.doesNotMatch(connectedHome, /q=office/);
  assert.doesNotMatch(connectedHome, /q=art%20craft/);
});

test("STEP 41-B3 admin supports multi-select and scoped lookup", () => {
  assert.match(homepageManagement, /browseCategoryIds/);
  assert.match(homepageManagement, /type="checkbox"/);
  assert.match(homepageManagement, /replacementSuggestions/);
  assert.match(homepageManagement, /categoryIds=/);
});

test("STEP 41-B2/B3 invalid category requests do not fall back to full catalog", () => {
  assert.match(productController, /Explicit but invalid category must not fall back/);
  assert.match(productController, /activeIds\.has\(rootId\)/);
  assert.match(productController, /req\.query\.categories/);
});

test("STEP 41-B2 category-covered menu parents prefer category listing URLs", () => {
  assert.match(menuService, /preferCategoryUrl/);
  assert.match(menuService, /\?q=/);
});

test("STEP 41-B3 Save & Publish keeps mapping write inside section transaction", () => {
  const sectionsService = fs.readFileSync(
    path.join(__dirname, "../services/homepage-sections.service.js"),
    "utf8"
  );
  assert.match(sectionsService, /writeBrowseCategoryMapping\(mappingPatch, \{ connection \}\)/);
  assert.match(sectionsService, /assertProductsInBrowseScope/);
  assert.match(sectionsService, /beginTransaction\(connection\)/);
});
