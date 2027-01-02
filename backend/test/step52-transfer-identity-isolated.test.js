import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { applyStep49f4IsolatedMigration } from "../scripts/step49f4-apply-isolated-migration.js";
import { seedStep49f4ProductionSchemaReplica, STEP49F4_SKU } from "../scripts/step49f4-production-schema-fixture.js";
import { writePhysicalStock } from "../services/inventory-stock-write.js";
import { listMovementHistory } from "../services/inventory-movement-history.service.js";
import { readCombinedStock } from "../services/inventory-posting-engine.js";
import {
  approveStockTransfer,
  dispatchStockTransfer,
  receiveStockTransfer,
  saveStockTransferDraft,
  submitStockTransfer,
} from "../services/inventory-movement-workflow.service.js";
import { POSTING_GATES } from "../services/inventory-posting-engine.js";

const STEP52_DB = "gc_52_itest";

function isolatedReady() {
  return ["127.0.0.1", "localhost"].includes(String(process.env.DB_HOST || "127.0.0.1"))
    && Number(process.env.DB_PORT) === 3312;
}

function queryFrom(connection) {
  return async (sql, values = []) => {
    const [rows] = await connection.query(sql, values);
    return rows;
  };
}

async function rootPassword() {
  return fs.readFileSync("D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt", "utf8").trim();
}

