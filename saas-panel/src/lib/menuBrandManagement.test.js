import assert from "node:assert/strict";
import test from "node:test";

import {
  addBrandMembership,
  filterBrandChoices,
  hasDuplicateBrandMembership,
  moveBrandMembership,
  removeBrandMembership,
  sortMembershipsForDisplay,
  updateBrandMembership,
} from "./menuBrandManagement.js";

const parker = { id: 1, name: "Parker", slug: "parker", logo: "/parker.png" };
const zebra = { id: 2, name: "Zebra", slug: "zebra" };

test("STEP46 adding a brand rejects duplicates and keeps other memberships", () => {
  const first = addBrandMembership([], parker);
  assert.equal(first.added, true);
  const duplicate = addBrandMembership(first.memberships, parker);
  assert.equal(duplicate.added, false);
  assert.equal(hasDuplicateBrandMembership(first.memberships, 1), true);
  const second = addBrandMembership(first.memberships, zebra);
  assert.equal(second.memberships.length, 2);
});

test("STEP46 removing a brand is menu-local and search skips selected brands", () => {
  const memberships = addBrandMembership(addBrandMembership([], parker).memberships, zebra).memberships;
  const remaining = removeBrandMembership(memberships, 1);
  assert.deepEqual(remaining.map((row) => row.brandId), [2]);
  assert.deepEqual(
    filterBrandChoices([parker, zebra], "par", remaining).map((brand) => brand.id),
    [1]
  );
});

test("STEP46 manual order and display-name edits stay independent of Brand Master names", () => {
  let memberships = addBrandMembership(addBrandMembership([], parker).memberships, zebra).memberships;
  memberships = updateBrandMembership(memberships, 1, { displayName: "Parker Pens", visible: false });
  memberships = moveBrandMembership(memberships, 2, "up");
  assert.equal(memberships[0].brandId, 2);
  assert.equal(sortMembershipsForDisplay(memberships, "alphabetical")[0].displayName, "Parker Pens");
  assert.equal(memberships.find((row) => row.brandId === 1).visible, false);
});
