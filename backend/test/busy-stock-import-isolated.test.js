import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import bcrypt from "bcrypt";
import mysql from "mysql2/promise";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import ExcelJS from "exceljs";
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

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureDir = path.resolve(here, "../../outputs/step43c-synthetic-fixtures");
const INVENTORY_EMAIL = "step43c-inventory@goldencreation.test";
const LIMITED_EMAIL = "step43c-limited@goldencreation.test";
const NAME_PREFIX = "STEP43C ";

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
    await db.query(`DELETE FROM product_variants WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM product_stock_audit_logs WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM product_stock_counts WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM inventory_verified_product_counts WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM inventory_variant_stock_counts WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM inventory_variant_reconciliations WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM products WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  }
  await db.query("DELETE FROM busy_stock_snapshot_lines").catch(() => {});
  await db.query("DELETE FROM inventory_import_errors").catch(() => {});
  await db.query("DELETE FROM inventory_import_previews").catch(() => {});
  await db.query("DELETE FROM busy_stock_snapshots").catch(() => {});
  await db.query("DELETE FROM inventory_item_map WHERE item_code IN ('000000','001242','001243','001244','001245','001246','001247','001248','001249','001250','SYN-MAP-99','AMBIG-01')").catch(() => {});
  await db.query("DELETE FROM inventory_mapping_profiles WHERE profile_name LIKE 'step43c%'").catch(() => {});
  await db.query("DELETE FROM admins WHERE email IN (?, ?)", [INVENTORY_EMAIL, LIMITED_EMAIL]);
}

async function insertProduct(db, { name, sku, stock }) {
  const [result] = await db.query(
    "INSERT INTO products (name, sku, price, stock_quantity, image, status) VALUES (?, ?, 10, ?, '', 'Active')",
    [name, sku, stock]
  );
  return result.insertId;
}

async function seedCounts(db, productId, shop, warehouse, verifiedZero = false) {
  await db.query(
    `INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level)
     VALUES (?, 'shop', ?, 0, 0), (?, 'warehouse', ?, 0, 0)`,
    [productId, shop, productId, warehouse]
  );
  if (verifiedZero || shop !== 0) {
    await db.query(
      "INSERT INTO product_stock_audit_logs (product_id, bucket, previous_stock, new_stock, adjustment_type, quantity_delta, reason) VALUES (?, 'shop', 0, ?, 'set', ?, 'STEP43C verified')",
      [productId, shop, shop]
    );
  }
  if (verifiedZero || warehouse !== 0) {
    await db.query(
      "INSERT INTO product_stock_audit_logs (product_id, bucket, previous_stock, new_stock, adjustment_type, quantity_delta, reason) VALUES (?, 'warehouse', 0, ?, 'set', ?, 'STEP43C verified')",
      [productId, warehouse, warehouse]
    );
  }
}

test("isolated BUSY stock import uses synthetic fixtures and leaves website stock unchanged", { timeout: 180000 }, async (t) => {
  if (!isolatedReady()) {
    t.skip("Isolated gc_ci fixture is required");
    return;
  }

  const db = await connection();
  const password = `S43C-${Date.now()}`;
  let child;
  let port;
  await acquireD1CatalogFixtureLock(db);
  try {
    const [identity] = await db.query("SELECT DATABASE() AS db_name");
    assert.equal(identity[0].db_name, isolatedDatabase(process.env.DB_NAME));
    await ensureD1CatalogSchema(db, ["STEP43C Category", "step43c-category", "STEP43C Category B", "step43c-category-b"]);
    await db.query(`
      CREATE TABLE IF NOT EXISTS product_stock_counts (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        bucket VARCHAR(30) NOT NULL,
        stock_on_hand INT NOT NULL DEFAULT 0,
        reserved_stock INT NOT NULL DEFAULT 0,
        reorder_level INT NOT NULL DEFAULT 0,
        UNIQUE KEY uq_product_stock_bucket (product_id, bucket)
      ) ENGINE=InnoDB
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS product_stock_audit_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        bucket VARCHAR(30) NOT NULL,
        previous_stock INT NOT NULL DEFAULT 0,
        new_stock INT NOT NULL DEFAULT 0,
        adjustment_type VARCHAR(30) NOT NULL DEFAULT 'set',
        quantity_delta INT NOT NULL DEFAULT 0,
        reason VARCHAR(255) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      ) ENGINE=InnoDB
    `);
    await db.query(`
      CREATE TABLE IF NOT EXISTS product_variants (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        sku VARCHAR(120) NULL,
        stock INT NOT NULL DEFAULT 0,
        image VARCHAR(255) NULL
      ) ENGINE=InnoDB
    `);
    const first = await ensureBusyInventorySchema(db);
    const second = await ensureBusyInventorySchema(db);
    assert.deepEqual(first, second);
    await cleanup(db);

    const hash = await bcrypt.hash(password, 10);
    for (const admin of [
      { email: INVENTORY_EMAIL, permissions: ["dashboard", "inventory"] },
      { email: LIMITED_EMAIL, permissions: ["dashboard"] },
    ]) {
      await db.query(
        `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
         VALUES (?, ?, ?, 'Staff', 'Active', ?, 0)`,
        ["STEP 43-C synthetic", admin.email, hash, JSON.stringify(admin.permissions)]
      );
    }

    const ids = {};
    ids.paper = await insertProduct(db, { name: `${NAME_PREFIX}Paper`, sku: "001242", stock: 12 });
    ids.zero = await insertProduct(db, { name: `${NAME_PREFIX}Zero`, sku: "000000", stock: 3 });
    ids.missing = await insertProduct(db, { name: `${NAME_PREFIX}Missing`, sku: "001244", stock: 4 });
    ids.invalid = await insertProduct(db, { name: `${NAME_PREFIX}Invalid`, sku: "001245", stock: 5 });
    ids.decimal = await insertProduct(db, { name: `${NAME_PREFIX}Decimal`, sku: "001246", stock: 6 });
    ids.positive = await insertProduct(db, { name: `${NAME_PREFIX}Positive`, sku: "001247", stock: 7 });
    ids.negative = await insertProduct(db, { name: `${NAME_PREFIX}Negative`, sku: "001248", stock: 8 });
    ids.balanced = await insertProduct(db, { name: `${NAME_PREFIX}Balanced`, sku: "001249", stock: 9 });
    ids.uom = await insertProduct(db, { name: `${NAME_PREFIX}UOM`, sku: "001250", stock: 10 });
    ids.mapped = await insertProduct(db, { name: `${NAME_PREFIX}Mapped`, sku: "STEP43C-MAPPED", stock: 11 });
    ids.variantParent = await insertProduct(db, { name: `${NAME_PREFIX}Variant Parent`, sku: "STEP43C-PARENT", stock: 13 });
    const [variant] = await db.query(
      "INSERT INTO product_variants (product_id, sku, stock, image) VALUES (?, '001243', 8, '')",
      [ids.variantParent]
    );
    ids.variant = variant.insertId;
    const ambigProduct = await insertProduct(db, { name: `${NAME_PREFIX}Ambig Product`, sku: "AMBIG-01", stock: 1 });
    await db.query("INSERT INTO product_variants (product_id, sku, stock, image) VALUES (?, 'AMBIG-01', 1, '')", [ambigProduct]);

    await seedCounts(db, ids.paper, 22, 210);
    await seedCounts(db, ids.zero, 0, 0, true);
    await seedCounts(db, ids.decimal, 1, 0, true);
    await seedCounts(db, ids.positive, 8, 10);
    await seedCounts(db, ids.negative, 4, 4);
    await seedCounts(db, ids.balanced, 5, 7);
    await seedCounts(db, ids.uom, 4, 5);
    await seedCounts(db, ids.mapped, 1, 3);
    await db.query(
      "INSERT INTO inventory_item_map (item_code, product_id, variant_id, inventory_uom, mapping_status) VALUES ('001250', ?, NULL, 'PCS', 'mapped'), ('SYN-MAP-99', ?, NULL, 'PCS', 'mapped')",
      [ids.uom, ids.mapped]
    );

    const [beforeProducts] = await db.query(
      `SELECT id, stock_quantity FROM products WHERE name LIKE ? ORDER BY id`,
      [`${NAME_PREFIX}%`]
    );
    const [beforeVariants] = await db.query("SELECT id, stock FROM product_variants WHERE sku IN ('001243','AMBIG-01') ORDER BY id");
    const [beforeCounts] = await db.query(
      `SELECT product_id, bucket, stock_on_hand FROM product_stock_counts WHERE product_id IN (${Object.values(ids).filter((value) => Number.isInteger(value)).map(() => "?").join(",")}) ORDER BY product_id, bucket`,
      Object.values(ids).filter((value) => Number.isInteger(value))
    );

    port = ["1", "true", "yes", "on"].includes(String(process.env.GC_ISOLATED_TEST || "").trim().toLowerCase())
      ? 5001
      : 18100 + Math.floor(Math.random() * 800);
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(port),
        JWT_SECRET: process.env.JWT_SECRET || "step43c-isolated-jwt-secret",
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const boundPort = await waitForListenPort(child, () => output);
    await waitForOwnedHealth(child, boundPort);
    const base = `http://127.0.0.1:${boundPort}`;
    const fixture = path.join(fixtureDir, "SYNTHETIC_BUSY_Stock_Status.xlsx");

    const unauthenticated = await upload(base, "/api/admin/inventory/busy-stock/inspect", null, fixture);
    assert.equal(unauthenticated.status, 401);
    const limitedToken = await login(base, LIMITED_EMAIL, password);
    const forbidden = await upload(base, "/api/admin/inventory/busy-stock/inspect", limitedToken, fixture);
    assert.equal(forbidden.status, 403);

    const token = await login(base, INVENTORY_EMAIL, password);
    const inspect = await upload(base, "/api/admin/inventory/busy-stock/inspect", token, fixture);
    assert.equal(inspect.status, 200);
    assert.equal(inspect.payload.syntheticFixture, true);
    assert.equal(inspect.payload.officialBusyFormat, false);
    const mapping = inspect.payload.worksheets[0].headerSuggestions.find((item) => item.headerRow === 2).mapping;
    assert.equal(mapping.itemCode, "SYNTHETIC ITEM CODE");

    const preview = await upload(base, "/api/admin/inventory/busy-stock/preview", token, fixture, {
      worksheetName: "Stock Status",
      headerRow: 2,
      mapping,
      snapshotDate: "2026-12-21",
    });
    assert.equal(preview.status, 200, preview.payload.message);
    const byCode = Object.fromEntries(preview.payload.rows.map((row) => [row.itemCode, row]));
    assert.equal(byCode["001242"].matchStatus, "mapped");
    assert.equal(byCode["001243"].matchStatus, "mapped");
    assert.equal(byCode["001243"].variantId, ids.variant);
    assert.equal(byCode["000000"].closingQty, 0);
    assert.equal(byCode["001244"].closingQty, null);
    assert.equal(byCode["001246"].closingQty, 1.75);
    assert.equal(byCode["UNMATCHED-77"].matchStatus, "unmatched");
    assert.equal(byCode["AMBIG-01"].matchStatus, "ambiguous");
    assert.equal(byCode["009999"].matchStatus, "duplicate");
    assert.equal(byCode["SYN-MAP-99"].matchStatus, "mapped");
    assert.equal(preview.payload.rows.some((row) => String(row.errors || []).includes("Numeric item code") || (row.errors || []).some((error) => /Numeric item code/.test(error))), true);

    const changed = path.join(fixtureDir, "SYNTHETIC_BUSY_Item_Master.xlsx");
    const staleConfirm = await upload(base, "/api/admin/inventory/busy-stock/confirm", token, changed, {
      previewToken: preview.payload.previewToken,
      fileSha256: preview.payload.fileSha256,
    });
    assert.equal(staleConfirm.status, 409);

    const confirm = await upload(base, "/api/admin/inventory/busy-stock/confirm", token, fixture, {
      previewToken: preview.payload.previewToken,
      fileSha256: preview.payload.fileSha256,
    });
    assert.equal(confirm.status, 200, confirm.payload.message);
    assert.equal(confirm.payload.websiteStockChanged, false);
    assert.equal(confirm.payload.physicalStockChanged, false);

    const duplicate = await upload(base, "/api/admin/inventory/busy-stock/preview", token, fixture, {
      worksheetName: "Stock Status",
      headerRow: 2,
      mapping,
      snapshotDate: "2026-12-21",
    });
    const duplicateConfirm = await upload(base, "/api/admin/inventory/busy-stock/confirm", token, fixture, {
      previewToken: duplicate.payload.previewToken,
      fileSha256: duplicate.payload.fileSha256,
    });
    assert.equal(duplicateConfirm.status, 409);

    const olderWorkbook = new ExcelJS.Workbook();
    const olderSheet = olderWorkbook.addWorksheet("Stock Status");
    olderSheet.addRow(["SYNTHETIC DEVELOPMENT FIXTURE — NOT AN OFFICIAL BUSY EXPORT"]);
    olderSheet.addRow(["SYNTHETIC ITEM CODE", "SYNTHETIC ITEM NAME", "SYNTHETIC UNIT", "SYNTHETIC OP QTY", "SYNTHETIC CL QTY", "SYNTHETIC SNAPSHOT DATE"]);
    olderSheet.addRow(["001242", "Older synthetic", "REAM", 1, 1, "2026-12-20"]);
    olderSheet.getRow(3).getCell(1).numFmt = "@";
    olderSheet.getRow(3).getCell(1).value = "001242";
    const olderPath = path.join(fixtureDir, "SYNTHETIC_BUSY_Stock_Status_older.xlsx");
    await olderWorkbook.xlsx.writeFile(olderPath);
    const olderPreview = await upload(base, "/api/admin/inventory/busy-stock/preview", token, olderPath, {
      worksheetName: "Stock Status",
      headerRow: 2,
      mapping,
      snapshotDate: "2026-12-20",
    });
    const olderConfirm = await upload(base, "/api/admin/inventory/busy-stock/confirm", token, olderPath, {
      previewToken: olderPreview.payload.previewToken,
      fileSha256: olderPreview.payload.fileSha256,
    });
    assert.equal(olderConfirm.status, 409);

    const dashboard = await api(base, `/api/admin/inventory/reconciliation?q=${encodeURIComponent(NAME_PREFIX)}&limit=50`, { token });
    assert.equal(dashboard.status, 200);
    const items = Object.fromEntries(dashboard.payload.items.map((item) => [item.itemCode, item]));
    assert.equal(items["001249"].busyBookStock, 12);
    assert.equal(items["001249"].btcDifference, 0);
    assert.equal(items["001249"].reconciliationStatus, "green");
    assert.equal(items["001247"].btcDifference, 2);
    assert.equal(items["001247"].reconciliationStatus, "orange");
    assert.equal(items["001248"].btcDifference, -2);
    assert.equal(items["001248"].reconciliationStatus, "orange");
    assert.equal(items["000000"].busyBookStock, 0);
    assert.equal(items["000000"].reconciliationStatus, "green");
    assert.equal(items["001244"].busyBookStock, null);
    assert.equal(items["001244"].reconciliationStatus, "red");
    assert.equal(items["001250"].reconciliationStatus, "red");
    assert.equal(items["001243"].busyBookStock, 8.5);
    assert.equal(items["001243"].shopStock, null);
    assert.equal(items["001243"].reconciliationStatus, "red");
    assert.equal(items["STEP43C-MAPPED"].busyBookStock, 4);

    const history = await api(base, "/api/admin/inventory/busy-stock/history", { token });
    assert.equal(history.status, 200);
    assert.equal(history.payload.history.length >= 1, true);
    const detail = await api(base, `/api/admin/inventory/busy-stock/history/${confirm.payload.snapshotId}`, { token });
    assert.equal(detail.status, 200);
    assert.equal(detail.payload.lines.some((line) => line.match_status === "unmatched"), true);

    const [afterProducts] = await db.query(
      `SELECT id, stock_quantity FROM products WHERE name LIKE ? ORDER BY id`,
      [`${NAME_PREFIX}%`]
    );
    const [afterVariants] = await db.query("SELECT id, stock FROM product_variants WHERE sku IN ('001243','AMBIG-01') ORDER BY id");
    const [afterCounts] = await db.query(
      `SELECT product_id, bucket, stock_on_hand FROM product_stock_counts WHERE product_id IN (${Object.values(ids).filter((value) => Number.isInteger(value)).map(() => "?").join(",")}) ORDER BY product_id, bucket`,
      Object.values(ids).filter((value) => Number.isInteger(value))
    );
    assert.deepEqual(afterProducts, beforeProducts);
    assert.deepEqual(afterVariants, beforeVariants);
    assert.deepEqual(afterCounts, beforeCounts);

    const lockDb = await connection();
    await lockDb.query("SELECT GET_LOCK('busy_stock_import', 5)");
    const concurrentPreview = await upload(base, "/api/admin/inventory/busy-stock/preview", token, olderPath, {
      worksheetName: "Stock Status",
      headerRow: 2,
      mapping,
      snapshotDate: "2026-12-22",
    });
    const concurrentConfirm = await upload(base, "/api/admin/inventory/busy-stock/confirm", token, olderPath, {
      previewToken: concurrentPreview.payload.previewToken,
      fileSha256: concurrentPreview.payload.fileSha256,
    });
    assert.equal(concurrentConfirm.status, 409);
    await lockDb.query("SELECT RELEASE_LOCK('busy_stock_import')");
    await lockDb.end();

    const rollbackWorkbook = new ExcelJS.Workbook();
    const rollbackSheet = rollbackWorkbook.addWorksheet("Stock Status");
    rollbackSheet.addRow(["SYNTHETIC DEVELOPMENT FIXTURE — NOT AN OFFICIAL BUSY EXPORT"]);
    rollbackSheet.addRow(["SYNTHETIC ITEM CODE", "SYNTHETIC ITEM NAME", "SYNTHETIC UNIT", "SYNTHETIC OP QTY", "SYNTHETIC CL QTY", "SYNTHETIC SNAPSHOT DATE"]);
    rollbackSheet.addRow(["001242", "Rollback snapshot", "REAM", 1, 3, "2026-12-22"]);
    rollbackSheet.getRow(3).getCell(1).numFmt = "@";
    rollbackSheet.getRow(3).getCell(1).value = "001242";
    const rollbackPath = path.join(fixtureDir, "SYNTHETIC_BUSY_Stock_Status_rollback.xlsx");
    await rollbackWorkbook.xlsx.writeFile(rollbackPath);
    const rollbackPreview = await upload(base, "/api/admin/inventory/busy-stock/preview", token, rollbackPath, {
      worksheetName: "Stock Status",
      headerRow: 2,
      mapping,
      snapshotDate: "2026-12-22",
    });
    const [beforeRollback] = await db.query("SELECT COUNT(*) AS n FROM busy_stock_snapshots");
    await db.query("DROP TABLE busy_stock_snapshot_lines");
    const rollbackConfirm = await upload(base, "/api/admin/inventory/busy-stock/confirm", token, rollbackPath, {
      previewToken: rollbackPreview.payload.previewToken,
      fileSha256: rollbackPreview.payload.fileSha256,
    });
    assert.equal(rollbackConfirm.status >= 400, true);
    await ensureBusyInventorySchema(db);
    const [afterRollback] = await db.query("SELECT COUNT(*) AS n FROM busy_stock_snapshots");
    assert.equal(Number(afterRollback[0].n), Number(beforeRollback[0].n));

    const profile = await api(base, "/api/admin/inventory/busy-stock/mapping-profiles", {
      method: "POST",
      token,
      body: { profileName: "step43c-synthetic", worksheetName: "Stock Status", headerRow: 2, mapping },
    });
    assert.equal(profile.status, 200);
  } finally {
    if (child) await stopIsolatedApi(child, port);
    await cleanup(db).catch(() => {});
    await releaseD1CatalogFixtureLock(db);
    await closeD1CatalogFixtureConnection(db).catch(() => db.end());
  }
});
