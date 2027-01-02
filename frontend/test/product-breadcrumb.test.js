import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { productBreadcrumbItems, productBreadcrumbSchema } from "../src/lib/productBreadcrumb.js";

test("visible breadcrumbs and BreadcrumbList share the category hierarchy", () => {
  const trail = [
    { id: 1, name: "Art", slug: "art", path: "/category/art" },
    { id: 2, name: "Paints", slug: "paints", path: "/category/paints" },
  ];
  const visible = productBreadcrumbItems({ name: "Acrylic Set", categoryTrail: trail }, "/product/acrylic-set");
  assert.deepEqual(visible.map((item) => item.name), ["Home", "Art", "Paints", "Acrylic Set"]);
  assert.equal(visible.at(-1).current, true);
  const schema = productBreadcrumbSchema(visible, "https://goldencreation.in/");
  assert.deepEqual(schema.itemListElement.map((item) => item.name), visible.map((item) => item.name));
  assert.deepEqual(schema.itemListElement.map((item) => item.item), [
    "https://goldencreation.in/",
    "https://goldencreation.in/category/art",
    "https://goldencreation.in/category/paints",
    "https://goldencreation.in/product/acrylic-set",
  ]);
});

test("products without a category skip the category level", () => {
  assert.deepEqual(productBreadcrumbItems({ name: "Pen", categoryName: "Stationery" }, "/product/pen").map((item) => item.name), ["Home", "Pen"]);
  const page = fs.readFileSync(new URL("../src/pages/ConnectedProductDetail.jsx", import.meta.url), "utf8");
  assert.doesNotMatch(page, /Writing Essentials/);
});
