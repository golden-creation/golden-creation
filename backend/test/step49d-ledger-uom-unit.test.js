import assert from "node:assert/strict";
import test from "node:test";
import { productionInventoryPermissions as requiredAdminPermissions } from "./step49e-production-permissions.js";
import { POSTING_GATES, resolveInventoryQuantity } from "../services/inventory-posting-engine.js";
import { ledgerKindFor, ledgerMovementKey } from "../services/inventory-ledger.service.js";
import { computeSellableStockProposal, SELLABLE_STOCK_POLICY } from "../services/inventory-sellable-stock-policy.js";
import { convertWithVerifiedFactor } from "../services/inventory-unit-config.js";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";

test("ledger and sellable-policy routes require inventory permission", () => {
  assert.deepEqual(requiredAdminPermissions("/inventory/posting/ledger"), ["inventory"]);
  assert.deepEqual(requiredAdminPermissions("/inventory/posting/sellable-policy"), ["inventory"]);
});

test("durable ledger kinds cover posting and reversal", () => {
  assert.equal(ledgerKindFor("count_approval"), "opening_physical_stock");
  assert.equal(ledgerKindFor("manual_purchase"), "purchase");
  assert.equal(ledgerKindFor("manual_sale"), "sale");
  assert.equal(ledgerKindFor("transfer_out"), "stock_transfer");
  assert.equal(ledgerKindFor("stock_removal"), "stock_adjustment");
  assert.equal(ledgerKindFor("stock_removal", "btc_resolution"), "btc_resolution");
  assert.equal(ledgerKindFor("reversal"), "authorized_reversal");
  const key = ledgerMovementKey({
    identity: "POST-abc:rev",
    bucket: "shop",
    productId: 1,
    variantId: 0,
    kind: "authorized_reversal",
    sequence: 1,
  });
  assert.match(key, /POST-abc:rev/);
  assert.ok(key.length <= 160);
});

test("verified UOM conversion never assumes factor 1", () => {
  const missing = resolveInventoryQuantity({ quantity: 2, uom: "Carton", verifiedUom: "Pcs." });
  assert.equal(missing.ok, false);
  assert.equal(missing.assumedFactorOne, false);
  const unverified = convertWithVerifiedFactor({
    quantity: 2,
    factorToBase: 12,
    source: "assumed",
  });
  assert.equal(unverified.ok, false);
  const converted = resolveInventoryQuantity({
    quantity: 2,
    uom: "Carton",
    verifiedUom: "Pcs.",
    factorToBase: 12,
    factorSource: "inventory_verified_uom_conversions.factor_to_base",
  });
  assert.equal(converted.ok, true);
  assert.equal(converted.quantity, 24);
});

test("website sellable stock is not equated to total physical stock", () => {
  assert.equal(SELLABLE_STOCK_POLICY.executionEnabled, false);
  assert.equal(SELLABLE_STOCK_POLICY.equatePhysicalToWebsite, false);
  assert.equal(POSTING_GATES.websiteStockWrites, false);
  const proposal = computeSellableStockProposal({
    shopStock: 22,
    warehouseStock: 210,
    shopVerified: true,
    warehouseVerified: true,
    reservedStock: 3,
    nonSellableStock: 4,
    outstandingCommitments: 5,
    inventoryUom: "Pcs.",
    websiteUom: "Pcs.",
  });
  assert.equal(proposal.ok, true);
  assert.equal(proposal.physical, 232);
  assert.equal(proposal.proposed, 220);
  assert.equal(proposal.executionEnabled, false);
  const missingUom = computeSellableStockProposal({
    shopStock: 10,
    warehouseStock: 10,
    shopVerified: true,
    warehouseVerified: true,
    inventoryUom: "Pcs.",
    websiteUom: "Carton",
  });
  assert.equal(missingUom.ok, false);
  assert.equal(missingUom.proposed, null);
});

test("production schema targets remain refused", () => {
  assert.throws(() => refuseInventorySchemaTarget("goldencreation_db"));
  assert.equal(refuseInventorySchemaTarget("gc_49b_itest"), "gc_49b_itest");
});
