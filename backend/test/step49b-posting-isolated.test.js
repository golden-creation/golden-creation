import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import mysql from "mysql2/promise";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  ensureIsolatedInventoryEnvFile,
  inventoryIsolatedListenPort,
  inventoryIsolatedServerEnv,
  stopIsolatedApi,
  waitForOwnedHealth,
} from "./isolated-admin-api-runtime.js";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import {
  prepareStep49bIsolatedPostingDatabase,
  seedStep49bIsolatedInventory,
  STEP49B_ADMIN_EMAIL,
  STEP49B_PASSWORD,
  STEP49B_SKU,
  STEP49B_UOM_SKU,
  STEP49B_VARIANT_SKU,
  STEP49B_WEBSITE_ORDER,
} from "../scripts/step49b-seed-isolated-inventory.js";
import {
  postApprovedCounts,
  postBtcResolution,
  postInventoryAdjustment,
  postManualTransactions,
  postStockTransfer,
  reverseIsolatedPosting,
} from "../services/inventory-posting.service.js";
import { readCombinedStock } from "../services/inventory-posting-engine.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const here = path.dirname(fileURLToPath(import.meta.url));
const APPROVER = {
  id: null,
  role: "Super Admin",
  permissions: ["dashboard", "inventory", "inventory_approve"],
  name: "STEP49B Approver",
  email: STEP49B_ADMIN_EMAIL,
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

async function websiteStock(conn, productId) {
  const [rows] = await conn.query("SELECT stock_quantity FROM products WHERE id = ?", [productId]);
  return Number(rows[0].stock_quantity);
}

test("STEP49-B isolated posting lifecycle", { skip: !isolatedReady() }, async () => {
  process.env.GC_ISOLATED_TEST = "true";
  process.env.DOTENV_CONFIG_PATH = ensureIsolatedInventoryEnvFile();
  await prepareStep49bIsolatedPostingDatabase(process.env.DB_NAME);
  const conn = await connection();
  const query = queryFrom(conn);
  try {
  const seed = await seedStep49bIsolatedInventory(conn, process.env.DB_NAME);
  APPROVER.id = seed.approverId;
  const websiteBefore = await websiteStock(conn, seed.productId);
  const stamp = `${process.env.DB_PORT}-${Date.now()}`;

  const opening = await readCombinedStock(query, { productId: seed.productId });
  assert.equal(opening.shop, 22);
  assert.equal(opening.warehouse, 210);
  assert.equal(opening.combined, 232);

  const purchase = await postManualTransactions(query, {
    importType: "purchase",
    clientRequestId: `life-purchase-${stamp}`,
    lines: [{
      productId: seed.productId,
      itemCode: STEP49B_SKU,
      voucherNo: `P-49B-1-${stamp}`,
      voucherLineId: "1",
      quantity: 20,
      uom: "Pcs.",
      verifiedUom: "Pcs.",
    }],
  }, APPROVER);
  assert.equal(purchase.posted, true);
  let stock = await readCombinedStock(query, { productId: seed.productId });
  assert.equal(stock.warehouse, 230);
  assert.equal(stock.combined, 252);

  const transfer = await postStockTransfer(query, {
    sourceBucket: "warehouse",
    destinationBucket: "shop",
    clientRequestId: `life-transfer-${process.env.DB_PORT}-${Date.now()}`,
    lines: [{ productId: seed.productId, itemCode: STEP49B_SKU, quantity: 10, uom: "Pcs.", verifiedUom: "Pcs." }],
  }, APPROVER);
  assert.equal(transfer.companyStockConserved, true);
  stock = await readCombinedStock(query, { productId: seed.productId });
  assert.equal(stock.shop, 32);
  assert.equal(stock.warehouse, 220);
  assert.equal(stock.combined, 252);

  const saleId = `life-sale-${stamp}`;
  const sale = await postManualTransactions(query, {
    importType: "sales",
    clientRequestId: saleId,
    lines: [{
      productId: seed.productId,
      itemCode: STEP49B_SKU,
      voucherNo: `S-49B-1-${stamp}`,
      voucherLineId: "1",
      quantity: 5,
      uom: "Pcs.",
      verifiedUom: "Pcs.",
    }],
  }, APPROVER);
  stock = await readCombinedStock(query, { productId: seed.productId });
  assert.equal(stock.shop, 27);
  assert.equal(stock.combined, 247);

  const damaged = await postInventoryAdjustment(query, {
    clientRequestId: `life-damage-${process.env.DB_PORT}-${Date.now()}`,
    lines: [{
      productId: seed.productId,
      itemCode: STEP49B_SKU,
      bucket: "shop",
      reason: "damaged",
      quantity: 2,
      uom: "Pcs.",
      verifiedUom: "Pcs.",
      direction: "decrease",
    }],
  }, APPROVER);
  stock = await readCombinedStock(query, { productId: seed.productId });
  assert.equal(stock.combined, 245);

  const duplicate = await postManualTransactions(query, {
    importType: "sales",
    clientRequestId: saleId,
    lines: [{
      productId: seed.productId,
      itemCode: STEP49B_SKU,
      voucherNo: `S-49B-1-${stamp}`,
      voucherLineId: "1",
      quantity: 5,
      uom: "Pcs.",
      verifiedUom: "Pcs.",
    }],
  }, APPROVER);
  assert.equal(duplicate.idempotentReplay, true);
  stock = await readCombinedStock(query, { productId: seed.productId });
  assert.equal(stock.combined, 245);

  const reversed = await reverseIsolatedPosting(query, damaged.identity, APPROVER, "Authorized reversal of damaged removal");
  assert.equal(reversed.reversed, true);
  stock = await readCombinedStock(query, { productId: seed.productId });
  assert.equal(stock.combined, 247);

  const beforeInvalid = await readCombinedStock(query, { productId: seed.productId });
  await assert.rejects(() => postManualTransactions(query, {
    importType: "purchase",
    clientRequestId: `life-invalid-${process.env.DB_PORT}-${Date.now()}`,
    lines: [
      { productId: seed.productId, itemCode: STEP49B_SKU, voucherNo: `P-49B-BAD-${stamp}`, voucherLineId: "1", quantity: 3, uom: "Pcs.", verifiedUom: "Pcs." },
      { productId: seed.productId, itemCode: STEP49B_SKU, voucherNo: `P-49B-BAD-${stamp}`, voucherLineId: "2", quantity: 3, uom: "Carton", verifiedUom: "Pcs." },
    ],
  }, APPROVER));
  stock = await readCombinedStock(query, { productId: seed.productId });
  assert.equal(stock.combined, beforeInvalid.combined);
  assert.equal(stock.warehouse, beforeInvalid.warehouse);

  const concurrentBefore = await readCombinedStock(query, { productId: seed.productId });
  const results = await Promise.allSettled([
    postInventoryAdjustment(query, {
      clientRequestId: `life-conc-a-${process.env.DB_PORT}-${Date.now()}`,
      lines: [{
        productId: seed.productId,
        itemCode: STEP49B_SKU,
        bucket: "shop",
        reason: "missing",
        quantity: 1,
        uom: "Pcs.",
        verifiedUom: "Pcs.",
        direction: "decrease",
        expectedBefore: concurrentBefore.shop,
      }],
    }, APPROVER),
    postInventoryAdjustment(query, {
      clientRequestId: `life-conc-b-${process.env.DB_PORT}-${Date.now()}`,
      lines: [{
        productId: seed.productId,
        itemCode: STEP49B_SKU,
        bucket: "shop",
        reason: "missing",
        quantity: 1,
        uom: "Pcs.",
        verifiedUom: "Pcs.",
        direction: "decrease",
        expectedBefore: concurrentBefore.shop,
      }],
    }, APPROVER),
  ]);
  const fulfilled = results.filter((row) => row.status === "fulfilled");
  const rejected = results.filter((row) => row.status === "rejected");
  assert.equal(fulfilled.length, 1);
  assert.equal(rejected.length, 1);
  stock = await readCombinedStock(query, { productId: seed.productId });
  assert.equal(stock.shop, concurrentBefore.shop - 1);

  const variantBefore = await readCombinedStock(query, { productId: seed.variantParentId, variantId: seed.variantId });
  await postManualTransactions(query, {
    importType: "sales",
    clientRequestId: `life-variant-${process.env.DB_PORT}-${Date.now()}`,
    lines: [{
      productId: seed.variantParentId,
      variantId: seed.variantId,
      itemCode: STEP49B_VARIANT_SKU,
      voucherNo: `S-49B-VAR-${stamp}`,
      voucherLineId: "1",
      quantity: 1,
      uom: "Pcs.",
      verifiedUom: "Pcs.",
      bucket: "shop",
    }],
  }, APPROVER);
  const variantAfter = await readCombinedStock(query, { productId: seed.variantParentId, variantId: seed.variantId });
  assert.equal(variantAfter.shop, variantBefore.shop - 1);

  const uomBefore = await readCombinedStock(query, { productId: seed.uomProductId });
  await postManualTransactions(query, {
    importType: "purchase",
    clientRequestId: `life-uom-${process.env.DB_PORT}-${Date.now()}`,
    lines: [{
      productId: seed.uomProductId,
      itemCode: STEP49B_UOM_SKU,
      voucherNo: `P-49B-UOM-${stamp}`,
      voucherLineId: "1",
      quantity: 2,
      uom: "Carton",
      verifiedUom: "Pcs.",
    }],
  }, APPROVER);
  const uomAfter = await readCombinedStock(query, { productId: seed.uomProductId });
  assert.equal(uomAfter.warehouse, uomBefore.warehouse + 24);

  await conn.query("UPDATE product_stock_counts SET reserved_stock = 3 WHERE product_id = ? AND bucket = 'shop'", [seed.uomProductId]);
  await assert.rejects(() => postManualTransactions(query, {
    importType: "sales",
    clientRequestId: `life-reserve-${process.env.DB_PORT}-${Date.now()}`,
    lines: [{
      productId: seed.uomProductId,
      itemCode: STEP49B_UOM_SKU,
      voucherNo: `S-49B-RES-${stamp}`,
      voucherLineId: "1",
      quantity: 8,
      uom: "Pcs.",
      verifiedUom: "Pcs.",
    }],
  }, APPROVER));

  const websiteSkip = await postManualTransactions(query, {
    importType: "sales",
    clientRequestId: `life-web-${process.env.DB_PORT}-${Date.now()}`,
    lines: [{
      productId: seed.productId,
      itemCode: STEP49B_SKU,
      voucherNo: `S-49B-WEB-${stamp}`,
      voucherLineId: "1",
      quantity: 1,
      uom: "Pcs.",
      verifiedUom: "Pcs.",
      websiteOrderRef: STEP49B_WEBSITE_ORDER,
    }],
  }, APPROVER);
  assert.equal(websiteSkip.lines[0].skipped, true);
  const afterWebsite = await readCombinedStock(query, { productId: seed.productId });
  assert.equal(afterWebsite.shop, stock.shop);

  await postBtcResolution(query, {
    clientRequestId: `life-btc-${process.env.DB_PORT}-${Date.now()}`,
    productId: seed.productId,
    itemCode: STEP49B_SKU,
    bucket: "shop",
    quantity: 1,
    uom: "Pcs.",
    verifiedUom: "Pcs.",
    reason: "btc_resolution",
    direction: "decrease",
  }, APPROVER);

  const [audits] = await conn.query(
    "SELECT COUNT(*) AS n FROM product_stock_audit_logs WHERE product_id = ?",
    [seed.productId]
  );
  assert.ok(Number(audits[0].n) > 0);
  assert.equal(await websiteStock(conn, seed.productId), websiteBefore);

  await postApprovedCounts(query, {
    bucket: "shop",
    sessionRef: `CNT-49B-${process.env.DB_PORT}-${Date.now()}`,
    lines: [{ productId: seed.productId, itemCode: STEP49B_SKU, newCount: "", uom: "Pcs." }],
  }, APPROVER).catch((error) => {
    assert.match(String(error.message), /counted quantity/i);
  });

  } finally {
    await conn.end();
  }
});

test("STEP49-B isolated posting HTTP gates", { skip: !isolatedReady() }, async () => {
  process.env.GC_ISOLATED_TEST = "true";
  process.env.DOTENV_CONFIG_PATH = ensureIsolatedInventoryEnvFile();
  await prepareStep49bIsolatedPostingDatabase(process.env.DB_NAME);
  const seedConn = await connection();
  try {
    const [admins] = await seedConn.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [STEP49B_ADMIN_EMAIL]);
    if (!admins.length) await seedStep49bIsolatedInventory(seedConn, process.env.DB_NAME);
  } finally {
    await seedConn.end();
  }
  const port = inventoryIsolatedListenPort();
  const child = spawn(process.execPath, [path.join(here, "../server.js")], {
    cwd: path.join(here, ".."),
    env: inventoryIsolatedServerEnv({
      PORT: String(port),
      GC_ISOLATED_TEST: "true",
      DB_HOST: process.env.DB_HOST,
      DB_PORT: process.env.DB_PORT,
      DB_USER: process.env.DB_USER,
      DB_PASSWORD: process.env.DB_PASSWORD,
      DB_NAME: process.env.DB_NAME,
    }),
    stdio: ["ignore", "pipe", "pipe"],
  });
  try {
    await waitForOwnedHealth(child, port);
    const login = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: STEP49B_ADMIN_EMAIL, password: STEP49B_PASSWORD }),
    });
    const payload = await login.json();
    assert.equal(login.status, 200, payload.message || "login failed");
    const gates = await fetch(`http://127.0.0.1:${port}/api/admin/inventory/posting/gates`, {
      headers: { Authorization: `Bearer ${payload.token}` },
    });
    const body = await gates.json();
    assert.equal(gates.status, 200);
    assert.equal(body.productionPostingEnabled, false);
    assert.equal(body.isolatedPostingEnabled, true);
    assert.equal(body.websiteStockWrites, false);
  } finally {
    await stopIsolatedApi(child);
  }
});
