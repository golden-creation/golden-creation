import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const navbar = readFileSync(new URL("../src/components/Navbar.jsx", import.meta.url), "utf8");

test("the account dropdown is lifted above the category bar only while open", () => {
  const row = navbar.match(/relative \$\{activeHeaderPopup === "account" \? "z-\[(\d+)\]" : "z-\[(\d+)\]"\} px-3 py-3 md:px-8/);
  const bar = navbar.match(/relative z-\[(\d+)\] hidden border-t border-\[#1B332F\] bg-\[#1B332F\]/);
  assert.ok(row && bar);
  assert.ok(Number(row[1]) > Number(bar[1]));
  assert.equal(row[2], "1100");
  assert.equal(bar[1], "3000");
  assert.match(navbar, /id="header-account-menu"\s*className=\{`absolute right-0 top-full z-\[1010\] w-52 pt-2/);
});

test("the account dropdown keeps Profile Dashboard and secure logout", () => {
  const menu = navbar.slice(navbar.indexOf('id="header-account-menu"'), navbar.indexOf("Sign In"));
  assert.match(menu, /onClick=\{\(\) => navigate\("\/profile"\)\}[\s\S]*?Profile Dashboard/);
  assert.match(menu, /logout\(\);\s*navigate\("\/"\);[\s\S]*?Logout/);
  assert.match(navbar, /aria-expanded=\{activeHeaderPopup === "account"\}/);
  assert.match(navbar, /aria-controls="header-account-menu"/);
  assert.match(navbar, /closest\?\.\("\[data-account-menu\]"\)/);
});

test("the existing header layout is unchanged", () => {
  assert.match(navbar, /h-9 max-w-\[210px\] cursor-pointer object-contain md:h-14 md:max-w-none/);
  assert.match(navbar, /relative hidden min-w-\[320px\] max-w-xl flex-1 md:block/);
  assert.match(navbar, /id="mobile-store-menu" className="mx-auto mt-3 flex max-w-7xl flex-col gap-2 rounded-2xl/);
});
