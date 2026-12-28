import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import test from "node:test";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { applyStep49f4IsolatedMigration } from "../scripts/step49f4-apply-isolated-migration.js";
import { seedStep49f4ProductionSchemaReplica, STEP49F4_SKU } from "../scripts/step49f4-production-schema-fixture.js";
import { ensureInventorySheetPersistenceSchema } from "../scripts/inventory-sheet-persistence-schema.js";
import { writePhysicalStock } from "../services/inventory-stock-write.js";
import { POSTING_GATES, postingSchemaReady } from "../services/inventory-posting-engine.js";
import { postApprovedCounts, postStockTransfer } from "../services/inventory-posting.service.js";
import {
  requireInternalStockWrite,
  requireInternalTransferCompletion,
} from "../services/inventory-internal-gates.js";
import {
  approveStockTransfer,
  dispatchStockTransfer,
  receiveStockTransfer,
  saveStockTransferDraft,
  submitStockTransfer,
} from "../services/inventory-movement-workflow.service.js";

const INTERNAL_DB = "gc_internal_itest";
const ENV_KEYS = [
  "DB_NAME",
  "GC_ISOLATED_TEST",
  "INTERNAL_PHYSICAL_INVENTORY_ENABLED",
  "INTERNAL_STOCK_ADJUSTMENT_ENABLED",
  "INTERNAL_BULK_STOCK_ENABLED",
  "INTERNAL_EXCEL_STOCK_IMPORT_ENABLED",
  "INTERNAL_TRANSFER_SHOP_TO_WAREHOUSE_ENABLED",
  "INTERNAL_TRANSFER_WAREHOUSE_TO_SHOP_ENABLED",
  "INTERNAL_TRANSFER_COMPLETION_ENABLED",
  "INTERNAL_STOCK_HISTORY_WRITES_ENABLED",
];

function isolatedReady() {
  return ["127.0.0.1", "localhost"].includes(String(process.env.DB_HOST || "127.0.0.1"))
    && [3306, 3308, 3312].includes(Number(process.env.DB_PORT || 0));
}

function queryFrom(connection) {
  return async (sql, values = []) => {
    const [rows] = await connection.query(sql, values);
    return rows;
  };
}

async function rootPassword(port) {
  if (Number(port) === 3312) {
    return fs.readFileSync("D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt", "utf8").trim();
  }
  if (Number(port) === 3306) return process.env.DB_PASSWORD || "";
  return "";
}

function runLocalRootSql(sql) {
  const socketPath = process.env.MYSQL_SOCKET || "/var/lib/mysql/mysql.sock";
  const args = ["--protocol=socket", `--socket=${socketPath}`, "-u", "root", "-e", sql];
  try {
    execFileSync("mariadb", args, { stdio: "pipe" });
  } catch {
    execFileSync("mysql", args, { stdio: "pipe" });
  }
}

function createDedicatedDatabaseWithLocalSocket() {
  runLocalRootSql(`DROP DATABASE IF EXISTS \`${INTERNAL_DB}\``);
  runLocalRootSql(`CREATE DATABASE \`${INTERNAL_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  runLocalRootSql(`GRANT ALL PRIVILEGES ON \`${INTERNAL_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`);
  runLocalRootSql(`GRANT ALL PRIVILEGES ON \`${INTERNAL_DB}\`.* TO 'gc_ci_user'@'localhost'`);
}

