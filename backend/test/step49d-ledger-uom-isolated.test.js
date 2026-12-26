import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { ensureIsolatedInventoryEnvFile } from "./isolated-admin-api-runtime.js";
import {
  prepareStep49bIsolatedPostingDatabase,
  seedStep49bIsolatedInventory,
  STEP49B_SKU,
  STEP49B_UOM_SKU,
} from "../scripts/step49b-seed-isolated-inventory.js";
import {
  postBtcResolution,
  postInventoryAdjustment,
  postManualTransactions,
  postStockTransfer,
  reverseIsolatedPosting,
} from "../services/inventory-posting.service.js";
import { readCombinedStock } from "../services/inventory-posting-engine.js";
import { listDurableInventoryLedger } from "../services/inventory-ledger.service.js";
import { loadVerifiedConversion } from "../services/inventory-uom-conversion.service.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const APPROVER = {
  id: null,
  role: "Super Admin",
  permissions: ["dashboard", "inventory", "inventory_approve"],
  name: "STEP49D Approver",
};

function isolatedReady() {
  try {
    refuseInventorySchemaTarget(process.env.DB_NAME);
    return ["127.0.0.1", "localhost"].includes(String(process.env.DB_HOST || ""))
      && [3308, 3312].includes(Number(process.env.DB_PORT));
  } catch {
    return false;
  }
}

async function connection() {
  return mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: refuseInventorySchemaTarget(process.env.DB_NAME),
    allowPublicKeyRetrieval: true,
  });
}

function queryFrom(conn) {
  return async (sql, values = []) => {
    const [rows] = await conn.query(sql, values);
    return rows;
  };
}

