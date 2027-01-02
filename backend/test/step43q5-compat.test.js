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
  seedHistoricalQ5SnapshotCases,
} from "../scripts/inventory-historical-fixture.js";
import { SCHEMA_KIND, detectInventorySchema } from "../services/inventory-schema-compat.js";
import { listHistoricalBusySnapshots } from "../services/inventory-historical-adapter.js";
import {
  btcQuantityFitsThreeDecimals,
  inspectAccountingVoucherCompatibility,
  inspectMovementIdempotency,
  loadHistoricalBusyEvidence,
  loadHistoricalLocations,
  previewHistoricalBtcDiscrepancies,
} from "../services/inventory-q5-compat.js";
import { loadInventoryReconciliation } from "../services/inventory-reconciliation-query.js";
import { listBtcCases, openBtcCases } from "../services/btc-reconciliation.service.js";
import { inspectBusyWorkbook, previewBusyStockImport, confirmBusyStockImport, listBusyImportHistory } from "../services/busy-stock-import.js";
import { inspectBusyRegisterWorkbook, previewBusyRegisterImport } from "../services/busy-register-preview.js";
import { previewGodownWarehouseImport } from "../services/godown-warehouse-preview.js";
import { listTransfers, loadTransfer } from "../services/stock-transfer.service.js";
import { listMovementHistory } from "../services/inventory-movement-history.service.js";
import { isolatedOperationalApplicationEnabled, listCountCatalog, saveCountDraft } from "../services/physical-count.service.js";
import { previewWebsiteSync } from "../services/website-stock-sync.service.js";
import { listAdjustments } from "../services/busy-adjustment.service.js";
import { loadInventoryReport } from "../services/inventory-reports.service.js";
import { confirmBusyRegisterImport, listRegisterHistory } from "../services/busy-register-preview.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const genuineStock = path.resolve(here, "../../inputs/busy-original/GOLDEN CRE_StockStatus.xlsx");
const genuinePurchase = path.resolve(here, "../../inputs/busy-original/purchase register 16 12 to 21 12.xlsx");
const genuineSales = path.resolve(here, "../../inputs/busy-original/sale register 16 12 to 21 12.xlsx");
const genuineGodown = path.resolve(here, "../../inputs/busy-original/GODOWN EXCEL.xlsx");
const Q5_DB = "gc_43q5_itest";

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
  await admin.query(`DROP DATABASE IF EXISTS \`${Q5_DB}\``);
  await admin.query(`CREATE DATABASE \`${Q5_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await admin.query(`GRANT ALL PRIVILEGES ON \`${Q5_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
  await admin.query(`GRANT ALL PRIVILEGES ON \`${Q5_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
  await admin.end();
  return mysql.createConnection({ allowPublicKeyRetrieval: true,
    host,
    port,
    user: process.env.DB_USER || "gc_ci_user",
    password: process.env.DB_PASSWORD || "gc-ci-local-only",
    database: refuseInventorySchemaTarget(Q5_DB),
  });
}

test("BTC three-decimal fields refuse silent six-decimal rounding", () => {
  assert.equal(btcQuantityFitsThreeDecimals("1.250").ok, true);
  assert.equal(btcQuantityFitsThreeDecimals("1.250000").ok, true);
  assert.equal(btcQuantityFitsThreeDecimals("1.250100").reason, "btc_precision_would_round");
});

test("Q5 historical compatibility on isolated MySQL or MariaDB", { timeout: 180000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const connection = await prepareDatabase();
  const query = queryFrom(connection);
  try {
    const [[identity]] = await connection.query("SELECT DATABASE() AS db_name, @@port AS port");
    assert.equal(identity.db_name, Q5_DB);
    assert.equal(Number(identity.port), Number(process.env.DB_PORT));

    await ensureHistoricalCatalogFixture(connection, Q5_DB);
    await connection.query(
      "INSERT INTO admins (name, email, password) VALUES ('Q5 Admin', 'q5@goldencreation.test', 'x')"
    );
    const [admin] = await connection.query("SELECT id FROM admins LIMIT 1");
    await connection.query(
      `INSERT INTO products (sku, name, image, stock_quantity, inventory_imported)
       VALUES ('43Q5-CFG', 'Configured Q5 product', '', 12.500000, 0),
              ('43Q5-NONE', 'Unconfigured Q5 product', '', 4.000000, 0)`
    );
    const [products] = await connection.query("SELECT id, sku, stock_quantity FROM products ORDER BY id");
    const configured = products.find((row) => row.sku === "43Q5-CFG");
    const unconfigured = products.find((row) => row.sku === "43Q5-NONE");
    await ensureHistoricalInventoryFixtureSchema(connection, Q5_DB);
    const seeded = await seedHistoricalInventoryFixture(connection, {
      productId: configured.id,
      unconfiguredProductId: unconfigured.id,
      adminId: admin[0].id,
      sku: "43Q5-CFG",
    });
    const extra = await seedHistoricalQ5SnapshotCases(connection, {
      productId: configured.id,
      sku: "43Q5-CFG",
      configId: seeded.configId,
      adminId: admin[0].id,
    });

    const detection = await detectInventorySchema(query);
    assert.equal(detection.kind, SCHEMA_KIND.HISTORICAL);
    assert.equal(detection.snapshotParentMetadataVerified, true);
    assert.equal(detection.currentBusyStockReadable, false);

    const history = await listHistoricalBusySnapshots(query);
    assert.equal(history.length, 5);
    assert.equal(history.some((row) => row.status === "Superseded" && row.excludedFromCurrentStock), true);
    assert.equal(history.some((row) => row.id === extra.emptyPostedSnapshotId && row.integrityException), true);
    assert.equal(history[0].coverageStatus, "latest_unverified_coverage");
    assert.equal(history.every((row) => row.completeSnapshot === false && row.currentBusyStockReadable === false), true);

    const evidence = await loadHistoricalBusyEvidence(query);
    assert.equal(evidence.currentBusyStockReadable, false);
    assert.equal(evidence.summedHistoricalStock, false);
    assert.equal(evidence.integrityExceptions.some((row) => row.snapshotId === extra.emptyPostedSnapshotId), true);
    assert.equal(evidence.conflicts.length >= 1, true);

    const locations = await loadHistoricalLocations(query);
    assert.equal(locations.mainStore.code, "MAIN_STORE");
    assert.equal(locations.mainStore.stock_bucket, "shop");
    assert.equal(locations.mainStoreConflict, true);
    assert.equal(locations.remapped, false);

    const [beforeStock] = await connection.query("SELECT id, stock_quantity FROM products ORDER BY id");
    const dashboard = await loadInventoryReconciliation(query, { exportAll: true, page: 1, limit: 50 });
    const configuredRow = dashboard.items.find((item) => item.itemCode === "43Q5-CFG");
    assert.equal(dashboard.currentBusyStockReadable, false);
    assert.equal(dashboard.locationReviewRequired, true);
    assert.equal(configuredRow.busyBookStock, null);
    assert.equal(configuredRow.busyBookStockLabel, "Not Imported");
    assert.equal(configuredRow.countVerification, "Not Counted");
    assert.equal(configuredRow.shopStock, null);
    assert.notEqual(configuredRow.shopStock, 0);
    assert.equal(configuredRow.reconciliationStatus, "red");
    assert.equal(configuredRow.historicalBusyQuantity != null, true);

    const btc = await listBtcCases(query);
    assert.equal(btc.length, 1);
    assert.equal(btc[0].historical, true);
    assert.equal(Number(btc[0].original_quantity), 1.25);
    await assert.rejects(() => openBtcCases(query, { id: admin[0].id }), /read-only/);
    const preview = await previewHistoricalBtcDiscrepancies(query, dashboard.items);
    assert.equal(preview.postingEnabled, false);
    assert.equal(preview.duplicateLedgerCreated, false);
    assert.equal(preview.preview.every((row) => row.previewStatus === "blocked"), true);

    const transfers = await listTransfers(query);
    assert.equal(transfers.length, 1);
    assert.equal(transfers[0].status, "historical_unverified_header");
    const transferDetail = await loadTransfer(query, transfers[0].id);
    assert.equal(transferDetail.executionEnabled, false);
    const movements = await listMovementHistory(query, { sku: "43Q5-CFG" });
    assert.equal(movements.some((row) => row.kind === "historical_transfer_line"), true);
    await connection.query("ALTER TABLE inventory_stock_movements ADD COLUMN source_line_id BIGINT NULL");
    await connection.query("ALTER TABLE inventory_stock_movements ADD UNIQUE KEY uq_q5_source_line (source_line_id)");
    const idempotency = await inspectMovementIdempotency(query);
    assert.equal(idempotency.nullableUniqueUnsafe, true);
    assert.equal(idempotency.relyOnNullableUnique, false);
    const vouchers = await inspectAccountingVoucherCompatibility(query);
    assert.equal(vouchers.postingEnabled, false);
    const counts = await listCountCatalog(query, { bucket: "shop" });
    assert.equal(counts.items[0].recordedLabel, "Not Counted");
    await assert.rejects(() => saveCountDraft(query, { bucket: "shop", lines: [] }, { id: admin[0].id }), /read-only/);
    const website = await previewWebsiteSync(query, { id: admin[0].id }, {});
    assert.equal(website.previewOnly, true);
    assert.equal(website.lines.every((row) => row.proposedWebsiteStock == null), true);
    assert.equal((await listAdjustments(query)).length, 0);
    const missingCounts = await loadInventoryReport(query, "missing_physical_count", {});
    assert.equal(missingCounts.rows.length >= 1, true);
    const registerHistory = await listRegisterHistory(query);
    assert.equal(registerHistory.every((row) => row.postingEnabled === false), true);
    await assert.rejects(() => confirmBusyRegisterImport(query, { previewToken: "x", fileSha256: "y" }), /preview-only/);

    const stockInspect = await inspectBusyWorkbook(fs.readFileSync(genuineStock), "GOLDEN CRE_StockStatus.xlsx");
    assert.equal(stockInspect.worksheets.length > 0, true);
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
    assert.equal(Boolean(purchaseInspect), true);
    const salesPreview = await previewBusyRegisterImport(query, {
      buffer: fs.readFileSync(genuineSales),
      fileName: "sale register 16 12 to 21 12.xlsx",
      worksheetName: "Sales Register",
      headerRow: 1,
      importType: "sales",
    });
    assert.equal(Array.isArray(salesPreview.lines), true);
    const godown = await previewGodownWarehouseImport(query, {
      buffer: fs.readFileSync(genuineGodown),
      fileName: "GODOWN EXCEL.xlsx",
    });
    assert.equal(godown.operationalApplication, "not_applied");

    const busyHistory = await listBusyImportHistory(query);
    assert.equal(busyHistory.length, 5);

    await assert.rejects(() => ensureBusyInventorySchema(connection), /refusing STEP 43 DDL/);
    await assert.rejects(() => assertCompatibleInventorySchema(connection), /historical or incompatible inventory schema/);
    const [tables] = await connection.query(
      `SELECT TABLE_NAME AS name FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME IN ('inventory_item_map','inventory_reconciliation_cases','inventory_stock_transfers')`
    );
    assert.equal(tables.length, 0);
    const [afterStock] = await connection.query("SELECT id, stock_quantity FROM products ORDER BY id");
    assert.deepEqual(afterStock, beforeStock);
    const [[btcCount]] = await connection.query("SELECT COUNT(*) AS n FROM bill_to_cut_records");
    assert.equal(Number(btcCount.n), 1);
    assert.equal(isolatedOperationalApplicationEnabled({ GC_ISOLATED_TEST: "", DB_NAME: Q5_DB }), false);
  } finally {
    await connection.end();
  }
});
