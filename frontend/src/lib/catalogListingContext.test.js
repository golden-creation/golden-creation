import assert from "node:assert/strict";
import test from "node:test";

import {
  brandsWithFacetCounts,
  categoriesWithFacetCounts,
  categoryListingUrl,
  categoryScopeListingUrl,
  clearAllPreservesLanding,
  countClearableFilters,
  resolveCatalogLanding,
  usesCategoryMegaMenu,
  variantFiltersFromSearchParams,
  variantFiltersToQuery,
} from "./catalogListingContext.js";

test("STEP46 Branded Pens brand query stays on the branded-pens listing", () => {
  const landing = resolveCatalogLanding("/branded-pens", new URLSearchParams("brands=parker"), []);
  assert.equal(landing.kind, "branded-pens");
  assert.equal(clearAllPreservesLanding(landing, true), "/branded-pens");
});

test("STEP 41-B brand landing clears back to /brand/:slug", () => {
  const landing = resolveCatalogLanding("/brand/sheaffer", new URLSearchParams("category=183"), []);
  assert.equal(landing.kind, "brand");
  assert.equal(landing.brandSlug, "sheaffer");
  assert.equal(clearAllPreservesLanding(landing), "/brand/sheaffer");
});

test("STEP 41-B7 brand category URL keeps brand landing and Clear All restores it", () => {
  const landing = resolveCatalogLanding("/brand/parker", new URLSearchParams("category=183&color=black"), []);
  assert.equal(landing.kind, "brand");
  assert.equal(landing.brandSlug, "parker");
  assert.equal(landing.basePath, "/brand/parker");
  assert.equal(clearAllPreservesLanding(landing), "/brand/parker");
});

test("STEP 41-B8C scoped brand landing preserves categories query", () => {
  const landing = resolveCatalogLanding("/brand/parker", new URLSearchParams("categories=440,71"), []);
  assert.equal(landing.kind, "brand");
  assert.deepEqual(landing.landingCategoryIds, [440, 71]);
  assert.equal(clearAllPreservesLanding(landing), "/brand/parker?categories=440,71");
});

test("STEP 41-B category landing clears back to /category/:slug", () => {
  const categories = [{ id: 454, slug: "office-stationery", name: "Office Stationery" }];
  const landing = resolveCatalogLanding(
    "/category/office-stationery",
    new URLSearchParams("brands=parker"),
    categories
  );
  assert.equal(landing.kind, "category");
  assert.equal(landing.categoryId, 454);
  assert.equal(clearAllPreservesLanding(landing), "/category/office-stationery");
});

test("STEP 41-B3 multi-category Browse All landing preserves categories query", () => {
  const landing = resolveCatalogLanding(
    "/writing-essentials",
    new URLSearchParams("categories=440,71,3"),
    []
  );
  assert.equal(landing.kind, "category-group");
  assert.deepEqual(landing.landingCategoryIds, [440, 71, 3]);
  assert.equal(clearAllPreservesLanding(landing), "/writing-essentials?categories=440,71,3");
});

test("STEP 41-B clearable filter count ignores landing brand and category", () => {
  const count = countClearableFilters({
    landing: { kind: "brand", brandSlug: "sheaffer" },
    selectedCategory: 183,
    selectedBrands: ["sheaffer", "parker"],
    selectedTags: [],
    selectedVariantFilters: {},
    selectedRatings: [],
    selectedPriceRange: "",
    selectedAvailability: "",
    searchTerm: "",
  });
  assert.equal(count, 2);
});

test("STEP 41-B8E category menus do not open navbar mega dropdowns", () => {
  assert.equal(
    usesCategoryMegaMenu({
      type: "collection",
      linked_category: true,
      children: [{ id: 1, type: "category", title: "Calculator" }],
    }),
    false
  );
  assert.equal(usesCategoryMegaMenu({ mega_menu: true, children: [{ id: 1 }] }), false);
  assert.equal(categoryListingUrl({ id: 429, slug: "art-and-craft" }), "/category/art-and-craft");
  assert.equal(categoryScopeListingUrl([{ id: 440, slug: "branded-pen" }, { id: 71, slug: "pencil" }], [440, 71]), "/writing-essentials?categories=440,71");
});

test("STEP 41-B6 variant query keeps colour, pack and extra options", () => {
  const selected = variantFiltersFromSearchParams(
    new URLSearchParams("color=black&pack_size=10&options=Body%20Color:navy")
  );
  assert.deepEqual(selected.Color, ["black"]);
  assert.deepEqual(selected["Pack Size"], ["10"]);
  assert.deepEqual(selected["Body Color"], ["navy"]);
  assert.deepEqual(variantFiltersToQuery(selected), {
    color: "black",
    pack_size: "10",
    options: "Body Color:navy",
  });
});

test("STEP 41-B facet helpers drop zero-count and unrelated categories", () => {
  const categories = [
    { id: 454, name: "Office Stationery", parent_id: null },
    { id: 1009, name: "Calculator", parent_id: 454 },
    { id: 429, name: "Art & Craft", parent_id: null },
  ];
  const facets = [
    { id: 1009, product_count: 4 },
    { id: 429, product_count: 0 },
  ];
  const scoped = categoriesWithFacetCounts(categories, facets, { landingCategoryId: 454 });
  assert.deepEqual(
    scoped.map((row) => row.name),
    ["Calculator"]
  );
  const grouped = categoriesWithFacetCounts(
    categories,
    [
      { id: 1009, product_count: 4 },
      { id: 429, product_count: 8 },
    ],
    { landingCategoryIds: [454] }
  );
  assert.deepEqual(
    grouped.map((row) => row.name),
    ["Calculator"]
  );
  assert.deepEqual(
    brandsWithFacetCounts([
      { name: "Sheaffer", slug: "sheaffer", product_count: 12 },
      { name: "Empty", slug: "empty", product_count: 0 },
    ]).map((row) => row.slug),
    ["sheaffer"]
  );
});
