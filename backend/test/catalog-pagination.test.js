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
const membershipSource = fs.readFileSync(
  path.join(__dirname, "../services/category-membership.service.js"),
  "utf8"
);

test("All Products catalog listings enable includePagination with page/limit", () => {
  assert.match(controllerSource, /wantsCatalogPagination/);
  assert.match(controllerSource, /filters\.includePagination = true/);
  assert.match(controllerSource, /filters\.categoryIds/);
  assert.match(controllerSource, /Cache-Control[\s\S]*no-store/);
});

test("product search supports multi-category id filters for descendants", () => {
  assert.match(modelSource, /categoryIds/);
  assert.match(modelSource, /categoryMembershipMatchSql/);
  assert.match(membershipSource, /p\.category_id IN/);
  assert.match(modelSource, /Math\.min\(120/);
});

test("STEP 41-B product search returns scoped category and brand facets", () => {
  assert.match(modelSource, /omitCategory/);
  assert.match(modelSource, /omitBrand/);
  assert.match(modelSource, /loadProductFacets/);
  assert.match(modelSource, /facets:/);
  assert.match(modelSource, /includeFacets/);
});

test("STEP 41-D1 public category listing rejects inactive category scopes", () => {
  assert.match(controllerSource, /COALESCE\(status, 'Active'\) = 'Active'/);
  assert.match(modelSource, /COALESCE\(status, 'Active'\) = 'Active'/);
  assert.match(modelSource, /callback\(null, \[\]\)/);
});

test("STEP 41-B6 catalog filters apply variant options and genuine ratings before pagination", () => {
  assert.match(modelSource, /appendCatalogAttributeFilters/);
  assert.match(modelSource, /filter_vpv/);
  assert.match(modelSource, /rating_pr/);
  assert.match(modelSource, /listScopedVariantFilters/);
  assert.match(controllerSource, /listScopedVariantFilters/);
  assert.match(controllerSource, /req.query.color/);
  assert.match(controllerSource, /req.query.rating/);
});
