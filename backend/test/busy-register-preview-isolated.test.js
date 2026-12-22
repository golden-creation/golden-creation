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
  acquireInventoryFixtureLock,
  closeInventoryFixtureConnection,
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
import { ensureRegisterStagingSchema } from "../scripts/inventory-register-schema.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureDir = path.resolve(here, "../../outputs/step43e-synthetic-fixtures");
const INVENTORY_EMAIL = "step43e-inventory@goldencreation.test";
const LIMITED_EMAIL = "step43e-limited@goldencreation.test";
const NAME_PREFIX = "STEP43E ";
const ORDER_MARKER = "STEP43E-WEB";

function isolatedDatabase(database) {
  return refuseInventorySchemaTarget(database);
}

function isolatedReady() {
  try {
    isolatedDatabase(process.env.DB_NAME);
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
    database: isolatedDatabase(process.env.DB_NAME),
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
  const [products] = await db.query("SELECT id FROM products WHERE name LIKE ?", [`${NAME_PREFIX}%`]);
  const ids = products.map((row) => Number(row.id)).filter(Boolean);
  if (ids.length) {
    await db.query(`DELETE FROM products WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  }
  await db.query("DELETE FROM orders WHERE order_number = ?", [ORDER_MARKER]).catch(() => {});
  await db.query("DELETE FROM inventory_register_batches WHERE file_name LIKE 'SYNTHETIC_BUSY_%'").catch(() => {});
  await db.query("DELETE FROM inventory_import_previews WHERE import_kind LIKE 'busy_%_register'").catch(() => {});
  await db.query("DELETE FROM admins WHERE email IN (?, ?)", [INVENTORY_EMAIL, LIMITED_EMAIL]);
}

test("isolated register preview leaves operational stock unchanged and refuses posting", { timeout: 180000 }, async (t) => {
  if (!isolatedReady()) {
    t.skip("Isolated gc_ci fixture is required");
    return;
  }

  const db = await connection();
  const password = `S43E-${Date.now()}`;
  let child;
  let port;
  await acquireInventoryFixtureLock(db);
  try {
    const [identity] = await db.query("SELECT DATABASE() AS db_name");
    assert.equal(identity[0].db_name, isolatedDatabase(process.env.DB_NAME));
    await ensureD1CatalogSchema(db, ["STEP43E Category", "step43e-category", "STEP43E Category B", "step43e-category-b"]);
    await ensureBusyInventorySchema(db);
    await ensureRegisterStagingSchema(db);
    await cleanup(db);

    const hash = await bcrypt.hash(password, 10);
    for (const admin of [
      { email: INVENTORY_EMAIL, permissions: ["dashboard", "inventory"] },
      { email: LIMITED_EMAIL, permissions: ["dashboard"] },
    ]) {
      await db.query(
        `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
         VALUES (?, ?, ?, 'Staff', 'Active', ?, 0)`,
        ["STEP 43-E synthetic", admin.email, hash, JSON.stringify(admin.permissions)]
      );
    }

    const skus = ["90001", "90002", "90003", "90004", "90011", "90012", "90013", "90014"];
    const productIds = [];
    for (const sku of skus) {
      const [result] = await db.query(
        "INSERT INTO products (name, sku, price, stock_quantity, image, status) VALUES (?, ?, 10, ?, '', 'Active')",
        [`${NAME_PREFIX}${sku}`, sku, 15]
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
      env: inventoryIsolatedServerEnv({
        PORT: String(port),
        JWT_SECRET: process.env.JWT_SECRET || "step43e-isolated-jwt-secret",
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
    const denied = await upload(base, "/api/admin/inventory/busy-register/inspect", limited, path.join(fixtureDir, "SYNTHETIC_BUSY_Purchase_Register_GenuineFormat.xlsx"));
    assert.equal(denied.status, 403);

    const token = await login(base, INVENTORY_EMAIL, password);
    const missingType = await upload(base, "/api/admin/inventory/busy-register/preview", token, path.join(fixtureDir, "SYNTHETIC_BUSY_Purchase_Register_GenuineFormat.xlsx"), {
      worksheetName: "Sales Register",
      headerRow: 1,
    });
    assert.equal(missingType.status, 422);

    const purchase = await upload(base, "/api/admin/inventory/busy-register/preview", token, path.join(fixtureDir, "SYNTHETIC_BUSY_Purchase_Register_GenuineFormat.xlsx"), {
      worksheetName: "Sales Register",
      headerRow: 1,
      importType: "purchase",
    });
    assert.equal(purchase.status, 200, purchase.payload.message);
    assert.equal(purchase.payload.billCount, 3);
    assert.equal(purchase.payload.itemCount, 5);
    assert.equal(purchase.payload.postingEnabled, false);
    assert.equal(purchase.payload.lines[0].matchStatus, "mapped");

    const sales = await upload(base, "/api/admin/inventory/busy-register/preview", token, path.join(fixtureDir, "SYNTHETIC_BUSY_Sales_Register_GenuineFormat.xlsx"), {
      worksheetName: "Sales Register",
      headerRow: 1,
      importType: "sales",
    });
    assert.equal(sales.status, 200, sales.payload.message);
    assert.equal(sales.payload.billCount, 4);
    assert.equal(sales.payload.itemCount, 5);
    assert.equal(sales.payload.websiteAlreadyDeductedCount >= 1, true);

    const sheet1 = await upload(base, "/api/admin/inventory/busy-register/preview", token, path.join(fixtureDir, "SYNTHETIC_BUSY_Sales_Register_GenuineFormat.xlsx"), {
      worksheetName: "Sheet1",
      headerRow: 1,
      importType: "sales",
    });
    assert.equal(sheet1.status, 422);

    const repeated = await upload(base, "/api/admin/inventory/busy-register/preview", token, path.join(fixtureDir, "SYNTHETIC_BUSY_Purchase_Register_GenuineFormat.xlsx"), {
      worksheetName: "Sales Register",
      headerRow: 1,
      importType: "purchase",
    });
    assert.equal(repeated.status, 200);
    assert.equal(repeated.payload.duplicateReviewCount > 0, true);

    const confirm = await upload(base, "/api/admin/inventory/busy-register/confirm", token, path.join(fixtureDir, "SYNTHETIC_BUSY_Purchase_Register_GenuineFormat.xlsx"), {
      previewToken: purchase.payload.previewToken,
      fileSha256: purchase.payload.fileSha256,
    });
    assert.equal(confirm.status, 200, confirm.payload.message);
    assert.equal(confirm.payload.staged, true);
    assert.equal(confirm.payload.postingEnabled, false);

    const [after] = await db.query(
      `SELECT id, stock_quantity FROM products WHERE id IN (${productIds.map(() => "?").join(",")}) ORDER BY id`,
      productIds
    );
    assert.deepEqual(after, before);
  } finally {
    if (child) await stopIsolatedApi(child, port);
    await cleanup(db).catch(() => {});
    await releaseInventoryFixtureLock(db);
    await closeInventoryFixtureConnection(db).catch(() => db.end());
  }
});
