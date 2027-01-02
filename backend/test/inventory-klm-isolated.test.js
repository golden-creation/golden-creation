import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import bcrypt from "bcrypt";
import mysql from "mysql2/promise";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  acquireInventoryFixtureLock,
  closeInventoryFixtureConnection,
  inventoryIsolatedListenPort,
  inventoryIsolatedServerEnv,
  releaseInventoryFixtureLock,
  stopIsolatedApi,
  waitForListenPort,
  waitForOwnedHealth,
} from "./isolated-admin-api-runtime.js";
import {
  ensureD1CatalogSchema,
} from "./d1-catalog-fixture.js";
import { ensureBusyInventorySchema, refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { ensureInventoryCountSchema } from "../scripts/inventory-count-schema.js";
import { ensureBtcReconciliationSchema } from "../scripts/inventory-btc-schema.js";
import { ensureRegisterStagingSchema } from "../scripts/inventory-register-schema.js";
import { ensureInventoryHijSchema } from "../scripts/inventory-hij-schema.js";
import { ensureInventoryKlmSchema } from "../scripts/inventory-klm-schema.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const here = path.dirname(fileURLToPath(import.meta.url));
const STAFF_EMAIL = "step43klm-staff@goldencreation.test";
const APPROVER_EMAIL = "step43klm-approver@goldencreation.test";
const LIMITED_EMAIL = "step43klm-limited@goldencreation.test";
const NAME_PREFIX = "STEP43KLM ";
const SKU = "43KLM-A";

function isolatedReady() {
  try {
    refuseInventorySchemaTarget(process.env.DB_NAME);
    return true;
  } catch {
    return false;
  }
}

async function connection() {
  return mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: refuseInventorySchemaTarget(process.env.DB_NAME),
  });
}

async function login(base, email, password) {
  const response = await fetch(`${base}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const payload = await response.json().catch(() => ({}));
  assert.equal(response.status, 200, payload.message || "login failed");
  return payload.token;
}

async function api(base, pathName, { method = "GET", token, body } = {}) {
  const response = await fetch(`${base}${pathName}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, payload };
}

