import assert from "node:assert/strict";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import test from "node:test";
import dotenv from "dotenv";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import {
  applyStep49f7IsolatedSql,
  inspectStep49f7MigrationState,
} from "../scripts/step49f7-apply-isolated-migration.js";
import {
  resetStep49f7IsolatedPreMigrationState,
  seedStep49f7ProductionSchemaReplica,
  snapshotStep49f7Balances,
  STEP49F7_SKU,
} from "../scripts/step49f7-production-schema-fixture.js";
import { POSTING_GATES } from "../services/inventory-posting-engine.js";
import { SELLABLE_STOCK_POLICY } from "../services/inventory-sellable-stock-policy.js";
import { postManualTransactions } from "../services/inventory-posting.service.js";
import { readCombinedStock } from "../services/inventory-posting-engine.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH, override: true });

const MARIADB_BIN = "D:\\gc-test-environments\\mariadb-10.11.14-step370\\binaries\\mariadb-10.11.14-winx64\\bin\\mysql.exe";
const VERIFY_SQL = new URL("../scripts/step49f7-post-migration-readonly-verification.sql", import.meta.url);

function isolatedReady(database) {
  try {
    refuseInventorySchemaTarget(database);
    return ["127.0.0.1", "localhost"].includes(String(process.env.DB_HOST || ""))
      && Number(process.env.DB_PORT) === 3312
      && process.env.DB_NAME === "gc_49f7_itest";
  } catch {
    return false;
  }
}

async function connect(database) {
  return mysql.createConnection({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: refuseInventorySchemaTarget(database),
    allowPublicKeyRetrieval: true,
  });
}

function queryFrom(conn) {
  return async (sql, values = []) => {
    const [rows] = await conn.query(sql, values);
    return rows;
  };
}

function runSqlFile(database, sqlPath) {
  const result = spawnSync(
    MARIADB_BIN,
    ["-h", process.env.DB_HOST, "-P", String(process.env.DB_PORT), "-u", process.env.DB_USER, "--database", database, "--batch", "--raw"],
    {
      input: fs.readFileSync(sqlPath, "utf8"),
      env: { ...process.env, MYSQL_PWD: process.env.DB_PASSWORD },
      encoding: "utf8",
    }
  );
  return result;
}

function applyOrThrow(database) {
  return applyStep49f7IsolatedSql({
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT),
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database,
  });
}

async function expectConflict(database, mutate) {
  const conn = await connect(database);
  try {
    await seedStep49f7ProductionSchemaReplica(conn, database);
    await resetStep49f7IsolatedPreMigrationState(conn, database);
    const before = await snapshotStep49f7Balances(conn);
    await mutate(conn);
    assert.throws(() => applyOrThrow(database), /STOP:|conflicting|MAIN_STORE|Godown|duplicate|shop location/i);
    const after = await snapshotStep49f7Balances(conn);
    assert.deepEqual(after.stock, before.stock);
    assert.deepEqual(after.website, before.website);
    assert.deepEqual(after.uom, before.uom);
    const state = await inspectStep49f7MigrationState(conn);
    assert.equal(state.pieces.warehouse, false);
    assert.equal(state.pieces.postingIdentity, false);
  } finally {
    await conn.end();
  }
}

