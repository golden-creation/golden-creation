import assert from "node:assert/strict";
import test from "node:test";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const controllerSource = fs.readFileSync(
  path.join(__dirname, "../controllers/product.fallback.controller.js"),
  "utf8"
);
const modelSource = fs.readFileSync(path.join(__dirname, "../models/product.model.js"), "utf8");

test("All Products catalog listings enable includePagination with page/limit", () => {
  assert.match(controllerSource, /wantsCatalogPagination/);
  assert.match(controllerSource, /filters\.includePagination = true/);
  assert.match(controllerSource, /filters\.categoryIds/);
  assert.match(controllerSource, /Cache-Control[\s\S]*no-store/);
});

test("product search supports multi-category id filters for descendants", () => {
  assert.match(modelSource, /categoryIds/);
  assert.match(modelSource, /p\.category_id IN/);
  assert.match(modelSource, /Math\.min\(120/);
});