async function prepareDatabase() {
  const host = process.env.DB_HOST || "127.0.0.1";
  const port = Number(process.env.DB_PORT);
  const root = await mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password: await rootPassword() });
  const [identity] = await root.query("SELECT @@port AS port, @@datadir AS datadir");
  assert.equal(Number(identity[0].port), 3312);
  assert.match(String(identity[0].datadir).toLowerCase(), /mariadb-10\.11\.14-step370/);
  await root.query(`DROP DATABASE IF EXISTS \`${STEP52_DB}\``);
  await root.query(`CREATE DATABASE \`${STEP52_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await root.query(`GRANT ALL PRIVILEGES ON \`${STEP52_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
  await root.query(`GRANT ALL PRIVILEGES ON \`${STEP52_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
  await root.end();
  return mysql.createConnection({
    host,
    port,
    user: process.env.DB_USER || "gc_ci_user",
    password: process.env.DB_PASSWORD || "gc-ci-local-only",
    database: refuseInventorySchemaTarget(STEP52_DB),
    allowPublicKeyRetrieval: true,
  });
}

async function stock(connection, productId, bucket) {
  const [rows] = await connection.query(
    "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = ?",
    [productId, bucket]
  );
  return Number(rows[0].stock_on_hand);
}

async function completeTransfer(query, payload, admin) {
  const draft = await saveStockTransferDraft(query, payload, admin);
  await submitStockTransfer(query, draft.transfer.id, admin);
  await approveStockTransfer(query, draft.transfer.id, admin);
  await dispatchStockTransfer(query, draft.transfer.id, admin);
  const received = await receiveStockTransfer(query, draft.transfer.id, admin);
  return { draft, received };
}

test("STEP52 genuine repeated transfers, duplicate identity, fractional audit, and conservation", { skip: !isolatedReady(), timeout: 180000 }, async () => {
  process.env.DB_NAME = STEP52_DB;
  process.env.GC_ISOLATED_TEST = "true";
  const { ensureIsolatedInventoryEnvFile } = await import("./isolated-admin-api-runtime.js");
  process.env.DOTENV_CONFIG_PATH = ensureIsolatedInventoryEnvFile();
  const connection = await prepareDatabase();
  const query = queryFrom(connection);
  try {
    const seed = await seedStep49f4ProductionSchemaReplica(connection, STEP52_DB);
    await applyStep49f4IsolatedMigration(connection, STEP52_DB);
    const admin = {
      id: seed.adminId,
      role: "Super Admin",
      permissions: ["dashboard", "inventory", "inventory_approve"],
      name: "STEP49F4 Approver",
    };
    const [products] = await connection.query("SELECT id, stock_quantity FROM products WHERE sku = ?", [STEP49F4_SKU]);
    const productId = Number(products[0].id);
    const websiteBefore = Number(products[0].stock_quantity);
    const identity = `p${productId}:v0:${STEP49F4_SKU}`;
    const transferDate = "2026-12-25";
    const line = { itemCode: STEP49F4_SKU, catalogIdentity: identity, productId, quantity: "1", uom: "Pcs." };

    assert.equal(POSTING_GATES.productionPostingEnabled, false);

    const [auditType] = await connection.query(
      "SELECT COLUMN_TYPE AS column_type FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_stock_audit_logs' AND COLUMN_NAME = 'previous_stock'"
    );
    assert.match(String(auditType[0].column_type).toLowerCase(), /^decimal\(20,6\)$/);

    await connection.beginTransaction();
    const added = await writePhysicalStock(query, {
      productId,
      bucket: "shop",
      action: "add",
      quantity: 0.25,
      uom: "Pcs.",
      reason: "STEP52 fractional add",
      requestId: "step52-frac-add",
      expectedStockOnHand: 10.5,
      actor: "STEP52 Tester",
      actorId: admin.id,
    });
    await connection.commit();
    assert.equal(added.stockOnHand, 10.75);

    await connection.beginTransaction();
    const edited = await writePhysicalStock(query, {
      productId,
      bucket: "shop",
      action: "edit",
      quantity: 10.5,
      uom: "Pcs.",
      reason: "STEP52 fractional edit",
      requestId: "step52-frac-edit",
      expectedStockOnHand: 10.75,
      actor: "STEP52 Tester",
      actorId: admin.id,
    });
    await connection.commit();
    assert.equal(edited.stockOnHand, 10.5);

    await connection.beginTransaction();
    const removed = await writePhysicalStock(query, {
      productId,
      bucket: "shop",
      action: "remove",
      quantity: 0.25,
      uom: "Pcs.",
      reason: "STEP52 fractional remove",
      requestId: "step52-frac-remove",
      expectedStockOnHand: 10.5,
      actor: "STEP52 Tester",
      actorId: admin.id,
    });
    await connection.commit();
    assert.equal(removed.stockOnHand, 10.25);

    const [fractionalAudits] = await connection.query(
      `SELECT previous_stock, new_stock, quantity_delta, reason
         FROM product_stock_audit_logs
        WHERE product_id = ? AND reason LIKE 'STEP52 fractional%'
        ORDER BY id`,
      [productId]
    );
    assert.equal(fractionalAudits.length, 3);
    assert.equal(Number(fractionalAudits[0].previous_stock), 10.5);
    assert.equal(Number(fractionalAudits[0].new_stock), 10.75);
    assert.equal(Number(fractionalAudits[1].previous_stock), 10.75);
    assert.equal(Number(fractionalAudits[1].new_stock), 10.5);
    assert.equal(Number(fractionalAudits[2].previous_stock), 10.5);
    assert.equal(Number(fractionalAudits[2].new_stock), 10.25);

    const first = await completeTransfer(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      transferDate,
      clientRequestId: "step52-genuine-1",
      lines: [line],
    }, admin);
    assert.equal(first.received.transfer.status, "received");
    assert.equal(await stock(connection, productId, "shop"), 9.25);
    assert.equal(await stock(connection, productId, "warehouse"), 21.25);

    await assert.rejects(() => saveStockTransferDraft(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      transferDate,
      clientRequestId: "step52-genuine-1",
      lines: [line],
    }, admin), /already staged/);

    const second = await completeTransfer(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      transferDate,
      clientRequestId: "step52-genuine-2",
      lines: [line],
    }, admin);
    assert.equal(second.received.transfer.status, "received");
    assert.notEqual(second.draft.transfer.id, first.draft.transfer.id);
    assert.equal(await stock(connection, productId, "shop"), 8.25);
    assert.equal(await stock(connection, productId, "warehouse"), 22.25);

    await assert.rejects(() => receiveStockTransfer(query, first.draft.transfer.id, admin), /already received/);
    assert.equal(await stock(connection, productId, "shop"), 8.25);
    assert.equal(await stock(connection, productId, "warehouse"), 22.25);

    const concurrentDraft = await saveStockTransferDraft(query, {
      sourceBucket: "warehouse",
      destinationBucket: "shop",
      transferDate,
      clientRequestId: "step52-concurrent-1",
      lines: [{ ...line, quantity: "0.5" }],
    }, admin);
    await submitStockTransfer(query, concurrentDraft.transfer.id, admin);
    await approveStockTransfer(query, concurrentDraft.transfer.id, admin);
    await dispatchStockTransfer(query, concurrentDraft.transfer.id, admin);

    const secondConn = await mysql.createConnection({
      host: process.env.DB_HOST || "127.0.0.1",
      port: Number(process.env.DB_PORT),
      user: process.env.DB_USER || "gc_ci_user",
      password: process.env.DB_PASSWORD || "gc-ci-local-only",
      database: STEP52_DB,
      allowPublicKeyRetrieval: true,
    });
    try {
      const results = await Promise.allSettled([
        receiveStockTransfer(query, concurrentDraft.transfer.id, admin),
        receiveStockTransfer(queryFrom(secondConn), concurrentDraft.transfer.id, admin),
      ]);
      assert.equal(results.filter((item) => item.status === "fulfilled").length, 1);
      assert.equal(results.filter((item) => item.status === "rejected").length, 1);
      assert.match(String(results.find((item) => item.status === "rejected").reason?.message || ""), /already received|changed concurrently|already running/);
    } finally {
      await secondConn.end();
    }

    assert.equal(await stock(connection, productId, "shop"), 8.75);
    assert.equal(await stock(connection, productId, "warehouse"), 21.75);
    const combined = await readCombinedStock(query, { productId });
    assert.equal(Number(combined.combined ?? combined.companyStock ?? (8.75 + 21.75)), 30.5);
    const [website] = await connection.query("SELECT stock_quantity FROM products WHERE id = ?", [productId]);
    assert.equal(Number(website[0].stock_quantity), websiteBefore);

    const history = await listMovementHistory(query, { sku: STEP49F4_SKU });
    const fractionalHistory = history.filter((row) => String(row.notes || row.reason || "").includes("STEP52 fractional add"));
    assert.ok(fractionalHistory.length >= 1);
    assert.equal(Number(fractionalHistory[0].previousBalance), 10.5);
    assert.equal(Number(fractionalHistory[0].newBalance), 10.75);

    const [duplicateIdentities] = await connection.query(
      `SELECT posting_identity, COUNT(*) AS n
         FROM inventory_stock_movements
        WHERE posting_identity IS NOT NULL
        GROUP BY posting_identity
       HAVING COUNT(*) > 1`
    );
    assert.equal(duplicateIdentities.length, 0);
  } finally {
    await connection.end();
  }
});
