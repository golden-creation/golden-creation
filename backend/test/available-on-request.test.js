import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  listingWebsiteStock,
  storefrontAvailability,
  validateProductRequestInput,
} from "../services/available-on-request.service.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function read(relative) {
  return fs.readFileSync(path.join(root, relative), "utf8");
}

test("listing stock uses active variant sum when variants exist", () => {
  assert.equal(
    listingWebsiteStock({
      stock_quantity: 9,
      variants: [
        { stock: 2, status: "Active", visibility: "Visible" },
        { stock: 0, status: "Active", visibility: "Visible" },
        { stock: 8, status: "Inactive", visibility: "Visible" },
      ],
    }),
    2
  );
  assert.equal(listingWebsiteStock({ stock_quantity: 0, variant_count: 2, variant_stock: 0 }), 0);
  assert.equal(listingWebsiteStock({ stock_quantity: 4 }), 4);
});

test("listing stock follows website rules for Hidden-only, mixed, and no-variant products", () => {
  assert.equal(
    listingWebsiteStock({
      stock_quantity: 1,
      variant_count: 1,
      variant_stock: 0,
      visible_variant_count: 0,
    }),
    1
  );
  assert.equal(
    listingWebsiteStock({
      stock_quantity: 1,
      variants: [{ stock: 1, status: "Active", visibility: "Hidden" }],
    }),
    1
  );
  assert.equal(
    listingWebsiteStock({
      stock_quantity: 9,
      variant_count: 3,
      variant_stock: 2,
      visible_variant_count: 2,
      variants: [
        { stock: 2, status: "Active", visibility: "Visible" },
        { stock: 0, status: "Active", visibility: "Visible" },
        { stock: 8, status: "Active", visibility: "Hidden" },
      ],
    }),
    2
  );
  assert.equal(
    listingWebsiteStock({
      stock_quantity: 9,
      variant_count: 2,
      variant_stock: 0,
      visible_variant_count: 2,
    }),
    0
  );
  assert.equal(listingWebsiteStock({ stock_quantity: 4, variant_count: 0, visible_variant_count: 0 }), 4);
  assert.equal(
    storefrontAvailability({
      stock: listingWebsiteStock({ stock_quantity: 1, variant_count: 1, variant_stock: 0, visible_variant_count: 0 }),
      availableOnRequest: false,
    }),
    "in_stock"
  );
  assert.equal(
    storefrontAvailability({
      stock: listingWebsiteStock({ stock_quantity: 0, variant_count: 1, variant_stock: 0, visible_variant_count: 0 }),
      availableOnRequest: false,
    }),
    "out_of_stock"
  );
  assert.equal(
    storefrontAvailability({
      stock: listingWebsiteStock({ stock_quantity: 0, variant_count: 1, variant_stock: 0, visible_variant_count: 0 }),
      availableOnRequest: true,
    }),
    "available_on_request"
  );
});

test("storefront availability follows stock then admin toggle", () => {
  assert.equal(storefrontAvailability({ stock: 3, availableOnRequest: true }), "in_stock");
  assert.equal(storefrontAvailability({ stock: 0, availableOnRequest: false }), "out_of_stock");
  assert.equal(storefrontAvailability({ stock: 0, availableOnRequest: true }), "available_on_request");
});

test("product request input rejects honeypot and invalid customer fields", () => {
  assert.equal(validateProductRequestInput({ companyWebsite: "spam", customerName: "Asha", mobile: "9876543210", email: "asha@example.com", quantity: 1 }).ok, false);
  assert.equal(validateProductRequestInput({ customerName: "A", mobile: "9876543210", email: "asha@example.com", quantity: 1 }).ok, false);
  assert.equal(validateProductRequestInput({ customerName: "Asha", mobile: "123", email: "asha@example.com", quantity: 1 }).ok, false);
  assert.equal(validateProductRequestInput({ customerName: "Asha", mobile: "9876543210", email: "bad", quantity: 1 }).ok, false);
  assert.equal(validateProductRequestInput({ customerName: "Asha", mobile: "9876543210", email: "asha@example.com", quantity: 0 }).ok, false);
  const valid = validateProductRequestInput({
    customerName: "Asha Rao",
    mobile: "9876543210",
    email: "Asha@Example.com",
    quantity: 2,
    remarks: "Need for office",
  });
  assert.equal(valid.ok, true);
  assert.equal(valid.value.email, "asha@example.com");
});

