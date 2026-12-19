/**
 * STEP 41-A — category ↔ menu sync helpers (unit).
 */
import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  extractCategoryIdFromMenuUrl,
  resolveMenuCategoryId,
} from "../services/category-menu-sync.service.js";
import {
  mergeCategoryChildren,
  resolveMenuCategoryId as resolveFromMenuService,
} from "../services/menu.service.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("STEP 41-A extracts category ids from listing URLs", () => {
  assert.equal(extractCategoryIdFromMenuUrl("/writing-essentials?category=440"), 440);
  assert.equal(extractCategoryIdFromMenuUrl("/writing-essentials?q=Art&category=429"), 429);
  assert.equal(extractCategoryIdFromMenuUrl("/bundles"), null);
});

test("STEP 41-A resolves category id from linked, URL, or title cover", () => {
  const categories = [
    { id: 440, name: "Branded Pen" },
    { id: 454, name: "Office Stationery" },
  ];
  const byId = new Map(categories.map((row) => [Number(row.id), row]));
  const byName = new Map(categories.map((row) => [row.name.toLowerCase(), row]));

  assert.equal(
    resolveMenuCategoryId({ type: "category", reference_id: 440 }, byId, byName),
    440
  );
  assert.equal(
    resolveMenuCategoryId(
      { type: "custom", url: "/writing-essentials?category=454", title: "Office" },
      byId,
      byName
    ),
    454
  );
  assert.equal(
    resolveMenuCategoryId({ type: "custom", title: "Branded Pen", url: "/branded-pens" }, byId, byName),
    440
  );
  assert.equal(resolveFromMenuService({ title: "Office Stationery" }, categories), 454);
});

test("STEP 41-A wires sync without schema migration and preserves custom nav types", () => {
  const sync = fs.readFileSync(path.join(root, "services/category-menu-sync.service.js"), "utf8");
  const menuController = fs.readFileSync(path.join(root, "controllers/menu.controller.js"), "utf8");
  const navbar = fs.readFileSync(
    path.join(root, "../frontend/src/components/Navbar.jsx"),
    "utf8"
  );
  assert.match(sync, /ensureCategoryMenusSynced/);
  assert.match(sync, /skippedCovered/);
  assert.match(sync, /preservedCustomTitle|titleIsCustom/);
  assert.doesNotMatch(sync, /CREATE TABLE/);
  assert.match(menuController, /ensureCategoryMenusSynced/);
  assert.match(menuController, /mergeCategoryChildren/);
  assert.match(navbar, /menuSupportsDropdown/);
  assert.match(navbar, /item\.children\.length > 0/);
});

test("STEP 41-A merge still skips inactive descendants under URL-covered parents", () => {
  const tree = mergeCategoryChildren(
    [{ id: 2, title: "Computer", type: "category", reference_id: 479, url: "/writing-essentials?category=479", children: [] }],
    [
      { id: 5200, parent_id: 479, name: "Power Banks", status: "Active" },
      { id: 5201, parent_id: 479, name: "Retired", status: "Inactive" },
    ]
  );
  assert.deepEqual(
    tree[0].children.map((item) => item.title),
    ["Power Banks"]
  );
});
