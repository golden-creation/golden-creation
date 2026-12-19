import assert from "node:assert/strict";
import test from "node:test";

import {
  categoryMembershipMatchSql,
  normalizeCategoryAssignment,
  rollupCategoryFacetCounts,
  setProductCategoryMembershipReady,
} from "../services/category-membership.service.js";

const categories = [
  { id: 440, name: "Branded Pen", slug: "branded-pen", parent_id: null },
  { id: 183, name: "Ballpoint Pens", slug: "ballpoint-pens", parent_id: 440 },
  { id: 7717, name: "Fountain Pen", slug: "fountain-pen", parent_id: 440 },
  { id: 7712, name: "Gift Item", slug: "gift-item", parent_id: null },
];

test("parent category counts include descendants and stay distinct", () => {
  const rolled = rollupCategoryFacetCounts(categories, [
    { product_id: 1, category_id: 440 },
    { product_id: 2, category_id: 183 },
    { product_id: 3, category_id: 183 },
    { product_id: 3, category_id: 440 },
    { product_id: 4, category_id: 7717 },
    { product_id: 5, category_id: 7712 },
  ]);
  const byId = Object.fromEntries(rolled.map((row) => [row.id, row.product_count]));
  assert.equal(byId[183], 2);
  assert.equal(byId[440], 4);
  assert.equal(byId[7712], 1);
});

test("additional category assignment drops duplicates and the primary category", () => {
  assert.deepEqual(
    normalizeCategoryAssignment({
      primaryCategoryId: 183,
      additionalCategoryIds: [183, 7712, 7712, "440"],
    }),
    { primaryCategoryId: 183, additionalCategoryIds: [7712, 440] }
  );
});

test("category match SQL stays backward compatible until membership table is ready", () => {
  setProductCategoryMembershipReady(false);
  const legacy = categoryMembershipMatchSql([440, 183], { ready: false });
  assert.match(legacy.sql, /p\.category_id IN/);
  assert.equal(legacy.sql.includes("product_categories"), false);
  const membership = categoryMembershipMatchSql([440, 183], { ready: true });
  assert.match(membership.sql, /EXISTS/);
  assert.match(membership.sql, /product_categories/);
  assert.deepEqual(membership.values, [440, 183, 440, 183]);
});