test("STEP49-D isolated ledger, UOM and rollback", { skip: !isolatedReady() }, async () => {
  process.env.GC_ISOLATED_TEST = "true";
  process.env.DOTENV_CONFIG_PATH = ensureIsolatedInventoryEnvFile();
  await prepareStep49bIsolatedPostingDatabase(process.env.DB_NAME);
  const conn = await connection();
  const query = queryFrom(conn);
  try {
  const seed = await seedStep49bIsolatedInventory(conn, process.env.DB_NAME);
  APPROVER.id = seed.approverId;

  const opening = await listDurableInventoryLedger(query);
  assert.equal(opening.fabricatedTransactions, false);
  assert.equal(opening.websiteSyncExecutionEnabled, false);
  assert.ok(opening.opening.products.some((row) => row.sku === STEP49B_SKU && row.bucket === "shop"));

  const stamp = `${process.env.DB_PORT}-${Date.now()}`;
  const purchaseId = `d-purchase-${stamp}`;
  const purchase = await postManualTransactions(query, {
    importType: "purchase",
    clientRequestId: purchaseId,
    lines: [{
      productId: seed.productId,
      itemCode: STEP49B_SKU,
      voucherNo: `P-49D-${stamp}`,
      voucherLineId: "1",
      quantity: 4,
      uom: "Pcs.",
      verifiedUom: "Pcs.",
    }],
  }, APPROVER);
  const afterPurchase = await readCombinedStock(query, { productId: seed.productId });
  const [purchaseLedger] = await conn.query(
    "SELECT movement_kind, previous_balance, new_balance, application_status FROM inventory_order_movements WHERE item_code = ? AND movement_kind = 'purchase' ORDER BY id DESC LIMIT 1",
    [STEP49B_SKU]
  );
  assert.equal(purchaseLedger[0].application_status, "applied");
  assert.equal(Number(purchaseLedger[0].new_balance), afterPurchase.warehouse);
  assert.equal(Number(purchaseLedger[0].new_balance) - Number(purchaseLedger[0].previous_balance), 4);

  const duplicate = await postManualTransactions(query, {
    importType: "purchase",
    clientRequestId: purchaseId,
    lines: [{
      productId: seed.productId,
      itemCode: STEP49B_SKU,
      voucherNo: `P-49D-${stamp}`,
      voucherLineId: "1",
      quantity: 4,
      uom: "Pcs.",
      verifiedUom: "Pcs.",
    }],
  }, APPROVER);
  assert.equal(duplicate.idempotentReplay, true);
  const replayStock = await readCombinedStock(query, { productId: seed.productId });
  assert.equal(replayStock.warehouse, afterPurchase.warehouse);

  const transfer = await postStockTransfer(query, {
    sourceBucket: "warehouse",
    destinationBucket: "shop",
    clientRequestId: `d-transfer-${process.env.DB_PORT}-${Date.now()}`,
    lines: [{ productId: seed.productId, itemCode: STEP49B_SKU, quantity: 2, uom: "Pcs.", verifiedUom: "Pcs." }],
  }, APPROVER);
  assert.equal(transfer.companyStockConserved, true);
  const [transferLedger] = await conn.query(
    "SELECT COUNT(*) AS n FROM inventory_order_movements WHERE movement_kind = 'stock_transfer' AND item_code = ?",
    [STEP49B_SKU]
  );
  assert.ok(Number(transferLedger[0].n) >= 2);

  const sale = await postManualTransactions(query, {
    importType: "sales",
    clientRequestId: `d-sale-${process.env.DB_PORT}-${Date.now()}`,
    lines: [{
      productId: seed.productId,
      itemCode: STEP49B_SKU,
      voucherNo: `S-49D-${stamp}`,
      voucherLineId: "1",
      quantity: 1,
      uom: "Pcs.",
      verifiedUom: "Pcs.",
    }],
  }, APPROVER);
  const reversed = await reverseIsolatedPosting(query, sale.identity, APPROVER, "STEP49-D reverse sale");
  assert.equal(reversed.reversed, true);
  const [reversalLedger] = await conn.query(
    "SELECT COUNT(*) AS n FROM inventory_order_movements WHERE movement_kind = 'authorized_reversal' AND (item_code = ? OR order_number LIKE ?)",
    [STEP49B_SKU, `${sale.identity}%`]
  );
  assert.ok(Number(reversalLedger[0].n) >= 1);

  const beforeBtc = await readCombinedStock(query, { productId: seed.productId });
  await postBtcResolution(query, {
    clientRequestId: `d-btc-${process.env.DB_PORT}-${Date.now()}`,
    productId: seed.productId,
    itemCode: STEP49B_SKU,
    bucket: "shop",
    quantity: 1,
    uom: "Pcs.",
    verifiedUom: "Pcs.",
  }, APPROVER);
  const afterBtc = await readCombinedStock(query, { productId: seed.productId });
  assert.equal(afterBtc.shop, beforeBtc.shop - 1);
  const [btcLedger] = await conn.query(
    "SELECT movement_kind FROM inventory_order_movements WHERE item_code = ? AND movement_kind = 'btc_resolution' ORDER BY id DESC LIMIT 1",
    [STEP49B_SKU]
  );
  assert.equal(btcLedger[0].movement_kind, "btc_resolution");

  const factor = await loadVerifiedConversion(query, {
    productId: seed.uomProductId,
    fromUom: "Carton",
    toUom: "Pcs.",
  });
  assert.equal(factor.ok, true);
  assert.equal(Number(factor.factor), 12);
  const missing = await loadVerifiedConversion(query, {
    productId: seed.productId,
    fromUom: "Carton",
    toUom: "Pcs.",
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.assumedFactorOne, false);

  await conn.query(
    "UPDATE inventory_verified_uom_conversions SET verified = 0, approval_status = 'unverified' WHERE product_id = ?",
    [seed.uomProductId]
  );
  const unverified = await loadVerifiedConversion(query, {
    productId: seed.uomProductId,
    fromUom: "Carton",
    toUom: "Pcs.",
  });
  assert.equal(unverified.ok, false);
  assert.match(unverified.reason, /unverified|missing/i);
  await conn.query(
    "UPDATE inventory_verified_uom_conversions SET verified = 1, approval_status = 'approved' WHERE product_id = ?",
    [seed.uomProductId]
  );

  const beforeInvalid = await readCombinedStock(query, { productId: seed.productId });
  const [beforeLedger] = await conn.query("SELECT COUNT(*) AS n FROM inventory_order_movements");
  await assert.rejects(() => postManualTransactions(query, {
    importType: "purchase",
    clientRequestId: `d-invalid-${process.env.DB_PORT}-${Date.now()}`,
    lines: [
      { productId: seed.productId, itemCode: STEP49B_SKU, voucherNo: `P-49D-BAD-${stamp}`, voucherLineId: "1", quantity: 3, uom: "Pcs.", verifiedUom: "Pcs." },
      { productId: seed.productId, itemCode: STEP49B_SKU, voucherNo: `P-49D-BAD-${stamp}`, voucherLineId: "2", quantity: 1, uom: "Carton", verifiedUom: "Pcs." },
    ],
  }, APPROVER));
  const afterInvalid = await readCombinedStock(query, { productId: seed.productId });
  const [afterLedger] = await conn.query("SELECT COUNT(*) AS n FROM inventory_order_movements");
  assert.equal(afterInvalid.warehouse, beforeInvalid.warehouse);
  assert.equal(Number(afterLedger[0].n), Number(beforeLedger[0].n));

  await conn.query("UPDATE product_stock_counts SET reserved_stock = 2 WHERE product_id = ? AND bucket = 'shop'", [seed.uomProductId]);
  await assert.rejects(() => postInventoryAdjustment(query, {
    clientRequestId: `d-reserve-${process.env.DB_PORT}-${Date.now()}`,
    lines: [{
      productId: seed.uomProductId,
      itemCode: STEP49B_UOM_SKU,
      bucket: "shop",
      reason: "missing",
      quantity: 9,
      uom: "Pcs.",
      verifiedUom: "Pcs.",
    }],
  }, APPROVER));
  await conn.query("UPDATE product_stock_counts SET reserved_stock = 0 WHERE product_id = ? AND bucket = 'shop'", [seed.uomProductId]);

  const website = await conn.query("SELECT stock_quantity FROM products WHERE id = ?", [seed.productId]);
  assert.equal(Number(website[0][0].stock_quantity), 99);
  } finally {
    await conn.end();
  }
});
