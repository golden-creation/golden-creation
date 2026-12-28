import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const navbar = readFileSync(new URL("../src/components/Navbar.jsx", import.meta.url), "utf8");

const headerRow = navbar.match(/<div data-header-row className="([^"]+)"/)?.[1] || "";
const categoryBar = navbar.match(/<div className="(relative z-\[\d+\] hidden border-t border-\[#1B332F\][^"]*)"/)?.[1] || "";
const layer = (classes) => Number(classes.match(/z-\[(\d+)\]/)?.[1] || 0);

test("header dropdowns stack above the category navigation bar", () => {
  assert.ok(headerRow && categoryBar);
  assert.ok(layer(headerRow) > layer(categoryBar));
  assert.doesNotMatch(headerRow, /overflow-(hidden|clip|auto|scroll)/);
  const nav = navbar.match(/<nav ref=\{navRef\} className="([^"]+)"/)?.[1] || "";
  assert.match(nav, /sticky top-0 z-\[1000\]/);
  assert.doesNotMatch(nav, /overflow-/);

  const rowStart = navbar.indexOf("data-header-row");
  const barStart = navbar.indexOf(categoryBar);
  const row = navbar.slice(rowStart, barStart);
  for (const marker of ['id="wishlist"', 'id="cart"', 'id="header-account-menu"', "<SearchResults", 'id="mobile-store-menu"']) {
    assert.ok(row.includes(marker), marker);
  }
});

test("account dropdown keeps its options and secure logout", () => {
  const menu = navbar.slice(navbar.indexOf('id="header-account-menu"'), navbar.indexOf("Sign In"));
  assert.match(menu, /onClick=\{\(\) => navigate\("\/profile"\)\}[\s\S]*?Profile Dashboard/);
  assert.match(menu, /logout\(\);\s*navigate\("\/"\);[\s\S]*?Logout/);
  assert.match(navbar, /currentUser \? "Profile" : "Sign In"/);
});

test("header dropdowns close on outside clicks and support the keyboard", () => {
  assert.match(navbar, /closest\?\.\("\[data-header-popup\]"\)/);
  assert.match(navbar, /data-header-popup="account"/);
  assert.match(navbar, /data-header-popup=\{id\}/);
  assert.match(navbar, /aria-expanded=\{activeHeaderPopup === "account"\}/);
  assert.match(navbar, /aria-controls="header-account-menu"/);
  assert.match(navbar, /event\.key === "Escape"\) \{\s*trigger\.focus\(\);/);
  assert.match(navbar, /event\.key !== "ArrowDown" && event\.key !== "ArrowUp"/);
});
