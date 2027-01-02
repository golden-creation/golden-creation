import assert from "node:assert/strict";
import test from "node:test";
import {
  TRANSACTION_GATES,
  matchWebsiteSale,
  normalizeInventoryTransaction,
  processInventoryTransactions,
} from "../services/inventory-transaction-engine.js";
import {
  busyApiIntegrationStatus,
  createBusyApiConnector,
  createDisabledBusyNetworkAdapter,
  createFakeBusyTransport,
} from "../services/busy-api-connector.js";
import {
  futureGoogleSheetsTransactionSync,
  runTransactionSchedulerTick,
} from "../services/inventory-transaction-workflow.service.js";

function unitConfig() {
  return {
    detection: { kind: "historical_production", conversionFactorSourceVerified: true },
    products: [{ id: 1, sku: "45C-SAFE", active_unit_config_id: 10 }],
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
  return [{ catalogIdentity: "p1:v0:45C-SAFE", itemCode: "45C-SAFE", productId: 1, variantId: null }];
}

function baseTx(overrides = {}) {
  return {
    source: "excel",
    importType: "purchase",
    transactionType: "purchase",
    itemCode: "45C-SAFE",
    billNo: "P-100",
    voucherLineId: "1",
    date: "2026-12-21",
    qty: "10",
    unit: "Pcs.",
    materialCentre: "Main Store",
    ...overrides,
  };
}

function context(overrides = {}) {
  return {
    source: "excel",
    catalog: catalog(),
    approvedMappings: new Map(),
    unitConfig: unitConfig(),
    snapshotDate: "2026-12-19",
    websiteOrdersByRef: new Map(),
    websiteOrderItems: [],
    previousStableIdentities: new Set(),
    previousWebsiteLineRefs: new Set(),
    previousVoucherLines: new Map(),
    ...overrides,
  };
}

test("normalization preserves voucher, line, item, date, centre, quantity, UOM and source", () => {
  const tx = normalizeInventoryTransaction(baseTx(), { source: "excel" });
  assert.equal(tx.originalItemCode, "45C-SAFE");
  assert.equal(tx.voucherIdentity, "P-100");
  assert.equal(tx.voucherLineId, "1");
  assert.equal(tx.transactionDate, "2026-12-21");
  assert.equal(tx.materialCentre, "Main Store");
  assert.equal(tx.quantity, "10");
  assert.equal(tx.uom, "Pcs.");
  assert.equal(tx.source, "excel");
  assert.equal(tx.postingIdentityAvailable, true);
});

test("purchase conversion uses verified factors and never assumes factor 1", () => {
  const processed = processInventoryTransactions([baseTx()], context());
  assert.equal(processed.assumedFactorOne, false);
  assert.equal(processed.transactions[0].conversion.ok, true);
  assert.equal(processed.transactions[0].conversion.assumedFactorOne, false);
  assert.equal(processed.transactions[0].conversion.inventoryQuantity, "10.000000");
  assert.equal(processed.transactions[0].status, "eligible");
  assert.equal(processed.transactions[0].stockImpactPreview, "10.000000");
});

test("missing conversion stays blocked instead of assuming factor 1", () => {
  const processed = processInventoryTransactions([baseTx({ unit: "UNKNOWN" })], context());
  assert.equal(processed.transactions[0].conversion.ok, false);
  assert.equal(processed.transactions[0].conversion.assumedFactorOne, false);
  assert.equal(processed.transactions[0].status, "rejected");
});

test("missing voucher line identity blocks automatic posting", () => {
  const processed = processInventoryTransactions([baseTx({ voucherLineId: "" })], context());
  assert.equal(processed.transactions[0].postingIdentityAvailable, false);
  assert.equal(processed.transactions[0].status, "ambiguous");
  assert.equal(processed.transactions[0].stockImpactPreview, "0");
});

test("snapshot cutoff blocks replay and same-day uncertainty", () => {
  const included = processInventoryTransactions([baseTx({ date: "2026-12-18" })], context());
  assert.equal(included.transactions[0].status, "already_accounted");
  const sameDay = processInventoryTransactions([baseTx({ date: "2026-12-19" })], context());
  assert.equal(sameDay.transactions[0].status, "ambiguous");
});

test("website sales match only authoritative order references and verified lines", () => {
  const orders = new Map([["GC-1001", [{
    id: 9,
    order_number: "GC-1001",
    sequential_order_no: "1001",
    order_status: "Paid",
    payment_status: "Paid",
    payment_method: "Razorpay",
    physical_stock_deducted_at: "2026-12-21 10:00:00",
  }]]]);
  const sale = baseTx({ importType: "sales", transactionType: "sale", billNo: "GC-1001", qty: "2" });
  const unmatchedLine = processInventoryTransactions([sale], context({
    websiteOrdersByRef: orders,
    websiteOrderItems: [{ id: 3, order_id: 9, product_id: 1, variant_sku: "OTHER" }],
  }));
  assert.equal(unmatchedLine.transactions[0].saleSource, "unresolved");
  const matched = processInventoryTransactions([sale], context({
    websiteOrdersByRef: orders,
    websiteOrderItems: [{ id: 3, order_id: 9, product_id: 1, variant_sku: "45C-SAFE" }],
  }));
  assert.equal(matched.transactions[0].saleSource, "website");
  assert.equal(matched.transactions[0].status, "already_accounted");
  assert.equal(matched.transactions[0].stockImpactPreview, "0");
  assert.equal(matched.transactions[0].website.paymentClass, "Full Online");
  const amountOnly = matchWebsiteSale(
    normalizeInventoryTransaction({ ...sale, billNo: "999.00", particulars: "Customer" }, { source: "excel" }),
    { websiteOrdersByRef: orders, websiteOrderItems: [] }
  );
  assert.equal(amountOnly.saleSource, "offline_shop");
});

test("offline shop sales stay distinct from website sales", () => {
  const processed = processInventoryTransactions([
    baseTx({ importType: "sales", transactionType: "sale", billNo: "SHOP-9", qty: "1" }),
  ], context());
  assert.equal(processed.transactions[0].saleSource, "offline_shop");
  assert.equal(processed.transactions[0].status, "eligible");
  assert.equal(processed.transactions[0].stockImpactPreview, "-1.000000");
});

test("cancelled website orders and cross-source voucher fingerprints stay non-posting", () => {
  const cancelled = processInventoryTransactions([
    baseTx({ importType: "sales", transactionType: "sale", billNo: "GC-1001", qty: "2" }),
  ], context({
    websiteOrdersByRef: new Map([["GC-1001", [{ id: 9, order_number: "GC-1001", order_status: "Cancelled", payment_status: "Paid" }]]]),
    websiteOrderItems: [{ id: 3, order_id: 9, product_id: 1, variant_sku: "45C-SAFE" }],
  }));
  assert.equal(cancelled.transactions[0].status, "already_accounted");
  assert.equal(cancelled.transactions[0].stockImpactPreview, "0");
  const first = processInventoryTransactions([baseTx({ voucherLineId: "" })], context());
  const apiReplay = processInventoryTransactions([
    baseTx({ source: "busy_api_fake", voucherLineId: "1" }),
  ], context({
    source: "busy_api_fake",
    previousVoucherFingerprints: new Set([first.transactions[0].voucherFingerprint]),
  }));
  assert.equal(apiReplay.transactions[0].status, "duplicate");
  assert.equal(apiReplay.transactions[0].postingBlocked, true);
});

test("quarantined identities are rejected", () => {
  const processed = processInventoryTransactions([baseTx()], context({
    quarantine: { quarantinedSkus: ["45C-SAFE"] },
  }));
  assert.equal(processed.transactions[0].status, "rejected");
});

test("duplicate voucher lines and website lines from another source are detected", () => {
  const first = processInventoryTransactions([baseTx()], context());
  const duplicate = processInventoryTransactions([baseTx()], context({
    previousStableIdentities: new Set([first.transactions[0].stableVoucherLineIdentity]),
  }));
  assert.equal(duplicate.transactions[0].status, "duplicate");
  const websiteDup = processInventoryTransactions([
    baseTx({ importType: "sales", transactionType: "sale", billNo: "GC-1001" }),
  ], context({
    websiteOrdersByRef: new Map([["GC-1001", [{ id: 9, order_number: "GC-1001", order_status: "Paid", payment_status: "COD" }]]]),
    websiteOrderItems: [{ id: 3, order_id: 9, product_id: 1, variant_sku: "45C-SAFE" }],
    previousWebsiteLineRefs: new Set(["web:9:3"]),
  }));
  assert.equal(websiteDup.transactions[0].status, "duplicate");
});

test("returns, cancellations and amendments require original evidence", () => {
  const saleReturn = processInventoryTransactions([
    baseTx({ transactionType: "sales_return", importType: "sales", billNo: "SR-1", originalVoucherIdentity: "" }),
  ], context());
  assert.equal(saleReturn.transactions[0].status, "ambiguous");
  const amendment = processInventoryTransactions([
    baseTx({ transactionType: "voucher_amendment", qty: "12" }),
  ], context({
    previousVoucherLines: new Map([["purchase|P-100|1|45C-SAFE", { quantity: "10", originalItemCode: "45C-SAFE", uom: "Pcs.", voucherIdentity: "P-100", voucherLineId: "1" }]]),
  }));
  assert.equal(amendment.transactions[0].amendment, true);
  assert.equal(amendment.transactions[0].status, "ambiguous");
});

test("fake BUSY API and Excel adapters share the same engine contract", async () => {
  const transport = createFakeBusyTransport({
    pages: {
      purchaseRegister: [
        { cursor: "start", records: [baseTx({ source: "busy_api_fake", voucherNo: "P-200", lineId: "7" })], nextCursor: "2", checkpoint: "c1" },
        { cursor: "2", records: [baseTx({ source: "busy_api_fake", voucherNo: "P-201", lineId: "8" })], nextCursor: null, checkpoint: "c2" },
      ],
    },
  });
  const connector = createBusyApiConnector({ transport, maxRetries: 3 });
  const fetched = await connector.fetchAll("purchaseRegister", { idempotencyPrefix: "t1" });
  assert.equal(fetched.pages, 2);
  assert.equal(fetched.records.length, 2);
  assert.equal(fetched.checkpoint, "c2");
  const replay = await connector.fetchPage({ capability: "purchaseRegister", cursor: "start", idempotencyKey: "t1:start" });
  assert.equal(replay.idempotentReplay, true);
  const excel = processInventoryTransactions([baseTx()], context({ source: "excel" }));
  const api = processInventoryTransactions(fetched.records, context({ source: "busy_api_fake" }));
  assert.equal(excel.transactions[0].conversion.inventoryQuantity, api.transactions[0].conversion.inventoryQuantity);
});

test("fake transport retries are bounded and the network adapter stays disabled", async () => {
  const transport = createFakeBusyTransport({ failTimes: 2, pages: { itemMaster: [{ records: [{ itemCode: "45C-SAFE" }] }] } });
  const connector = createBusyApiConnector({ transport, maxRetries: 3 });
  const page = await connector.fetchPage({ capability: "itemMaster" });
  assert.equal(page.records[0].identity, "45C-SAFE");
  assert.equal(transport.calls.length, 3);
  const disabled = createDisabledBusyNetworkAdapter();
  await assert.rejects(() => disabled.request(), /disabled until official documentation/);
  const status = busyApiIntegrationStatus();
  assert.equal(status.documentationPending, true);
  assert.equal(status.networkEnabled, false);
  assert.equal(status.inventedEndpoints, false);
});

test("scheduler, posting and Google synchronization gates stay off", () => {
  assert.equal(TRANSACTION_GATES.postingEnabled, false);
  assert.equal(TRANSACTION_GATES.schedulerEnabled, false);
  assert.equal(runTransactionSchedulerTick().ran, false);
  assert.equal(futureGoogleSheetsTransactionSync().enabled, false);
});