test("schema defaults Available on Request off and keeps the migration isolated", () => {
  const schema = read("scripts/ensure-admin-modules-schema.js");
  const sql = read("scripts/available-on-request-migration.sql");
  const apply = read("scripts/apply-available-on-request-isolated-migration.js");
  const model = read("models/product.model.js");
  const homepage = read("services/homepage-sections.service.js");
  const brand = read("controllers/brand.controller.js");
  const merchandising = read("services/merchandising.service.js");
  const catalog = read("controllers/expansion.controller.js");
  const routes = read("routes/product-request.routes.js");
  const recaptcha = read("services/recaptcha.service.js");
  assert.match(schema, /available_on_request TINYINT\(1\) NOT NULL DEFAULT 0/);
  assert.match(routes, /requireRecaptcha\("product_request"/);
  assert.match(recaptcha, /RECAPTCHA_SECRET_KEY/);
  assert.match(recaptcha, /if \(!secret\)/);
  assert.match(catalog, /stockStatus === "zero_website_stock"/);
  assert.match(model, /visible_variant_count/);
  assert.match(homepage, /visible_variant_count/);
  assert.match(brand, /visible_variant_count/);
  assert.match(merchandising, /visible_variant_count/);
  assert.match(catalog, /websiteListingStockExpression/);
  assert.match(catalog, /visibility <> 'Hidden'/);
  assert.match(catalog, /ELSE COALESCE\(p\.stock_quantity, 0\)/);
  assert.match(catalog, /listing_website_stock/);
  assert.match(catalog, /COALESCE\(p\.stock_quantity, 0\) AS website_stock/);
  const products = fs.readFileSync(path.join(root, "../saas-panel/src/pages/ProductManagement.jsx"), "utf8");
  assert.match(products, /listingWebsiteStock/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS product_requests/);
  assert.match(sql, /DEFAULT 0/);
  assert.match(apply, /goldencreation_db/);
  assert.match(apply, /goldencreation_local/);
  assert.match(apply, /endsWith\("_itest"\)/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS product_requests/);
  assert.match(sql, /COLUMN_NAME = 'available_on_request'/);
  assert.match(model, /available_on_request=COALESCE\(\?, available_on_request\)/);
});

test("request submit does not write stock, orders, or payments", () => {
  const controller = read("controllers/product-request.controller.js");
  assert.match(controller, /INSERT INTO product_requests/);
  assert.doesNotMatch(controller, /UPDATE products SET stock/);
  assert.doesNotMatch(controller, /INSERT INTO orders/);
  assert.doesNotMatch(controller, /razorpay/i);
  assert.match(controller, /This is not a reservation or order/);
});

test("storefront and admin surfaces wire Available on Request", () => {
  const home = fs.readFileSync(path.join(root, "../frontend/src/pages/ConnectedHome.jsx"), "utf8");
  const listing = fs.readFileSync(path.join(root, "../frontend/src/pages/WritingEssentials.jsx"), "utf8");
  const collection = fs.readFileSync(path.join(root, "../frontend/src/pages/CollectionDetail.jsx"), "utf8");
  const detail = fs.readFileSync(path.join(root, "../frontend/src/pages/ConnectedProductDetail.jsx"), "utf8");
  const add = fs.readFileSync(path.join(root, "../saas-panel/src/pages/AddProduct.jsx"), "utf8");
  const edit = fs.readFileSync(path.join(root, "../saas-panel/src/pages/AddEditProduct.jsx"), "utf8");
  const products = fs.readFileSync(path.join(root, "../saas-panel/src/pages/ProductManagement.jsx"), "utf8");
  const enquiries = fs.readFileSync(path.join(root, "../saas-panel/src/pages/EnquiryManagement.jsx"), "utf8");
  assert.match(home, /ProductRequestActions/);
  assert.match(listing, /ProductRequestActions/);
  assert.match(collection, /ProductRequestActions/);
  assert.match(detail, /Request Product/);
  assert.match(detail, /productAvailability\(product, currentStock\)/);
  assert.match(add, /Available on Request/);
  assert.match(edit, /available_on_request: availableOnRequest/);
  assert.match(products, /Zero Website Stock/);
  assert.match(products, /Enable Request Selected/);
  assert.match(enquiries, /Product Requests/);
  assert.match(enquiries, /Arranging/);
});
