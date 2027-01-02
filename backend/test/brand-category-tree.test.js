import assert from "node:assert/strict";
import test from "node:test";

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import {
  brandCategoryListingUrl,
  buildBrandCategoryTree,
  flattenBrandCategoryTree,
  mergeBrandCategoryAssignments,
} from "../services/brand-category-tree.service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const routeSource = fs.readFileSync(path.join(__dirname, "../routes/brand.routes.js"), "utf8");

const categories = [
  { id: 440, name: "Branded Pen", slug: "branded-pen", parent_id: null, status: "Active" },
  { id: 183, name: "Ballpoint Pens", slug: "ballpoint-pens", parent_id: 440, status: "Active" },
  { id: 7717, name: "Fountain Pen", slug: "fountain-pen", parent_id: 440, status: "Active" },
  { id: 7712, name: "Gift Item", slug: "gift-item", parent_id: null, status: "Active" },
  { id: 454, name: "Office Stationery", slug: "office-stationery", parent_id: null, status: "Active" },
  { id: 7711, name: "General", slug: "general", parent_id: null, status: "Inactive" },
  { id: 207, name: "Uncategorized", slug: "uncategorized", parent_id: 7711, status: "Active" },
];

test("brand category tree routes are registered before the slug catch-all", () => {
  assert.match(routeSource, /\/category-trees/);
  assert.match(routeSource, /\/:slug\/category-tree/);
  assert.ok(routeSource.indexOf("/category-trees") < routeSource.indexOf("/:slug\""));
});

test("brand tree includes only categories with eligible products and rolls up distinct counts", () => {
  const tree = buildBrandCategoryTree({
    brand: { id: 9, name: "Parker", slug: "parker", product_count: 5 },
    categories,
    assignments: [
      { brand_id: 9, product_id: 1, category_id: 183 },
      { brand_id: 9, product_id: 2, category_id: 183 },
      { brand_id: 9, product_id: 3, category_id: 440 },
      { brand_id: 9, product_id: 4, category_id: 7712 },
      { brand_id: 9, product_id: 1, category_id: 183 },
      { brand_id: 8, product_id: 99, category_id: 183 },
    ],
  });

  assert.equal(tree.product_count, 5);
  assert.equal(tree.empty, false);
  assert.deepEqual(
    tree.categories.map((row) => row.name),
    ["Branded Pen", "Gift Item"]
  );
  const brandedPen = tree.categories.find((row) => row.id === 440);
  assert.equal(brandedPen.product_count, 3);
  assert.equal(brandedPen.direct_product_count, 1);
  assert.equal(brandedPen.url, "/brand/parker?category=440");
  assert.deepEqual(
    brandedPen.children.map((row) => [row.name, row.product_count, row.url]),
    [["Ballpoint Pens", 2, "/brand/parker?category=183"]]
  );
  assert.equal(
    tree.categories.some((row) => row.id === 454 || row.id === 7717),
    false
  );
});

test("inactive parents promote eligible children and empty brands stay empty", () => {
  const promoted = buildBrandCategoryTree({
    brand: { id: 3, name: "Lamy", slug: "lamy", product_count: 1 },
    categories,
    assignments: [{ brand_id: 3, product_id: 11, category_id: 207 }],
  });
  assert.equal(promoted.categories[0].id, 207);
  assert.equal(promoted.categories[0].url, "/brand/lamy?category=207");

  const empty = buildBrandCategoryTree({
    brand: { id: 4, name: "TVS", slug: "tvs", product_count: 0 },
    categories,
    assignments: [],
  });
  assert.equal(empty.empty, true);
  assert.deepEqual(empty.categories, []);
});

test("future extra category mappings union without duplicating products", () => {
  const merged = mergeBrandCategoryAssignments(
    [{ brand_id: 9, product_id: 1, category_id: 183 }],
    [
      { brand_id: 9, product_id: 1, category_id: 183 },
      { brandId: 9, productId: 1, categoryId: 7712 },
    ]
  );
  assert.equal(merged.length, 2);

  const tree = buildBrandCategoryTree({
    brand: { id: 9, name: "Parker", slug: "parker", product_count: 1 },
    categories,
    assignments: [{ brand_id: 9, product_id: 1, category_id: 183 }],
    extraAssignments: [{ brand_id: 9, product_id: 1, category_id: 7712 }],
  });
  const flat = flattenBrandCategoryTree(tree.categories);
  assert.equal(flat.find((row) => row.id === 183).product_count, 1);
  assert.equal(flat.find((row) => row.id === 7712).product_count, 1);
  assert.equal(flat.find((row) => row.id === 440).product_count, 1);
});

test("fixture reassignment changes the tree without touching live catalog rows", () => {
  const before = buildBrandCategoryTree({
    brand: { id: 9, name: "Parker", slug: "parker", product_count: 1 },
    categories,
    assignments: [{ brand_id: 9, product_id: 50, category_id: 183 }],
  });
  const after = buildBrandCategoryTree({
    brand: { id: 9, name: "Parker", slug: "parker", product_count: 1 },
    categories: categories.map((row) =>
      row.id === 183 ? { ...row, name: "Ball Pens" } : row
    ),
    assignments: [{ brand_id: 9, product_id: 50, category_id: 7717 }],
  });

  assert.equal(flattenBrandCategoryTree(before.categories).some((row) => row.id === 183), true);
  assert.equal(flattenBrandCategoryTree(after.categories).some((row) => row.id === 183), false);
  assert.equal(flattenBrandCategoryTree(after.categories).find((row) => row.id === 7717).name, "Fountain Pen");
  assert.equal(brandCategoryListingUrl("parker", 183), "/brand/parker?category=183");
});
