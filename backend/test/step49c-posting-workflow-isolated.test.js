import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import mysql from "mysql2/promise";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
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
  STEP49B_UOM_SKU,
} from "../scripts/step49b-seed-isolated-inventory.js";
import { readCombinedStock } from "../services/inventory-posting-engine.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

const here = path.dirname(fileURLToPath(import.meta.url));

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

async function login(port, email) {
  const response = await fetch(`http://127.0.0.1:${port}/api/admin/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: STEP49B_PASSWORD }),
  });
  const body = await response.json();
  assert.equal(response.status, 200, body.message || "login failed");
  return body.token;
}

async function api(port, token, pathName, { method = "GET", body } = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${pathName}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, payload };
}

test("STEP49-C isolated UI posting workflow HTTP", { skip: !isolatedReady() }, async () => {
  process.env.GC_ISOLATED_TEST = "true";
  await prepareStep49bIsolatedPostingDatabase(process.env.DB_NAME);
  const conn = await connection();
  const query = queryFrom(conn);
  let child;
  try {
  const seed = await seedStep49bIsolatedInventory(conn, process.env.DB_NAME);
  const websiteBeforeRows = await query("SELECT stock_quantity FROM products WHERE id = ?", [seed.productId]);
  const websiteBefore = Number(websiteBeforeRows[0].stock_quantity);

  const port = inventoryIsolatedListenPort();
  child = spawn(process.execPath, [path.join(here, "../server.js")], {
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

    await waitForOwnedHealth(child, port);
    const approver = await login(port, STEP49B_ADMIN_EMAIL);
    const staff = await login(port, STEP49B_STAFF_EMAIL);

    const gates = await api(port, approver, "/api/admin/inventory/posting/workflow/gates");
    assert.equal(gates.status, 200);
    assert.equal(gates.payload.productionPostingEnabled, false);
    assert.equal(gates.payload.isolatedPostingEnabled, true);
    assert.equal(gates.payload.canApprove, true);

    const staffGates = await api(port, staff, "/api/admin/inventory/posting/workflow/gates");
    assert.equal(staffGates.payload.canApprove, false);

    const shopPreview = await api(port, staff, "/api/admin/inventory/posting/workflow/preview", {
      method: "POST",
      body: {
        section: "shop",
        context: { countDate: "2026-12-25" },
        rows: [{ itemCode: STEP49B_SKU, newCount: "23", uom: "Pcs." }],
      },
    });
    assert.equal(shopPreview.status, 200, shopPreview.payload.message);
    assert.equal(shopPreview.payload.confirmation[0].currentStock, 22);
    assert.equal(shopPreview.payload.confirmation[0].proposedNewStock, 23);
    assert.equal(shopPreview.payload.confirmation[0].verifiedUom, "Pcs.");

    const submitId = `49c-shop-${process.env.DB_PORT}-${Date.now()}`;
    const submitted = await api(port, staff, "/api/admin/inventory/posting/workflow/submit", {
      method: "POST",
      body: {
        section: "shop",
        clientRequestId: submitId,
        context: { countDate: "2026-12-25" },
        rows: [{ itemCode: STEP49B_SKU, newCount: "23", uom: "Pcs." }],
      },
    });
    assert.equal(submitted.status, 200, submitted.payload.message);
    assert.equal(submitted.payload.status, "submitted");
    const duplicateSubmit = await api(port, staff, "/api/admin/inventory/posting/workflow/submit", {
      method: "POST",
      body: {
        section: "shop",
        clientRequestId: submitId,
        context: { countDate: "2026-12-25" },
        rows: [{ itemCode: STEP49B_SKU, newCount: "23", uom: "Pcs." }],
      },
    });
    assert.equal(duplicateSubmit.payload.duplicate, true);

    const staffApprove = await api(port, staff, "/api/admin/inventory/posting/workflow/approve", {
      method: "POST",
      body: { workflowRef: submitted.payload.workflowRef },
    });
    assert.equal(staffApprove.status, 403);

    const posted = await api(port, approver, "/api/admin/inventory/posting/workflow/approve", {
      method: "POST",
      body: { workflowRef: submitted.payload.workflowRef },
    });
    assert.equal(posted.status, 200, posted.payload.message);
    assert.equal(posted.payload.status, "posted");
    const afterShop = await readCombinedStock(query, { productId: seed.productId });
    assert.equal(afterShop.shop, 23);

    const duplicatePost = await api(port, approver, "/api/admin/inventory/posting/workflow/approve", {
      method: "POST",
      body: { workflowRef: submitted.payload.workflowRef },
    });
    assert.equal(duplicatePost.payload.duplicate, true);
    const afterDuplicate = await readCombinedStock(query, { productId: seed.productId });
    assert.equal(afterDuplicate.shop, 23);

    const history = await api(port, approver, `/api/admin/inventory/posting/workflow/history?sku=${STEP49B_SKU}&status=posted&section=shop`);
    assert.equal(history.status, 200);
    assert.ok(history.payload.items.some((item) => item.workflowRef === submitted.payload.workflowRef));

    const reversed = await api(port, approver, "/api/admin/inventory/posting/workflow/reverse", {
      method: "POST",
      body: { workflowRef: submitted.payload.workflowRef, reason: "STEP49-C isolated reversal" },
    });
    assert.equal(reversed.status, 200, reversed.payload.message);
    assert.equal(reversed.payload.status, "reversed");
    const afterReverse = await readCombinedStock(query, { productId: seed.productId });
    assert.equal(afterReverse.shop, 22);

    const bulkSubmit = await api(port, approver, "/api/admin/inventory/posting/workflow/submit", {
      method: "POST",
      body: {
        section: "purchase",
        clientRequestId: `49c-bulk-${process.env.DB_PORT}-${Date.now()}`,
        context: { voucherDate: "2026-12-25", party: "STEP49C" },
        rows: [
          { voucherNo: `P-49C-${process.env.DB_PORT}-A-${Date.now()}`, voucherLineId: "1", itemCode: STEP49B_SKU, quantity: "4", uom: "Pcs.", party: "STEP49C" },
          { voucherNo: `P-49C-${process.env.DB_PORT}-B-${Date.now()}`, voucherLineId: "1", itemCode: STEP49B_UOM_SKU, quantity: "2", uom: "Pcs.", party: "STEP49C" },
        ],
      },
    });
    assert.equal(bulkSubmit.status, 200, bulkSubmit.payload.message);
    await conn.query("DELETE FROM product_stock_counts WHERE product_id = ? AND bucket = 'warehouse'", [seed.uomProductId]);
    const lifeBeforeFailed = await readCombinedStock(query, { productId: seed.productId });
    const failedBulk = await api(port, approver, "/api/admin/inventory/posting/workflow/approve", {
      method: "POST",
      body: { workflowRef: bulkSubmit.payload.workflowRef },
    });
    assert.notEqual(failedBulk.status, 200);
    const lifeAfterFailed = await readCombinedStock(query, { productId: seed.productId });
    assert.equal(lifeAfterFailed.warehouse, lifeBeforeFailed.warehouse);

    await conn.query(
      "INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level) VALUES (?, 'warehouse', 20, 0, 0)",
      [seed.uomProductId]
    );
    const postedBulk = await api(port, approver, "/api/admin/inventory/posting/workflow/approve", {
      method: "POST",
      body: { workflowRef: bulkSubmit.payload.workflowRef },
    });
    assert.equal(postedBulk.status, 200, postedBulk.payload.message);
    const afterBulk = await readCombinedStock(query, { productId: seed.productId });
    assert.equal(afterBulk.warehouse, lifeBeforeFailed.warehouse + 4);

    const websiteAfter = await query("SELECT stock_quantity FROM products WHERE id = ?", [seed.productId]);
    assert.equal(Number(websiteAfter[0].stock_quantity), websiteBefore);
  } finally {
    if (child) await stopIsolatedApi(child);
    await conn.end();
  }
});
