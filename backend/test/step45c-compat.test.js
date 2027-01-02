import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ExcelJS from "exceljs";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { ensureInventorySheetPersistenceSchema } from "../scripts/inventory-sheet-persistence-schema.js";
import {
  ensureHistoricalCatalogFixture,
  ensureHistoricalInventoryFixtureSchema,
  seedHistoricalInventoryFixture,
} from "../scripts/inventory-historical-fixture.js";
import { detectInventorySchema, SCHEMA_KIND } from "../services/inventory-schema-compat.js";
import {
  approveBusyTransactionBatch,
  previewBusyTransactions,
  reverseBusyTransactionBatch,
  simulateBusyTransactionPosting,
  stageBusyTransactions,
} from "../services/inventory-transaction-workflow.service.js";
import { createFakeBusyTransport } from "../services/busy-api-connector.js";

const STEP45_DB = "gc_45c_itest";

function queryFrom(connection) {
  return async (sql, values = []) => {
    const [rows] = await connection.query(sql, values);
    return rows;
  };
}

async function rootPassword(port) {
  if (Number(port) === 3312) {
    return fs.readFileSync("D:\\gc-test-environments\\mariadb-10.11.14-step370\\secrets\\root.txt", "utf8").trim();
  }
  return "";
}

async function prepareDatabase() {
  const port = Number(process.env.DB_PORT) || 3306;
  const host = process.env.DB_HOST || "127.0.0.1";
  const password = await rootPassword(port);
  const admin = await mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password });
  await admin.query(`DROP DATABASE IF EXISTS \`${STEP45_DB}\``);
  await admin.query(`CREATE DATABASE \`${STEP45_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await admin.query(`GRANT ALL PRIVILEGES ON \`${STEP45_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
  await admin.query(`GRANT ALL PRIVILEGES ON \`${STEP45_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
  await admin.end();
  return mysql.createConnection({ allowPublicKeyRetrieval: true,
    host,
    port,
    user: process.env.DB_USER || "gc_ci_user",
    password: process.env.DB_PASSWORD || "gc-ci-local-only",
    database: refuseInventorySchemaTarget(STEP45_DB),
  });
}

async function registerWorkbook({ billNo, date, qty = "10", lineId = "1", voucherType = "Purchase" }) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Register");
  sheet.addRow(["Date", "Bill No", "Item code", "Qty", "Unit", "Material centre", "Voucher line", "Voucher type"]);
  sheet.addRow([date, billNo, "45C-SAFE", qty, "Pcs.", "Main Store", lineId, voucherType]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test("STEP45-C transactions stay evidence-only on historical MySQL and MariaDB schema", { timeout: 180000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const connection = await prepareDatabase();
  const query = queryFrom(connection);
  try {
    await ensureHistoricalCatalogFixture(connection, STEP45_DB);
    await connection.query("INSERT INTO admins (name, email, password, role) VALUES ('STEP45C Admin', 'step45c@goldencreation.test', 'x', 'Super Admin')");
    const [adminRows] = await connection.query("SELECT id FROM admins LIMIT 1");
    const admin = { id: adminRows[0].id, role: "Super Admin" };
    await connection.query(
      "INSERT INTO products (sku, name, image, stock_quantity, inventory_imported) VALUES ('45C-SAFE', 'Safe item', '', 9.000000, 0)"
    );
    const [products] = await connection.query("SELECT id, sku, stock_quantity FROM products WHERE sku = '45C-SAFE'");
    const product = products[0];
    await ensureHistoricalInventoryFixtureSchema(connection, STEP45_DB);
    await seedHistoricalInventoryFixture(connection, { productId: product.id, adminId: admin.id, sku: "45C-SAFE" });
    const detection = await detectInventorySchema(query);
    assert.equal(detection.kind, SCHEMA_KIND.HISTORICAL, detection.issues?.join("; "));
    await ensureInventorySheetPersistenceSchema(connection);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS order_items (
        id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        order_id INT NOT NULL,
        product_id INT NULL,
        variant_sku VARCHAR(120) NULL
      )
    `);
    await connection.query(
      "INSERT INTO orders (order_number, sequential_order_no, order_status, payment_status, physical_stock_deducted_at) VALUES ('GC-1001', '1001', 'Paid', 'Paid', NOW())"
    );
    const [orderRows] = await connection.query("SELECT id FROM orders WHERE order_number = 'GC-1001'");
    await connection.query(
      "INSERT INTO order_items (order_id, product_id, variant_sku) VALUES (?, ?, '45C-SAFE')",
      [orderRows[0].id, product.id]
    );
    await connection.query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES ('BVS-45CSNAPSHOT000000000000000000000', 'busy-verified-snapshot', 'busy_verified_snapshot', 1, 1, 0, 0, 'busy_snapshot_approved', 1, ?, ?)`,
      [admin.id, JSON.stringify({ snapshotDate: "2026-12-19", coverage: "full" })]
    );

    const purchase = await registerWorkbook({ billNo: "P-100", date: "2026-12-21", voucherType: "Purchase" });
    const preview = await previewBusyTransactions(query, {
      buffer: purchase,
      fileName: "purchase-register.xlsx",
      worksheetName: "Register",
      headerRow: 1,
      importType: "purchase",
    }, admin);
    assert.equal(preview.postingEnabled, false);
    assert.equal(preview.transactions[0].conversion.inventoryQuantity, "10.000000");
    assert.equal(preview.transactions[0].status, "eligible");

    const staged = await stageBusyTransactions(query, {
      buffer: purchase,
      fileName: "purchase-register.xlsx",
      worksheetName: "Register",
      headerRow: 1,
      importType: "purchase",
    }, admin);
    assert.equal(staged.batch.status, "txn_batch_staged");
    await assert.rejects(() => stageBusyTransactions(query, {
      buffer: purchase,
      fileName: "purchase-register.xlsx",
      worksheetName: "Register",
      headerRow: 1,
      importType: "purchase",
    }, admin), /already staged/);

    const concurrent = await Promise.allSettled([
      stageBusyTransactions(query, {
        buffer: await registerWorkbook({ billNo: "P-101", date: "2026-12-22", lineId: "2" }),
        fileName: "purchase-register-b.xlsx",
        worksheetName: "Register",
        headerRow: 1,
        importType: "purchase",
      }, admin),
      stageBusyTransactions(query, {
        buffer: await registerWorkbook({ billNo: "P-102", date: "2026-12-22", lineId: "3" }),
        fileName: "purchase-register-c.xlsx",
        worksheetName: "Register",
        headerRow: 1,
        importType: "purchase",
      }, admin),
    ]);
    assert.equal(concurrent.filter((item) => item.status === "fulfilled").length >= 1, true);

    const approved = await approveBusyTransactionBatch(query, admin, staged.batch.id);
    assert.equal(approved.batch.status, "txn_batch_approved");
    const simulation = await simulateBusyTransactionPosting(query, staged.batch.id);
    assert.equal(simulation.postingEnabled, false);
    assert.equal(simulation.operationalStockChanged, false);
    const [stock] = await connection.query("SELECT stock_quantity FROM products WHERE id = ?", [product.id]);
    assert.equal(Number(stock[0].stock_quantity), 9);

    const sales = await previewBusyTransactions(query, {
      buffer: await registerWorkbook({ billNo: "GC-1001", date: "2026-12-21", qty: "1", voucherType: "Sale" }),
      fileName: "sales-register.xlsx",
      worksheetName: "Register",
      headerRow: 1,
      importType: "sales",
    }, admin);
    assert.equal(sales.transactions[0].saleSource, "website");
    assert.equal(sales.transactions[0].status, "already_accounted");
    assert.equal(sales.transactions[0].stockImpactPreview, "0");

    const fake = await previewBusyTransactions(query, {
      source: "busy_api_fake",
      importType: "purchase",
      fakeTransport: createFakeBusyTransport({
        pages: {
          purchaseRegister: [{
            records: [{
              transactionType: "purchase",
              itemCode: "45C-SAFE",
              voucherNo: "P-API-1",
              voucherLineId: "11",
              voucherDate: "2026-12-23",
              quantity: "5",
              uom: "Pcs.",
              materialCentre: "Main Store",
            }],
          }],
        },
      }),
    }, admin);
    assert.equal(fake.source, "busy_api_fake");
    assert.equal(fake.transactions[0].status, "eligible");
    assert.equal(fake.busyApi.networkEnabled, false);

    const reversed = await reverseBusyTransactionBatch(query, admin, staged.batch.id, "evidence correction");
    assert.equal(reversed.batch.status, "txn_batch_reversed");
    const [stockAfter] = await connection.query("SELECT stock_quantity FROM products WHERE id = ?", [product.id]);
    assert.equal(Number(stockAfter[0].stock_quantity), 9);
  } finally {
    await connection.end();
  }
});
