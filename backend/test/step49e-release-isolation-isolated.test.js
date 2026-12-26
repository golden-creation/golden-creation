import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import mysql from "mysql2/promise";
import { spawn } from "node:child_process";
import fs from "node:fs";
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
  STEP49B_STAFF_EMAIL,
} from "../scripts/step49b-seed-isolated-inventory.js";
import { postManualTransactions } from "../services/inventory-posting.service.js";
import { readCombinedStock } from "../services/inventory-posting-engine.js";
import { applyStep49dIsolatedMigration, sha256File } from "../scripts/step49d-inventory-migration-runner.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const here = path.dirname(fileURLToPath(import.meta.url));
const APPROVER = {
  id: null,
  role: "Super Admin",
  permissions: ["dashboard", "inventory", "inventory_approve"],
  name: "STEP49E Approver",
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

test("STEP49-E isolated candidate keeps production auth, ledger history and posting gates", { skip: !isolatedReady() }, async () => {
  process.env.GC_ISOLATED_TEST = "true";
  process.env.DOTENV_CONFIG_PATH = ensureIsolatedInventoryEnvFile();
  await prepareStep49bIsolatedPostingDatabase(process.env.DB_NAME);
  const conn = await connection();
  const query = queryFrom(conn);
  const stamp = `${process.env.DB_PORT}-${Date.now()}`;
  try {
    const first = await applyStep49dIsolatedMigration(conn, process.env.DB_NAME);
    const second = await applyStep49dIsolatedMigration(conn, process.env.DB_NAME);
    assert.equal(first.sqlChecksum, second.sqlChecksum);
    assert.equal(first.productionExecuted, false);
    assert.equal(sha256File(path.join(here, "../scripts/step49d-inventory-migration.sql")), first.sqlChecksum);

    const [beforeLedger] = await conn.query("SELECT COUNT(*) AS n FROM inventory_order_movements");
    const [beforeHistory] = await conn.query(
      "SELECT COUNT(*) AS n FROM inventory_sheet_sync_history WHERE spreadsheet_id = 'inventory-posting' OR worksheet_key IN ('inventory_posting', 'inventory_posting_wf')"
    );
    const seed = await seedStep49bIsolatedInventory(conn, process.env.DB_NAME);
    APPROVER.id = seed.approverId;
    const [afterSeedLedger] = await conn.query("SELECT COUNT(*) AS n FROM inventory_order_movements");
    const [afterSeedHistory] = await conn.query(
      "SELECT COUNT(*) AS n FROM inventory_sheet_sync_history WHERE spreadsheet_id = 'inventory-posting' OR worksheet_key IN ('inventory_posting', 'inventory_posting_wf')"
    );
    assert.equal(Number(afterSeedLedger[0].n), Number(beforeLedger[0].n));
    assert.equal(Number(afterSeedHistory[0].n), Number(beforeHistory[0].n));

    const purchase = await postManualTransactions(query, {
      importType: "purchase",
      clientRequestId: `e-purchase-${stamp}`,
      lines: [{
        productId: seed.productId,
        itemCode: STEP49B_SKU,
        voucherNo: `P-49E-${stamp}`,
        voucherLineId: "1",
        quantity: 1,
        uom: "Pcs.",
        verifiedUom: "Pcs.",
      }],
    }, APPROVER);
    assert.equal(purchase.posted, true);
    await assert.rejects(() => postManualTransactions(query, {
      importType: "purchase",
      clientRequestId: `e-purchase-dup-${stamp}`,
      lines: [{
        productId: seed.productId,
        itemCode: STEP49B_SKU,
        voucherNo: `P-49E-${stamp}`,
        voucherLineId: "1",
        quantity: 1,
        uom: "Pcs.",
        verifiedUom: "Pcs.",
      }],
    }, APPROVER), /Duplicate voucher line already posted/);

    const [afterLedger] = await conn.query("SELECT COUNT(*) AS n FROM inventory_order_movements");
    assert.ok(Number(afterLedger[0].n) > Number(beforeLedger[0].n));
    const [manualKeys] = await conn.query(
      "SELECT COUNT(*) AS n FROM inventory_order_movements WHERE movement_key LIKE 'led:%' AND item_code = ?",
      [STEP49B_SKU]
    );
    assert.ok(Number(manualKeys[0].n) >= 1);
    const [orderKeys] = await conn.query(
      "SELECT COUNT(*) AS n FROM inventory_order_movements WHERE movement_key LIKE 'led:%' AND (movement_key LIKE 'website_%' OR order_id IS NOT NULL)"
    );
    assert.equal(Number(orderKeys[0].n), 0);

    const website = await conn.query("SELECT stock_quantity FROM products WHERE id = ?", [seed.productId]);
    assert.equal(Number(website[0][0].stock_quantity), 99);

    const routes = fs.readFileSync(path.join(here, "../routes/admin.routes.js"), "utf8");
    assert.equal(routes.includes("admin-mfa.controller.js"), false);
    assert.equal(routes.includes("customer-safe-error.js"), false);
    assert.match(routes, /\["\/inventory", "inventory"\]/);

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
      const loginBody = await login.json();
      assert.equal(login.status, 200, loginBody.message || "login failed");
      assert.ok(loginBody.token);

      const unauth = await fetch(`http://127.0.0.1:${port}/api/admin/inventory/posting/gates`);
      assert.equal(unauth.status, 401);

      const staffLogin = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: STEP49B_STAFF_EMAIL, password: STEP49B_PASSWORD }),
      });
      const staffBody = await staffLogin.json();
      assert.equal(staffLogin.status, 200, staffBody.message || "staff login failed");

      const gates = await fetch(`http://127.0.0.1:${port}/api/admin/inventory/posting/gates`, {
        headers: { Authorization: `Bearer ${loginBody.token}` },
      });
      const gateBody = await gates.json();
      assert.equal(gates.status, 200);
      assert.equal(gateBody.productionPostingEnabled, false);
      assert.equal(gateBody.websiteStockWrites, false);
      assert.equal(gateBody.busyApiNetworkEnabled, false);
      assert.equal(gateBody.googleSheetsSyncEnabled, false);

      const ledger = await fetch(`http://127.0.0.1:${port}/api/admin/inventory/posting/ledger`, {
        headers: { Authorization: `Bearer ${loginBody.token}` },
      });
      const ledgerBody = await ledger.json();
      assert.equal(ledger.status, 200);
      assert.equal(ledgerBody.fabricatedTransactions, false);
      assert.equal(ledgerBody.websiteSyncExecutionEnabled, false);

      const staffApprove = await fetch(`http://127.0.0.1:${port}/api/admin/inventory/posting/workflow/approve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${staffBody.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ workflowRef: "missing" }),
      });
      assert.equal(staffApprove.status, 403);

      const stock = await readCombinedStock(query, { productId: seed.productId });
      assert.equal(stock.warehouse, 211);
    } finally {
      await stopIsolatedApi(child);
    }
  } finally {
    await conn.end();
  }
});
