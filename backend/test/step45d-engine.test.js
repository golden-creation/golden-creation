import assert from "node:assert/strict";
import test from "node:test";
import {
  MOVEMENT_GATES,
  classifyBtcResolution,
  futureBusyMovementAdapter,
  matchBillToCutSales,
  previewSheetRows,
  simulateAdjustment,
  simulatePartialReceipt,
  simulateTransfer,
} from "../services/inventory-movement-engine.js";

function unitConfig() {
  return {
    detection: { kind: "historical_production", conversionFactorSourceVerified: true },
    products: [{ id: 1, sku: "45D-SAFE", active_unit_config_id: 10 }],
    configs: [{
      id: 10,
      product_id: 1,
      main_unit_id: 1,
      base_unit_id: 1,
      website_unit_id: 2,
      is_active: 1,
    }],
    units: [{ id: 1 }, { id: 2 }],
    aliases: [
      { unit_id: 1, alias: "Pcs.", normalized_alias: "pcs." },
      { unit_id: 2, alias: "BOX", normalized_alias: "box" },
    ],
    conversions: [
      { config_version_id: 10, unit_id: 1, factor_to_base: "0.2000000000" },
      { config_version_id: 10, unit_id: 2, factor_to_base: "10.0000000000" },
    ],
  };
}

function catalog() {
  return [{ catalogIdentity: "p1:v0:45D-SAFE", itemCode: "45D-SAFE", productId: 1, variantId: null }];
}

function transferContext(overrides = {}) {
  return {
    catalog: catalog(),
    unitConfig: unitConfig(),
    sourceQtyByIdentity: new Map([["p1:v0:45D-SAFE", "8"]]),
    destinationQtyByIdentity: new Map([["p1:v0:45D-SAFE", "2"]]),
    ...overrides,
  };
}

test("internal transfers conserve company stock and keep BUSY Main Store unchanged", () => {
  const preview = simulateTransfer({
    sourceBucket: "shop",
    destinationBucket: "warehouse",
    lines: [{ itemCode: "45D-SAFE", quantity: "3", uom: "Pcs." }],
  }, transferContext());
  assert.equal(preview.blocked, false);
  assert.equal(preview.companyStockConserved, true);
  assert.equal(preview.busyMainStoreUnchanged, true);
  assert.equal(preview.operationalStockChanged, false);
  assert.equal(preview.lines[0].sourceAfter, "5.000000");
  assert.equal(preview.lines[0].destinationAfter, "5.000000");
  assert.equal(preview.lines[0].combinedBefore, preview.lines[0].combinedAfter);
});

test("warehouse to shop transfer is supported and same-location transfer is blocked", () => {
  const reverse = simulateTransfer({
    sourceBucket: "warehouse",
    destinationBucket: "shop",
    lines: [{ itemCode: "45D-SAFE", quantity: "1", uom: "Pcs." }],
  }, transferContext({
    sourceQtyByIdentity: new Map([["p1:v0:45D-SAFE", "4"]]),
    destinationQtyByIdentity: new Map([["p1:v0:45D-SAFE", "8"]]),
  }));
  assert.equal(reverse.blocked, false);
  const same = simulateTransfer({
    sourceBucket: "shop",
    destinationBucket: "shop",
    lines: [{ itemCode: "45D-SAFE", quantity: "1", uom: "Pcs." }],
  }, transferContext());
  assert.equal(same.blocked, true);
});

test("overlapping pending transfers cannot overcommit reserved source stock", () => {
  const preview = simulateTransfer({
    sourceBucket: "shop",
    destinationBucket: "warehouse",
    lines: [{ itemCode: "45D-SAFE", quantity: "6", uom: "Pcs." }],
  }, transferContext({
    reservedQtyByIdentity: new Map([["p1:v0:45D-SAFE", 3]]),
  }));
  assert.equal(preview.blocked, true);
  assert.match(preview.lines[0].errors.join(" "), /overcommit reserved source stock/);
  assert.equal(preview.operationalStockChanged, false);
});

test("incompatible snapshot cutoffs fail closed", () => {
  const preview = simulateTransfer({
    sourceBucket: "shop",
    destinationBucket: "warehouse",
    lines: [{ itemCode: "45D-SAFE", quantity: "1", uom: "Pcs." }],
  }, transferContext({
    currentBusyStockReadable: true,
    snapshotDate: "2026-12-19",
    sourceCountDates: new Map([["p1:v0:45D-SAFE", "2026-12-20"]]),
    destinationCountDates: new Map([["p1:v0:45D-SAFE", "2026-12-20"]]),
  }));
  assert.equal(preview.blocked, true);
  assert.match(preview.lines[0].errors.join(" "), /cutoff is incompatible/);
});