async function prepareDatabase() {
  const port = Number(process.env.DB_PORT);
  const host = process.env.DB_HOST || "127.0.0.1";
  const password = await rootPassword(port);
  try {
    const admin = await mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password });
    await admin.query(`DROP DATABASE IF EXISTS \`${INTERNAL_DB}\``);
    await admin.query(`CREATE DATABASE \`${INTERNAL_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await admin.query(`GRANT ALL PRIVILEGES ON \`${INTERNAL_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
    await admin.query(`GRANT ALL PRIVILEGES ON \`${INTERNAL_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
    await admin.end();
  } catch (error) {
    if (Number(port) !== 3306) throw error;
    createDedicatedDatabaseWithLocalSocket();
  }
  const user = Number(port) === 3306 ? (process.env.DB_USER || "root") : (process.env.DB_USER || "gc_ci_user");
  const dbPassword = Number(port) === 3306 ? (process.env.DB_PASSWORD || "") : (process.env.DB_PASSWORD || "gc-ci-local-only");
  return mysql.createConnection({
    allowPublicKeyRetrieval: true,
    host,
    port,
    user: Number(port) === 3306 ? user : "root",
    password: Number(port) === 3306 ? dbPassword : password,
    database: refuseInventorySchemaTarget(INTERNAL_DB),
  });
}

function snapshotEnv() {
  return Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
}

function restoreEnv(snapshot) {
  for (const key of ENV_KEYS) {
    if (snapshot[key] === undefined) delete process.env[key];
    else process.env[key] = snapshot[key];
  }
}

function setProductionLikeEnv(overrides = {}) {
  process.env.DB_NAME = INTERNAL_DB;
  process.env.GC_ISOLATED_TEST = "";
  for (const key of ENV_KEYS) {
    if (key.startsWith("INTERNAL_")) delete process.env[key];
  }
  Object.assign(process.env, overrides);
}

async function stock(connection, productId, bucket) {
  const [rows] = await connection.query(
    "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = ?",
    [productId, bucket]
  );
  return Number(rows[0].stock_on_hand);
}

async function websiteStock(connection, productId) {
  const [rows] = await connection.query("SELECT stock_quantity FROM products WHERE id = ?", [productId]);
  return Number(rows[0].stock_quantity);
}

async function stageTransfer(query, payload, admin) {
  const draft = await saveStockTransferDraft(query, payload, admin);
  await submitStockTransfer(query, draft.transfer.id, admin);
  await approveStockTransfer(query, draft.transfer.id, admin);
  await dispatchStockTransfer(query, draft.transfer.id, admin);
  return draft;
}

test("internal inventory operations stay default-OFF and write only when production-safe gates are on", {
  skip: !isolatedReady(),
  timeout: 180000,
}, async () => {
  const previous = snapshotEnv();
  const connection = await prepareDatabase();
  const query = queryFrom(connection);
  try {
    const seed = await seedStep49f4ProductionSchemaReplica(connection, INTERNAL_DB);
    await applyStep49f4IsolatedMigration(connection, INTERNAL_DB);
    await ensureInventorySheetPersistenceSchema(connection);
    const ready = await postingSchemaReady(query);
    assert.equal(ready.ok, true, ready.reason);
    assert.equal(POSTING_GATES.productionPostingEnabled, false);

    const admin = {
      id: seed.adminId,
      role: "Super Admin",
      permissions: ["dashboard", "inventory", "inventory_approve"],
      name: "Internal Inventory Approver",
    };
    const staff = {
      id: seed.adminId,
      role: "Staff",
      permissions: ["inventory"],
      name: "Internal Inventory Staff",
    };
    const productId = Number(seed.productId);
    const identity = `p${productId}:v0:${STEP49F4_SKU}`;
    const websiteBefore = await websiteStock(connection, productId);
    const shopBefore = await stock(connection, productId, "shop");
    const warehouseBefore = await stock(connection, productId, "warehouse");

    setProductionLikeEnv();
    assert.throws(() => requireInternalStockWrite("adjustment"), /disabled/);
    assert.throws(() => requireInternalStockWrite("bulk"), /disabled/);
    assert.throws(() => requireInternalStockWrite("excel"), /disabled/);
    assert.throws(() => requireInternalTransferCompletion("shop", "warehouse"), /disabled/);
    await assert.rejects(
      () => postStockTransfer(query, {
        sourceBucket: "shop",
        destinationBucket: "warehouse",
        approvedWorkflow: true,
        clientRequestId: "internal-direct-off",
        lines: [{ productId, itemCode: STEP49F4_SKU, quantity: "1", uom: "Pcs.", verifiedUom: "Pcs." }],
      }, admin),
      /disabled/
    );
    await assert.rejects(
      () => postApprovedCounts(query, { bucket: "shop", lines: [], sessionRef: "internal-count-off" }, admin),
      /disabled outside isolated/
    );

    const evidenceDraft = await stageTransfer(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      transferDate: "2026-12-26",
      clientRequestId: "internal-evidence-off",
      lines: [{ itemCode: STEP49F4_SKU, catalogIdentity: identity, productId, quantity: "1", uom: "Pcs." }],
    }, admin);
    const evidenceReceived = await receiveStockTransfer(query, evidenceDraft.transfer.id, admin);
    assert.equal(evidenceReceived.transfer.status, "received");
    assert.equal(evidenceReceived.transfer.operationalStockChanged, false);
    assert.equal(await stock(connection, productId, "shop"), shopBefore);
    assert.equal(await stock(connection, productId, "warehouse"), warehouseBefore);

    setProductionLikeEnv({
      INTERNAL_PHYSICAL_INVENTORY_ENABLED: "true",
      INTERNAL_STOCK_ADJUSTMENT_ENABLED: "true",
      INTERNAL_BULK_STOCK_ENABLED: "true",
      INTERNAL_EXCEL_STOCK_IMPORT_ENABLED: "true",
      INTERNAL_TRANSFER_SHOP_TO_WAREHOUSE_ENABLED: "true",
      INTERNAL_TRANSFER_WAREHOUSE_TO_SHOP_ENABLED: "true",
      INTERNAL_TRANSFER_COMPLETION_ENABLED: "true",
      INTERNAL_STOCK_HISTORY_WRITES_ENABLED: "true",
    });
    requireInternalStockWrite("adjustment");
    requireInternalStockWrite("bulk");
    requireInternalStockWrite("excel");

    await connection.beginTransaction();
    const added = await writePhysicalStock(query, {
      productId,
      bucket: "shop",
      action: "add",
      quantity: 1,
      uom: "Pcs.",
      reason: "Internal gated add",
      requestId: "internal-add-1",
      expectedStockOnHand: shopBefore,
      actor: admin.name,
      actorId: admin.id,
    });
    await connection.commit();
    assert.equal(added.stockOnHand, shopBefore + 1);

    await connection.beginTransaction();
    const duplicate = await writePhysicalStock(query, {
      productId,
      bucket: "shop",
      action: "add",
      quantity: 1,
      uom: "Pcs.",
      reason: "Internal gated add",
      requestId: "internal-add-1",
      expectedStockOnHand: shopBefore,
      actor: admin.name,
      actorId: admin.id,
    });
    await connection.commit();
    assert.equal(duplicate.duplicate, true);
    assert.equal(await stock(connection, productId, "shop"), shopBefore + 1);

    await connection.beginTransaction();
    const edited = await writePhysicalStock(query, {
      productId,
      bucket: "shop",
      action: "edit",
      quantity: shopBefore + 0.5,
      uom: "Pcs.",
      reason: "Internal gated edit",
      requestId: "internal-edit-1",
      expectedStockOnHand: shopBefore + 1,
      actor: admin.name,
      actorId: admin.id,
    });
    await connection.commit();
    assert.equal(edited.stockOnHand, shopBefore + 0.5);

    await connection.beginTransaction();
    await assert.rejects(() => writePhysicalStock(query, {
      productId,
      bucket: "shop",
      action: "remove",
      quantity: shopBefore + 5,
      uom: "Pcs.",
      reason: "Internal gated negative",
      requestId: "internal-neg-1",
      expectedStockOnHand: shopBefore + 0.5,
      actor: admin.name,
      actorId: admin.id,
    }), /below zero|negative|cannot go below/);
    await connection.rollback();

    await connection.beginTransaction();
    await assert.rejects(() => writePhysicalStock(query, {
      productId,
      bucket: "shop",
      action: "add",
      quantity: 1,
      uom: "Pcs.",
      reason: "Internal variant blocked",
      requestId: "internal-variant-1",
      variantId: 9,
      actor: admin.name,
      actorId: admin.id,
    }), /Variant-level posting is blocked/);
    await connection.rollback();

    const currentShop = await stock(connection, productId, "shop");
    const workerA = await mysql.createConnection({
      allowPublicKeyRetrieval: true,
      host: process.env.DB_HOST || "127.0.0.1",
      port: Number(process.env.DB_PORT),
      user: connection.config.user,
      password: connection.config.password,
      database: INTERNAL_DB,
    });
    const workerB = await mysql.createConnection({
      allowPublicKeyRetrieval: true,
      host: process.env.DB_HOST || "127.0.0.1",
      port: Number(process.env.DB_PORT),
      user: connection.config.user,
      password: connection.config.password,
      database: INTERNAL_DB,
    });
    try {
      const concurrent = await Promise.allSettled([
        (async () => {
          await workerA.beginTransaction();
          const result = await writePhysicalStock(queryFrom(workerA), {
            productId,
            bucket: "shop",
            action: "add",
            quantity: 1,
            uom: "Pcs.",
            reason: "Internal concurrent A",
            requestId: "internal-concurrent-a",
            expectedStockOnHand: currentShop,
            actor: admin.name,
            actorId: admin.id,
          });
          await workerA.commit();
          return result;
        })(),
        (async () => {
          await workerB.beginTransaction();
          const result = await writePhysicalStock(queryFrom(workerB), {
            productId,
            bucket: "shop",
            action: "add",
            quantity: 1,
            uom: "Pcs.",
            reason: "Internal concurrent B",
            requestId: "internal-concurrent-b",
            expectedStockOnHand: currentShop,
            actor: admin.name,
            actorId: admin.id,
          });
          await workerB.commit();
          return result;
        })(),
      ]);
      const fulfilled = concurrent.filter((item) => item.status === "fulfilled");
      const rejected = concurrent.filter((item) => item.status === "rejected");
      assert.equal(fulfilled.length, 1);
      assert.equal(rejected.length, 1);
      assert.match(String(rejected[0].reason?.message || rejected[0].reason), /Stock changed/);
    } finally {
      await workerA.end();
      await workerB.end();
    }

    const afterConcurrent = await stock(connection, productId, "shop");
    await connection.beginTransaction();
    const removed = await writePhysicalStock(query, {
      productId,
      bucket: "shop",
      action: "remove",
      quantity: 0.5,
      uom: "Pcs.",
      reason: "Internal gated remove",
      requestId: "internal-remove-1",
      expectedStockOnHand: afterConcurrent,
      actor: admin.name,
      actorId: admin.id,
    });
    await connection.commit();
    assert.equal(removed.stockOnHand, afterConcurrent - 0.5);

    const [audits] = await connection.query(
      `SELECT previous_stock, new_stock, reason, actor, changed_by, created_at
         FROM product_stock_audit_logs
        WHERE product_id = ? AND reason LIKE 'Internal gated%'
        ORDER BY id`,
      [productId]
    );
    assert.equal(audits.length >= 3, true);
    assert.equal(audits[0].reason, "Internal gated add");
    assert.equal(Number(audits[0].previous_stock), shopBefore);
    assert.equal(Number(audits[0].new_stock), shopBefore + 1);
    assert.equal(audits[0].actor, admin.name);
    assert.equal(Number(audits[0].changed_by), admin.id);
    assert.ok(audits[0].created_at);

    const staffBlocked = await stageTransfer(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      transferDate: "2026-12-26",
      clientRequestId: "internal-staff-transfer",
      lines: [{ itemCode: STEP49F4_SKU, catalogIdentity: identity, productId, quantity: "1", uom: "Pcs." }],
    }, admin);
    await assert.rejects(
      () => receiveStockTransfer(query, staffBlocked.transfer.id, staff),
      /requires Super Admin or inventory_approve/
    );
    await receiveStockTransfer(query, staffBlocked.transfer.id, admin);

    const shopBeforeTransfer = await stock(connection, productId, "shop");
    const warehouseBeforeTransfer = await stock(connection, productId, "warehouse");
    const combinedBefore = shopBeforeTransfer + warehouseBeforeTransfer;

    const outbound = await stageTransfer(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      transferDate: "2026-12-26",
      clientRequestId: "internal-shop-warehouse",
      lines: [{ itemCode: STEP49F4_SKU, catalogIdentity: identity, productId, quantity: "1", uom: "Pcs." }],
    }, admin);
    const outboundReceived = await receiveStockTransfer(query, outbound.transfer.id, admin);
    assert.equal(outboundReceived.transfer.operationalStockChanged, true);
    assert.equal(await stock(connection, productId, "shop"), shopBeforeTransfer - 1);
    assert.equal(await stock(connection, productId, "warehouse"), warehouseBeforeTransfer + 1);
    assert.equal(
      (await stock(connection, productId, "shop")) + (await stock(connection, productId, "warehouse")),
      combinedBefore
    );
    await assert.rejects(() => receiveStockTransfer(query, outbound.transfer.id, admin), /already received/);

    const inbound = await stageTransfer(query, {
      sourceBucket: "warehouse",
      destinationBucket: "shop",
      transferDate: "2026-12-26",
      clientRequestId: "internal-warehouse-shop",
      lines: [{ itemCode: STEP49F4_SKU, catalogIdentity: identity, productId, quantity: "1", uom: "Pcs." }],
    }, admin);
    const inboundReceived = await receiveStockTransfer(query, inbound.transfer.id, admin);
    assert.equal(inboundReceived.transfer.operationalStockChanged, true);
    assert.equal(await stock(connection, productId, "shop"), shopBeforeTransfer);
    assert.equal(await stock(connection, productId, "warehouse"), warehouseBeforeTransfer);

    await assert.rejects(
      () => postStockTransfer(query, {
        sourceBucket: "shop",
        destinationBucket: "warehouse",
        clientRequestId: "internal-direct-on",
        lines: [{ productId, itemCode: STEP49F4_SKU, quantity: "1", uom: "Pcs.", verifiedUom: "Pcs." }],
      }, admin),
      /internal receipt workflow/
    );

    assert.equal(await websiteStock(connection, productId), websiteBefore);
    assert.equal(POSTING_GATES.websiteStockWrites, false);
    assert.equal(POSTING_GATES.productionPostingEnabled, false);
  } finally {
    restoreEnv(previous);
    await connection.end();
  }
});
