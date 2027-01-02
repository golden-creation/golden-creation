import assert from "node:assert/strict";
import test from "node:test";

import {
  isBrandDropdownMenu,
  isLegacyBrokenBrandPenItem,
  removeLegacyBrandPenItems,
} from "../services/menu-brand-dropdown.js";
import { buildMenuTree, menuParentCreatesCycle } from "../services/menu.service.js";

test("brand dropdown uses mega_menu plus /brands destination, not title or position", () => {
  assert.equal(
    isBrandDropdownMenu({ title: "Brands", url: "/brands", mega_menu: 1, type: "page" }),
    true
  );
  assert.equal(
    isBrandDropdownMenu({ title: "Shop By Brand", url: "/brands", mega_menu: true, type: "page" }),
    true
  );
  assert.equal(
    isBrandDropdownMenu({ title: "Shop By Brand", url: "/brands", mega_menu: 0, type: "page" }),
    false
  );
  assert.equal(
    isBrandDropdownMenu({ title: "Branded Pen", url: "/branded-pens", mega_menu: 1, type: "custom" }),
    true
  );
  assert.equal(
    isBrandDropdownMenu({ title: "Branded Pen", url: "/branded-pens", dropdown_display: "direct" }),
    false
  );
  assert.equal(
    isBrandDropdownMenu({ title: "Art & Craft", url: "/writing-essentials?q=Art", mega_menu: 1 }),
    false
  );
});

test("legacy Brand Pen strip keeps Branded Pen and Branded Pens", () => {
  assert.equal(isLegacyBrokenBrandPenItem({ title: "Brand Pen" }), true);
  assert.equal(isLegacyBrokenBrandPenItem({ title: "Branded Pen" }), false);
  assert.equal(isLegacyBrokenBrandPenItem({ title: "Branded Pens" }), false);

  const cleaned = removeLegacyBrandPenItems([
    { id: 1, title: "Branded Pens", url: "/writing-essentials?category=440", children: [] },
    { id: 2, title: "Brand Pen", url: "/writing-essentials?category=440", children: [] },
    { id: 3, title: "Office Stationery", url: "/collections/office", children: [] },
  ]);
  assert.deepEqual(
    cleaned.map((item) => item.title),
    ["Branded Pens", "Office Stationery"]
  );
});

test("menu tree sorts by sort_order from database rows", () => {
  const tree = buildMenuTree([
    { id: 2, title: "Second", parent_id: null, sort_order: 20, visibility: "Visible" },
    { id: 1, title: "First", parent_id: null, sort_order: 10, visibility: "Visible" },
    { id: 3, title: "Third", parent_id: null, sort_order: 30, visibility: "Visible" },
  ]);
  assert.deepEqual(
    tree.map((item) => item.title),
    ["First", "Second", "Third"]
  );
});

test("cycle detection blocks moving a menu under its descendant", () => {
  const rows = [
    { id: 1, parent_id: null },
    { id: 2, parent_id: 1 },
    { id: 3, parent_id: 2 },
  ];
  assert.equal(menuParentCreatesCycle(rows, 1, 3), true);
  assert.equal(menuParentCreatesCycle(rows, 3, 1), false);
});