async function cleanup(db) {
  const [products] = await db.query("SELECT id FROM products WHERE name LIKE ?", [`${NAME_PREFIX}%`]);
  const ids = products.map((row) => Number(row.id)).filter(Boolean);
  if (ids.length) {
    await db.query(`DELETE FROM inventory_busy_adjustments WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM inventory_reconciliation_cases WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM inventory_verified_product_counts WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM inventory_stock_transfer_lines WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM product_stock_counts WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM inventory_item_map WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM products WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  }
  await db.query("DELETE FROM busy_stock_snapshot_lines WHERE item_code = ?", [SKU]).catch(() => {});
  await db.query("DELETE FROM busy_stock_snapshots WHERE file_name LIKE 'SYNTHETIC_BUSY_Stock_Status_43KLM%'").catch(() => {});
  await db.query("DELETE FROM inventory_website_sync_batches").catch(() => {});
  await db.query("DELETE FROM inventory_sheet_sync_history WHERE spreadsheet_id = 'fake-gc-inventory-klm'").catch(() => {});
  await db.query("DELETE FROM admins WHERE email IN (?, ?, ?)", [STAFF_EMAIL, APPROVER_EMAIL, LIMITED_EMAIL]);
}

test("isolated KLM adjustment, website sync, reports, and inventory workflow", { timeout: 180000 }, async (t) => {
  if (!isolatedReady()) {
    t.skip("Isolated inventory fixture is required");
    return;
  }
  const db = await connection();
  const password = `S43KLM-${Date.now()}`;
  let child;
  let port;
  await acquireInventoryFixtureLock(db);
  try {
    await ensureD1CatalogSchema(db, ["STEP43KLM Category", "step43klm-category", "STEP43KLM Category B", "step43klm-category-b"]);
    await ensureBusyInventorySchema(db);
    await ensureInventoryCountSchema(db);
    await ensureBtcReconciliationSchema(db);
    await ensureRegisterStagingSchema(db);
    await ensureInventoryHijSchema(db);
    const first = await ensureInventoryKlmSchema(db);
    const second = await ensureInventoryKlmSchema(db);
    assert.deepEqual(first, second);
    await db.query(`
      CREATE TABLE IF NOT EXISTS product_stock_counts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        bucket VARCHAR(30) NOT NULL,
        stock_on_hand INT NOT NULL DEFAULT 0,
        reserved_stock INT NOT NULL DEFAULT 0,
        reorder_level INT NOT NULL DEFAULT 0,
        UNIQUE KEY uq_product_stock_counts (product_id, bucket)
      )
    `);
    await cleanup(db);

    const hash = await bcrypt.hash(password, 10);
    for (const admin of [
      { email: STAFF_EMAIL, role: "Staff", permissions: ["dashboard", "inventory"] },
      { email: APPROVER_EMAIL, role: "Staff", permissions: ["dashboard", "inventory", "inventory_approve"] },
      { email: LIMITED_EMAIL, role: "Staff", permissions: ["dashboard"] },
    ]) {
      await db.query(
        `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
         VALUES (?, ?, ?, ?, 'Active', ?, 0)`,
        ["STEP 43-KLM", admin.email, hash, admin.role, JSON.stringify(admin.permissions)]
      );
    }

    const [product] = await db.query(
      "INSERT INTO products (name, sku, price, stock_quantity, image, status) VALUES (?, ?, 10, 20, '', 'Active')",
      [`${NAME_PREFIX}ITEM`, SKU]
    );
    const productId = product.insertId;
    await db.query(
      "INSERT INTO inventory_item_map (item_code, product_id, variant_id, inventory_uom, mapping_status) VALUES (?, ?, NULL, 'PCS', 'mapped')",
      [SKU, productId]
    );
    await db.query(
      `INSERT INTO inventory_verified_product_counts
        (product_id, bucket, counted_qty, inventory_uom, verified, operational_application, counted_at)
       VALUES (?, 'shop', 3, 'PCS', 1, 'pending', NOW()), (?, 'warehouse', 2, 'PCS', 1, 'pending', NOW())`,
      [productId, productId]
    );
    await db.query(
      `INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level)
       VALUES (?, 'shop', 3, 0, 0), (?, 'warehouse', 2, 0, 0)`,
      [productId, productId]
    );
    const stamp = String(Date.now());
    const [snapshot] = await db.query(
      `INSERT INTO busy_stock_snapshots
        (file_name, file_sha256, semantic_sha256, snapshot_date, mapping_json, imported_at, row_count, accepted_count, rejected_count, status, synthetic_fixture)
       VALUES ('SYNTHETIC_BUSY_Stock_Status_43KLM.xlsx', ?, ?, '2026-12-21', '{}', NOW(), 1, 1, 0, 'confirmed', 1)`,
      [`a${stamp}`.padEnd(64, "a").slice(0, 64), `b${stamp}`.padEnd(64, "b").slice(0, 64)]
    );
    await db.query(
      `INSERT INTO busy_stock_snapshot_lines
        (snapshot_id, item_code, item_name, uom, opening_qty, closing_qty, source_row, match_status, product_id, variant_id)
       VALUES (?, ?, ?, 'PCS', 0, 10, 3, 'mapped', ?, NULL)`,
      [snapshot.insertId, SKU, SKU, productId]
    );

    const [beforeProduct] = await db.query("SELECT stock_quantity FROM products WHERE id = ?", [productId]);
    const [beforeShop] = await db.query("SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'shop'", [productId]);
    const [beforeWarehouse] = await db.query("SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'warehouse'", [productId]);

    port = inventoryIsolatedListenPort();
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(port),
        DB_HOST: process.env.DB_HOST,
        DB_PORT: process.env.DB_PORT,
        DB_USER: process.env.DB_USER,
        DB_PASSWORD: process.env.DB_PASSWORD,
        DB_NAME: process.env.DB_NAME,
        JWT_SECRET: process.env.JWT_SECRET || "step43klm-jwt",
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const boundPort = await waitForListenPort(child, () => output);
    await waitForOwnedHealth(child, boundPort);
    const base = `http://127.0.0.1:${boundPort}`;

    const limited = await login(base, LIMITED_EMAIL, password);
    assert.equal((await api(base, "/api/admin/inventory/adjustments", { token: limited })).status, 403);
    assert.equal((await api(base, "/api/admin/inventory/reports?report=complete_reconciliation", { token: limited })).status, 403);

    const gates = await api(base, "/api/admin/inventory/gates", { token: limited }).catch(() => ({ status: 403 }));
    const staff = await login(base, STAFF_EMAIL, password);
    const gatePayload = await api(base, "/api/admin/inventory/gates", { token: staff });
    assert.equal(gatePayload.status, 200, gatePayload.payload.message);
    assert.equal(gatePayload.payload.busyApiEnabled, false);
    assert.equal(gatePayload.payload.googleSheetsLive, false);
    assert.equal(gatePayload.payload.websiteSyncProduction, false);
    assert.equal(gatePayload.payload.registerPostingEnabled, false);
    void gates;

    const opened = await api(base, "/api/admin/inventory/btc/open", { method: "POST", token: staff, body: {} });
    assert.equal(opened.status, 200, opened.payload.message);
    const btcCase = (opened.payload.cases || []).find((row) => row.item_code === SKU);
    assert.ok(btcCase);
    assert.equal(Number(btcCase.btc_difference), 5);
    assert.equal((await api(base, `/api/admin/inventory/btc/cases/${btcCase.id}/allocations`, {
      method: "POST",
      token: staff,
      body: { allocations: [{ reasonCategory: "damaged", quantity: 2 }, { reasonCategory: "bill_to_cut", quantity: 3 }] },
    })).status, 200);

    const approver = await login(base, APPROVER_EMAIL, password);
    assert.equal((await api(base, `/api/admin/inventory/btc/cases/${btcCase.id}/approve`, { method: "POST", token: approver, body: {} })).status, 200);

    const prepared = await api(base, "/api/admin/inventory/adjustments/prepare", { method: "POST", token: staff, body: {} });
    assert.equal(prepared.status, 200, prepared.payload.message);
    const duplicatePrepare = await api(base, "/api/admin/inventory/adjustments/prepare", { method: "POST", token: staff, body: {} });
    assert.equal(duplicatePrepare.payload.prepared, 0);
    const adjustment = (prepared.payload.adjustments || []).find((row) => row.item_code === SKU);
    assert.ok(adjustment);
    assert.equal((await api(base, `/api/admin/inventory/adjustments/${adjustment.id}/submit`, { method: "POST", token: staff, body: {} })).status, 200);
    assert.equal((await api(base, `/api/admin/inventory/adjustments/${adjustment.id}/approve`, { method: "POST", token: staff, body: {} })).status, 403);
    const approved = await api(base, `/api/admin/inventory/adjustments/${adjustment.id}/approve`, { method: "POST", token: approver, body: {} });
    assert.equal(approved.status, 200, approved.payload.message);
    assert.equal(approved.payload.adjustment.status, "awaiting_busy_posting");
    assert.equal((await api(base, `/api/admin/inventory/adjustments/${adjustment.id}/approve`, { method: "POST", token: approver, body: {} })).status, 409);

    const exported = await fetch(`${base}/api/admin/inventory/adjustments/export`, { headers: { Authorization: `Bearer ${approver}` } });
    assert.equal(exported.status, 200);

    assert.equal((await api(base, `/api/admin/inventory/adjustments/${adjustment.id}/confirm-posting`, {
      method: "POST",
      token: approver,
      body: {},
    })).status, 422);
    const confirmed = await api(base, `/api/admin/inventory/adjustments/${adjustment.id}/confirm-posting`, {
      method: "POST",
      token: approver,
      body: { reference: "BUSY-OP-43KLM" },
    });
    assert.equal(confirmed.status, 200, confirmed.payload.message);
    assert.equal(confirmed.payload.adjustment.status, "posting_confirmation_pending");
    assert.equal((await api(base, `/api/admin/inventory/adjustments/${adjustment.id}/confirm-posting`, {
      method: "POST",
      token: approver,
      body: { reference: "BUSY-OP-43KLM" },
    })).status, 409);
    assert.equal((await api(base, `/api/admin/inventory/adjustments/${adjustment.id}/verify`, {
      method: "POST",
      token: approver,
      body: { snapshotId: snapshot.insertId },
    })).status, 409);

    const [later] = await db.query(
      `INSERT INTO busy_stock_snapshots
        (file_name, file_sha256, semantic_sha256, snapshot_date, mapping_json, imported_at, row_count, accepted_count, rejected_count, status, synthetic_fixture)
       VALUES ('SYNTHETIC_BUSY_Stock_Status_43KLM-later.xlsx', ?, ?, '2026-12-22', '{}', NOW(), 1, 1, 0, 'confirmed', 1)`,
      [`c${stamp}`.padEnd(64, "c").slice(0, 64), `d${stamp}`.padEnd(64, "d").slice(0, 64)]
    );
    await db.query(
      `INSERT INTO busy_stock_snapshot_lines
        (snapshot_id, item_code, item_name, uom, opening_qty, closing_qty, source_row, match_status, product_id, variant_id)
       VALUES (?, ?, ?, 'PCS', 0, 5, 3, 'mapped', ?, NULL)`,
      [later.insertId, SKU, SKU, productId]
    );
    const verified = await api(base, `/api/admin/inventory/adjustments/${adjustment.id}/verify`, {
      method: "POST",
      token: approver,
      body: { snapshotId: later.insertId },
    });
    assert.equal(verified.status, 200, verified.payload.message);
    assert.equal(verified.payload.adjustment.status, "posted_and_verified");

    const preview = await api(base, "/api/admin/inventory/website-sync/preview", { method: "POST", token: approver, body: {} });
    assert.equal(preview.status, 200, preview.payload.message);
    const previewAgain = await api(base, "/api/admin/inventory/website-sync/preview", { method: "POST", token: approver, body: {} });
    assert.equal(previewAgain.payload.idempotent, true);
    const line = (preview.payload.lines || []).find((row) => row.item_code === SKU);
    assert.ok(line);
    assert.equal(Number(line.busy_book_stock), 5);
    assert.equal(Number(line.current_website_stock), 20);
    assert.equal((await api(base, `/api/admin/inventory/website-sync/${preview.payload.batch.id}/apply`, {
      method: "POST",
      token: approver,
      body: {},
    })).status, 409);

    const reports = await api(base, "/api/admin/inventory/reports", { token: staff });
    assert.equal(reports.status, 200);
    assert.equal((reports.payload.reports || []).length, 19);
    assert.equal((reports.payload.reports || []).some((item) => item.key === "monthly_stock_reconciliation"), true);
    const report = await api(base, `/api/admin/inventory/reports?report=busy_vs_physical&sku=${SKU}`, { token: staff });
    assert.equal(report.status, 200, report.payload.message);
    assert.equal((report.payload.rows || []).some((row) => row.item_code === SKU), true);
    assert.equal(JSON.stringify(report.payload).includes("cost_price"), false);
    const reportExport = await fetch(`${base}/api/admin/inventory/reports/export?report=complete_reconciliation`, {
      headers: { Authorization: `Bearer ${staff}` },
    });
    assert.equal(reportExport.status, 200);

    await api(base, "/api/admin/inventory/sheets/fake-seed", {
      method: "POST",
      token: approver,
      body: {
        spreadsheetId: "fake-gc-inventory-klm",
        worksheetId: "shop_physical",
        worksheetKey: "shop_physical",
        rows: [{ "Item Code": "001242", Quantity: 2 }, { "Item Code": "001242", Quantity: 3 }],
      },
    });
    const sheetPreview = await api(base, "/api/admin/inventory/sheets/preview", {
      method: "POST",
      token: approver,
      body: { spreadsheetId: "fake-gc-inventory-klm", worksheetKey: "shop_physical", worksheetId: "shop_physical" },
    });
    assert.equal(sheetPreview.status, 200, sheetPreview.payload.message);
    assert.equal(sheetPreview.payload.accepted.some((row) => row.itemCode === "001242"), true);

    const [afterProduct] = await db.query("SELECT stock_quantity FROM products WHERE id = ?", [productId]);
    const [afterShop] = await db.query("SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'shop'", [productId]);
    const [afterWarehouse] = await db.query("SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'warehouse'", [productId]);
    assert.equal(Number(afterProduct[0].stock_quantity), Number(beforeProduct[0].stock_quantity));
    assert.equal(Number(afterShop[0].stock_on_hand), Number(beforeShop[0].stock_on_hand));
    assert.equal(Number(afterWarehouse[0].stock_on_hand), Number(beforeWarehouse[0].stock_on_hand));
  } finally {
    if (child) await stopIsolatedApi(child, port);
    await cleanup(db).catch(() => {});
    await releaseInventoryFixtureLock(db);
    await closeInventoryFixtureConnection(db).catch(() => db.end());
  }
});
