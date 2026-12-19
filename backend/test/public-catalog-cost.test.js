import assert from "node:assert/strict";
import test from "node:test";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  stripConfidentialCostFields,
} from "../services/variant.service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const variantSource = fs.readFileSync(path.join(__dirname, "../services/variant.service.js"), "utf8");
const productController = fs.readFileSync(
  path.join(__dirname, "../controllers/product.fallback.controller.js"),
  "utf8"
);
const commerceSource = fs.readFileSync(path.join(__dirname, "../services/commerce.service.js"), "utf8");

test("STEP 41-B6 public variant rows omit confidential cost fields by default", () => {
  assert.match(variantSource, /includeCost = false/);
  assert.match(variantSource, /stripConfidentialCostFields/);
  assert.match(productController, /includeCost: filters.adminRequest === true/);
  assert.match(productController, /stripConfidentialCostFields/);
});

test("STEP 41-B6 stripConfidentialCostFields removes nested purchase cost keys", () => {
  const cleaned = stripConfidentialCostFields({
    price: 100,
    variants: [{ sku: "A1", price: 100, cost_price: 40, costPrice: 40, purchase_price: 35 }],
  });
  assert.equal(cleaned.price, 100);
  assert.equal(cleaned.variants[0].sku, "A1");
  assert.equal(cleaned.variants[0].cost_price, undefined);
  assert.equal(cleaned.variants[0].costPrice, undefined);
  assert.equal(cleaned.variants[0].purchase_price, undefined);
});

test("STEP 41-B6 checkout still charges selling price and variant or product stock", () => {
  assert.match(commerceSource, /variantId \? product.variant_price : product.price/);
  assert.match(commerceSource, /variantId \? product.variant_stock : product.stock_quantity/);
});