test("negative source stock, missing UOM and quarantine stay blocked", () => {
  const negative = simulateTransfer({
    sourceBucket: "shop",
    destinationBucket: "warehouse",
    lines: [{ itemCode: "45D-SAFE", quantity: "9", uom: "Pcs." }],
  }, transferContext());
  assert.equal(negative.blocked, true);
  assert.match(negative.lines[0].errors.join(" "), /negative source stock/);
  const missingUom = simulateTransfer({
    sourceBucket: "shop",
    destinationBucket: "warehouse",
    lines: [{ itemCode: "45D-SAFE", quantity: "1", uom: "KG" }],
  }, transferContext());
  assert.equal(missingUom.blocked, true);
  const quarantined = simulateTransfer({
    sourceBucket: "shop",
    destinationBucket: "warehouse",
    lines: [{ itemCode: "45D-SAFE", quantity: "1", uom: "Pcs." }],
  }, transferContext({
    quarantine: { quarantinedSkus: ["45D-SAFE"], persistedExclusions: [] },
  }));
  assert.equal(quarantined.blocked, true);
});

test("partial receipt reports quantity discrepancy", () => {
  const receipt = simulatePartialReceipt({
    lines: [{ itemCode: "45D-SAFE", inventoryQuantity: "3.000000" }],
  }, [{ itemCode: "45D-SAFE", receivedQuantity: "2" }]);
  assert.equal(receipt.blocked, false);
  assert.equal(receipt.partial, true);
  assert.equal(receipt.lines[0].discrepancyQuantity, "1.000000");
  assert.equal(receipt.operationalStockChanged, false);
});

test("adjustments require reason and evidence, separate sellable quantities and reject overlap", () => {
  const missing = simulateAdjustment({
    itemCode: "45D-SAFE",
    quantity: "1",
    uom: "Pcs.",
    reason: "damaged",
  }, { catalog: catalog(), unitConfig: unitConfig() });
  assert.equal(missing.blocked, true);
  const damaged = simulateAdjustment({
    itemCode: "45D-SAFE",
    quantity: "1",
    uom: "Pcs.",
    reason: "damaged",
    evidence: "photo-1",
    adjustmentDate: "2026-12-22",
  }, { catalog: catalog(), unitConfig: unitConfig() });
  assert.equal(damaged.blocked, false);
  assert.equal(damaged.sellableQuantity, "0.000000");
  assert.equal(damaged.nonSellableQuantity, "1.000000");
  assert.equal(damaged.stockImpactPreview, "-1.000000");
  const overlap = simulateAdjustment({
    itemCode: "45D-SAFE",
    quantity: "1",
    uom: "Pcs.",
    reason: "excess",
    evidence: "count sheet",
    adjustmentDate: "2026-12-22",
  }, {
    catalog: catalog(),
    unitConfig: unitConfig(),
    existingTransactions: [{
      itemCode: "45D-SAFE",
      transactionDate: "2026-12-22",
      quantity: "1.000000",
      transactionType: "purchase",
    }],
  });
  assert.equal(overlap.blocked, true);
  assert.match(overlap.errors.join(" "), /overlaps/);
});

function approvedSale(overrides = {}) {
  return {
    importType: "sales",
    transactionType: "sale",
    itemCode: "45D-SAFE",
    quantity: "2",
    uom: "Pcs.",
    approvedEvidence: true,
    conversion: { ok: true, assumedFactorOne: false, inventoryQuantity: "2.000000", inventoryUom: "Pcs." },
    voucherIdentity: "S-2",
    voucherLineId: "11",
    stableVoucherLineIdentity: "S-2|11",
    ...overrides,
  };
}

