import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import bcrypt from "bcrypt";
import mysql from "mysql2/promise";
import fs from "node:fs";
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
import { ensureRegisterStagingSchema } from "../scripts/inventory-register-schema.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureDir = path.resolve(here, "../../outputs/step43e-synthetic-fixtures");
const EMAIL = "step43fg-inventory@goldencreation.test";
const NAME_PREFIX = "STEP43FG ";
const ORDER_MARKER = "STEP43FG-WEB";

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

async function upload(base, pathName, token, filePath, fields = {}) {
  const form = new FormData();
  form.append("file", new Blob([fs.readFileSync(filePath)]), path.basename(filePath));
  Object.entries(fields).forEach(([key, value]) => {
    form.append(key, typeof value === "object" ? JSON.stringify(value) : String(value));
  });
  const response = await fetch(`${base}${pathName}`, {
    method: "POST",
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: form,
  });
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, payload };
}

async function cleanup(db) {
  await db.query("DELETE FROM inventory_register_batches WHERE file_name LIKE 'SYNTHETIC_BUSY_%GenuineFormat.xlsx' OR file_name LIKE 'SYNTHETIC_BUSY_Delivery%'").catch(() => {});
  const [products] = await db.query("SELECT id FROM products WHERE name LIKE ?", [`${NAME_PREFIX}%`]);
  const ids = products.map((row) => Number(row.id)).filter(Boolean);
  if (ids.length) await db.query(`DELETE FROM products WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  await db.query("DELETE FROM orders WHERE order_number = ?", [ORDER_MARKER]).catch(() => {});
  await db.query("DELETE FROM inventory_import_previews WHERE import_kind LIKE 'busy_%_register'").catch(() => {});
  await db.query("DELETE FROM admins WHERE email = ?", [EMAIL]);
}

test("isolated purchase and sales registers stage without posting operational stock", { timeout: 180000 }, async (t) => {
  if (!isolatedReady()) {
    t.skip("Isolated gc_ci fixture is required");
    return;
  }
  const db = await connection();
  const password = `S43FG-${Date.now()}`;
  let child;
  let port;
  await acquireD1CatalogFixtureLock(db);
  try {
    await ensureD1CatalogSchema(db, ["STEP43FG Category", "step43fg-category", "STEP43FG Category B", "step43fg-category-b"]);
    await ensureBusyInventorySchema(db);
    const first = await ensureRegisterStagingSchema(db);
    const second = await ensureRegisterStagingSchema(db);
    assert.deepEqual(first, second);
    await cleanup(db);

    const hash = await bcrypt.hash(password, 10);
    await db.query(
      `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
       VALUES (?, ?, ?, 'Staff', 'Active', ?, 0)`,
      ["STEP 43-F/G", EMAIL, hash, JSON.stringify(["dashboard", "inventory"])]
    );
    const productIds = [];
    for (const sku of ["90001", "90002", "90003", "90004", "90011", "90012", "90013", "90014"]) {
      const [result] = await db.query(
        "INSERT INTO products (name, sku, price, stock_quantity, image, status) VALUES (?, ?, 10, 15, '', 'Active')",
        [`${NAME_PREFIX}${sku}`, sku]
      );
      productIds.push(result.insertId);
    }
    await db.query(
      `INSERT INTO orders (
        order_number, sequential_order_no, customer_name, customer_email, customer_phone,
        street_address, city, state, zip_code, payment_method, payment_status,
        amount_paid, cod_due, subtotal, shipping_fee, tax_amount, total_amount, order_status, delivery_method
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [ORDER_MARKER, 9001, "Synthetic Buyer", "buyer@example.test", "9999900099", "1 Test Street", "Gurugram", "Haryana", "122011", "Full Online", "Paid", 10, 0, 10, 0, 0, 10, "Processing", "Standard"]
    ).catch(() => {});

    const [before] = await db.query(
      `SELECT id, stock_quantity FROM products WHERE id IN (${productIds.map(() => "?").join(",")}) ORDER BY id`,
      productIds
    );

    port = ["1", "true", "yes", "on"].includes(String(process.env.GC_ISOLATED_TEST || "").trim().toLowerCase())
      ? 5001
      : 18100 + Math.floor(Math.random() * 800);
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({ PORT: String(port), JWT_SECRET: process.env.JWT_SECRET || "step43fg-jwt" }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const boundPort = await waitForListenPort(child, () => output);
    await waitForOwnedHealth(child, boundPort);
    const base = `http://127.0.0.1:${boundPort}`;
    const token = await login(base, EMAIL, password);

    const purchaseFile = path.join(fixtureDir, "SYNTHETIC_BUSY_Purchase_Register_GenuineFormat.xlsx");
    const purchasePreview = await upload(base, "/api/admin/inventory/busy-register/preview", token, purchaseFile, {
      worksheetName: "Sales Register",
      headerRow: 1,
      importType: "purchase",
    });
    assert.equal(purchasePreview.status, 200, purchasePreview.payload.message);
    assert.equal(purchasePreview.payload.movementPreview[0].movementPreviewQty, 3);
    const purchaseConfirm = await upload(base, "/api/admin/inventory/busy-register/confirm", token, purchaseFile, {
      previewToken: purchasePreview.payload.previewToken,
      fileSha256: purchasePreview.payload.fileSha256,
    });
    assert.equal(purchaseConfirm.status, 200, purchaseConfirm.payload.message);
    assert.equal(purchaseConfirm.payload.staged, true);
    assert.equal(purchaseConfirm.payload.postingEnabled, false);

    const duplicate = await upload(base, "/api/admin/inventory/busy-register/confirm", token, purchaseFile, {
      previewToken: purchasePreview.payload.previewToken,
      fileSha256: purchasePreview.payload.fileSha256,
    });
    assert.equal(duplicate.status, 409);

    const salesFile = path.join(fixtureDir, "SYNTHETIC_BUSY_Sales_Register_GenuineFormat.xlsx");
    const salesPreview = await upload(base, "/api/admin/inventory/busy-register/preview", token, salesFile, {
      worksheetName: "Sales Register",
      headerRow: 1,
      importType: "sales",
    });
    assert.equal(salesPreview.status, 200, salesPreview.payload.message);
    assert.equal(salesPreview.payload.websiteAlreadyDeductedCount >= 1, true);
    assert.equal(salesPreview.payload.unmatchedReviewCount >= 1, true);
    const websiteLine = salesPreview.payload.lines.find((line) => line.websiteAlreadyDeducted);
    assert.equal(websiteLine.movementPreviewQty, 0);
    const salesConfirm = await upload(base, "/api/admin/inventory/busy-register/confirm", token, salesFile, {
      previewToken: salesPreview.payload.previewToken,
      fileSha256: salesPreview.payload.fileSha256,
    });
    assert.equal(salesConfirm.status, 200, salesConfirm.payload.message);

    const history = await fetch(`${base}/api/admin/inventory/busy-register/history?importType=purchase&party=SYNTHETIC%20SUPPLIER`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const historyPayload = await history.json();
    assert.equal(history.status, 200);
    assert.equal((historyPayload.history || []).length >= 1, true);

    const salesHistory = await fetch(`${base}/api/admin/inventory/busy-register/history?importType=sales&reviewStatus=manual_review_required`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const salesHistoryPayload = await salesHistory.json();
    assert.equal((salesHistoryPayload.history || []).length >= 1, true);

    const correction = await fetch(`${base}/api/admin/inventory/busy-register/correction?previewToken=${encodeURIComponent(salesPreview.payload.previewToken)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(correction.status, 200);
    const exported = await fetch(`${base}/api/admin/inventory/busy-register/export?importType=sales`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(exported.status, 200);

    const challanFile = path.join(fixtureDir, "SYNTHETIC_BUSY_Delivery_Challan_Format.xlsx");
    const challanPreview = await upload(base, "/api/admin/inventory/busy-register/preview", token, challanFile, {
      worksheetName: "Sales Register",
      headerRow: 1,
      importType: "delivery_challan",
    });
    assert.equal(challanPreview.status, 200, challanPreview.payload.message);
    assert.equal(challanPreview.payload.stockImpact, "pending_sample_and_business_rule");

    const [after] = await db.query(
      `SELECT id, stock_quantity FROM products WHERE id IN (${productIds.map(() => "?").join(",")}) ORDER BY id`,
      productIds
    );
    assert.deepEqual(after, before);
    const [batches] = await db.query("SELECT posting_enabled FROM inventory_register_batches WHERE imported_by IS NOT NULL ORDER BY id DESC LIMIT 2");
    assert.equal(batches.every((row) => Number(row.posting_enabled) === 0), true);
  } finally {
    if (child) await stopIsolatedApi(child, port);
    await cleanup(db).catch(() => {});
    await releaseD1CatalogFixtureLock(db);
    await closeD1CatalogFixtureConnection(db).catch(() => db.end());
  }
});
