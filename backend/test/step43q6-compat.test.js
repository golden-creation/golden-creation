import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget, ensureBusyInventorySchema } from "../scripts/inventory-busy-schema.js";
import { assertCompatibleInventorySchema } from "../scripts/inventory-production-migration-runner.js";
import {
  ensureHistoricalCatalogFixture,
  ensureHistoricalInventoryFixtureSchema,
  seedHistoricalInventoryFixture,
} from "../scripts/inventory-historical-fixture.js";
import {
  MISSING_PRODUCTION_EVIDENCE,
  SCHEMA_KIND,
  detectInventorySchema,
  refuseDuplicateInventoryLedgers,
} from "../services/inventory-schema-compat.js";
import { loadUnitConfigContext } from "../services/inventory-unit-config.js";
import {
  inspectAccountingVoucherCompatibility,
  listHistoricalBtcHistory,
  listHistoricalBtcRecords,
} from "../services/inventory-q5-compat.js";
import {
  approveBtcCase,
  confirmBtcPosting,
  listBtcCases,
  loadBtcCase,
  rejectBtcCase,
  resolveBtcCase,
  saveBtcAllocations,
} from "../services/btc-reconciliation.service.js";
import { inspectBusyWorkbook, previewBusyStockImport, confirmBusyStockImport } from "../services/busy-stock-import.js";
import { inspectBusyRegisterWorkbook, previewBusyRegisterImport, confirmBusyRegisterImport } from "../services/busy-register-preview.js";
import { previewGodownWarehouseImport } from "../services/godown-warehouse-preview.js";
import { saveCountDraft, submitCountSession } from "../services/physical-count.service.js";
import { completeTransfer, saveTransferDraft } from "../services/stock-transfer.service.js";
import { applyWebsiteSync, previewWebsiteSync, setSellableStockPolicy } from "../services/website-stock-sync.service.js";
import { prepareAdjustments } from "../services/busy-adjustment.service.js";
import { previewSheetSync, saveSheetConfig, createFakeSheetsTransport } from "../services/google-sheets-adapter.js";
import { loadInventoryReconciliation } from "../services/inventory-reconciliation-query.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const genuineStock = path.resolve(here, "../../inputs/busy-original/GOLDEN CRE_StockStatus.xlsx");
const genuinePurchase = path.resolve(here, "../../inputs/busy-original/purchase register 16 12 to 21 12.xlsx");
const genuineSales = path.resolve(here, "../../inputs/busy-original/sale register 16 12 to 21 12.xlsx");
const genuineGodown = path.resolve(here, "../../inputs/busy-original/GODOWN EXCEL.xlsx");
const Q6_DB = "gc_43q6_itest";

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
  await admin.query(`DROP DATABASE IF EXISTS \`${Q6_DB}\``);
  await admin.query(`CREATE DATABASE \`${Q6_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await admin.query(`GRANT ALL PRIVILEGES ON \`${Q6_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
  await admin.query(`GRANT ALL PRIVILEGES ON \`${Q6_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
  await admin.end();
  return mysql.createConnection({ allowPublicKeyRetrieval: true,
    host,
    port,
    user: process.env.DB_USER || "gc_ci_user",
    password: process.env.DB_PASSWORD || "gc-ci-local-only",
    database: refuseInventorySchemaTarget(Q6_DB),
  });
}

test("Q6 remaining schema evidence is no longer a missing-schema blocker", () => {
  assert.equal(MISSING_PRODUCTION_EVIDENCE.includes("inventory_unit_master columns beyond the referenced BIGINT id"), false);
  assert.equal(MISSING_PRODUCTION_EVIDENCE.includes("recovered accounting voucher schema compatibility"), false);
  assert.equal(MISSING_PRODUCTION_EVIDENCE.some((item) => item.includes("posting semantics")), true);
});

test("Q6 accounting, BTC history, unit master, and operational gates on isolated MySQL or MariaDB", { timeout: 180000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const connection = await prepareDatabase();
  const query = queryFrom(connection);
  try {
    const [[identity]] = await connection.query("SELECT DATABASE() AS db_name, @@port AS port");
    assert.equal(identity.db_name, Q6_DB);
    assert.equal(Number(identity.port), Number(process.env.DB_PORT));

    await ensureHistoricalCatalogFixture(connection, Q6_DB);
    await connection.query(
      "INSERT INTO admins (name, email, password) VALUES ('Q6 Admin', 'q6@goldencreation.test', 'x')"
    );
    const [admin] = await connection.query("SELECT id FROM admins LIMIT 1");
    await connection.query(
      `INSERT INTO products (sku, name, image, stock_quantity, inventory_imported)
       VALUES ('43Q6-CFG', 'Configured Q6 product', '', 12.500000, 0)`
    );
    const [products] = await connection.query("SELECT id, sku, stock_quantity FROM products ORDER BY id");
    const configured = products.find((row) => row.sku === "43Q6-CFG");
    await ensureHistoricalInventoryFixtureSchema(connection, Q6_DB);
    const seeded = await seedHistoricalInventoryFixture(connection, {
      productId: configured.id,
      adminId: admin[0].id,
      sku: "43Q6-CFG",
    });

    const detection = await detectInventorySchema(query);
    assert.equal(detection.kind, SCHEMA_KIND.HISTORICAL, detection.issues?.join("; "));
    assert.equal(detection.tables.accounting_vouchers, true);
    assert.equal(detection.tables.accounting_voucher_lines, true);
    assert.equal(detection.tables.bill_to_cut_history, true);
    assert.equal(detection.missingEvidence.includes("inventory_unit_master columns beyond the referenced BIGINT id"), false);
    assert.equal(detection.missingEvidence.includes("recovered accounting voucher schema compatibility"), false);

    const units = await loadUnitConfigContext(query);
    assert.equal(units.units.length, 2);
    assert.equal(units.units.every((row) => row.code && row.normalized_code && row.print_name), true);

    const [[unitCount]] = await connection.query("SELECT COUNT(*) AS n FROM inventory_unit_master");
    const [[btcCount]] = await connection.query("SELECT COUNT(*) AS n FROM bill_to_cut_records");
    const [[historyCount]] = await connection.query("SELECT COUNT(*) AS n FROM bill_to_cut_history");
    const [[voucherCount]] = await connection.query("SELECT COUNT(*) AS n FROM accounting_vouchers");
    const [[voucherLineCount]] = await connection.query("SELECT COUNT(*) AS n FROM accounting_voucher_lines");
    assert.equal(Number(unitCount.n), 2);
    assert.equal(Number(btcCount.n), 1);
    assert.equal(Number(historyCount.n), 2);
    assert.equal(Number(voucherCount.n), 0);
    assert.equal(Number(voucherLineCount.n), 0);

    const emptyVouchers = await inspectAccountingVoucherCompatibility(query);
    assert.equal(emptyVouchers.schemaCompatible, true);
    assert.equal(emptyVouchers.postingEnabled, false);
    assert.equal(emptyVouchers.postingSemanticsAssumed, false);
    assert.equal(emptyVouchers.historyReused, true);
    assert.equal(emptyVouchers.recordCount, 0);

    await connection.query(
      `INSERT INTO accounting_vouchers
        (company_scope, financial_year, transaction_type, series, voucher_number, source_id, voucher_date,
         party, location_id, amount_total, line_total, bill_total, content_hash, batch_id, status,
         stock_effect_status, posted_by)
       VALUES ('GC', '2026-27', 'purchase', 'PUR', 'Q6-1', 'SRC-1', '2026-12-19',
               'Synthetic', 1, 10.00, 10.00, 10.00, REPEAT('a', 64), ?, 'recorded', 'unverified', ?)`,
      [seeded.postedBatchId, admin[0].id]
    );
    const [voucher] = await connection.query("SELECT id FROM accounting_vouchers LIMIT 1");
    await connection.query(
      `INSERT INTO accounting_voucher_lines
        (voucher_id, line_no, product_id, external_item_code, item_description, location_id,
         original_quantity, original_unit, factor_to_base, base_quantity, unit_config_version_id,
         item_amount, amount, total, bill_total, stock_effect_status, source_sheet, source_row, raw_json)
       VALUES (?, 1, ?, '43Q6-CFG', 'Configured Q6 product', 1, 10.000000, 'PCS', 0.2000000000, 2.000000, ?,
               10.00, 10.00, 10.00, 10.00, 'unverified', 'Sheet1', 8, JSON_OBJECT('synthetic', true))`,
      [voucher[0].id, configured.id, seeded.configId]
    );
    await assert.rejects(
      () => connection.query(
        `INSERT INTO accounting_vouchers
          (company_scope, financial_year, transaction_type, series, voucher_number, source_id, voucher_date, batch_id, posted_by)
         VALUES ('GC', '2026-27', 'purchase', 'PUR', 'Q6-1', 'SRC-1', '2026-12-19', ?, ?)`,
        [seeded.postedBatchId, admin[0].id]
      ),
      /Duplicate/
    );

    const vouchers = await inspectAccountingVoucherCompatibility(query);
    assert.equal(vouchers.recordCount, 1);
    assert.equal(vouchers.lineCount, 1);
    assert.equal(vouchers.headers[0].postingSemanticsAssumed, false);
    assert.equal(vouchers.lines[0].factorToBase != null, true);
    assert.equal(vouchers.duplicateIdentities.length, 0);

    const history = await listHistoricalBtcHistory(query);
    assert.equal(history.rows.length, 2);
    assert.equal(history.lifecycleInferred, false);
    assert.equal(history.relyOnNullableUnique, false);
    assert.equal(history.nullableExternalEventKeys, 2);
    const btc = await listHistoricalBtcRecords(query);
    assert.equal(btc.records.length, 1);
    assert.equal(btc.history.length, 2);
    const detail = await loadBtcCase(query, seeded.btcRecordId);
    assert.equal(detail.historical, true);
    assert.equal(detail.audit.length, 2);
    assert.equal(detail.lifecycleInferred, false);
    const listed = await listBtcCases(query);
    assert.equal(listed[0].historyCount, 2);

    const [beforeStock] = await connection.query("SELECT id, stock_quantity FROM products ORDER BY id");
    const dashboard = await loadInventoryReconciliation(query, { exportAll: true, page: 1, limit: 50 });
    assert.equal(dashboard.readOnly, true);
    assert.equal(dashboard.missingEvidence.includes("recovered accounting voucher schema compatibility"), false);

    await assert.rejects(() => saveBtcAllocations(query, seeded.btcRecordId, { allocations: [], admin: { id: admin[0].id } }), /read-only/);
    await assert.rejects(() => approveBtcCase(query, seeded.btcRecordId, { role: "Super Admin", id: admin[0].id }), /read-only/);
    await assert.rejects(() => rejectBtcCase(query, seeded.btcRecordId, { role: "Super Admin", id: admin[0].id }), /read-only/);
    await assert.rejects(() => confirmBtcPosting(query, seeded.btcRecordId, { role: "Super Admin", id: admin[0].id }), /read-only/);
    await assert.rejects(() => resolveBtcCase(query, seeded.btcRecordId, { role: "Super Admin", id: admin[0].id }), /read-only/);
    await assert.rejects(() => saveCountDraft(query, { bucket: "shop", lines: [] }, { id: admin[0].id }), /read-only/);
    await assert.rejects(() => submitCountSession(query, 1, { id: admin[0].id }), /read-only/);
    await assert.rejects(() => saveTransferDraft(query, { sourceBucket: "shop", destinationBucket: "warehouse", lines: [] }, { id: admin[0].id }), /read-only/);
    await assert.rejects(
      () => completeTransfer(1, { role: "Super Admin" }, { GC_ISOLATED_TEST: "", DB_NAME: Q6_DB }),
      /disabled outside isolated tests/
    );
    await assert.rejects(() => setSellableStockPolicy(query, { policy: "pending_owner_approval" }, { role: "Super Admin" }), /preview-only/);
    await assert.rejects(
      () => applyWebsiteSync(1, { role: "Super Admin" }, {}, { GC_ISOLATED_TEST: "", DB_NAME: Q6_DB }),
      /disabled outside isolated tests/
    );
    await assert.rejects(() => prepareAdjustments(query, { id: admin[0].id }, {}), /blocked/);
    await assert.rejects(
      () => saveSheetConfig(query, { spreadsheetId: "x", worksheetKey: "btc" }, { id: admin[0].id }),
      /preview-only/
    );
    const fake = createFakeSheetsTransport();
    await assert.rejects(
      () => previewSheetSync(query, fake, { spreadsheetId: "x", worksheetKey: "btc" }, { id: admin[0].id }),
      /preview-only/
    );

    const stockInspect = await inspectBusyWorkbook(fs.readFileSync(genuineStock), "GOLDEN CRE_StockStatus.xlsx");
    const stockPreview = await previewBusyStockImport(query, {
      buffer: fs.readFileSync(genuineStock),
      fileName: "GOLDEN CRE_StockStatus.xlsx",
      worksheetName: stockInspect.worksheets[0].name,
      headerRow: 7,
      mapping: {},
      snapshotDate: "2026-12-19",
    });
    assert.equal(stockPreview.previewOnly, true);
    await assert.rejects(() => confirmBusyStockImport(query, { previewToken: "x", fileSha256: "y" }), /preview-only/);

    const purchaseInspect = await inspectBusyRegisterWorkbook(fs.readFileSync(genuinePurchase), "purchase register 16 12 to 21 12.xlsx");
    const purchasePreview = await previewBusyRegisterImport(query, {
      buffer: fs.readFileSync(genuinePurchase),
      fileName: "purchase register 16 12 to 21 12.xlsx",
      worksheetName: purchaseInspect.worksheets[0].name,
      headerRow: 1,
      importType: "purchase",
    });
    assert.equal(purchasePreview.previewOnly, true);
    assert.equal(purchasePreview.postingEnabled, false);
    assert.equal(purchasePreview.accountingVouchers.schemaCompatible, true);
    assert.equal(purchasePreview.accountingVouchers.postingEnabled, false);
    const salesInspect = await inspectBusyRegisterWorkbook(fs.readFileSync(genuineSales), "sale register 16 12 to 21 12.xlsx");
    const salesPreview = await previewBusyRegisterImport(query, {
      buffer: fs.readFileSync(genuineSales),
      fileName: "sale register 16 12 to 21 12.xlsx",
      worksheetName: salesInspect.worksheets[0].name,
      headerRow: 1,
      importType: "sales",
    });
    assert.equal(salesPreview.previewOnly, true);
    await assert.rejects(() => confirmBusyRegisterImport(query, { previewToken: "x", fileSha256: "y" }), /preview-only/);
    const godown = await previewGodownWarehouseImport(query, {
      buffer: fs.readFileSync(genuineGodown),
      fileName: "GODOWN EXCEL.xlsx",
    });
    assert.equal(godown.operationalApplication, "not_applied");
    const website = await previewWebsiteSync(query, { id: admin[0].id }, {});
    assert.equal(website.previewOnly, true);

    await assert.rejects(() => ensureBusyInventorySchema(connection), /refusing STEP 43 DDL/);
    await assert.rejects(() => assertCompatibleInventorySchema(connection), /historical or incompatible inventory schema/);
    const duplicates = await refuseDuplicateInventoryLedgers(query, detection);
    assert.deepEqual(duplicates, []);
    const [tables] = await connection.query(
      `SELECT TABLE_NAME AS name FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME IN ('inventory_item_map','inventory_reconciliation_cases','inventory_stock_transfers','inventory_btc_audit_logs')`
    );
    assert.equal(tables.length, 0);
    const [afterStock] = await connection.query("SELECT id, stock_quantity FROM products ORDER BY id");
    assert.deepEqual(afterStock, beforeStock);
    const [[afterBtc]] = await connection.query("SELECT COUNT(*) AS n FROM bill_to_cut_records");
    const [[afterHistory]] = await connection.query("SELECT COUNT(*) AS n FROM bill_to_cut_history");
    const [[afterVouchers]] = await connection.query("SELECT COUNT(*) AS n FROM accounting_vouchers");
    assert.equal(Number(afterBtc.n), 1);
    assert.equal(Number(afterHistory.n), 2);
    assert.equal(Number(afterVouchers.n), 1);
  } finally {
    await connection.end();
  }
});
