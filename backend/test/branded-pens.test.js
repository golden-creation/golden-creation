import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyCategoryForBrandedPens,
  filterBrandedPenProducts,
  resolveBrandedPenCategoryMap,
} from "../services/branded-pens.js";

test("branded pen categories include writing instruments and pen types", () => {
  const fountain = classifyCategoryForBrandedPens({ name: "Fountain Pens" });
  assert.equal(fountain.eligible, true);
  assert.equal(fountain.penType, "Fountain");

  const branded = classifyCategoryForBrandedPens({ name: "Branded Writing Instruments" });
  assert.equal(branded.eligible, true);

  const gel = classifyCategoryForBrandedPens({ name: "Gel Pens" });
  assert.equal(gel.eligible, true);
  assert.equal(gel.penType, "Gel");
});

test("branded pen categories exclude pencils notebooks refills cartridges nibs inks and accessories", () => {
  assert.equal(classifyCategoryForBrandedPens({ name: "Pencils" }).eligible, false);
  assert.equal(classifyCategoryForBrandedPens({ name: "Sketch Notebook A4" }).eligible, false);
  assert.equal(classifyCategoryForBrandedPens({ name: "Ink Bottle" }).eligible, false);
  assert.equal(classifyCategoryForBrandedPens({ name: "Pen Refills" }).eligible, false);
  assert.equal(classifyCategoryForBrandedPens({ name: "Pen Cartridges" }).eligible, false);
  assert.equal(classifyCategoryForBrandedPens({ name: "Pen Inks" }).eligible, false);
  assert.equal(classifyCategoryForBrandedPens({ name: "Fountain Pen Nibs" }).eligible, false);
  assert.equal(classifyCategoryForBrandedPens({ name: "Screen Cleaning Gel" }).eligible, false);
});

test("calligraphy pens are included while markers stay ambiguous", () => {
  const calligraphy = classifyCategoryForBrandedPens({ name: "Calligraphy Pen" });
  assert.equal(calligraphy.eligible, true);
  assert.equal(calligraphy.penType, "Calligraphy");

  const marker = classifyCategoryForBrandedPens({ name: "Markers" });
  assert.equal(marker.eligible, false);
  assert.equal(marker.ambiguous, true);
});

test("descendant inheritance keeps excluded children out under a pen parent", () => {
  const map = resolveBrandedPenCategoryMap([
    { id: 10, parent_id: null, name: "Branded Writing Instruments", status: "Active" },
    { id: 11, parent_id: 10, name: "Ballpoint Pens", status: "Active" },
    { id: 12, parent_id: 10, name: "Pencil Lead", status: "Active" },
    { id: 13, parent_id: 10, name: "Markers", status: "Active" },
    { id: 14, parent_id: null, name: "Notebooks", status: "Active" },
    { id: 15, parent_id: 10, name: "Pen Cartridges", status: "Active" },
    { id: 16, parent_id: 10, name: "Fountain Pen Nibs", status: "Active" },
    { id: 17, parent_id: 10, name: "Calligraphy Pen", status: "Active" },
  ]);

  assert.deepEqual(map.eligibleCategoryIds, [10, 11, 17]);
  assert.equal(map.ambiguousCategories.some((row) => row.id === 13), true);
  assert.equal(map.eligibleCategoryIds.includes(12), false);
  assert.equal(map.eligibleCategoryIds.includes(14), false);
  assert.equal(map.eligibleCategoryIds.includes(15), false);
  assert.equal(map.eligibleCategoryIds.includes(16), false);
});

test("branded pen products require brand relationship and eligible category", () => {
  const categories = [
    { id: 10, parent_id: null, name: "Branded Writing Instruments", status: "Active" },
    { id: 11, parent_id: 10, name: "Gel Pens", status: "Active" },
    { id: 20, parent_id: null, name: "Notebooks", status: "Active" },
  ];

  const products = [
    { id: 1, name: "Uniball Eye", categoryId: 11, brandId: 5, brandName: "Uniball", status: "Active" },
    { id: 2, name: "House Pen", categoryId: 11, brandName: "Golden Creation", status: "Active" },
    { id: 3, name: "Branded Notebook", categoryId: 20, brandId: 5, brandName: "Uniball", status: "Active" },
    { id: 4, name: "Inactive Pen", categoryId: 11, brandId: 5, brandName: "Uniball", status: "Inactive" },
    { id: 1, name: "Duplicate", categoryId: 11, brandId: 5, brandName: "Uniball", status: "Active" },
  ];

  const filtered = filterBrandedPenProducts(products, categories);
  assert.deepEqual(filtered.map((item) => item.id), [1]);
});
