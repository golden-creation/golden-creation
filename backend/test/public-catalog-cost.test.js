import assert from "node:assert/strict";
import test from "node:test";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { stripConfidentialCostFields } from "../services/variant.service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const read = (relativePath) => fs.readFileSync(path.join(__dirname, relativePath), "utf8");

const variantSource = read("../services/variant.service.js");
const productController = read("../controllers/product.fallback.controller.js");
const merchandisingController = read("../controllers/merchandising.controller.js");
const brandController = read("../controllers/brand.controller.js");
const homepageController = read("../controllers/homepage-bestsellers.controller.js");
const categoryController = read("../controllers/category.fallback.controller.js");
const customerController = read("../controllers/customer.controller.js");
const bundleController = read("../controllers/bundle.controller.js");
const commerceSource = read("../services/commerce.service.js");
const adminModules = read("../controllers/admin-modules.controller.js");
const productModel = read("../models/product.model.js");

const COST_KEYS = [
  "cost_price",
  "costPrice",
  "purchase_price",
  "purchasePrice",
  "purchase_cost",
  "purchaseCost",
];

test("STEP 41-D3 public variant rows omit confidential cost fields by default", () => {
  assert.match(variantSource, /includeCost = false/);
  assert.match(variantSource, /stripConfidentialCostFields/);
  assert.match(productController, /includeCost: filters.adminRequest === true/);
  assert.match(productController, /includeCost: isAdmin/);
  assert.match(productController, /stripConfidentialCostFields/);
});

test("STEP 41-D3 stripConfidentialCostFields removes nested purchase cost keys", () => {
  const cleaned = stripConfidentialCostFields({
    price: 100,
    mrp: 120,
    stock_quantity: 8,
    variants: [
      {
        sku: "A1",
        price: 100,
        cost_price: 40,
        costPrice: 40,
        purchase_price: 35,
        purchasePrice: 35,
        purchase_cost: 35,
        purchaseCost: 35,
      },
    ],
  });
  assert.equal(cleaned.price, 100);
  assert.equal(cleaned.mrp, 120);
  assert.equal(cleaned.stock_quantity, 8);
  assert.equal(cleaned.variants[0].sku, "A1");
  assert.equal(cleaned.variants[0].price, 100);
  for (const key of COST_KEYS) {
    assert.equal(cleaned.variants[0][key], undefined);
  }
});

test("STEP 41-D3 public catalog surfaces strip confidential cost fields", () => {
  assert.match(merchandisingController, /stripConfidentialCostFields\(\{ tag: normalizeTag/);
  assert.match(merchandisingController, /stripConfidentialCostFields\(\{ collection, products \}/);
  assert.match(merchandisingController, /stripConfidentialCostFields\(\{\s*tags:/);
  assert.match(merchandisingController, /stripConfidentialCostFields\(\{\s*collections:/);
  assert.match(brandController, /stripConfidentialCostFields/);
  assert.match(homepageController, /getBestsellersPublicConfig[\s\S]*stripConfidentialCostFields\(config\)/);
  assert.match(homepageController, /getAllHomepageSectionsPublicConfig[\s\S]*stripConfidentialCostFields\(payload\)/);
  assert.match(homepageController, /getHomepageSectionPublicConfig[\s\S]*stripConfidentialCostFields\(config\)/);
  assert.match(homepageController, /getAllHomepageImagesPublicConfig[\s\S]*stripConfidentialCostFields\(payload\)/);
  assert.match(categoryController, /stripConfidentialCostFields/);
  assert.match(customerController, /wishlist: stripConfidentialCostFields\(wishlistRows\)/);
  assert.match(bundleController, /stripConfidentialCostFields\(\{\s*bundles,/);
  assert.match(bundleController, /stripConfidentialCostFields\(\{ bundle \}\)/);
});

test("STEP 41-D3 authorized admin product reads keep purchase cost", () => {
  assert.match(productController, /adminRequest/);
  assert.match(productController, /payload.type !== "admin"/);
  assert.match(productController, /filters.adminRequest === true \? results : stripConfidentialCostFields/);
  assert.match(productController, /filters.adminRequest === true \? productWithVariants : stripConfidentialCostFields/);
  assert.match(productController, /getProductVariants\(id, \{ includeCost: isAdmin \}\)/);
  assert.match(productController, /getProductVariants\(id, \{ includeCost: true \}\)/);
  assert.match(variantSource, /includeCost: true/);
  assert.match(adminModules, /purchase_price/);
});

test("STEP 41-D3 checkout still charges selling price and variant or product stock", () => {
  assert.match(commerceSource, /variantId \? product.variant_price : product.price/);
  assert.match(commerceSource, /variantId \? product.variant_stock : product.stock_quantity/);
});

test("STEP 41-D5A security baseline can delete leftover product_categories memberships", () => {
  assert.match(productModel, /DELETE FROM product_categories WHERE product_id = \?/);
  assert.equal(fs.existsSync(path.join(__dirname, "../scripts/product-categories-b8-migration.sql")), false);
});
