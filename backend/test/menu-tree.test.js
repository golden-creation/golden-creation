import assert from "node:assert/strict";
import test from "node:test";

import db from "../config/db.js";
import { buildMenuTree, menuParentCreatesCycle, mergeCategoryChildren } from "../services/menu.service.js";

test.after(() => new Promise((resolve, reject) => {
  db.end((error) => (error ? reject(error) : resolve()));
}));

test("menu tree nests children and sorts siblings", () => {
  const tree = buildMenuTree([
    { id: 2, title: "Zebra", parent_id: null, sort_order: 2, mega_menu: 0 },
    { id: 1, title: "Alpha", parent_id: null, sort_order: 1, mega_menu: 0 },
    { id: 3, title: "Child", parent_id: 1, sort_order: 1, mega_menu: 0 },
  ]);

  assert.deepEqual(tree.map((item) => item.title), ["Alpha", "Zebra"]);
  assert.equal(tree[0].children[0].title, "Child");
  assert.equal(tree[0].children[0].children.length, 0);
});

test("menu parent cycle is rejected and a valid parent is allowed", () => {
  const rows = [
    { id: 1, parent_id: null },
    { id: 2, parent_id: 1 },
    { id: 3, parent_id: 2 },
  ];

  assert.equal(menuParentCreatesCycle(rows, 1, 3), true);
  assert.equal(menuParentCreatesCycle(rows, 3, 1), false);
  assert.equal(menuParentCreatesCycle(rows, 2, 2), true);
});

test("a hidden parent keeps its children out of the public menu", () => {
  const tree = buildMenuTree(
    [{ id: 4, title: "Orphan", parent_id: 9, sort_order: 1, mega_menu: 0 }],
    { promoteOrphans: false }
  );
  assert.equal(tree.length, 0);
});

test("category children merge with manual links and skip inactive duplicates", () => {
  const tree = mergeCategoryChildren(
    [{ id: 1, title: "Writing", type: "category", reference_id: 10, children: [
      { id: 2, title: "Pens", type: "custom", reference_id: 11, url: "/writing-essentials?category=11", children: [] },
    ] }],
    [
      { id: 11, parent_id: 10, name: "Pens", status: "Active" },
      { id: 12, parent_id: 10, name: "Paper", status: "Active" },
      { id: 13, parent_id: 12, name: "Notebooks", status: "Active" },
      { id: 14, parent_id: 10, name: "Hidden", status: "Inactive" },
    ]
  );
  assert.deepEqual(tree[0].children.map((item) => item.title), ["Pens", "Paper"]);
  assert.equal(tree[0].children[1].children[0].title, "Notebooks");
});

test("STEP 41-A merges children for title-covered custom menus without converting them", () => {
  const tree = mergeCategoryChildren(
    [
      {
        id: 9,
        title: "Office Stationery",
        type: "custom",
        url: "/writing-essentials?q=Office",
        children: [],
      },
    ],
    [
      { id: 454, parent_id: null, name: "Office Stationery", status: "Active" },
      { id: 1009, parent_id: 454, name: "Calculator", status: "Active" },
      { id: 550, parent_id: 454, name: "Marker", status: "Inactive" },
    ]
  );
  assert.equal(tree[0].type, "custom");
  assert.equal(tree[0].linked_category, true);
  assert.deepEqual(
    tree[0].children.map((item) => item.title),
    ["Calculator"]
  );
});
