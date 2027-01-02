import assert from "node:assert/strict";
import test from "node:test";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

import {
  attachPurchaseCost,
  parsePurchaseCost,
  parsePurchaseCostInput,
  requestIncludesPurchaseCost,
} from "../services/purchase-cost.service.js";
import { stripConfidentialCostFields } from "../services/variant.service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

test("STEP 41-B8E purchase cost accepts decimals and legitimate zero", () => {
  assert.deepEqual(parsePurchaseCost(0), { provided: true, value: 0 });
  assert.deepEqual(parsePurchaseCost("0"), { provided: true, value: 0 });
  assert.deepEqual(parsePurchaseCost("19.756"), { provided: true, value: 19.76 });
  assert.deepEqual(parsePurchaseCost(""), { provided: true, value: null });
  assert.equal(parsePurchaseCostInput({}).provided, false);
  assert.equal(parsePurchaseCostInput({ costPrice: 0 }).value, 0);
});

test("STEP 41-B8E purchase cost rejects invalid and negative values", () => {
  assert.throws(() => parsePurchaseCost(-1), /non-negative/);
  assert.throws(() => parsePurchaseCost("abc"), /non-negative/);
});

test("STEP 41-B8E omitted purchase cost is treated as unchanged", () => {
  assert.equal(requestIncludesPurchaseCost({ name: "Pen" }), false);
  assert.equal(requestIncludesPurchaseCost({ costPrice: 0 }), true);
  assert.equal(requestIncludesPurchaseCost({ variants: [{ sku: "A", cost_price: 12 }] }), true);
});

test("STEP 41-B8E admin product payload can attach default variant cost", () => {
  const attached = attachPurchaseCost({ id: 1, price: 100 }, [
    { isDefault: true, costPrice: 0, price: 100 },
  ]);
  assert.equal(attached.costPrice, 0);
  assert.equal(attached.price, 100);
});

test("STEP 41-B8E public payloads still strip attached purchase cost", () => {
  const cleaned = stripConfidentialCostFields(
    attachPurchaseCost({ id: 1, price: 100, variants: [{ costPrice: 22, price: 100 }] }, [
      { costPrice: 22 },
    ])
  );
  assert.equal(cleaned.costPrice, undefined);
  assert.equal(cleaned.cost_price, undefined);
  assert.equal(cleaned.variants[0].costPrice, undefined);
  assert.equal(cleaned.price, 100);
});

test("STEP 41-B8E product writes require admin authorization", () => {
  const routes = fs.readFileSync(path.join(__dirname, "../routes/product.routes.js"), "utf8");
  const saveService = fs.readFileSync(path.join(__dirname, "../services/product-save.service.js"), "utf8");
  assert.match(routes, /requireProductWriteAuth, createProduct/);
  assert.match(routes, /requireProductWriteAuth, updateProduct/);
  assert.match(routes, /requireProductWriteAuth, updateProductVariantDetail/);
  assert.match(saveService, /START TRANSACTION/);
  assert.match(saveService, /ROLLBACK/);
  assert.doesNotMatch(saveService, /DELETE FROM products WHERE id/);
});
