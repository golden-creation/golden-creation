import assert from "node:assert/strict";
import test from "node:test";
import { classifyCorrectionEligibility, uniqueCatalogMapping } from "../services/busy-correction-approval.service.js";
import {
  classifySnapshotCoverage,
  convertBusyQuantityToInventoryUom,
  cutoffCompatible,
} from "../services/busy-verified-snapshot.service.js";
import { SCHEMA_KIND } from "../services/inventory-schema-compat.js";
import { classifyReconciliationRow } from "../services/physical-count-workflow.service.js";

test("eligible unique website SKU mappings can be bulk approved and ambiguous mappings cannot", () => {
  const eligible = classifyCorrectionEligibility({
    sourceRow: "104",
    reviewedItemCode: "40221",
    staffRemarks: "busy item code and website sku are same",
    primaryClass: "existing_website_sku_mapping",
    tags: ["existing_website_sku_mapping"],
    websiteExactMatch: { products: [{ id: 9, sku: "40221" }], variants: [] },
  }, { quarantinedSkus: [] });
  assert.equal(eligible.bulkEligible, true);
  assert.equal(eligible.uniqueMapping, true);
  assert.equal(eligible.productsCreated, false);
  assert.equal(eligible.skuChanged, false);

  const ambiguous = classifyCorrectionEligibility({
    sourceRow: "200",
    reviewedItemCode: "9627",
    staffRemarks: "busy item code and website sku are same",
    primaryClass: "existing_website_sku_mapping",
    tags: ["existing_website_sku_mapping"],
    originalStatus: "ambiguous",
    websiteExactMatch: { products: [{ id: 1, sku: "9627" }, { id: 2, sku: "9627" }], variants: [] },
  }, { quarantinedSkus: ["9627"] });
  assert.equal(ambiguous.bulkEligible, false);
  assert.equal(ambiguous.quarantined, true);
  assert.equal(ambiguous.status, "quarantined");
  assert.match(ambiguous.reasons.join(" "), /Ambiguous|Quarantine/);

  const missing = classifyCorrectionEligibility({
    sourceRow: "300",
    reviewedItemCode: "40528",
    staffRemarks: "item not created in website",
    primaryClass: "product_not_created_on_website",
    tags: ["product_not_created_on_website"],
    websiteExactMatch: { products: [], variants: [] },
  });
  assert.equal(missing.bulkEligible, false);
  assert.match(missing.reasons.join(" "), /cannot be created automatically/);
});

test("unique mapping helper does not invent a product or SKU change", () => {
  const mapping = uniqueCatalogMapping({
    websiteExactMatch: { products: [], variants: [{ id: 4, product_id: 8, sku: "GC01-BLUE" }] },
  });
  assert.equal(mapping.unique, true);
  assert.equal(mapping.catalogIdentity, "p8:v4:GC01-BLUE");
});

test("BUSY conversion never assumes factor 1 and uses verified historical factors", () => {
  const context = {
    detection: { kind: SCHEMA_KIND.HISTORICAL, conversionFactorSourceVerified: true },
    units: [{ id: 1 }, { id: 2 }],
    aliases: [
      { unit_id: 1, alias: "PCS", normalized_alias: "pcs" },
      { unit_id: 1, alias: "Pcs.", normalized_alias: "pcs." },
      { unit_id: 2, alias: "BOX", normalized_alias: "box" },
    ],
    products: [{ id: 10, sku: "45B-SAFE", active_unit_config_id: 7 }],
    configs: [{
      id: 7,
      product_id: 10,
      main_unit_id: 1,
      base_unit_id: 1,
      website_unit_id: 2,
      quantity_precision: 6,
      quantity_increment: "0.200000",
      allow_fractional: 1,
      is_active: 1,
    }],
    conversions: [
      { config_version_id: 7, unit_id: 1, factor_to_base: "0.2000000000" },
      { config_version_id: 7, unit_id: 2, factor_to_base: "10.0000000000" },
    ],
  };
  const pcs = convertBusyQuantityToInventoryUom(context, { productId: 10, quantity: 10, uom: "Pcs." });
  assert.equal(pcs.ok, true);
  assert.equal(Number(pcs.inventoryQuantity), 10);
  assert.equal(pcs.assumedFactorOne, false);
  assert.equal(pcs.factorToBase, "0.2000000000");
  const box = convertBusyQuantityToInventoryUom(context, { productId: 10, quantity: 1, uom: "BOX" });
  assert.equal(box.ok, true);
  assert.equal(Number(box.inventoryQuantity), 50);
  const missing = convertBusyQuantityToInventoryUom({
    ...context,
    conversions: [],
  }, { productId: 10, quantity: 10, uom: "Pcs." });
  assert.equal(missing.ok, false);
  assert.equal(missing.assumedFactorOne, false);
});

test("snapshot coverage, cutoff compatibility and purchase/sales already in the snapshot", () => {
  const full = classifySnapshotCoverage({
    expectedIdentities: ["p1:v0:A"],
    acceptedIdentities: ["p1:v0:A"],
  });
  assert.equal(full.coverage, "full");
  const partial = classifySnapshotCoverage({
    expectedIdentities: ["p1:v0:A", "p2:v0:B"],
    acceptedIdentities: ["p1:v0:A"],
  });
  assert.equal(partial.coverage, "partial");
  assert.equal(partial.missingCount, 1);
  assert.equal(cutoffCompatible("2026-12-19", "2026-12-19"), true);
  assert.equal(cutoffCompatible("2026-12-20", "2026-12-19"), false);
  const balanced = classifyReconciliationRow({
    shopCounted: true,
    warehouseCounted: true,
    shopQty: 4,
    warehouseQty: 6,
    busyVerified: true,
    busyQty: 10,
  });
  assert.equal(balanced.physicalTotal, 10);
  assert.equal(balanced.category, "balanced");
});
