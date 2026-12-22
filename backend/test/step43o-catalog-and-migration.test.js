import assert from "node:assert/strict";
import test from "node:test";
import {
  barcodesDiffer,
  buildCatalogIndex,
  matchExactSku,
  uomConflict,
} from "../services/catalog-sku-reconciliation.js";
import {
  INVENTORY_SCHEMA_STEPS,
  REQUIRED_APPROVAL,
  PRODUCTION_TARGET,
  assertIsolatedGuardsPreserved,
  reviewInventoryMigrationRequest,
} from "../scripts/inventory-production-migration-runner.js";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";

test("exact SKU matching never uses product name and flags ambiguous identities", () => {
  const catalog = buildCatalogIndex({
    products: [
      { id: 1, sku: "001242", name: "Paper" },
      { id: 2, sku: "16906", name: "Pen" },
      { id: 3, sku: "", name: "No SKU" },
    ],
    variants: [
      { id: 9, product_id: 2, sku: "16906-BLUE" },
      { id: 10, product_id: 4, sku: "DUP" },
      { id: 11, product_id: 5, sku: "DUP" },
    ],
  });
  assert.equal(matchExactSku("001242", catalog).status, "product");
  assert.equal(matchExactSku("16906-BLUE", catalog).status, "variant");
  assert.equal(matchExactSku("Paper", catalog).status, "unmatched");
  assert.equal(matchExactSku("DUP", catalog).status, "ambiguous");
  assert.equal(catalog.missingSkuProducts.length, 1);
  assert.equal(barcodesDiffer("111", "222"), true);
  assert.equal(barcodesDiffer("111", ""), false);
  assert.equal(uomConflict("Pcs.", "").missing, true);
});

test("inventory production migration runner stays unexecuted and preserves isolated guards", () => {
  assert.equal(INVENTORY_SCHEMA_STEPS.map((step) => step.id).join(","), "busy,count,register,btc,hij,klm");
  assert.equal(PRODUCTION_TARGET, "goldencreation_db");
  assert.equal(assertIsolatedGuardsPreserved(), true);
  assert.throws(() => refuseInventorySchemaTarget("goldencreation_local"));
  assert.throws(() => reviewInventoryMigrationRequest({}), /not executed/);
  assert.throws(() => reviewInventoryMigrationRequest({
    GC_EXECUTE_INVENTORY_MIGRATION: "yes",
    GC_OWNER_APPROVAL: "no",
  }), /owner approval/);
  assert.throws(() => reviewInventoryMigrationRequest({
    GC_EXECUTE_INVENTORY_MIGRATION: "yes",
    GC_OWNER_APPROVAL: REQUIRED_APPROVAL,
    GC_TARGET_DB: "gc_ci",
    DB_NAME: "gc_ci",
  }), /goldencreation_db/);
  assert.throws(() => reviewInventoryMigrationRequest({
    GC_EXECUTE_INVENTORY_MIGRATION: "yes",
    GC_OWNER_APPROVAL: REQUIRED_APPROVAL,
    GC_TARGET_DB: "goldencreation_local",
    DB_NAME: "goldencreation_local",
  }), /goldencreation_db/);
  assert.throws(() => reviewInventoryMigrationRequest({
    GC_EXECUTE_INVENTORY_MIGRATION: "yes",
    GC_OWNER_APPROVAL: REQUIRED_APPROVAL,
    GC_TARGET_DB: "goldencreation_db",
    DB_NAME: "goldencreation_db",
  }), /DB_HOST is required/);
});
