import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { configuredJwtSecret } from "../config/runtime-safety.js";
import { parseProductReviewRating } from "../controllers/review.controller.js";
import { createMemoryStockStore, writePhysicalStock } from "../services/inventory-stock-write.js";

test("review ratings must be integer values from 1 to 5", () => {
  for (const value of ["nope", 0, -4, 1.5, 9, null, undefined]) {
    assert.equal(parseProductReviewRating(value), null);
  }
  for (const value of [1, "2", 5]) {
    assert.equal(parseProductReviewRating(value), Number(value));
  }
});

test("production JWT secrets cannot fall back to the development secret", () => {
  assert.throws(
    () => configuredJwtSecret({ NODE_ENV: "production" }, ["CUSTOMER_JWT_SECRET", "JWT_SECRET"]),
    /CUSTOMER_JWT_SECRET or JWT_SECRET is required in production/
  );
  assert.equal(configuredJwtSecret({ NODE_ENV: "development" }, "JWT_SECRET"), "local_dev_secret_change_before_deploy");
  assert.equal(configuredJwtSecret({ NODE_ENV: "production", JWT_SECRET: "live-secret" }, "JWT_SECRET"), "live-secret");
});

test("ledger metadata errors fail closed before physical stock or audit writes", async () => {
  const previousDbName = process.env.DB_NAME;
  delete process.env.DB_NAME;
  const store = createMemoryStockStore({
    products: [{ id: 1, reorder_level: 0 }],
    stock: [{ productId: 1, bucket: "shop", stock_on_hand: 5, reorder_level: 0 }],
  });
  const query = async (sql, values = []) => {
    if (/information_schema/i.test(String(sql))) throw new Error("metadata down");
    return store.query(sql, values);
  };
  try {
    await assert.rejects(
      () => writePhysicalStock(query, {
        productId: 1,
        bucket: "shop",
        mode: "increase",
        quantity: 1,
        uom: "Pcs.",
        requestId: "ledger-fail-closed",
        reason: "ledger fail closed",
      }),
      /durable inventory ledger is not available/
    );
    assert.equal(store.snapshot(1, "shop").stock_on_hand, 5);
    assert.equal(store.audit.length, 0);
  } finally {
    if (previousDbName === undefined) delete process.env.DB_NAME;
    else process.env.DB_NAME = previousDbName;
  }
});

test("legacy isolated memory stock fixtures can still write without a durable ledger table", async () => {
  const previousDbName = process.env.DB_NAME;
  delete process.env.DB_NAME;
  const store = createMemoryStockStore({
    products: [{ id: 1, reorder_level: 0 }],
    stock: [{ productId: 1, bucket: "shop", stock_on_hand: 5, reorder_level: 0 }],
  });
  try {
    const result = await writePhysicalStock(store.query, {
      productId: 1,
      bucket: "shop",
      mode: "increase",
      quantity: 1,
      uom: "Pcs.",
      requestId: "legacy-fixture",
      reason: "legacy fixture",
    });
    assert.equal(result.stockOnHand, 6);
    assert.equal(store.audit.length, 1);
  } finally {
    if (previousDbName === undefined) delete process.env.DB_NAME;
    else process.env.DB_NAME = previousDbName;
  }
});

test("website stock guard fails closed on schema metadata errors", () => {
  const source = readFileSync(new URL("../controllers/expansion.controller.js", import.meta.url), "utf8");
  assert.match(source, /Website stock was not changed because inventory schema detection is unavailable/);
  assert.match(source, /String\(process\.env\.DB_NAME \|\| ""\)\.trim\(\) === "goldencreation_db"/);
  assert.doesNotMatch(source, /detectInventorySchema\(dbQuery\)\.catch\(\(\) => null\)/);
});

test("authenticated customer review route keeps reCAPTCHA with mobile compatibility", () => {
  const customerRoutes = readFileSync(new URL("../routes/customer.routes.js", import.meta.url), "utf8");
  assert.match(customerRoutes, /requireRecaptcha\("product_review", \{ minScore: 0\.5, allowMobileApp: true \}\)/);
  assert.match(customerRoutes, /router\.post\(\s*"\/products\/:id\/reviews"/);
});
