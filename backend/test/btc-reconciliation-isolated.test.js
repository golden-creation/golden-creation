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

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const here = path.dirname(fileURLToPath(import.meta.url));
const STAFF_EMAIL = "step43e-btc-staff@goldencreation.test";
const APPROVER_EMAIL = "step43e-btc-approver@goldencreation.test";
const LIMITED_EMAIL = "step43e-btc-limited@goldencreation.test";
const NAME_PREFIX = "STEP43EBTC ";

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
    await db.query(`DELETE FROM inventory_reconciliation_cases WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM inventory_verified_product_counts WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM inventory_item_map WHERE product_id IN (${ids.map(() => "?").join(",")})`, ids).catch(() => {});
    await db.query(`DELETE FROM products WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
  }
  await db.query("DELETE FROM busy_stock_snapshot_lines WHERE item_code LIKE '43EBTC-%'").catch(() => {});
  await db.query("DELETE FROM busy_stock_snapshots WHERE file_name = 'SYNTHETIC_BUSY_Stock_Status_43EBTC.xlsx'").catch(() => {});
  await db.query("DELETE FROM admins WHERE email IN (?, ?, ?)", [STAFF_EMAIL, APPROVER_EMAIL, LIMITED_EMAIL]);
}

test("isolated BTC cases allocate, approve, and resolve without changing stock", { timeout: 180000 }, async (t) => {
  if (!isolatedReady()) {
    t.skip("Isolated gc_ci fixture is required");
    return;
  }
  const db = await connection();
  const password = `S43EBTC-${Date.now()}`;
  let child;
  let port;
  await acquireInventoryFixtureLock(db);
  try {
    await ensureD1CatalogSchema(db, ["STEP43EBTC Category", "step43ebtc-category", "STEP43EBTC Category B", "step43ebtc-category-b"]);
    await ensureBusyInventorySchema(db);
    await ensureInventoryCountSchema(db);
    const first = await ensureBtcReconciliationSchema(db);
    const second = await ensureBtcReconciliationSchema(db);
    assert.deepEqual(first, second);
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
        ["STEP 43-E BTC", admin.email, hash, admin.role, JSON.stringify(admin.permissions)]
      );
    }

    const insertProduct = async (sku, stock) => {
      const [result] = await db.query(
        "INSERT INTO products (name, sku, price, stock_quantity, image, status) VALUES (?, ?, 10, ?, '', 'Active')",
        [`${NAME_PREFIX}${sku}`, sku, stock]
      );
      return result.insertId;
    };
    const ids = {
      match: await insertProduct("43EBTC-MATCH", 10),
      short: await insertProduct("43EBTC-SHORT", 11),
      extra: await insertProduct("43EBTC-EXTRA", 12),
    };
    for (const [sku, productId, shop, warehouse, busy] of [
      ["43EBTC-MATCH", ids.match, 4, 6, 10],
      ["43EBTC-SHORT", ids.short, 3, 2, 10],
      ["43EBTC-EXTRA", ids.extra, 8, 7, 10],
    ]) {
      await db.query(
        "INSERT INTO inventory_item_map (item_code, product_id, variant_id, inventory_uom, mapping_status) VALUES (?, ?, NULL, 'PCS', 'mapped')",
        [sku, productId]
      );
      await db.query(
        `INSERT INTO inventory_verified_product_counts
          (product_id, bucket, counted_qty, inventory_uom, verified, operational_application, counted_at)
         VALUES (?, 'shop', ?, 'PCS', 1, 'pending', NOW()), (?, 'warehouse', ?, 'PCS', 1, 'pending', NOW())`,
        [productId, shop, productId, warehouse]
      );
    }
    const [snapshot] = await db.query(
      `INSERT INTO busy_stock_snapshots
        (file_name, file_sha256, semantic_sha256, snapshot_date, mapping_json, imported_at, row_count, accepted_count, rejected_count, status, synthetic_fixture)
       VALUES ('SYNTHETIC_BUSY_Stock_Status_43EBTC.xlsx', ?, ?, '2026-12-22', '{}', NOW(), 3, 3, 0, 'confirmed', 1)`,
      ["e".repeat(64), "f".repeat(64)]
    );
    for (const [sku, productId, busy] of [
      ["43EBTC-MATCH", ids.match, 10],
      ["43EBTC-SHORT", ids.short, 10],
      ["43EBTC-EXTRA", ids.extra, 10],
    ]) {
      await db.query(
        `INSERT INTO busy_stock_snapshot_lines
          (snapshot_id, item_code, item_name, uom, opening_qty, closing_qty, source_row, match_status, product_id, variant_id)
         VALUES (?, ?, ?, 'PCS', 0, ?, 3, 'mapped', ?, NULL)`,
        [snapshot.insertId, sku, sku, busy, productId]
      );
    }

    const [before] = await db.query("SELECT id, stock_quantity FROM products WHERE name LIKE ? ORDER BY id", [`${NAME_PREFIX}%`]);

    port = ["1", "true", "yes", "on"].includes(String(process.env.GC_ISOLATED_TEST || "").trim().toLowerCase())
      ? 5001
      : 18100 + Math.floor(Math.random() * 800);
    child = spawn(process.execPath, ["server.js"], {
      cwd: path.join(here, ".."),
      env: inventoryIsolatedServerEnv({ PORT: String(port), JWT_SECRET: process.env.JWT_SECRET || "step43e-btc-jwt" }),
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    child.stdout.on("data", (chunk) => { output += chunk; });
    child.stderr.on("data", (chunk) => { output += chunk; });
    const boundPort = await waitForListenPort(child, () => output);
    await waitForOwnedHealth(child, boundPort);
    const base = `http://127.0.0.1:${boundPort}`;

    const limited = await login(base, LIMITED_EMAIL, password);
    assert.equal((await api(base, "/api/admin/inventory/btc/cases", { token: limited })).status, 403);

    const staff = await login(base, STAFF_EMAIL, password);
    const opened = await api(base, "/api/admin/inventory/btc/open", { method: "POST", token: staff, body: {} });
    assert.equal(opened.status, 200, opened.payload.message);
    const cases = Object.fromEntries((opened.payload.cases || []).filter((row) => String(row.item_code).startsWith("43EBTC-")).map((row) => [row.item_code, row]));
    assert.equal(cases["43EBTC-MATCH"].difference_sign, "zero");
    assert.equal(cases["43EBTC-MATCH"].status, "resolved");
    assert.equal(Number(cases["43EBTC-SHORT"].btc_difference), 5);
    assert.equal(cases["43EBTC-SHORT"].difference_sign, "positive");
    assert.equal(Number(cases["43EBTC-EXTRA"].btc_difference), -5);
    assert.equal(cases["43EBTC-EXTRA"].difference_sign, "negative");
    assert.equal(Number(cases["43EBTC-SHORT"].busy_snapshot_id), snapshot.insertId);

    const allocated = await api(base, `/api/admin/inventory/btc/cases/${cases["43EBTC-SHORT"].id}/allocations`, {
      method: "POST",
      token: staff,
      body: {
        allocations: [
          { reasonCategory: "damaged", quantity: 2, remarks: "synthetic damage" },
          { reasonCategory: "bill_to_cut", quantity: 3, remarks: "synthetic btc" },
        ],
        remarks: "quantity-wise allocation",
        evidence: { note: "synthetic photo ref" },
      },
    });
    assert.equal(allocated.status, 200, allocated.payload.message);

    const staffApprove = await api(base, `/api/admin/inventory/btc/cases/${cases["43EBTC-SHORT"].id}/approve`, { method: "POST", token: staff, body: {} });
    assert.equal(staffApprove.status, 403);

    const approver = await login(base, APPROVER_EMAIL, password);
    const approved = await api(base, `/api/admin/inventory/btc/cases/${cases["43EBTC-SHORT"].id}/approve`, { method: "POST", token: approver, body: {} });
    assert.equal(approved.status, 200, approved.payload.message);
    assert.equal(approved.payload.case.status, "approved");

    const premature = await api(base, `/api/admin/inventory/btc/cases/${cases["43EBTC-SHORT"].id}/resolve`, { method: "POST", token: approver, body: {} });
    assert.equal(premature.status, 409);

    const confirmed = await api(base, `/api/admin/inventory/btc/cases/${cases["43EBTC-SHORT"].id}/confirm-posting`, {
      method: "POST",
      token: approver,
      body: { notes: "independent confirmation" },
    });
    assert.equal(confirmed.status, 200, confirmed.payload.message);
    const resolved = await api(base, `/api/admin/inventory/btc/cases/${cases["43EBTC-SHORT"].id}/resolve`, { method: "POST", token: approver, body: {} });
    assert.equal(resolved.status, 200, resolved.payload.message);
    assert.equal(resolved.payload.case.status, "resolved");

    const extraAlloc = await api(base, `/api/admin/inventory/btc/cases/${cases["43EBTC-EXTRA"].id}/allocations`, {
      method: "POST",
      token: staff,
      body: { allocations: [{ reasonCategory: "excess", quantity: 5 }], remarks: "excess stock" },
    });
    assert.equal(extraAlloc.status, 200, extraAlloc.payload.message);
    const rejected = await api(base, `/api/admin/inventory/btc/cases/${cases["43EBTC-EXTRA"].id}/reject`, {
      method: "POST",
      token: approver,
      body: { reason: "recount" },
    });
    assert.equal(rejected.status, 200, rejected.payload.message);

    const exported = await fetch(`${base}/api/admin/inventory/btc/export`, { headers: { Authorization: `Bearer ${approver}` } });
    assert.equal(exported.status, 200);

    const [after] = await db.query("SELECT id, stock_quantity FROM products WHERE name LIKE ? ORDER BY id", [`${NAME_PREFIX}%`]);
    assert.deepEqual(after, before);
    const [busy] = await db.query("SELECT closing_qty FROM busy_stock_snapshot_lines WHERE snapshot_id = ? AND item_code = '43EBTC-SHORT'", [snapshot.insertId]);
    assert.equal(Number(busy[0].closing_qty), 10);
  } finally {
    if (child) await stopIsolatedApi(child, port);
    await cleanup(db).catch(() => {});
    await releaseInventoryFixtureLock(db);
    await closeInventoryFixtureConnection(db).catch(() => db.end());
  }
});
