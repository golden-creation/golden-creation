import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import bcrypt from "bcrypt";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { ensureInventorySheetPersistenceSchema } from "../scripts/inventory-sheet-persistence-schema.js";
import {
  ensureHistoricalCatalogFixture,
  ensureHistoricalInventoryFixtureSchema,
  seedHistoricalInventoryFixture,
} from "../scripts/inventory-historical-fixture.js";
import { ensureD1CatalogSchema } from "./d1-catalog-fixture.js";
import {
  inventoryIsolatedListenPort,
  inventoryIsolatedServerEnv,
  stopIsolatedApi,
  waitForListenPort,
  waitForOwnedHealth,
} from "./isolated-admin-api-runtime.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const HTTP_DB = "gc_ci";
const OWNER_EMAIL = "step45d-owner@goldencreation.test";
const STAFF_EMAIL = "step45d-staff@goldencreation.test";
const PASSWORD = `S45D-${Date.now()}`;

async function rootPassword(port) {
  if (Number(port) === 3312) {
    return fs.readFileSync("D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt", "utf8").trim();
  }
  return "";
}

async function addColumnIfMissing(connection, table, column, definition) {
  const [rows] = await connection.query(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  if (Number(rows[0]?.n || 0) === 0) {
    await connection.query(`ALTER TABLE \`${table}\` ADD COLUMN ${definition}`);
  }
}

async function api(base, pathName, { token, method = "GET", body } = {}) {
  const response = await fetch(`${base}${pathName}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json")
    ? await response.json().catch(() => ({}))
    : await response.arrayBuffer();
  return { status: response.status, payload };
}

async function login(base, email) {
  const response = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
  const payload = await response.json().catch(() => ({}));
  assert.equal(response.status, 200, payload.message || `login failed for ${email}`);
  return payload.token;
}

async function seedApprovedCount(db, { adminId, bucket, identity, qty, ref }) {
  await db.query(
    `INSERT INTO inventory_sheet_sync_history
      (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
     VALUES (?, 'count-workflow', ?, 1, 1, 0, 0, 'count_approved', 1, ?, ?)`,
    [ref, bucket === "warehouse" ? "warehouse_physical" : "shop_physical", adminId, JSON.stringify({ bucket })]
  );
  await db.query(
    `INSERT INTO inventory_sheet_count_staging
      (staging_ref, bucket, item_code, counted_qty, inventory_uom, row_hash, status, actor_id)
     VALUES (?, ?, ?, ?, 'Pcs.', ?, 'approved', ?)`,
    [ref, bucket, identity, qty, "a".repeat(64), adminId]
  );
}

test("STEP45-D HTTP routes keep movement execution and posting off", { timeout: 180000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const port = Number(process.env.DB_PORT);
  const host = process.env.DB_HOST || "127.0.0.1";
  const root = await mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password: await rootPassword(port) });
  await root.query(`DROP DATABASE IF EXISTS \`${HTTP_DB}\``);
  await root.query(`CREATE DATABASE \`${HTTP_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await root.query(`GRANT ALL PRIVILEGES ON \`${HTTP_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
  await root.query(`GRANT ALL PRIVILEGES ON \`${HTTP_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
  await root.end();

  process.env.DB_NAME = HTTP_DB;
  process.env.DB_HOST = host;
  process.env.GC_ISOLATED_TEST = "true";
  const db = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host,
    port,
    user: process.env.DB_USER || "gc_ci_user",
    password: process.env.DB_PASSWORD || "gc-ci-local-only",
    database: refuseInventorySchemaTarget(HTTP_DB),
  });

  let child;
  let listenPort;
  try {
    await ensureD1CatalogSchema(db, ["45D Category A", "45d-category-a", "45D Category B", "45d-category-b"]);
    await ensureHistoricalCatalogFixture(db, HTTP_DB);
    await ensureHistoricalInventoryFixtureSchema(db, HTTP_DB);
    await addColumnIfMissing(db, "admins", "permissions", "permissions TEXT NULL");
    await addColumnIfMissing(db, "admins", "two_factor_enabled", "two_factor_enabled TINYINT(1) NOT NULL DEFAULT 0");
    await addColumnIfMissing(db, "admins", "phone", "phone VARCHAR(30) NULL");
    await addColumnIfMissing(db, "admins", "profile_image", "profile_image VARCHAR(255) NULL");
    const hash = await bcrypt.hash(PASSWORD, 10);
    await db.query(
      `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
       VALUES ('45D Owner', ?, ?, 'Super Admin', 'Active', ?, 0),
              ('45D Staff', ?, ?, 'Staff', 'Active', ?, 0)`,
      [
        OWNER_EMAIL, hash, JSON.stringify(["dashboard", "inventory", "inventory_approve"]),
        STAFF_EMAIL, hash, JSON.stringify(["dashboard", "inventory"]),
      ]
    );
    const [adminRows] = await db.query("SELECT id FROM admins WHERE email = ? LIMIT 1", [OWNER_EMAIL]);
    await db.query(
      "INSERT INTO products (sku, name, image, stock_quantity, inventory_imported) VALUES ('45D-SAFE', 'Safe item', '', 9.000000, 0)"
    );
    const [products] = await db.query("SELECT id FROM products WHERE sku = '45D-SAFE'");
    const identity = `p${products[0].id}:v0:45D-SAFE`;
    await seedHistoricalInventoryFixture(db, { productId: products[0].id, adminId: adminRows[0].id, sku: "45D-SAFE" });
    await ensureInventorySheetPersistenceSchema(db);
    await seedApprovedCount(db, { adminId: adminRows[0].id, bucket: "shop", identity, qty: 8, ref: "CNT-45DHTTP-SHOP000000000000000000" });
    await seedApprovedCount(db, { adminId: adminRows[0].id, bucket: "warehouse", identity, qty: 2, ref: "CNT-45DHTTP-WH0000000000000000000" });
    await db.query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES ('BTC-45DHTTP00000000000000000000000', 'count-reconciliation', 'btc', 1, 1, 0, 0, 'btc_prepared', 1, ?, ?)`,
      [adminRows[0].id, JSON.stringify({
        caseRef: "BTC-45DHTTP00000000000000000000000",
        itemCode: "45D-SAFE",
        difference: 4,
        remainingQuantity: 4,
        category: "shortage",
        allocations: [],
      })]
    );

    listenPort = inventoryIsolatedListenPort();
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(listenPort),
        DB_NAME: HTTP_DB,
        JWT_SECRET: process.env.JWT_SECRET || "step45d-isolated-jwt-secret",
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    const boundPort = await waitForListenPort(child, () => output);
    await waitForOwnedHealth(child, boundPort);
    const base = `http://127.0.0.1:${boundPort}`;

    const unauthenticated = await api(base, "/api/admin/inventory/stock-transfers");
    assert.equal(unauthenticated.status, 401);
    const ownerToken = await login(base, OWNER_EMAIL);
    const staffToken = await login(base, STAFF_EMAIL);

    const catalog = await api(base, "/api/admin/inventory/stock-transfers/catalog", { token: ownerToken });
    assert.equal(catalog.status, 200, catalog.payload.message);
    const transferBody = {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      transferDate: "2026-12-22",
      lines: [{ itemCode: "45D-SAFE", catalogIdentity: identity, productId: products[0].id, quantity: "3", uom: "Pcs." }],
    };
    const preview = await api(base, "/api/admin/inventory/stock-transfers/preview", { token: ownerToken, method: "POST", body: transferBody });
    assert.equal(preview.status, 200, preview.payload.message);
    assert.equal(preview.payload.companyStockConserved, true);
    const saved = await api(base, "/api/admin/inventory/stock-transfers", { token: staffToken, method: "POST", body: transferBody });
    assert.equal(saved.status, 200, saved.payload.message);
    const submitted = await api(base, `/api/admin/inventory/stock-transfers/${saved.payload.transfer.id}/submit`, { token: staffToken, method: "POST", body: {} });
    assert.equal(submitted.status, 200, submitted.payload.message);
    const staffApprove = await api(base, `/api/admin/inventory/stock-transfers/${saved.payload.transfer.id}/approve`, { token: staffToken, method: "POST", body: {} });
    assert.equal(staffApprove.status, 403);
    const approved = await api(base, `/api/admin/inventory/stock-transfers/${saved.payload.transfer.id}/approve`, { token: ownerToken, method: "POST", body: {} });
    assert.equal(approved.status, 200, approved.payload.message);
    const dispatched = await api(base, `/api/admin/inventory/stock-transfers/${saved.payload.transfer.id}/dispatch`, { token: ownerToken, method: "POST", body: {} });
    assert.equal(dispatched.status, 200, dispatched.payload.message);
    const received = await api(base, `/api/admin/inventory/stock-transfers/${saved.payload.transfer.id}/receive`, {
      token: ownerToken,
      method: "POST",
      body: { receipts: [{ itemCode: "45D-SAFE", receivedQuantity: "2" }] },
    });
    assert.equal(received.status, 200, received.payload.message);
    assert.equal(received.payload.transfer.discrepancyReported, true);
    const report = await api(base, "/api/admin/inventory/stock-transfers/report", { token: ownerToken });
    assert.equal(report.status, 200);

    const adjustment = await api(base, "/api/admin/inventory/stock-adjustments", {
      token: staffToken,
      method: "POST",
      body: {
        itemCode: "45D-SAFE",
        catalogIdentity: identity,
        productId: products[0].id,
        quantity: "1",
        uom: "Pcs.",
        reason: "write_off",
        evidence: "owner write-off note",
        adjustmentDate: "2026-12-22",
      },
    });
    assert.equal(adjustment.status, 200, adjustment.payload.message);
    await api(base, `/api/admin/inventory/stock-adjustments/${adjustment.payload.adjustment.id}/submit`, { token: staffToken, method: "POST", body: {} });
    const staffAdjApprove = await api(base, `/api/admin/inventory/stock-adjustments/${adjustment.payload.adjustment.id}/approve`, { token: staffToken, method: "POST", body: {} });
    assert.equal(staffAdjApprove.status, 403);
    const adjApproved = await api(base, `/api/admin/inventory/stock-adjustments/${adjustment.payload.adjustment.id}/approve`, { token: ownerToken, method: "POST", body: {} });
    assert.equal(adjApproved.status, 200, adjApproved.payload.message);
    const reversed = await api(base, `/api/admin/inventory/stock-adjustments/${adjustment.payload.adjustment.id}/reverse`, {
      token: ownerToken,
      method: "POST",
      body: { reason: "evidence correction" },
    });
    assert.equal(reversed.status, 200, reversed.payload.message);

    const cases = await api(base, "/api/admin/inventory/btc/resolution", { token: ownerToken });
    assert.equal(cases.status, 200, cases.payload.message);
    const caseId = cases.payload.cases[0].id;
    const allocated = await api(base, `/api/admin/inventory/btc/resolution/${caseId}/allocations`, {
      token: ownerToken,
      method: "POST",
      body: { allocations: [{ reasonCategory: "untraceable", quantity: 1 }] },
    });
    assert.equal(allocated.status, 200, allocated.payload.message);
    const resolveEarly = await api(base, `/api/admin/inventory/btc/resolution/${caseId}/resolve`, { token: ownerToken, method: "POST", body: {} });
    assert.equal(resolveEarly.status, 409);
    const sheet = await api(base, "/api/admin/inventory/sheets/movements/preview", {
      token: ownerToken,
      method: "POST",
      body: { worksheetKey: "transfers", rows: [{ rowIdentity: saved.payload.transfer.batchRef, quantity: "3", status: "received", staffRemarks: "keep" }] },
    });
    assert.equal(sheet.status, 200, sheet.payload.message);
    assert.equal(sheet.payload.googleApiEnabled, false);
    const btcReport = await api(base, "/api/admin/inventory/btc/resolution/report", { token: ownerToken });
    assert.equal(btcReport.status, 200);
    const [stock] = await db.query("SELECT stock_quantity FROM products WHERE sku = '45D-SAFE'");
    assert.equal(Number(stock[0].stock_quantity), 9);
  } finally {
    await stopIsolatedApi(child, listenPort).catch(() => {});
    await db.end();
  }
});
