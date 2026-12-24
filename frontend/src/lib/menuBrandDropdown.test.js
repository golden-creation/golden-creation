import assert from "node:assert/strict";
import test from "node:test";

import {
  isBrandDropdownMenu,
  removeLegacyBrandPenMenuItems,
  resolveStorefrontMenuUrl,
} from "./menuBrandDropdown.js";
import { validateCorporateEnquiryForm } from "./corporateEnquiry.js";

test("frontend brand dropdown config mirrors backend rules", () => {
  assert.equal(isBrandDropdownMenu({ mega_menu: true, url: "/brands", type: "page" }), true);
  assert.equal(isBrandDropdownMenu({ mega_menu: false, url: "/brands", type: "page" }), false);
  assert.equal(isBrandDropdownMenu({ mega_menu: true, url: "/branded-pens", type: "custom" }), true);
  assert.equal(isBrandDropdownMenu({ url: "/branded-pens", dropdown_display: "direct" }), false);

  const cleaned = removeLegacyBrandPenMenuItems([
    { title: "Branded Pens", url: "/branded-pens", children: [] },
    { title: "Brand Pen", url: "/writing-essentials?category=440", children: [] },
  ]);
  assert.equal(cleaned.length, 1);
  assert.equal(cleaned[0].title, "Branded Pens");
});

test("STEP46 Branded Pens brand links keep the branded-pens listing query", () => {
  assert.equal(resolveStorefrontMenuUrl("/branded-pens?brands=parker"), "/branded-pens?brands=parker");
  assert.equal(resolveStorefrontMenuUrl("/brand/parker"), "/brand/parker");
});

test("STEP 39-A Shop Bundles and Corporate Order menu URLs resolve to working pages", () => {
  assert.equal(resolveStorefrontMenuUrl("/bundles"), "/bundles");
  assert.equal(resolveStorefrontMenuUrl("/BundleKits"), "/bundles");
  assert.equal(resolveStorefrontMenuUrl("bundle-kits"), "/bundles");
  assert.equal(resolveStorefrontMenuUrl("/shop-bundles"), "/bundles");
  assert.equal(resolveStorefrontMenuUrl("/corporate-orders"), "/corporate-orders");
  assert.equal(resolveStorefrontMenuUrl("corporate-order"), "/corporate-orders");
  assert.equal(resolveStorefrontMenuUrl(""), "");
});

test("STEP 39-A corporate enquiry validation rejects incomplete forms without submitting", () => {
  const invalid = validateCorporateEnquiryForm({
    companyName: "",
    contactName: "Asha",
    email: "not-an-email",
    phone: "",
  });
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.includes("companyName"));
  assert.ok(invalid.errors.includes("email_format"));
  assert.ok(invalid.errors.includes("phone"));

  const valid = validateCorporateEnquiryForm({
    companyName: "Acme Stationery",
    contactName: "Asha",
    email: "asha@example.com",
    phone: "+91 98765 43210",
    enquiryType: "Corporate Gifting",
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.normalized.companyName, "Acme Stationery");
  assert.equal(valid.normalized.email, "asha@example.com");
});
