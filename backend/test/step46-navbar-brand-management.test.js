import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  applyBrandMemberships,
  brandLandingUrl,
  brandMenuChildrenFromRows,
  brandedPensBrandListingUrl,
  findDuplicateBrandMembershipIds,
  inferMenuNavigation,
  isBrandedPenMenu,
  normalizeBrandMemberships,
  normalizeNavigationConfig,
  validateBrandMembershipPayload,
} from "../services/menu-navigation.service.js";
import { isBrandDropdownMenu } from "../services/menu-brand-dropdown.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const catalog = [
  { id: 1, name: "Parker", slug: "parker", logo: "/parker.png", status: "Active" },
  { id: 2, name: "Zebra", slug: "zebra", logo: "/zebra.png", status: "Active" },
  { id: 3, name: "Hidden Ink", slug: "hidden-ink", logo: "/hidden.png", status: "Active" },
];

test("STEP46 uncurated dropdowns keep Brand Master names, logos and A-Z order", () => {
  const children = brandMenuChildrenFromRows(catalog);
  assert.deepEqual(children.map((item) => item.title), ["Hidden Ink", "Parker", "Zebra"]);
  assert.equal(children[1].icon, "/parker.png");
  assert.equal(children[1].url, "/brand/parker");
});

test("STEP46 Branded Pens brand selection opens eligible branded-pen products", () => {
  assert.equal(isBrandedPenMenu({ title: "Branded Pens", url: "/branded-pens" }), true);
  assert.equal(brandedPensBrandListingUrl({ slug: "parker" }), "/branded-pens?brands=parker");
  const [parker] = brandMenuChildrenFromRows(
    [{ id: 1, name: "Parker", slug: "parker", logo: "/parker.png", status: "Active" }],
    { brandedPens: true }
  );
  assert.equal(parker.url, "/branded-pens?brands=parker");
  assert.equal(brandLandingUrl({ slug: "parker", name: "Parker" }, { brandedPens: false }), "/brand/parker");
});

test("STEP46 curated memberships support overrides, hide, manual order and duplicate rejection", () => {
  const memberships = normalizeBrandMemberships([
    { brandId: 2, displayName: "Zebra Pens", logoOverride: "/custom-zebra.png", sortOrder: 10, visible: true },
    { brandId: 1, displayName: "", sortOrder: 20, visible: true },
    { brandId: 3, visible: false, sortOrder: 30 },
    { brandId: 1, displayName: "Duplicate Parker" },
  ]);
  assert.deepEqual(memberships.map((row) => row.brandId), [2, 1, 3]);
  assert.deepEqual(findDuplicateBrandMembershipIds([{ brandId: 1 }, { brandId: 1 }]), [1]);
  assert.equal(
    validateBrandMembershipPayload({ brandMemberships: [{ brandId: 1 }, { brandId: 1 }] }, [1, 2, 3]),
    "Each brand can appear only once in this dropdown"
  );
  assert.equal(
    validateBrandMembershipPayload({ brandMemberships: [{ brandId: 99 }] }, [1, 2, 3]),
    "Brand 99 is not an active Brand Master record"
  );

  const manual = applyBrandMemberships(catalog, memberships, "manual");
  assert.deepEqual(manual.map((brand) => brand.name), ["Zebra Pens", "Parker"]);
  assert.equal(manual[0].logo, "/custom-zebra.png");

  const alphabetical = applyBrandMemberships(catalog, memberships, "alphabetical");
  assert.deepEqual(alphabetical.map((brand) => brand.name), ["Parker", "Zebra Pens"]);
});

test("STEP46 menu navigation config stores independent memberships without a schema migration", () => {
  const brandedPens = normalizeNavigationConfig({
    dropdownDisplay: "brands",
    dataSource: "categories",
    sourceIds: [440],
    brandMemberships: [{ brandId: 1, visible: true }],
    brandMembershipsCurated: true,
  });
  const allBrands = normalizeNavigationConfig({
    dropdownDisplay: "brands",
    dataSource: "catalog",
    brandMemberships: [{ brandId: 2, visible: true }],
    brandMembershipsCurated: true,
  });
  assert.deepEqual(brandedPens.brandMemberships.map((row) => row.brandId), [1]);
  assert.deepEqual(allBrands.brandMemberships.map((row) => row.brandId), [2]);
  const inferred = inferMenuNavigation(
    { id: 10, title: "Shop By Brand", type: "page", url: "/brands", mega_menu: 1 },
    [],
    allBrands
  );
  assert.equal(inferred.brandMembershipsCurated, true);
  assert.equal(isBrandDropdownMenu({ title: "Branded Pens", url: "/branded-pens", dropdown_display: "brands" }), true);

  const service = fs.readFileSync(path.join(root, "services/menu-navigation.service.js"), "utf8");
  const routes = fs.readFileSync(path.join(root, "routes/admin.routes.js"), "utf8");
  assert.match(service, /store_settings/);
  assert.doesNotMatch(service, /ALTER TABLE|CREATE TABLE/);
  assert.match(routes, /\/menus\/:id\/brands/);
});