test("STEP49-F7 warehouse location and consolidated migration", { skip: !isolatedReady(process.env.DB_NAME) }, async () => {
  process.env.GC_ISOLATED_TEST = "true";
  if (!process.env.DOTENV_CONFIG_PATH) {
    const { ensureIsolatedInventoryEnvFile } = await import("./isolated-admin-api-runtime.js");
    process.env.DOTENV_CONFIG_PATH = ensureIsolatedInventoryEnvFile();
  }
  const conn = await connect("gc_49f7_itest");
  const query = queryFrom(conn);
  try {
    const seed = await seedStep49f7ProductionSchemaReplica(conn, "gc_49f7_itest");
    await resetStep49f7IsolatedPreMigrationState(conn, "gc_49f7_itest");
    const before = await snapshotStep49f7Balances(conn);
    assert.equal(before.locations.length, 1);
    assert.equal(before.locations[0].code, "MAIN_STORE");
    assert.equal(before.locations[0].normalized_name, "mainstore");

    const pre = await inspectStep49f7MigrationState(conn);
    assert.equal(pre.status, "not_applied");

    applyOrThrow("gc_49f7_itest");
    const afterFirst = await inspectStep49f7MigrationState(conn);
    assert.equal(afterFirst.status, "complete");
    const firstSnapshot = await snapshotStep49f7Balances(conn);

    applyOrThrow("gc_49f7_itest");
    const afterSecond = await inspectStep49f7MigrationState(conn);
    assert.equal(afterSecond.status, "complete");
    const secondSnapshot = await snapshotStep49f7Balances(conn);
    assert.deepEqual(secondSnapshot.locations, firstSnapshot.locations);

    assert.equal(afterSecond.mainStorePreserved, true);
    assert.equal(afterSecond.activeShop, 1);
    assert.equal(afterSecond.activeWarehouse, 1);
    assert.equal(afterSecond.godown, 0);
    assert.equal(afterSecond.warehouseExact.length, 1);
    assert.notEqual(Number(afterSecond.warehouseExact[0].id), 1);
    assert.equal(Number(afterSecond.warehouseExact[0].website_eligible), 0);

    const afterMigration = await snapshotStep49f7Balances(conn);
    assert.deepEqual(afterMigration.stock, before.stock);
    assert.deepEqual(afterMigration.website, before.website);
    assert.deepEqual(afterMigration.uom, before.uom);
    assert.deepEqual(afterMigration.history, before.history);
    assert.deepEqual(
      afterMigration.locations.find((row) => Number(row.id) === 1),
      before.locations[0]
    );

    const [historicalIdentity] = await conn.query(
      "SELECT posting_identity FROM inventory_stock_movements WHERE id = ?",
      [seed.historicalMovementId]
    );
    assert.equal(historicalIdentity[0].posting_identity, null);

    const verify = runSqlFile("gc_49f7_itest", VERIFY_SQL);
    assert.equal(verify.status, 0, verify.stderr);
    assert.match(verify.stdout, /main_store_preserved\tPASS/);
    assert.match(verify.stdout, /active_warehouse_location_unique\tPASS/);
    assert.match(verify.stdout, /posting_identity_unique\tPASS/);
    assert.match(verify.stdout, /no_godown_location\tPASS/);
    assert.match(verify.stdout, /historical_posting_identity_null\tPASS/);

    const warehouseId = Number(afterSecond.warehouseExact[0].id);
    const approver = {
      id: seed.adminId,
      role: "Super Admin",
      permissions: ["dashboard", "inventory", "inventory_approve"],
      name: "STEP49F7 Approver",
    };
    const stamp = String(Date.now());
    const purchase = await postManualTransactions(query, {
      importType: "purchase",
      clientRequestId: `f7-wh-${stamp}`,
      lines: [{
        productId: seed.productId,
        itemCode: STEP49F7_SKU,
        voucherNo: `P-49F7-${stamp}`,
        voucherLineId: "1",
        quantity: "1.250000",
        uom: "Pcs.",
        verifiedUom: "Pcs.",
        bucket: "warehouse",
      }],
    }, approver);
    assert.equal(purchase.posted, true);
    const [posted] = await conn.query(
      `SELECT location_id, posting_identity
         FROM inventory_stock_movements
        WHERE posting_identity IS NOT NULL
        ORDER BY id DESC
        LIMIT 1`
    );
    assert.equal(Number(posted[0].location_id), warehouseId);
    const afterPost = await readCombinedStock(query, { productId: seed.productId });
    assert.equal(afterPost.warehouse, 5.25);

    assert.equal(POSTING_GATES.productionPostingEnabled, false);
    assert.equal(POSTING_GATES.websiteStockWrites, false);
    assert.equal(POSTING_GATES.busyApiNetworkEnabled, false);
    assert.equal(POSTING_GATES.googleSheetsSyncEnabled, false);
    assert.equal(SELLABLE_STOCK_POLICY.executionEnabled, false);
  } finally {
    await conn.end();
  }
});

