import assert from "node:assert/strict";
import test from "node:test";

import {
  appendUniqueBrands,
  brandCategoryListingUrl,
  brandMenuChildren,
  brandedPensBrandListingUrl,
  brandsForMenu,
  hasAnotherBrandPage,
} from "./brandCatalog.js";

test("brand pages keep names after the first 100 and drop duplicates", () => {
  const firstPage = Array.from({ length: 100 }, (_, index) => ({
    id: index + 1,
    name: `Brand ${String(index).padStart(3, "0")}`,
    slug: `brand-${index}`,
    status: "Active",
  }));
  firstPage[99] = { id: 100, name: "TVS", slug: "tvs", status: "Active" };

  const secondPage = [
    { id: 100, name: "TVS", slug: "tvs", status: "Active" },
    { id: 101, name: "Uniball", slug: "uniball", status: "Active" },
    { id: 108, name: "Zoook", slug: "zoook", status: "Active" },
    { id: 109, name: "Hidden", slug: "hidden", status: "Inactive" },
  ];

  assert.equal(hasAnotherBrandPage({ total: 108, page: 1, limit: 100 }, firstPage.length), true);

  const merged = appendUniqueBrands(firstPage, secondPage);
  assert.equal(merged.added, 3);
  assert.equal(merged.brands.length, 103);
  assert.equal(hasAnotherBrandPage({ total: 108, page: 2, limit: 100 }, merged.brands.length), true);
  assert.equal(hasAnotherBrandPage({ total: merged.brands.length, page: 2, limit: 100 }, merged.brands.length), false);

  const menu = brandMenuChildren(merged.brands);
  assert.equal(menu.some((item) => item.title === "Zoook"), true);
  assert.equal(menu.some((item) => item.title === "Uniball"), true);
  assert.equal(menu.some((item) => item.title === "Hidden"), false);
  assert.equal(menu.filter((item) => item.title === "TVS").length, 1);
  assert.equal(menu.at(-1).title, "Zoook");
  assert.equal(menu.find((item) => item.title === "Zoook").url, "/brand/zoook");
});

test("menu brands stay alphabetical when pages arrive out of order", () => {
  const brands = brandsForMenu([
    { id: 2, name: "zebra", slug: "zebra", status: "Active" },
    { id: 1, name: "Apsara", slug: "apsara", status: "Active" },
    { id: 3, name: "3M", slug: "3m", status: "Active" },
  ]);

  assert.deepEqual(
    brands.map((brand) => brand.name),
    ["3M", "Apsara", "zebra"]
  );
});

test("more than 200 brands stay in the menu and numeric names sort before letters", () => {
  const brands = Array.from({ length: 210 }, (_, index) => ({
    id: index + 1,
    name: `Brand ${index + 1}`,
    slug: `brand-${index + 1}`,
    status: "Active",
  }));
  brands.push(
    { id: 901, name: "10", slug: "10", status: "Active" },
    { id: 902, name: "3M", slug: "3m", status: "Active" },
    { id: 903, name: "3M", slug: "3m-copy", status: "Active" }
  );
  const first = brands.slice(0, 100);
  const second = brands.slice(100, 200);
  const third = brands.slice(200);
  assert.equal(hasAnotherBrandPage({ total: brands.length, page: 1, limit: 100 }, first.length), true);
  const merged = appendUniqueBrands(appendUniqueBrands(first, second).brands, third);
  assert.equal(merged.brands.length, brands.length);
  const menu = brandsForMenu(merged.brands);
  assert.equal(menu.length, brands.length);
  assert.equal(menu.some((item) => item.name === "Brand 210"), true);
  const names = menu.map((item) => item.name);
  assert.ok(names.indexOf("3M") < names.indexOf("10"));
  assert.equal(names.filter((name) => name === "3M").length, 2);
});

test("a brand without a slug still links to its collection filter", () => {
  const [item] = brandMenuChildren([{ id: 4, name: "Camlin", status: "Active" }]);
  assert.equal(item.url, "/writing-essentials?brands=Camlin");
});

test("STEP46 Branded Pens menu children open branded-pen listings for that brand", () => {
  const [parker] = brandMenuChildren(
    [{ id: 2, name: "Parker", slug: "parker", status: "Active", logo: "/parker.png" }],
    { brandedPens: true }
  );
  assert.equal(parker.url, "/branded-pens?brands=parker");
  assert.equal(brandedPensBrandListingUrl({ slug: "parker" }), "/branded-pens?brands=parker");
  const [allBrands] = brandMenuChildren([{ id: 2, name: "Parker", slug: "parker", status: "Active" }]);
  assert.equal(allBrands.url, "/brand/parker");
});

test("STEP 41-B8E brand menus stay A-Z without expansion arrows", () => {
  const menu = brandMenuChildren([
    { id: 2, name: "Parker", slug: "parker", status: "Active", logo: "/parker.png" },
    { id: 1, name: "Camlin", slug: "camlin", status: "Active" },
  ]);
  assert.deepEqual(
    menu.map((item) => item.title),
    ["Camlin", "Parker"]
  );
  assert.equal(menu[1].url, "/brand/parker");
  assert.equal(menu[1].icon, "/parker.png");
  assert.equal(menu[1].expandable, false);
  assert.equal(brandCategoryListingUrl("parker", 183), "/brand/parker?category=183");
});
