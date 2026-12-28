import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCategoryTrail,
  loadProductCategoryTrail,
  productBreadcrumbItems,
  selectBreadcrumbCategoryId,
} from "../services/product-breadcrumb.js";
import { splitJoinedImageUrls } from "../services/product-image-refs.js";

test("pipe-joined image URLs are split into separate references", () => {
  assert.deepEqual(splitJoinedImageUrls("https://a.test/1.png%20|%20https://a.test/2.png"), ["https://a.test/1.png", "https://a.test/2.png"]);
  assert.deepEqual(splitJoinedImageUrls("https://a.test/1.png | https://a.test/2.png"), ["https://a.test/1.png", "https://a.test/2.png"]);
  assert.deepEqual(splitJoinedImageUrls("https://a.test/1.png?x=a|b"), ["https://a.test/1.png?x=a|b"]);
  assert.deepEqual(splitJoinedImageUrls("/images/1.png"), ["/images/1.png"]);
});

const categories = [
  { id: 1, name: "Office Stationery", slug: "office-stationery", parent_id: null, status: "Active" },
  { id: 2, name: "Files", slug: "files", parent_id: 1, status: "Active" },
  { id: 3, name: "Box Files", slug: "box-files", parent_id: 2, status: "Active" },
  { id: 4, name: "Hidden", slug: "hidden", parent_id: 1, status: "Inactive" },
  { id: 5, name: "Clips", slug: "clips", parent_id: 4, status: "Active" },
  { id: 6, name: "Orphan", slug: "", parent_id: 99, status: "Active" },
  { id: 7, name: "Loop A", slug: "loop-a", parent_id: 8 },
  { id: 8, name: "Loop B", slug: "loop-b", parent_id: 7 },
];

test("nested category trail runs from root to leaf with category routes", () => {
  const trail = buildCategoryTrail(categories, 3);
  assert.deepEqual(trail.map((item) => item.name), ["Office Stationery", "Files", "Box Files"]);
  assert.deepEqual(trail.map((item) => item.path), ["/category/office-stationery", "/category/files", "/category/box-files"]);
});

test("direct parent assignment and missing levels are handled", () => {
  assert.deepEqual(buildCategoryTrail(categories, 1).map((item) => item.name), ["Office Stationery"]);
  assert.deepEqual(buildCategoryTrail(categories, 5).map((item) => item.name), ["Office Stationery", "Clips"]);
  assert.deepEqual(buildCategoryTrail(categories, 6), [{ id: 6, name: "Orphan", slug: "", path: "/writing-essentials?category=6" }]);
  assert.deepEqual(buildCategoryTrail(categories, 0), []);
  assert.equal(buildCategoryTrail(categories, 7).length, 2);
});

test("multiple category assignments use the primary category deterministically", () => {
  const memberships = [{ id: 5 }, { id: 2, is_primary: true }, { id: 3 }];
  assert.equal(selectBreadcrumbCategoryId(3, memberships), 3);
  assert.equal(selectBreadcrumbCategoryId(null, memberships), 2);
  assert.equal(selectBreadcrumbCategoryId(null, [{ id: 9 }, { id: 4 }]), 4);
});

test("SEO breadcrumb items follow the loaded trail", async () => {
  const query = async (_sql, [id]) => categories.filter((row) => row.id === id);
  const trail = await loadProductCategoryTrail(query, { categoryId: 2 });
  assert.deepEqual(productBreadcrumbItems({ trail, productName: "Lever File", productPath: "/product/lever-file" }), [
    { name: "Home", path: "/" },
    { name: "Office Stationery", path: "/category/office-stationery" },
    { name: "Files", path: "/category/files" },
    { name: "Lever File", path: "/product/lever-file" },
  ]);
  assert.deepEqual(productBreadcrumbItems({ trail: [], productName: "Loose", productPath: "/product/loose" }).map((item) => item.name), ["Home", "Loose"]);
});