test("STEP49-F7 conflicting location configuration fails safely", { skip: !isolatedReady(process.env.DB_NAME) }, async () => {
  await expectConflict("gc_49f7_conflict_itest", async (conn) => {
    await conn.query(
      `INSERT INTO inventory_locations
        (code, name, normalized_name, stock_bucket, website_eligible, status)
       VALUES ('WAREHOUSE', 'Warehouse', 'warehouse', 'warehouse', 1, 'Active')`
    );
  });

  const conn = await connect("gc_49f7_conflict_itest");
  try {
    await resetStep49f7IsolatedPreMigrationState(conn, "gc_49f7_conflict_itest");
    await conn.query("UPDATE inventory_locations SET name = 'Changed Store' WHERE id = 1");
    assert.throws(() => applyOrThrow("gc_49f7_conflict_itest"), /MAIN_STORE/);
    await conn.query("UPDATE inventory_locations SET name = 'Main Store' WHERE id = 1");

    await conn.query(
      `INSERT INTO inventory_locations
        (code, name, normalized_name, stock_bucket, website_eligible, status)
       VALUES ('GODOWN', 'Godown', 'godown', 'godown', 0, 'Active')`
    );
    assert.throws(() => applyOrThrow("gc_49f7_conflict_itest"), /Godown/);
    await conn.query("DELETE FROM inventory_locations WHERE code = 'GODOWN'");

    await conn.query(
      `INSERT INTO inventory_locations
        (code, name, normalized_name, stock_bucket, website_eligible, status)
       VALUES
        ('WAREHOUSE', 'Warehouse', 'warehouse', 'warehouse', 0, 'Active'),
        ('WH2', 'Second Warehouse', 'secondwarehouse', 'warehouse', 0, 'Active')`
    );
    assert.throws(() => applyOrThrow("gc_49f7_conflict_itest"), /duplicate|conflicting/i);
  } finally {
    await conn.end();
  }
});

test("STEP49-F7 partial MariaDB DDL apply is detectable and recoverable", { skip: !isolatedReady(process.env.DB_NAME) }, async () => {
  const conn = await connect("gc_49f7_partial_itest");
  try {
    await seedStep49f7ProductionSchemaReplica(conn, "gc_49f7_partial_itest");
    await resetStep49f7IsolatedPreMigrationState(conn, "gc_49f7_partial_itest");
    const before = await snapshotStep49f7Balances(conn);
    await conn.query("ALTER TABLE inventory_stock_movements ADD COLUMN posting_identity VARCHAR(160) NULL AFTER reason");
    const partial = await inspectStep49f7MigrationState(conn);
    assert.equal(partial.status, "partial");
    assert.equal(partial.pieces.postingIdentity, true);
    assert.equal(partial.pieces.uniqueIndex, false);
    assert.equal(partial.pieces.warehouse, false);
    assert.equal(partial.recoverableByRerun, true);

    applyOrThrow("gc_49f7_partial_itest");
    const recovered = await inspectStep49f7MigrationState(conn);
    assert.equal(recovered.status, "complete");
    applyOrThrow("gc_49f7_partial_itest");
    const again = await inspectStep49f7MigrationState(conn);
    assert.equal(again.status, "complete");
    const after = await snapshotStep49f7Balances(conn);
    assert.deepEqual(after.stock, before.stock);
    assert.equal(after.locations.filter((row) => row.code === "WAREHOUSE").length, 1);
  } finally {
    await conn.end();
  }
});
