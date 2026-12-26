import assert from "node:assert/strict";
import test from "node:test";

import {
  MEMBERSHIP_MIGRATION_REQUIRED_MESSAGE,
  assertAdditionalCategoriesAvailable,
  categoryMembershipMatchSql,
  resetProductCategoryMembershipProbe,
  setProductCategoryMembershipReady,
  syncProductCategoryMembership,
} from "../services/category-membership.service.js";

test("STEP 41-D1 missing membership table keeps single-category listing SQL", () => {
  setProductCategoryMembershipReady(false);
  const legacy = categoryMembershipMatchSql([183], { ready: false });
  assert.match(legacy.sql, /p\.category_id IN/);
  assert.equal(legacy.sql.includes("product_categories"), false);
});

test("STEP 41-D1 explicit additional categories are rejected when the membership table is absent", () => {
  setProductCategoryMembershipReady(false);
  assert.throws(
    () => assertAdditionalCategoriesAvailable([7712], false),
    (error) => error.statusCode === 409 && error.message === MEMBERSHIP_MIGRATION_REQUIRED_MESSAGE
  );
  assert.deepEqual(assertAdditionalCategoriesAvailable([], false), []);
});

test("STEP 41-D1 membership sync rejects additional categories when the table is absent", async () => {
  resetProductCategoryMembershipProbe();
  const connection = {
    query(sql, values, callback) {
      if (String(sql).includes("information_schema.TABLES")) {
        callback(null, [{ n: 0 }]);
        return;
      }
      callback(new Error(`unexpected query: ${sql}`));
    },
  };
  await assert.rejects(
    () =>
      syncProductCategoryMembership(
        1,
        { primaryCategoryId: 183, additionalCategoryIds: [7712] },
        connection
      ),
    (error) => error.statusCode === 409 && error.message === MEMBERSHIP_MIGRATION_REQUIRED_MESSAGE
  );
});
