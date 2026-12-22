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
import { ensureInventoryCountSchema } from "../scripts/inventory-count-schema.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureDir = path.resolve(here, "../../outputs/step43c-synthetic-fixtures");
const STAFF_EMAIL = "step43d-staff@goldencreation.test";
const APPROVER_EMAIL = "step43d-approver@goldencreation.test";
const LIMITED_EMAIL = "step43d-limited@goldencreation.test";
const NAME_PREFIX = "STEP43D ";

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
    await db.query(`DELETE FROM inventory_reconciliation_refs WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM products WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  }
  await db.query("DELETE FROM inventory_count_audit_logs").catch(() => {});
  await db.query("DELETE FROM inventory_count_lines").catch(() => {});
  await db.query("DELETE FROM inventory_count_sessions").catch(() => {});
  await db.query("DELETE FROM inventory_count_previews").catch(() => {});
  await db.query("DELETE FROM busy_stock_snapshot_lines").catch(() => {});
  await db.query("DELETE FROM busy_stock_snapshots").catch(() => {});
  await db.query("DELETE FROM inventory_item_map WHERE item_code LIKE '43D-%' OR item_code IN ('001242','000000','001247','001248','001249','001243','43D-DEC')").catch(() => {});
  await db.query("DELETE FROM admins WHERE email IN (?, ?, ?)", [STAFF_EMAIL, APPROVER_EMAIL, LIMITED_EMAIL]);
}

async function insertProduct(db, { name, sku, stock }) {
  const [result] = await db.query(
    "INSERT INTO products (name, sku, price, stock_quantity, image, status) VALUES (?, ?, 10, ?, '', 'Active')",
    [name, sku, stock]
  );
  return result.insertId;
}

async function writeCountWorkbook(filePath, sheetName, rows, countDate) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet(sheetName);
  sheet.addRow(["SYNTHETIC DEVELOPMENT FIXTURE — NOT AN OFFICIAL BUSY EXPORT"]);
  sheet.addRow(["SYNTHETIC ITEM CODE", "SYNTHETIC QTY", "SYNTHETIC UNIT", "SYNTHETIC COUNT DATE"]);
  for (const row of rows) {
    const added = sheet.addRow([row[0], row[1], row[2], countDate]);
    added.getCell(1).numFmt = "@";
    added.getCell(1).value = String(row[0]);
  }
  await workbook.xlsx.writeFile(filePath);
}

test("isolated physical counts keep shop and warehouse separate and do not change website or BUSY stock", { timeout: 180000 }, async (t) => {
  if (!isolatedReady()) {
    t.skip("Isolated gc_ci fixture is required");
    return;
  }

  const db = await connection();
  const password = `S43D-${Date.now()}`;
  let child;
  let port;
  await acquireD1CatalogFixtureLock(db);
  try {
    const [identity] = await db.query("SELECT DATABASE() AS db_name");
    assert.equal(identity[0].db_name, isolatedDatabase(process.env.DB_NAME));
    await ensureD1CatalogSchema(db, ["STEP43D Category", "step43d-category", "STEP43D Category B", "step43d-category-b"]);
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
        previous_reorder_level INT NULL,
        new_reorder_level INT NULL,
        adjustment_type VARCHAR(30) NOT NULL DEFAULT 'set',
        quantity_delta INT NOT NULL DEFAULT 0,
        reason VARCHAR(255) NULL,
        changed_by INT NULL,
        actor VARCHAR(190) NULL,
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
    await ensureBusyInventorySchema(db);
    const first = await ensureInventoryCountSchema(db);
    const second = await ensureInventoryCountSchema(db);
    assert.deepEqual(first, second);
    await cleanup(db);

    const hash = await bcrypt.hash(password, 10);
    await db.query(
      `INSERT INTO admins (name, email, password, role, status, permissions, two_factor_enabled)
       VALUES (?, ?, ?, 'Staff', 'Active', ?, 0), (?, ?, ?, 'Super Admin', 'Active', ?, 0), (?, ?, ?, 'Staff', 'Active', ?, 0)`,
      [
        "STEP 43-D staff", STAFF_EMAIL, hash, JSON.stringify(["dashboard", "inventory"]),
        "STEP 43-D approver", APPROVER_EMAIL, hash, JSON.stringify(["dashboard", "inventory"]),
        "STEP 43-D limited", LIMITED_EMAIL, hash, JSON.stringify(["dashboard"]),
      ]
    );

    const ids = {};
    ids.paper = await insertProduct(db, { name: `${NAME_PREFIX}Paper`, sku: "43D-PAPER", stock: 12 });
    ids.zero = await insertProduct(db, { name: `${NAME_PREFIX}Zero`, sku: "43D-ZERO", stock: 3 });
    ids.partial = await insertProduct(db, { name: `${NAME_PREFIX}Partial`, sku: "43D-PART", stock: 7 });
    ids.missing = await insertProduct(db, { name: `${NAME_PREFIX}Missing`, sku: "43D-MISS", stock: 4 });
    ids.decimal = await insertProduct(db, { name: `${NAME_PREFIX}Decimal`, sku: "43D-DEC", stock: 6 });
    ids.variantParent = await insertProduct(db, { name: `${NAME_PREFIX}Variant Parent`, sku: "43D-PARENT", stock: 13 });
    const [variant] = await db.query(
      "INSERT INTO product_variants (product_id, sku, stock, image) VALUES (?, '43D-VAR', 8, '')",
      [ids.variantParent]
    );
    ids.variant = variant.insertId;

    await db.query(
      `INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level)
       VALUES (?, 'shop', 10, 0, 0), (?, 'warehouse', 20, 0, 0), (?, 'shop', 5, 0, 0), (?, 'warehouse', 5, 0, 0),
              (?, 'shop', 9, 0, 0), (?, 'warehouse', 9, 0, 0)`,
      [ids.paper, ids.paper, ids.zero, ids.zero, ids.partial, ids.partial]
    );
    await db.query(
      `INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level)
       VALUES (?, 'shop', 30, 0, 0)`,
      [ids.variantParent]
    );
    await db.query(
      `INSERT INTO inventory_item_map (item_code, product_id, variant_id, inventory_uom, mapping_status)
       VALUES ('43D-PAPER', ?, NULL, 'REAM', 'mapped'), ('43D-ZERO', ?, NULL, 'PCS', 'mapped'),
              ('43D-PART', ?, NULL, 'PCS', 'mapped'), ('43D-DEC', ?, NULL, 'PCS', 'mapped'),
              ('43D-VAR', ?, ?, 'PCS', 'mapped'), ('43D-MISS', ?, NULL, 'PCS', 'mapped')`,
      [ids.paper, ids.zero, ids.partial, ids.decimal, ids.variantParent, ids.variant, ids.missing]
    );

    const [beforeProducts] = await db.query("SELECT id, stock_quantity FROM products WHERE name LIKE ? ORDER BY id", [`${NAME_PREFIX}%`]);
    const [beforeVariants] = await db.query("SELECT id, stock FROM product_variants WHERE sku = '43D-VAR'");
    const [beforeBusy] = await db.query("SELECT COUNT(*) AS n FROM busy_stock_snapshots");

    port = ["1", "true", "yes", "on"].includes(String(process.env.GC_ISOLATED_TEST || "").trim().toLowerCase())
      ? 5001
      : 18100 + Math.floor(Math.random() * 800);
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({
        PORT: String(port),
        JWT_SECRET: process.env.JWT_SECRET || "step43d-isolated-jwt-secret",
      }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const boundPort = await waitForListenPort(child, () => output);
    await waitForOwnedHealth(child, boundPort);
    const base = `http://127.0.0.1:${boundPort}`;

    const limitedToken = await login(base, LIMITED_EMAIL, password);
    const forbidden = await api(base, "/api/admin/inventory/counts/catalog?bucket=shop", { token: limitedToken });
    assert.equal(forbidden.status, 403);

    const staffToken = await login(base, STAFF_EMAIL, password);
    const approverToken = await login(base, APPROVER_EMAIL, password);

    const catalog = await api(base, "/api/admin/inventory/counts/catalog?bucket=shop&q=43D-PAPER", { token: staffToken });
    assert.equal(catalog.status, 200, catalog.payload.message);
    assert.equal(catalog.payload.items[0].itemCode, "43D-PAPER");
    assert.equal(catalog.payload.items[0].recordedQty, 10);

    const draft = await api(base, "/api/admin/inventory/counts/sessions", {
      method: "POST",
      token: staffToken,
      body: {
        bucket: "shop",
        countedAt: "2026-12-21 10:00:00",
        syntheticFixture: true,
        lines: [
          { productId: ids.paper, itemCode: "43D-PAPER", proposedQty: 22, uom: "REAM", notes: "shop paper" },
          { productId: ids.zero, itemCode: "43D-ZERO", proposedQty: 0, uom: "PCS", notes: "explicit zero" },
          { productId: ids.missing, itemCode: "43D-MISS", proposedQty: "", uom: "PCS" },
        ],
      },
    });
    assert.equal(draft.status, 200, draft.payload.message);
    const missingLine = draft.payload.lines.find((line) => line.item_code === "43D-MISS");
    const zeroLine = draft.payload.lines.find((line) => line.item_code === "43D-ZERO");
    assert.equal(Number(missingLine.counted), 0);
    assert.equal(missingLine.proposed_qty, null);
    assert.equal(Number(zeroLine.counted), 1);
    assert.equal(Number(zeroLine.proposed_qty), 0);

    const [afterDraftCounts] = await db.query(
      "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'shop'",
      [ids.paper]
    );
    assert.equal(Number(afterDraftCounts[0].stock_on_hand), 10);

    const submitted = await api(base, `/api/admin/inventory/counts/sessions/${draft.payload.session.id}/submit`, {
      method: "POST",
      token: staffToken,
      body: {},
    });
    assert.equal(submitted.status, 200, submitted.payload.message);
    assert.equal(submitted.payload.session.status, "pending_verification");

    const unauthorized = await api(base, `/api/admin/inventory/counts/sessions/${draft.payload.session.id}/approve`, {
      method: "POST",
      token: staffToken,
      body: {},
    });
    assert.equal(unauthorized.status, 403);

    const approved = await api(base, `/api/admin/inventory/counts/sessions/${draft.payload.session.id}/approve`, {
      method: "POST",
      token: approverToken,
      body: {},
    });
    assert.equal(approved.status, 200, approved.payload.message);
    const [afterApprove] = await db.query(
      "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'shop'",
      [ids.paper]
    );
    assert.equal(Number(afterApprove[0].stock_on_hand), 22);
    const [warehouseUnchanged] = await db.query(
      "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'warehouse'",
      [ids.paper]
    );
    assert.equal(Number(warehouseUnchanged[0].stock_on_hand), 20);

    const doubleApprove = await api(base, `/api/admin/inventory/counts/sessions/${draft.payload.session.id}/approve`, {
      method: "POST",
      token: approverToken,
      body: {},
    });
    assert.equal(doubleApprove.status, 409);

    const decimalDraft = await api(base, "/api/admin/inventory/counts/sessions", {
      method: "POST",
      token: staffToken,
      body: {
        bucket: "shop",
        lines: [{ productId: ids.decimal, itemCode: "43D-DEC", proposedQty: 1.75, uom: "PCS" }],
      },
    });
    await api(base, `/api/admin/inventory/counts/sessions/${decimalDraft.payload.session.id}/submit`, { method: "POST", token: staffToken, body: {} });
    const decimalApprove = await api(base, `/api/admin/inventory/counts/sessions/${decimalDraft.payload.session.id}/approve`, {
      method: "POST",
      token: approverToken,
      body: {},
    });
    assert.equal(decimalApprove.status, 200, decimalApprove.payload.message);
    const [decimalOperational] = await db.query(
      "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'shop'",
      [ids.decimal]
    );
    assert.equal(decimalOperational.length, 0);
    const [decimalVerified] = await db.query(
      "SELECT counted_qty, operational_application FROM inventory_verified_product_counts WHERE product_id = ? AND bucket = 'shop'",
      [ids.decimal]
    );
    assert.equal(Number(decimalVerified[0].counted_qty), 1.75);
    assert.equal(decimalVerified[0].operational_application, "pending");

    const shopFixture = path.join(fixtureDir, "SYNTHETIC_Shop_Stock.xlsx");
    const shopImportPath = path.join(fixtureDir, "SYNTHETIC_Shop_Stock_43d.xlsx");
    await writeCountWorkbook(shopImportPath, "Shop Stock", [
      ["43D-PAPER", 22, "REAM"],
      ["43D-ZERO", 0, "PCS"],
      ["43D-PART", 8, "PCS"],
    ], "2026-12-22");
    const inspect = await upload(base, "/api/admin/inventory/counts/inspect", staffToken, shopFixture);
    assert.equal(inspect.status, 200, inspect.payload.message);
    const mapping = inspect.payload.worksheets[0].headerSuggestions.find((item) => item.headerRow === 2).mapping;
    const fixturePreview = await upload(base, "/api/admin/inventory/counts/preview", staffToken, shopFixture, {
      bucket: "shop",
      worksheetName: "Shop Stock",
      headerRow: 2,
      mapping,
    });
    assert.equal(fixturePreview.status, 200, fixturePreview.payload.message);
    assert.equal(fixturePreview.payload.rows.some((row) => row.itemCode === "001248"), true);
    const preview = await upload(base, "/api/admin/inventory/counts/preview", staffToken, shopImportPath, {
      bucket: "shop",
      worksheetName: "Shop Stock",
      headerRow: 2,
      mapping,
    });
    assert.equal(preview.status, 200, preview.payload.message);
    const confirm = await upload(base, "/api/admin/inventory/counts/confirm", staffToken, shopImportPath, {
      previewToken: preview.payload.previewToken,
    });
    assert.equal(confirm.status, 200, confirm.payload.message);
    assert.equal(confirm.payload.operationalStockChanged, false);
    const duplicatePreview = await upload(base, "/api/admin/inventory/counts/preview", staffToken, shopImportPath, {
      bucket: "shop",
      worksheetName: "Shop Stock",
      headerRow: 2,
      mapping,
    });
    const duplicateConfirm = await upload(base, "/api/admin/inventory/counts/confirm", staffToken, shopImportPath, {
      previewToken: duplicatePreview.payload.previewToken,
    });
    assert.equal(duplicateConfirm.status, 409);

    const imported = await api(base, `/api/admin/inventory/counts/sessions/${confirm.payload.sessionId}`, { token: staffToken });
    assert.equal(imported.payload.lines.some((line) => line.item_code === "43D-MISS"), false);
    const [partialStill] = await db.query(
      "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'shop'",
      [ids.partial]
    );
    assert.equal(Number(partialStill[0].stock_on_hand), 9);

    const warehouseFixture = path.join(fixtureDir, "SYNTHETIC_Warehouse_Stock.xlsx");
    const warehouseImportPath = path.join(fixtureDir, "SYNTHETIC_Warehouse_Stock_43d.xlsx");
    await writeCountWorkbook(warehouseImportPath, "Warehouse Stock", [
      ["43D-PAPER", 210, "REAM"],
      ["43D-ZERO", 0, "PCS"],
      ["43D-PART", 10, "PCS"],
    ], "2026-12-22");
    const warehouseInspect = await upload(base, "/api/admin/inventory/counts/inspect", staffToken, warehouseFixture);
    assert.equal(warehouseInspect.status, 200, warehouseInspect.payload.message);
    const warehouseMapping = warehouseInspect.payload.worksheets[0].headerSuggestions.find((item) => item.headerRow === 2).mapping;
    const warehousePreview = await upload(base, "/api/admin/inventory/counts/preview", staffToken, warehouseImportPath, {
      bucket: "warehouse",
      worksheetName: "Warehouse Stock",
      headerRow: 2,
      mapping: warehouseMapping,
    });
    const warehouseConfirm = await upload(base, "/api/admin/inventory/counts/confirm", staffToken, warehouseImportPath, {
      previewToken: warehousePreview.payload.previewToken,
    });
    assert.equal(warehouseConfirm.status, 200, warehouseConfirm.payload.message);
    const warehouseApprove = await api(base, `/api/admin/inventory/counts/sessions/${warehouseConfirm.payload.sessionId}/approve`, {
      method: "POST",
      token: approverToken,
      body: {},
    });
    assert.equal(warehouseApprove.status, 200, warehouseApprove.payload.message);

    const shopImportApprove = await api(base, `/api/admin/inventory/counts/sessions/${confirm.payload.sessionId}/approve`, {
      method: "POST",
      token: approverToken,
      body: {},
    });
    assert.equal(shopImportApprove.status, 200, shopImportApprove.payload.message);

    const variantDraft = await api(base, "/api/admin/inventory/counts/sessions", {
      method: "POST",
      token: staffToken,
      body: {
        bucket: "shop",
        lines: [{ productId: ids.variantParent, variantId: ids.variant, itemCode: "43D-VAR", proposedQty: 4, uom: "PCS" }],
      },
    });
    await api(base, `/api/admin/inventory/counts/sessions/${variantDraft.payload.session.id}/submit`, { method: "POST", token: staffToken, body: {} });
    const variantApprove = await api(base, `/api/admin/inventory/counts/sessions/${variantDraft.payload.session.id}/approve`, {
      method: "POST",
      token: approverToken,
      body: {},
    });
    assert.equal(variantApprove.status, 200, variantApprove.payload.message);
    const [aggregate] = await db.query(
      "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'shop'",
      [ids.variantParent]
    );
    assert.equal(Number(aggregate[0].stock_on_hand), 30);
    const [variantCount] = await db.query(
      "SELECT stock_on_hand FROM inventory_variant_stock_counts WHERE variant_id = ? AND bucket = 'shop'",
      [ids.variant]
    );
    assert.equal(Number(variantCount[0].stock_on_hand), 4);

    const conflictDraft = await api(base, "/api/admin/inventory/counts/sessions", {
      method: "POST",
      token: staffToken,
      body: {
        bucket: "warehouse",
        countedAt: "2026-12-23 12:00:00",
        lines: [{ productId: ids.paper, itemCode: "43D-PAPER", proposedQty: 210, uom: "REAM" }],
      },
    });
    await api(base, `/api/admin/inventory/counts/sessions/${conflictDraft.payload.session.id}/submit`, { method: "POST", token: staffToken, body: {} });
    await db.query(
      "UPDATE product_stock_counts SET stock_on_hand = 19 WHERE product_id = ? AND bucket = 'warehouse'",
      [ids.paper]
    );
    const conflictApprove = await api(base, `/api/admin/inventory/counts/sessions/${conflictDraft.payload.session.id}/approve`, {
      method: "POST",
      token: approverToken,
      body: {},
    });
    assert.equal(conflictApprove.status, 409);
    const [conflictSession] = await db.query("SELECT status FROM inventory_count_sessions WHERE id = ?", [conflictDraft.payload.session.id]);
    assert.equal(conflictSession[0].status, "conflict");
    const reviewed = await api(base, `/api/admin/inventory/counts/sessions/${conflictDraft.payload.session.id}/submit`, {
      method: "POST",
      token: staffToken,
      body: {},
    });
    assert.equal(reviewed.status, 200, reviewed.payload.message);
    const reviewedApprove = await api(base, `/api/admin/inventory/counts/sessions/${conflictDraft.payload.session.id}/approve`, {
      method: "POST",
      token: approverToken,
      body: { reviewedAdjustment: true },
    });
    assert.equal(reviewedApprove.status, 200, reviewedApprove.payload.message);

    const rejectDraft = await api(base, "/api/admin/inventory/counts/sessions", {
      method: "POST",
      token: staffToken,
      body: { bucket: "shop", lines: [{ productId: ids.partial, itemCode: "43D-PART", proposedQty: 8, uom: "PCS" }] },
    });
    await api(base, `/api/admin/inventory/counts/sessions/${rejectDraft.payload.session.id}/submit`, { method: "POST", token: staffToken, body: {} });
    const rejected = await api(base, `/api/admin/inventory/counts/sessions/${rejectDraft.payload.session.id}/reject`, {
      method: "POST",
      token: approverToken,
      body: { reason: "recount" },
    });
    assert.equal(rejected.status, 200, rejected.payload.message);
    assert.equal(rejected.payload.session.status, "rejected");

    const negative = await api(base, "/api/admin/inventory/counts/sessions", {
      method: "POST",
      token: staffToken,
      body: { bucket: "shop", lines: [{ productId: ids.partial, itemCode: "43D-PART", proposedQty: -1, uom: "PCS" }] },
    });
    assert.equal(negative.status, 422);

    const [busyInsert] = await db.query(
      `INSERT INTO busy_stock_snapshots
        (file_name, file_sha256, semantic_sha256, snapshot_date, mapping_json, imported_at, row_count, accepted_count, rejected_count, status, synthetic_fixture)
       VALUES ('SYNTHETIC_BUSY_Stock_Status.xlsx', ?, ?, '2026-12-21', '{}', NOW(), 1, 1, 0, 'confirmed', 1)`,
      ["c".repeat(64), "d".repeat(64)]
    );
    await db.query(
      `INSERT INTO busy_stock_snapshot_lines
        (snapshot_id, item_code, item_name, uom, opening_qty, closing_qty, source_row, match_status, product_id, variant_id)
       VALUES (?, '43D-PAPER', 'STEP43D Paper', 'REAM', 1, 232, 3, 'mapped', ?, NULL)`,
      [busyInsert.insertId, ids.paper]
    );

    const dashboard = await api(base, `/api/admin/inventory/reconciliation?q=${encodeURIComponent(NAME_PREFIX)}&limit=50`, { token: staffToken });
    assert.equal(dashboard.status, 200, dashboard.payload.message);
    const items = Object.fromEntries(dashboard.payload.items.map((item) => [item.itemCode, item]));
    assert.equal(items["43D-PAPER"].shopStock, 22);
    assert.equal(items["43D-PAPER"].warehouseStock, 210);
    assert.equal(items["43D-PAPER"].btcDifference, 0);
    assert.equal(items["43D-PAPER"].reconciliationStatus, "green");
    assert.equal(items["43D-VAR"].variantPending, true);
    assert.equal(items["43D-VAR"].reconciliationStatus, "red");
    assert.equal(items["43D-DEC"].shopStock, 1.75);
    assert.equal(items["43D-DEC"].reconciliationStatus, "red");
    assert.equal(items["43D-PAPER"].websiteSellableStock, 12);
    const [refs] = await db.query("SELECT busy_snapshot_id, shop_session_id, warehouse_session_id FROM inventory_reconciliation_refs WHERE item_code = '43D-PAPER' ORDER BY id DESC LIMIT 1");
    assert.equal(Number(refs[0].shop_session_id) > 0, true);
    assert.equal(Number(refs[0].warehouse_session_id) > 0, true);

    const [afterProducts] = await db.query("SELECT id, stock_quantity FROM products WHERE name LIKE ? ORDER BY id", [`${NAME_PREFIX}%`]);
    const [afterVariants] = await db.query("SELECT id, stock FROM product_variants WHERE sku = '43D-VAR'");
    const [afterBusy] = await db.query("SELECT COUNT(*) AS n FROM busy_stock_snapshots");
    assert.deepEqual(afterProducts, beforeProducts);
    assert.deepEqual(afterVariants, beforeVariants);
    assert.equal(Number(afterBusy[0].n), Number(beforeBusy[0].n) + 1);
    const [busyLine] = await db.query("SELECT closing_qty FROM busy_stock_snapshot_lines WHERE item_code = '43D-PAPER'");
    assert.equal(Number(busyLine[0].closing_qty), 232);

    const audit = await api(base, `/api/admin/inventory/counts/sessions/${draft.payload.session.id}`, { token: staffToken });
    assert.equal(audit.payload.audit.some((entry) => entry.action === "approve"), true);

    const template = await fetch(`${base}/api/admin/inventory/counts/export?kind=shop_template`, {
      headers: { Authorization: `Bearer ${staffToken}` },
    });
    assert.equal(template.status, 200);
    const templateBook = new ExcelJS.Workbook();
    await templateBook.xlsx.load(Buffer.from(await template.arrayBuffer()));
    const templateSheet = templateBook.worksheets[0];
    const paperRow = templateSheet.getRows(2, templateSheet.rowCount).find((row) => String(row.getCell(1).value) === "43D-PAPER");
    assert.equal(paperRow.getCell(6).value || "", "");

    const lockDb = await connection();
    await lockDb.query("SELECT GET_LOCK('inventory_count_apply', 5)");
    const concurrentDraft = await api(base, "/api/admin/inventory/counts/sessions", {
      method: "POST",
      token: staffToken,
      body: { bucket: "shop", lines: [{ productId: ids.partial, itemCode: "43D-PART", proposedQty: 8, uom: "PCS" }] },
    });
    await api(base, `/api/admin/inventory/counts/sessions/${concurrentDraft.payload.session.id}/submit`, { method: "POST", token: staffToken, body: {} });
    const concurrentApprove = await api(base, `/api/admin/inventory/counts/sessions/${concurrentDraft.payload.session.id}/approve`, {
      method: "POST",
      token: approverToken,
      body: {},
    });
    assert.equal(concurrentApprove.status, 409);
    await lockDb.query("SELECT RELEASE_LOCK('inventory_count_apply')");
    await lockDb.end();

    const rollbackDraft = await api(base, "/api/admin/inventory/counts/sessions", {
      method: "POST",
      token: staffToken,
      body: { bucket: "shop", lines: [{ productId: ids.partial, itemCode: "43D-PART", proposedQty: 8, uom: "PCS" }] },
    });
    await api(base, `/api/admin/inventory/counts/sessions/${rollbackDraft.payload.session.id}/submit`, { method: "POST", token: staffToken, body: {} });
    const [beforeRollback] = await db.query(
      "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'shop'",
      [ids.partial]
    );
    await db.query("DROP TABLE inventory_verified_product_counts");
    const rollbackApprove = await api(base, `/api/admin/inventory/counts/sessions/${rollbackDraft.payload.session.id}/approve`, {
      method: "POST",
      token: approverToken,
      body: {},
    });
    assert.equal(rollbackApprove.status >= 400, true);
    await ensureInventoryCountSchema(db);
    const [afterRollback] = await db.query(
      "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = 'shop'",
      [ids.partial]
    );
    assert.equal(Number(afterRollback[0].stock_on_hand), Number(beforeRollback[0].stock_on_hand));
  } finally {
    if (child) await stopIsolatedApi(child, port);
    await cleanup(db).catch(() => {});
    await releaseD1CatalogFixtureLock(db);
    await closeD1CatalogFixtureConnection(db).catch(() => db.end());
  }
});
