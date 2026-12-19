import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  brandLandingUrl,
  brandMenuChildrenFromRows,
  categoryListingUrl,
  categoryScopeIds,
  categoryScopeListingUrl,
  inferMenuNavigation,
  isBrandedPenMenu,
  normalizeNavigationConfig,
  validateNavigationConfig,
} from "../services/menu-navigation.service.js";
import { isBrandDropdownMenu } from "../services/menu-brand-dropdown.js";
import { mergeCategoryChildren } from "../services/menu.service.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const categories = [
  { id: 440, name: "Branded Pen", slug: "branded-pen", parent_id: null, status: "Active" },
  { id: 183, name: "Ballpoint Pens", slug: "ballpoint-pens", parent_id: 440, status: "Active" },
  { id: 454, name: "Office Stationery", slug: "office-stationery", parent_id: null, status: "Active" },
  { id: 424, name: "School Stationery", slug: "school-stationery", parent_id: null, status: "Active" },
];

test("STEP 41-B8C infers Branded Pen as a complete brand dropdown from category scope", () => {
  const nav = inferMenuNavigation(
    { id: 36, title: "Branded Pen", type: "custom", url: "/branded-pens", mega_menu: 0 },
    categories
  );
  assert.equal(isBrandedPenMenu({ title: "Branded Pen", url: "/branded-pens" }), true);
  assert.equal(nav.dropdownDisplay, "brands");
  assert.equal(nav.dataSource, "categories");
  assert.deepEqual(nav.sourceIds, [440]);
  assert.equal(nav.brandLanding, "complete");
  assert.equal(isBrandDropdownMenu({ title: "Branded Pen", url: "/branded-pens", dropdown_display: "brands" }), true);
});

test("STEP 41-B8C Shop by Brand stays a catalog-wide brand dropdown", () => {
  const nav = inferMenuNavigation(
    { id: 10, title: "Shop By Brand", type: "page", url: "/brands", mega_menu: 1 },
    categories
  );
  assert.equal(nav.dropdownDisplay, "brands");
  assert.equal(nav.dataSource, "catalog");
  assert.equal(nav.brandLanding, "complete");
});

test("STEP 41-B8C brand landing URLs stay complete unless scoped", () => {
  assert.equal(brandLandingUrl({ slug: "parker", name: "Parker" }, { brandLanding: "complete" }), "/brand/parker");
  assert.equal(
    brandLandingUrl({ slug: "parker", name: "Parker" }, { brandLanding: "scoped", scopeCategoryIds: [440, 183] }),
    "/brand/parker?categories=440,183"
  );
});

test("STEP 41-B8C scoped category ids include descendants and brand children stay A-Z", () => {
  assert.deepEqual(categoryScopeIds(categories, [440]).sort((a, b) => a - b), [183, 440]);
  const children = brandMenuChildrenFromRows(
    [
      { id: 2, name: "Zebra", slug: "zebra", status: "Active" },
      { id: 1, name: "Parker", slug: "parker", status: "Active" },
    ],
    { brandLanding: "complete" }
  );
  assert.deepEqual(
    children.map((item) => item.title),
    ["Parker", "Zebra"]
  );
  assert.equal(children[0].url, "/brand/parker");
  assert.equal(children[0].expandable, false);
});

test("STEP 41-B8E category menus use canonical listing URLs and complete brand catalogs", () => {
  assert.equal(categoryListingUrl({ id: 429, slug: "art-and-craft" }), "/category/art-and-craft");
  assert.equal(categoryScopeListingUrl(categories, [454]), "/category/office-stationery");
  assert.equal(categoryScopeListingUrl(categories, [440, 424]), "/writing-essentials?categories=440,424");
  const [parker] = brandMenuChildrenFromRows(
    [{ id: 2, name: "Parker", slug: "parker", status: "Active", logo: "/parker.png" }],
    { brandLanding: "scoped", scopeCategoryIds: [440] }
  );
  assert.equal(parker.url, "/brand/parker");
  assert.equal(parker.icon, "/parker.png");
});

test("STEP 41-B8C same category can merge under independent menu parents", () => {
  const tree = mergeCategoryChildren(
    [
      { id: 1, title: "Office Stationery", type: "custom", url: "/collections/office-essentials", children: [
        { id: 11, title: "Ballpoint Pens", type: "category", reference_id: 183, url: "/writing-essentials?category=183", children: [] },
      ] },
      { id: 2, title: "School Stationery", type: "custom", url: "/writing-essentials?q=School", children: [
        { id: 12, title: "Ballpoint Pens", type: "category", reference_id: 183, url: "/writing-essentials?category=183", children: [] },
      ] },
    ],
    categories
  );
  assert.equal(tree[0].children.some((child) => child.title === "Ballpoint Pens"), true);
  assert.equal(tree[1].children.some((child) => child.title === "Ballpoint Pens"), true);
});

test("STEP 41-B8C navigation validation and persistence stay schema-free", () => {
  assert.equal(
    validateNavigationConfig({ url: "/office" }, { dropdownDisplay: "brands", dataSource: "categories", sourceIds: [] }),
    "Select at least one category for this dropdown"
  );
  assert.deepEqual(
    normalizeNavigationConfig({ dropdownDisplay: "categories", dataSource: "categories", sourceIds: ["183", 183, 0] }).sourceIds,
    [183]
  );
  const service = fs.readFileSync(path.join(root, "services/menu-navigation.service.js"), "utf8");
  const sync = fs.readFileSync(path.join(root, "services/category-menu-sync.service.js"), "utf8");
  assert.match(service, /store_settings/);
  assert.doesNotMatch(service, /ALTER TABLE|CREATE TABLE/);
  assert.match(sync, /same category may appear under multiple independent parents/);
});
