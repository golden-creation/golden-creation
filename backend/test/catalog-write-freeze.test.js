import assert from "node:assert/strict";
import test from "node:test";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import {
  CATALOG_MIGRATION_LOCK_MESSAGE,
  CATALOG_WRITE_FREEZE_MESSAGE,
  assertCatalogWritesFrozenForMigration,
  catalogWriteFreezeGuard,
  getInFlightCatalogMutationCount,
  isCatalogMutationRequest,
  isMigrationSensitiveRequest,
  readCatalogWriteFreezeState,
  resetInFlightCatalogMutations,
  trackCatalogMutation,
  writeCatalogWriteFreezeState,
} from "../services/catalog-write-freeze.service.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const freezeCliSource = fs.readFileSync(path.join(__dirname, "../scripts/catalog-write-freeze.js"), "utf8");
const appSource = fs.readFileSync(path.join(__dirname, "../app.js"), "utf8");
const serverSource = fs.readFileSync(path.join(__dirname, "../server.js"), "utf8");
const productModel = fs.readFileSync(path.join(__dirname, "../models/product.model.js"), "utf8");
const adminModules = fs.readFileSync(path.join(__dirname, "../controllers/admin-modules.controller.js"), "utf8");
const removalRequests = fs.readFileSync(path.join(__dirname, "../controllers/removal-requests.controller.js"), "utf8");

function mockRes() {
  const res = {
    statusCode: 200,
    body: null,
    headers: {},
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
    set() {
      return this;
    },
    on() {
      return this;
    },
  };
  return res;
}

test("STEP 41-D5A freeze covers catalog mutation paths and leaves reads open", () => {
  assert.equal(isCatalogMutationRequest({ method: "GET", originalUrl: "/api/products" }), false);
  assert.equal(isCatalogMutationRequest({ method: "POST", originalUrl: "/api/products" }), true);
  assert.equal(isCatalogMutationRequest({ method: "PUT", originalUrl: "/api/products/12/variants" }), true);
  assert.equal(isCatalogMutationRequest({ method: "DELETE", originalUrl: "/api/products/12" }), true);
  assert.equal(isCatalogMutationRequest({ method: "POST", originalUrl: "/api/products/12/reviews" }), false);
  assert.equal(isCatalogMutationRequest({ method: "POST", originalUrl: "/api/categories" }), true);
  assert.equal(isCatalogMutationRequest({ method: "POST", originalUrl: "/api/admin/products/import" }), true);
  assert.equal(isCatalogMutationRequest({ method: "PUT", originalUrl: "/api/admin/categories/4" }), true);
  assert.equal(isCatalogMutationRequest({ method: "POST", originalUrl: "/api/admin/brands" }), true);
  assert.equal(isCatalogMutationRequest({ method: "PUT", originalUrl: "/api/admin/homepage/sections/writing" }), true);
  assert.equal(isCatalogMutationRequest({ method: "PUT", originalUrl: "/api/admin/removal-requests/9/decision" }), true);
  assert.equal(isCatalogMutationRequest({ method: "POST", originalUrl: "/api/admin/media/upload" }), true);
  assert.equal(isCatalogMutationRequest({ method: "POST", originalUrl: "/api/admin/packaging" }), true);
  assert.equal(isCatalogMutationRequest({ method: "POST", originalUrl: "/api/checkout/quote" }), false);
  assert.equal(isCatalogMutationRequest({ method: "POST", originalUrl: "/api/payments/razorpay/webhook" }), false);
  assert.equal(isMigrationSensitiveRequest({ method: "POST", originalUrl: "/api/checkout/quote" }), true);
  assert.equal(isMigrationSensitiveRequest({ method: "POST", originalUrl: "/api/orders" }), true);
  assert.match(appSource, /catalogWriteFreezeGuard/);
  assert.match(appSource, /\/api\/catalog-write-freeze/);
  assert.match(serverSource, /catalog writes are frozen/);
});

test("STEP 41-D5A freeze CLI requires owner approval and never auto-unfreezes", () => {
  assert.match(freezeCliSource, /STEP41-D5A-FREEZE/);
  assert.match(freezeCliSource, /unfreeze/);
  assert.match(freezeCliSource, /live API freeze status is required/);
  assert.doesNotMatch(freezeCliSource, /auto.?unfreeze/i);
  assert.match(adminModules, /catalog_write_freeze/);
  assert.match(adminModules, /owner freeze command/);
});

test("STEP 41-D5A rollback baseline remains compatible with leftover product_categories rows", () => {
  assert.match(productModel, /DELETE FROM product_categories WHERE product_id = \?/);
  assert.match(adminModules, /FROM product_categories WHERE category_id = \?/);
  assert.match(removalRequests, /FROM product_categories WHERE category_id = \?/);
  assert.equal(fs.existsSync(path.join(__dirname, "../scripts/product-categories-b8-migration.sql")), false);
  const brandController = fs.readFileSync(path.join(__dirname, "../controllers/brand.controller.js"), "utf8");
  assert.doesNotMatch(brandController, /getBrandCategoryTrees/);
});

