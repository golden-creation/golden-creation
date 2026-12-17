import assert from "node:assert/strict";
import test from "node:test";

import {
  isBrandDropdownMenu,
  removeLegacyBrandPenMenuItems,
} from "./menuBrandDropdown.js";

test("frontend brand dropdown config mirrors backend rules", () => {
  assert.equal(isBrandDropdownMenu({ mega_menu: true, url: "/brands", type: "page" }), true);
  assert.equal(isBrandDropdownMenu({ mega_menu: false, url: "/brands", type: "page" }), false);
  assert.equal(isBrandDropdownMenu({ mega_menu: true, url: "/branded-pens", type: "custom" }), false);

  const cleaned = removeLegacyBrandPenMenuItems([
    { title: "Branded Pens", url: "/branded-pens", children: [] },
    { title: "Brand Pen", url: "/writing-essentials?category=440", children: [] },
  ]);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].title, "Branded Pens");
});
