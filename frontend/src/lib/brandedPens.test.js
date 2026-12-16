import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyCategoryForBrandedPens,
  filterBrandedPenProducts,
  resolveBrandedPenCategoryMap,
} from "./brandedPens.js";

test("frontend branded pen filter mirrors backend eligibility", () => {
  const map = resolveBrandedPenCategoryMap([
    { id: 1, parent_id: null, name: "Branded Writing Instruments", status: "Active" },
    { id: 2, parent_id: 1, name: "Fountain Pens", status: "Active" },
    { id: 3, parent_id: 1, name: "Notebooks", status: "Active" },
    { id: 4, parent_id: 1, name: "Pen Cartridges", status: "Active" },
    { id: 5, parent_id: 1, name: "Calligraphy Pen", status: "Active" },
  ]);
  assert.deepEqual(map.eligibleCategoryIds, [1, 2, 5]);
  assert.equal(classifyCategoryForBrandedPens({ name: "Rollerball Pens" }).eligible, true);
  assert.equal(classifyCategoryForBrandedPens({ name: "Pen Inks" }).eligible, false);
  assert.equal(classifyCategoryForBrandedPens({ name: "Fountain Pen Nibs" }).eligible, false);

  const filtered = filterBrandedPenProducts(
    [
      { id: 9, categoryId: 2, brandId: 7, brandName: "Pilot", status: "Active" },
      { id: 8, categoryId: 3, brandId: 7, brandName: "Pilot", status: "Active" },
      { id: 7, categoryId: 4, brandId: 7, brandName: "Pilot", status: "Active" },
    ],
    [
      { id: 1, parent_id: null, name: "Branded Writing Instruments", status: "Active" },
      { id: 2, parent_id: 1, name: "Fountain Pens", status: "Active" },
      { id: 3, parent_id: 1, name: "Notebooks", status: "Active" },
      { id: 4, parent_id: 1, name: "Pen Cartridges", status: "Active" },
      { id: 5, parent_id: 1, name: "Calligraphy Pen", status: "Active" },
    ]
  );
  assert.deepEqual(filtered.map((item) => item.id), [9]);
});