test("STEP 41-D5A in-flight catalog mutations are counted until the response finishes", () => {
  resetInFlightCatalogMutations();
  const listeners = {};
  const res = {
    on(event, handler) {
      listeners[event] = handler;
    },
  };
  trackCatalogMutation({ method: "POST" }, res);
  assert.equal(getInFlightCatalogMutationCount(), 1);
  listeners.finish();
  assert.equal(getInFlightCatalogMutationCount(), 0);
});

function isolatedDatabase(database) {
  const name = String(database || "").trim();
  return name === "gc_ci" || name.endsWith("_itest");
}

const hasDb = isolatedDatabase(process.env.DB_NAME);

test("STEP 41-D5A durable freeze persists and blocks catalog writes while reads continue", { skip: !hasDb }, async () => {
  const db = (await import("../config/db.js")).default;
  await new Promise((resolve, reject) => {
    db.query(
      `CREATE TABLE IF NOT EXISTS store_settings (
        id INT AUTO_INCREMENT PRIMARY KEY,
        setting_key VARCHAR(120) NOT NULL UNIQUE,
        setting_value TEXT NOT NULL,
        category VARCHAR(80) NOT NULL,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      )`,
      (error) => (error ? reject(error) : resolve())
    );
  });

  try {
    await writeCatalogWriteFreezeState({
      frozen: false,
      drained: false,
      migrationLock: false,
      reason: "test reset",
    });

    await assert.rejects(
      () => assertCatalogWritesFrozenForMigration(),
      /not frozen/
    );

    await writeCatalogWriteFreezeState({
      frozen: true,
      drained: false,
      migrationLock: false,
      reason: "test freeze",
    });
    await assert.rejects(
      () => assertCatalogWritesFrozenForMigration(),
      /not been drained/
    );

    await writeCatalogWriteFreezeState({
      frozen: true,
      drained: true,
      migrationLock: false,
      reason: "test drain",
    });
    const frozen = await readCatalogWriteFreezeState();
    assert.equal(frozen.frozen, true);
    assert.equal(frozen.drained, true);

    const blocked = mockRes();
    let nextCalled = false;
    await catalogWriteFreezeGuard(
      { method: "POST", originalUrl: "/api/admin/products/import" },
      blocked,
      () => {
        nextCalled = true;
      }
    );
    assert.equal(nextCalled, false);
    assert.equal(blocked.statusCode, 503);
    assert.equal(blocked.body.message, CATALOG_WRITE_FREEZE_MESSAGE);

    const readable = mockRes();
    nextCalled = false;
    await catalogWriteFreezeGuard(
      { method: "GET", originalUrl: "/api/products" },
      readable,
      () => {
        nextCalled = true;
      }
    );
    assert.equal(nextCalled, true);

    const checkout = mockRes();
    nextCalled = false;
    await catalogWriteFreezeGuard(
      { method: "POST", originalUrl: "/api/checkout/quote" },
      checkout,
      () => {
        nextCalled = true;
      }
    );
    assert.equal(nextCalled, true);

    await writeCatalogWriteFreezeState({
      frozen: true,
      drained: true,
      migrationLock: true,
      reason: "test migration lock",
    });
    const locked = mockRes();
    nextCalled = false;
    await catalogWriteFreezeGuard(
      { method: "POST", originalUrl: "/api/checkout/quote" },
      locked,
      () => {
        nextCalled = true;
      }
    );
    assert.equal(nextCalled, false);
    assert.equal(locked.statusCode, 503);
    assert.equal(locked.body.message, CATALOG_MIGRATION_LOCK_MESSAGE);

    const restarted = await readCatalogWriteFreezeState();
    assert.equal(restarted.frozen, true);
    assert.equal(restarted.migrationLock, true);

    await writeCatalogWriteFreezeState({
      frozen: true,
      drained: true,
      migrationLock: false,
      reason: "rollback keeps freeze",
    });
    const afterRollback = await readCatalogWriteFreezeState();
    assert.equal(afterRollback.frozen, true);
    assert.equal(afterRollback.migrationLock, false);

    await writeCatalogWriteFreezeState({
      frozen: false,
      drained: false,
      migrationLock: false,
      reason: "explicit unfreeze",
    });
    const unfrozen = await readCatalogWriteFreezeState();
    assert.equal(unfrozen.frozen, false);
  } finally {
    await writeCatalogWriteFreezeState({
      frozen: false,
      drained: false,
      migrationLock: false,
      reason: "test cleanup",
    }).catch(() => {});
  }
});
