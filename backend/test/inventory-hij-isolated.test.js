import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import bcrypt from "bcrypt";
import mysql from "mysql2/promise";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  inventoryIsolatedServerEnv,
  stopIsolatedApi,
  waitForListenPort,
  waitForOwnedHealth,
} from "./isolated-admin-api-runtime.js";
import {
  acquireD1CatalogFixtureLock,
  closeD1CatalogFixtureConnection,
  ensureD1CatalogSchema,
  releaseD1CatalogFixtureLock,
} from "./d1-catalog-fixture.js";
import { ensureBusyInventorySchema, refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { ensureInventoryCountSchema } from "../scripts/inventory-count-schema.js";
import { ensureInventoryHijSchema } from "../scripts/inventory-hij-schema.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const here = path.dirname(fileURLToPath(import.meta.url));
const STAFF_EMAIL = "step43h-staff@goldencreation.test";
const APPROVER_EMAIL = "step43h-approver@goldencreation.test";
const LIMITED_EMAIL = "step43h-limited@goldencreation.test";
const NAME_PREFIX = "STEP43HIJ ";
const ORDER_MARKER = "STEP43HIJ-WEB";

function isolatedReady() {
  try {
    refuseInventorySchemaTarget(process.env.DB_NAME);
    return true;
  } catch {
    return false;
  }
}

async function connection() {
  return mysql.createConnection({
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
    const [transferRows] = await db.query(`SELECT DISTINCT transfer_id FROM inventory_stock_transfer_lines WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => [[]]);
    const transferIds = transferRows.map((row) => Number(row.transfer_id)).filter(Boolean);
    if (transferIds.length) {
      await db.query(`DELETE FROM inventory_stock_transfers WHERE id IN (${transferIds.map(() => "?").join(",")})`, transferIds).catch(() => {});
    }
    await db.query(`DELETE FROM inventory_stock_transfer_lines WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM inventory_variant_stock_counts WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM product_stock_counts WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM inventory_item_map WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM product_variants WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM products WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  }
  await db.query("DELETE FROM inventory_order_movements WHERE order_number = ?", [ORDER_MARKER]).catch(() => {});
  await db.query("DELETE FROM order_items WHERE order_id IN (SELECT id FROM orders WHERE order_number = ?)", [ORDER_MARKER]).catch(() => {});
  await db.query("DELETE FROM orders WHERE order_number = ?", [ORDER_MARKER]).catch(() => {});
  await db.query("DELETE FROM inventory_sheet_sync_history WHERE spreadsheet_id = 'fake-gc-inventory'").catch(() => {});
  await db.query("DELETE FROM inventory_sheet_row_versions WHERE spreadsheet_id = 'fake-gc-inventory'").catch(() => {});
  await db.query("DELETE FROM inventory_sheet_count_staging WHERE item_code IN ('001242', '43HIJ-A')").catch(() => {});
  await db.query("DELETE FROM admins WHERE email IN (?, ?, ?)", [STAFF_EMAIL, APPROVER_EMAIL, LIMITED_EMAIL]);
}

test("isolated transfer, lifecycle, sheets, and movement history stay conservative", { timeout: 180000 }, async (t) => {
  if (!isolatedReady()) {
    t.skip("Isolated gc_ci fixture is required");
    return;
  }
  const db = await connection();
  const password = `S43HIJ-${Date.now()}`;
  let child;
  let port;
  await acquireD1CatalogFixtureLock(db);
  try {
    await ensureD1CatalogSchema(db, ["STEP43HIJ Category", "step43hij-category", "STEP43HIJ Category B", "step43hij-category-b"]);
    await ensureBusyInventorySchema(db);
    await ensureInventoryCountSchema(db);
    const first = await ensureInventoryHijSchema(db);
    const second = await ensureInventoryHijSchema(db);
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
        ["STEP 43-HIJ", admin.email, hash, admin.role, JSON.stringify(admin.permissions)]
      );
    }

    const [product] = await db.query(
      "INSERT INTO products (name, sku, price, stock_quantity, image, status) VALUES (?, ?, 10, 20, '', 'Active')",
      [`${NAME_PREFIX}ITEM`, "43HIJ-A"]
    );
    const productId = product.insertId;
    await db.query(
      "INSERT INTO inventory_item_map (item_code, product_id, variant_id, inventory_uom, mapping_status) VALUES ('43HIJ-A', ?, NULL, 'PCS', 'mapped')",
      [productId]
    );
    await db.query(
      `INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level)
       VALUES (?, 'shop', 10, 0, 0), (?, 'warehouse', 4, 0, 0)`,
      [productId, productId]
    );

    const [order] = await db.query(
      `INSERT INTO orders (
        order_number, sequential_order_no, customer_name, customer_email, customer_phone,
        street_address, city, state, zip_code, payment_method, payment_status,
        amount_paid, cod_due, subtotal, shipping_fee, tax_amount, total_amount, order_status, delivery_method
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [ORDER_MARKER, 94301, "Synthetic Buyer", "buyer@example.test", "9999900099", "1 Test Street", "Gurugram", "Haryana", "122011", "Full Online", "Pending", 0, 0, 10, 0, 0, 10, "Pending", "Standard"]
    );
    await db.query(
      "INSERT INTO order_items (order_id, product_id, product_name, quantity, price, line_total) VALUES (?, ?, ?, 1, 10, 10)",
      [order.insertId, productId, `${NAME_PREFIX}ITEM`]
    ).catch(async () => {
      await db.query(
        "INSERT INTO order_items (order_id, product_name, quantity, price, line_total) VALUES (?, ?, 1, 10, 10)",
        [order.insertId, `${NAME_PREFIX}ITEM`]
      );
    });

    const [beforeProduct] = await db.query("SELECT stock_quantity FROM products WHERE id = ?", [productId]);
    const [beforeShop] = await db.query("SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'shop'", [productId]);
    const [beforeWarehouse] = await db.query("SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'warehouse'", [productId]);

    port = ["1", "true", "yes", "on"].includes(String(process.env.GC_ISOLATED_TEST || "").trim().toLowerCase())
      ? 5001
      : 18100 + Math.floor(Math.random() * 800);
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(port),
        DB_NAME: process.env.DB_NAME,
        JWT_SECRET: process.env.JWT_SECRET || "step43hij-jwt",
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
    assert.equal((await api(base, "/api/admin/inventory/transfers", { token: limited })).status, 403);

    const staff = await login(base, STAFF_EMAIL, password);
    const catalog = await api(base, "/api/admin/inventory/transfers/catalog?q=43HIJ-A", { token: staff });
    assert.equal(catalog.status, 200, catalog.payload.message);
    assert.equal((catalog.payload.items || []).some((item) => item.itemCode === "43HIJ-A"), true);
    const same = await api(base, "/api/admin/inventory/transfers", {
      method: "POST",
      token: staff,
      body: {
        sourceBucket: "shop",
        destinationBucket: "shop",
        lines: [{ productId, itemCode: "43HIJ-A", quantity: 1, inventoryUom: "PCS" }],
      },
    });
    assert.equal(same.status, 422);

    const badUom = await api(base, "/api/admin/inventory/transfers", {
      method: "POST",
      token: staff,
      body: {
        sourceBucket: "shop",
        destinationBucket: "warehouse",
        lines: [{ productId, itemCode: "43HIJ-A", quantity: 1, inventoryUom: "BOX" }],
      },
    });
    assert.equal(badUom.status, 422);

    const draft = await api(base, "/api/admin/inventory/transfers", {
      method: "POST",
      token: staff,
      body: {
        sourceBucket: "shop",
        destinationBucket: "warehouse",
        remarks: "synthetic transfer",
        lines: [{ productId, itemCode: "43HIJ-A", quantity: 3, inventoryUom: "PCS" }],
      },
    });
    assert.equal(draft.status, 200, draft.payload.message);
    const transferId = draft.payload.transfer.id;
    assert.equal((await api(base, `/api/admin/inventory/transfers/${transferId}/submit`, { method: "POST", token: staff, body: {} })).status, 200);
    assert.equal((await api(base, `/api/admin/inventory/transfers/${transferId}/approve`, { method: "POST", token: staff, body: {} })).status, 403);

    const approver = await login(base, APPROVER_EMAIL, password);
    const approved = await api(base, `/api/admin/inventory/transfers/${transferId}/approve`, { method: "POST", token: approver, body: {} });
    assert.equal(approved.status, 200, approved.payload.message);
    const duplicateApprove = await api(base, `/api/admin/inventory/transfers/${transferId}/approve`, { method: "POST", token: approver, body: {} });
    assert.equal(duplicateApprove.status, 409);

    const [firstComplete, secondComplete] = await Promise.all([
      api(base, `/api/admin/inventory/transfers/${transferId}/complete`, { method: "POST", token: approver, body: {} }),
      api(base, `/api/admin/inventory/transfers/${transferId}/complete`, { method: "POST", token: approver, body: {} }),
    ]);
    const completeStatuses = [firstComplete.status, secondComplete.status].sort();
    assert.deepEqual(completeStatuses, [200, 409]);

    const [afterShop] = await db.query("SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'shop'", [productId]);
    const [afterWarehouse] = await db.query("SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'warehouse'", [productId]);
    assert.equal(Number(afterShop[0].stock_on_hand), 7);
    assert.equal(Number(afterWarehouse[0].stock_on_hand), 7);
    assert.equal(Number(afterShop[0].stock_on_hand) + Number(afterWarehouse[0].stock_on_hand), Number(beforeShop[0].stock_on_hand) + Number(beforeWarehouse[0].stock_on_hand));

    const deducted = await api(base, "/api/admin/inventory/lifecycle/isolated-event", {
      method: "POST",
      token: approver,
      body: { orderId: order.insertId, event: "website_deduct", productId },
    });
    assert.equal(deducted.status, 200, deducted.payload.message);
    const deductedAgain = await api(base, "/api/admin/inventory/lifecycle/isolated-event", {
      method: "POST",
      token: approver,
      body: { orderId: order.insertId, event: "website_deduct", productId },
    });
    assert.equal(deductedAgain.payload.idempotent, true);
    const captured = await api(base, "/api/admin/inventory/lifecycle/isolated-event", {
      method: "POST",
      token: approver,
      body: { orderId: order.insertId, event: "payment_capture" },
    });
    assert.equal(captured.payload.websiteChanged, false);

    const unverified = await api(base, "/api/admin/inventory/lifecycle/isolated-event", {
      method: "POST",
      token: approver,
      body: { orderId: order.insertId, event: "payment_release", gatewayOutcome: "uncertain" },
    });
    assert.equal(unverified.status, 409);

    const missingLocation = await api(base, "/api/admin/inventory/lifecycle/isolated-event", {
      method: "POST",
      token: approver,
      body: { orderId: order.insertId, event: "dispatch" },
    });
    assert.equal(missingLocation.status, 422);
    const dispatched = await api(base, "/api/admin/inventory/lifecycle/isolated-event", {
      method: "POST",
      token: approver,
      body: { orderId: order.insertId, event: "dispatch", location: "warehouse" },
    });
    assert.equal(dispatched.status, 200, dispatched.payload.message);
    const dispatchedAgain = await api(base, "/api/admin/inventory/lifecycle/isolated-event", {
      method: "POST",
      token: approver,
      body: { orderId: order.insertId, event: "dispatch", location: "warehouse" },
    });
    assert.equal(dispatchedAgain.payload.idempotent, true);
    assert.equal((await api(base, "/api/admin/inventory/lifecycle/isolated-event", { method: "POST", token: approver, body: { orderId: order.insertId, event: "awb_book" } })).payload.physicalChanged, false);
    assert.equal((await api(base, "/api/admin/inventory/lifecycle/isolated-event", { method: "POST", token: approver, body: { orderId: order.insertId, event: "deliver" } })).payload.physicalChanged, false);
    assert.equal((await api(base, "/api/admin/inventory/lifecycle/isolated-event", { method: "POST", token: approver, body: { orderId: order.insertId, event: "cod_collect" } })).payload.physicalChanged, false);
    assert.equal((await api(base, "/api/admin/inventory/lifecycle/isolated-event", {
      method: "POST",
      token: approver,
      body: { orderId: order.insertId, event: "return_inspect", physicalReceived: false, outcome: "accepted" },
    })).status, 422);
    const damaged = await api(base, "/api/admin/inventory/lifecycle/isolated-event", {
      method: "POST",
      token: approver,
      body: { orderId: order.insertId, event: "return_inspect", physicalReceived: true, outcome: "damaged" },
    });
    assert.equal(damaged.payload.sellableRestored, false);

    await db.query("UPDATE orders SET payment_method = 'Full Online', payment_status = 'Pending', razorpay_order_id = 'order_hij', stock_restored_at = NULL, order_status = 'Pending' WHERE id = ?", [order.insertId]);
    const released = await api(base, "/api/admin/inventory/lifecycle/isolated-event", {
      method: "POST",
      token: approver,
      body: { orderId: order.insertId, event: "payment_release", gatewayOutcome: "failed_verified" },
    });
    assert.equal(released.status, 200, released.payload.message);
    const releasedAgain = await api(base, "/api/admin/inventory/lifecycle/isolated-event", {
      method: "POST",
      token: approver,
      body: { orderId: order.insertId, event: "payment_release", gatewayOutcome: "failed_verified" },
    });
    assert.equal(releasedAgain.payload.idempotent, true);
    const late = await api(base, "/api/admin/inventory/lifecycle/isolated-event", {
      method: "POST",
      token: approver,
      body: { orderId: order.insertId, event: "late_capture" },
    });
    assert.equal(late.status, 409);

    await seedAndPreview(base, approver);
    const history = await api(base, "/api/admin/inventory/movements", { token: approver });
    assert.equal(history.status, 200, history.payload.message);
    assert.equal((history.payload.movements || []).some((row) => row.kind === "stock_transfer" && row.sku === "43HIJ-A" && row.quantity !== null), true);
    const exported = await fetch(`${base}/api/admin/inventory/transfers/export`, { headers: { Authorization: `Bearer ${approver}` } });
    assert.equal(exported.status, 200);
    const historyExport = await fetch(`${base}/api/admin/inventory/movements/export`, { headers: { Authorization: `Bearer ${approver}` } });
    assert.equal(historyExport.status, 200);

    const [afterProduct] = await db.query("SELECT stock_quantity FROM products WHERE id = ?", [productId]);
    assert.equal(Number(afterProduct[0].stock_quantity), Number(beforeProduct[0].stock_quantity));
  } finally {
    if (child) await stopIsolatedApi(child, port);
    await cleanup(db).catch(() => {});
    await releaseD1CatalogFixtureLock(db);
    await closeD1CatalogFixtureConnection(db).catch(() => db.end());
  }
});

async function seedAndPreview(base, token) {
  await api(base, "/api/admin/inventory/sheets/fake-seed", {
    method: "POST",
    token,
    body: {
      spreadsheetId: "fake-gc-inventory",
      worksheetId: "shop_physical",
      worksheetKey: "shop_physical",
      rows: [
        { "Item Code": "001242", Quantity: 2 },
        { "Item Code": "001242", Quantity: 3 },
        { "Item Code": "43HIJ-A", Quantity: 4 },
      ],
    },
  });
  const preview = await api(base, "/api/admin/inventory/sheets/preview", {
    method: "POST",
    token,
    body: {
      spreadsheetId: "fake-gc-inventory",
      worksheetKey: "shop_physical",
      worksheetId: "shop_physical",
      mapping: { itemCode: "Item Code", quantity: "Quantity" },
    },
  });
  assert.equal(preview.status, 200, preview.payload.message);
  assert.equal(preview.payload.accepted.some((row) => row.itemCode === "001242"), true);
  assert.equal(preview.payload.rejected.some((row) => /Duplicate/.test(row.error)), true);
  const staged = await api(base, "/api/admin/inventory/sheets/stage-counts", {
    method: "POST",
    token,
    body: {
      spreadsheetId: "fake-gc-inventory",
      worksheetKey: "shop_physical",
      worksheetId: "shop_physical",
      bucket: "shop",
      mapping: { itemCode: "Item Code", quantity: "Quantity" },
    },
  });
  assert.equal(staged.status, 200, staged.payload.message);
  assert.equal(staged.payload.operationalStockChanged, false);
}