test("Bill to Cut matching uses later BUSY sales voucher evidence and does not claim BUSY stock changed", () => {
  const unmatched = matchBillToCutSales({ itemCode: "45D-SAFE", remainingQuantity: "4", difference: "4" }, [{
    importType: "sales",
    transactionType: "sale",
    itemCode: "45D-SAFE",
    quantity: "2",
    voucherIdentity: "S-1",
  }]);
  assert.equal(unmatched.matches[0].status, "evidence_only");
  assert.equal(unmatched.postingConfirmed, false);
  const unapproved = matchBillToCutSales({ itemCode: "45D-SAFE", remainingQuantity: "4", difference: "4" }, [
    approvedSale({ approvedEvidence: false }),
  ]);
  assert.equal(unapproved.matches[0].status, "evidence_only");
  const missingUom = matchBillToCutSales({ itemCode: "45D-SAFE", remainingQuantity: "4", difference: "4" }, [
    approvedSale({ conversion: { inventoryQuantity: "2.000000" }, uom: "" }),
  ]);
  assert.equal(missingUom.matches[0].status, "evidence_only");
  const overQty = matchBillToCutSales({ itemCode: "45D-SAFE", remainingQuantity: "1", difference: "4" }, [
    approvedSale(),
  ]);
  assert.equal(overQty.matches[0].status, "evidence_only");
  const reused = matchBillToCutSales({ itemCode: "45D-SAFE", remainingQuantity: "4", difference: "4" }, [
    approvedSale(),
  ], { usedVoucherLines: new Set(["S-2|11"]) });
  assert.equal(reused.matches[0].status, "already_matched");
  const matched = matchBillToCutSales({ itemCode: "45D-SAFE", remainingQuantity: "4", difference: "4" }, [
    approvedSale(),
  ]);
  assert.equal(matched.matchedQuantity, "2.000000");
  assert.equal(matched.remainingAfterMatch, "2.000000");
  assert.equal(matched.duplicateDeductionPrevented, true);
  assert.equal(matched.busyStockChanged, false);
  const allocatedMatch = matchBillToCutSales({
    itemCode: "45D-SAFE",
    remainingQuantity: "0",
    difference: "4",
    allocations: [{ reasonCategory: "bill_to_cut", quantity: "2" }, { reasonCategory: "damaged", quantity: "2" }],
  }, [approvedSale()]);
  assert.equal(allocatedMatch.matches[0].status, "matched");
  assert.equal(allocatedMatch.remainingAfterMatch, "0.000000");
  const replay = matchBillToCutSales({
    itemCode: "45D-SAFE",
    remainingQuantity: "2",
    difference: "4",
    matchedVoucherLines: [{ stableVoucherLineIdentity: "S-2|11", quantity: "2" }],
  }, [approvedSale()]);
  assert.equal(replay.matches[0].status, "already_matched");
  assert.equal(classifyBtcResolution({ allocated: 2, difference: 4 }), "allocated");
  assert.equal(classifyBtcResolution({ allocated: 4, difference: 4 }), "awaiting_busy_posting");
  assert.equal(classifyBtcResolution({ allocated: 4, difference: 4, postingConfirmed: true }), "posting_confirmed");
  assert.equal(classifyBtcResolution({ allocated: 4, difference: 4, postingConfirmed: true, busyEvidence: true }), "resolved");
});

test("sheet preview preserves staff data and blocks duplicates and concurrent edits", () => {
  const first = previewSheetRows({
    worksheetKey: "transfers",
    rows: [{ rowIdentity: "STF-1", quantity: "2", status: "draft", staffRemarks: "keep" }],
  });
  assert.equal(first.accepted[0].staffEnteredPreserved, true);
  assert.equal(first.googleApiEnabled, false);
  const duplicate = previewSheetRows({
    worksheetKey: "transfers",
    rows: [
      { rowIdentity: "STF-1", quantity: "2" },
      { rowIdentity: "STF-1", quantity: "2" },
    ],
  });
  assert.equal(duplicate.duplicates.length, 1);
  const conflict = previewSheetRows({
    worksheetKey: "btc",
    rows: [{ rowIdentity: "BTC-1", remainingQuantity: "1", expectedHash: "old" }],
    previous: [{ rowIdentity: "BTC-1", rowHash: "new" }],
  });
  assert.equal(conflict.conflicts.length, 1);
});

test("movement, BUSY adapter and operational gates stay off", () => {
  assert.equal(MOVEMENT_GATES.transferExecutionEnabled, false);
  assert.equal(MOVEMENT_GATES.adjustmentExecutionEnabled, false);
  assert.equal(MOVEMENT_GATES.btcPostingEnabled, false);
  assert.equal(MOVEMENT_GATES.postingEnabled, false);
  assert.equal(MOVEMENT_GATES.schedulerEnabled, false);
  assert.equal(MOVEMENT_GATES.busyApiNetworkEnabled, false);
  assert.equal(MOVEMENT_GATES.googleSheetsSyncEnabled, false);
  assert.equal(MOVEMENT_GATES.operationalStockWrites, false);
  const adapter = futureBusyMovementAdapter();
  assert.equal(adapter.enabled, false);
  assert.equal(adapter.inventedEndpoints, false);
});
