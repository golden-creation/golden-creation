import assert from "node:assert/strict";
import test from "node:test";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { writePhysicalStock } from "../services/inventory-stock-write.js";
import {
  applyPhysicalDelta,
  hydratePostingLine,
  readCombinedStock,
} from "../services/inventory-posting-engine.js";
import { listMovementCatalog } from "../services/inventory-movement-workflow.service.js";

function isolatedReady() {
  try {
    refuseInventorySchemaTarget(process.env.DB_NAME);
    return ["127.0.0.1", "localhost"].includes(String(process.env.DB_HOST || ""))
      && Number(process.env.DB_PORT) === 3312
      && process.env.DB_NAME === "gc_51_itest";
  } catch {
    return false;
  }
}

async function connect() {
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

async function stock(conn, productId, bucket) {
  const [rows] = await conn.query(
    "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = ?",
    [productId, bucket]
  );
  return rows[0] ? Number(rows[0].stock_on_hand) : null;
}

test("STEP51 isolated stock integrity, UOM, posting identity, and transfers", { skip: !isolatedReady() }, async () => {
  const conn = await connect();
  const query = queryFrom(conn);
  const [[product]] = await conn.query("SELECT id, stock_quantity FROM products WHERE sku = '49F7-LIFE' LIMIT 1");
  const productId = Number(product.id);
  const websiteBefore = Number(product.stock_quantity);
  const shopBefore = await stock(conn, productId, "shop");
  const warehouseBefore = await stock(conn, productId, "warehouse");
  const stamp = Date.now();

  try {
    await conn.beginTransaction();
    const added = await writePhysicalStock(query, {
      productId,
      bucket: "shop",
      action: "add",
      quantity: 1,
      uom: "Pcs.",
      reason: "STEP51 isolated add",
      requestId: `step51-add-${stamp}`,
      expectedStockOnHand: shopBefore,
      actor: "STEP51 Tester",
      actorId: 1,
    });
    await conn.commit();
    assert.equal(added.duplicate, false);
    assert.equal(added.stockOnHand, shopBefore + 1);
    const [identityRows] = await conn.query(
      "SELECT posting_identity, reason FROM inventory_stock_movements WHERE posting_identity = ?",
      [added.postingIdentity]
    );
    assert.equal(identityRows.length, 1);
    assert.equal(identityRows[0].reason, "STEP51 isolated add");
    assert.doesNotMatch(String(identityRows[0].reason), /\[request:/);

    await conn.beginTransaction();
    const duplicate = await writePhysicalStock(query, {
      productId,
      bucket: "shop",
      action: "add",
      quantity: 1,
      uom: "Pcs.",
      reason: "Different reason must not hide a duplicate identity",
      requestId: `step51-add-${stamp}`,
      actor: "STEP51 Tester",
    });
    await conn.commit();
    assert.equal(duplicate.duplicate, true);
    assert.equal(await stock(conn, productId, "shop"), shopBefore + 1);

    await conn.beginTransaction();
    await assert.rejects(
      () => writePhysicalStock(query, {
        productId,
        bucket: "shop",
        action: "add",
        quantity: 1,
        reason: "Stale form",
        requestId: `step51-stale-${stamp}`,
        expectedStockOnHand: shopBefore,
      }),
      /Stock changed/
    );
    await conn.rollback();

    const boxed = await (async () => {
      await conn.beginTransaction();
      const result = await writePhysicalStock(query, {
        productId,
        bucket: "warehouse",
        action: "add",
        quantity: 1,
        uom: "Box",
        reason: "Box receipt",
        requestId: `step51-box-${stamp}`,
        expectedStockOnHand: warehouseBefore,
      });
      await conn.commit();
      return result;
    })();
    assert.equal(boxed.stockOnHand, warehouseBefore + 10);

    await conn.beginTransaction();
    const packed = await writePhysicalStock(query, {
      productId,
      bucket: "warehouse",
      action: "remove",
      quantity: 1,
      uom: "Pack",
      reason: "Pack issue",
      requestId: `step51-pack-${stamp}`,
    });
    await conn.commit();
    assert.equal(packed.stockOnHand, warehouseBefore + 6);

    await conn.beginTransaction();
    const fractional = await writePhysicalStock(query, {
      productId,
      bucket: "shop",
      action: "add",
      quantity: 0.25,
      uom: "Pcs.",
      reason: "Fractional receipt",
      requestId: `step51-frac-${stamp}`,
    });
    await conn.commit();
    assert.equal(fractional.stockOnHand, shopBefore + 1.25);

    await conn.beginTransaction();
    await assert.rejects(
      () => writePhysicalStock(query, {
        productId,
        bucket: "shop",
        action: "remove",
        quantity: 9999,
        reason: "Over-issue",
        requestId: `step51-neg-${stamp}`,
      }),
      /below zero|negative/
    );
    await conn.rollback();

    async function runWrite(payload) {
      const worker = await connect();
      try {
        await worker.beginTransaction();
        const result = await writePhysicalStock(queryFrom(worker), payload);
        await worker.commit();
        return result;
      } catch (error) {
        await worker.rollback().catch(() => {});
        throw error;
      } finally {
        await worker.end();
      }
    }

    const concurrent = await Promise.allSettled([
      runWrite({
        productId,
        bucket: "shop",
        action: "add",
        quantity: 1,
        reason: "Concurrent first",
        requestId: `step51-conc-a-${stamp}`,
      }),
      runWrite({
        productId,
        bucket: "shop",
        action: "add",
        quantity: 1,
        reason: "Concurrent second",
        requestId: `step51-conc-b-${stamp}`,
      }),
    ]);
    assert.equal(concurrent.filter((item) => item.status === "fulfilled").length, 2);
    assert.equal(await stock(conn, productId, "shop"), shopBefore + 3.25);

    const beforeDup = await stock(conn, productId, "shop");
    const duplicatePayload = {
      productId,
      bucket: "shop",
      action: "add",
      quantity: 1,
      reason: "Concurrent duplicate",
      requestId: `step51-dup-${stamp}`,
    };
    const duplicateRace = await Promise.allSettled([
      runWrite(duplicatePayload),
      runWrite(duplicatePayload),
    ]);
    const duplicateWins = duplicateRace.filter((item) => item.status === "fulfilled");
    assert.equal(duplicateWins.length >= 1, true);
    assert.equal(await stock(conn, productId, "shop"), beforeDup + 1);

    async function transfer(sourceBucket, destinationBucket, identity) {
      await conn.beginTransaction();
      const before = await readCombinedStock(query, { productId });
      const hydrated = await hydratePostingLine(query, {
        productId,
        itemCode: "49F7-LIFE",
        quantity: 1,
        uom: "Pcs.",
        verifiedUom: "Pcs.",
      });
      await applyPhysicalDelta(query, {
        ...hydrated,
        bucket: sourceBucket,
        delta: -1,
        adjustmentType: "transfer_out",
        reason: `Transfer ${sourceBucket} to ${destinationBucket}`,
        ledgerIdentity: identity,
        ledgerSequence: 1,
        itemCode: "49F7-LIFE",
      }, { id: 1, name: "STEP51 Approver" });
      await applyPhysicalDelta(query, {
        ...hydrated,
        bucket: destinationBucket,
        delta: 1,
        requireRecorded: false,
        adjustmentType: "transfer_in",
        reason: `Transfer ${sourceBucket} to ${destinationBucket}`,
        ledgerIdentity: identity,
        ledgerSequence: 2,
        itemCode: "49F7-LIFE",
      }, { id: 1, name: "STEP51 Approver" });
      const after = await readCombinedStock(query, { productId });
      assert.equal(after.combined, before.combined);
      await conn.commit();
      return { before, after };
    }

    const shopToWarehouse = await transfer("shop", "warehouse", `step51-s2w-${stamp}`);
    assert.equal(shopToWarehouse.after.shop, shopToWarehouse.before.shop - 1);
    assert.equal(shopToWarehouse.after.warehouse, shopToWarehouse.before.warehouse + 1);
    const warehouseToShop = await transfer("warehouse", "shop", `step51-w2s-${stamp}`);
    assert.equal(warehouseToShop.after.combined, shopToWarehouse.after.combined);
    const [transferLedger] = await conn.query(
      "SELECT posting_identity FROM inventory_stock_movements WHERE posting_identity LIKE ?",
      [`led:step51-s2w-${stamp}:%`]
    );
    assert.equal(transferLedger.length, 2);

    const [[websiteAfter]] = await conn.query("SELECT stock_quantity FROM products WHERE id = ?", [productId]);
    assert.equal(Number(websiteAfter.stock_quantity), websiteBefore);

    const [barcodeRows] = await conn.query("SELECT barcode FROM products WHERE id = ?", [productId]);
    assert.equal(barcodeRows[0].barcode, "8901000000011");
    const transferCatalog = await listMovementCatalog(query, { q: "8901000000011" });
    const lifeCatalog = transferCatalog.find((row) => row.itemCode === "49F7-LIFE");
    assert.equal(Boolean(lifeCatalog), true);
    assert.equal(lifeCatalog.shopQty, await stock(conn, productId, "shop"));
    assert.equal(lifeCatalog.warehouseQty, await stock(conn, productId, "warehouse"));
  } finally {
    await conn.end();
  }
});
