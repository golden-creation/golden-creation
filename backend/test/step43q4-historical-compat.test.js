import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import mysql from "mysql2/promise";
import ExcelJS from "exceljs";
import { refuseInventorySchemaTarget, ensureBusyInventorySchema } from "../scripts/inventory-busy-schema.js";
import { ensureInventoryHijSchema } from "../scripts/inventory-hij-schema.js";
import {
  assertCompatibleInventorySchema,
  verifyIsolatedInventoryMigration,
} from "../scripts/inventory-production-migration-runner.js";
import {
  ensureHistoricalCatalogFixture,
  ensureHistoricalInventoryFixtureSchema,
  seedHistoricalInventoryFixture,
} from "../scripts/inventory-historical-fixture.js";
import {
  SCHEMA_KIND,
  detectInventorySchema,
  refuseDuplicateInventoryLedgers,
} from "../services/inventory-schema-compat.js";
import {
  convertWithVerifiedFactor,
  quantityPolicyAllows,
  reconcileUomMappingsAgainstExistingConfig,
  validateProductUnitConfig,
} from "../services/inventory-unit-config.js";
import {
  readHistoricalSnapshotLines,
  loadHistoricalBusyIdentityIndex,
} from "../services/inventory-historical-adapter.js";
import { loadInventoryReconciliation } from "../services/inventory-reconciliation-query.js";
import { inspectBusyWorkbook, listBusyImportHistory, loadBusyImportDetail, previewBusyStockImport, confirmBusyStockImport } from "../services/busy-stock-import.js";
import { previewBusyRegisterImport } from "../services/busy-register-preview.js";
import { previewGodownWarehouseImport } from "../services/godown-warehouse-preview.js";
import { listBtcCases } from "../services/btc-reconciliation.service.js";
import { loadInventoryReport } from "../services/inventory-reports.service.js";
import { previewSheetSync, createFakeSheetsTransport } from "../services/google-sheets-adapter.js";
import { isolatedOperationalApplicationEnabled } from "../services/physical-count.service.js";
import { applyWebsiteSync } from "../services/website-stock-sync.service.js";
import { completeTransfer } from "../services/stock-transfer.service.js";
import { buildUomMappingProposal, reconcileProposedUomMappings } from "../services/uom-mapping-proposal.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const stockFixture = path.resolve(here, "../../outputs/step43c-synthetic-fixtures/SYNTHETIC_BUSY_Stock_Status.xlsx");
const purchaseFixture = path.resolve(here, "../../outputs/step43e-synthetic-fixtures/SYNTHETIC_BUSY_Purchase_Register_GenuineFormat.xlsx");
const salesFixture = path.resolve(here, "../../outputs/step43e-synthetic-fixtures/SYNTHETIC_BUSY_Sales_Register_GenuineFormat.xlsx");
const Q4_DB = "gc_43q4_itest";

function queryFrom(connection) {
  return async (sql, values = []) => {
    const [rows] = await connection.query(sql, values);
    return rows;
  };
}

async function godownBuffer() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Products");
  sheet.addRow(["Handle", "Title", "Brand", "Variant SKU", "QTY", "IN", "OUT", "balance", "Variant Price", "Variant Barcode"]);
  sheet.addRow(["syn-a", "Synthetic A", "Brand", "43Q4-CFG", 4, "", "", 4, 10, "111"]);
  sheet.addRow(["syn-b", "Synthetic B", "Brand", "43Q4-NONE", 5, "", "", "", 10, "222"]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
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
  await admin.query(`DROP DATABASE IF EXISTS \`${Q4_DB}\``);
  await admin.query(`CREATE DATABASE \`${Q4_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await admin.query(`GRANT ALL PRIVILEGES ON \`${Q4_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
  await admin.query(`GRANT ALL PRIVILEGES ON \`${Q4_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
  await admin.end();
  return mysql.createConnection({ allowPublicKeyRetrieval: true,
    host,
    port,
    user: process.env.DB_USER || "gc_ci_user",
    password: process.env.DB_PASSWORD || "gc-ci-local-only",
    database: refuseInventorySchemaTarget(Q4_DB),
  });
}

test("verified conversion uses stored snapshot factors and never assumes factor 1", () => {
  const converted = convertWithVerifiedFactor({
    quantity: 10,
    factorToBase: 0.2,
    source: "busy_stock_snapshot_lines.factor_to_base",
    expectedBaseQuantity: 2,
  });
  assert.equal(converted.ok, true);
  assert.equal(converted.baseQuantity, "2.000000");
  const blocked = convertWithVerifiedFactor({
    quantity: 10,
    factorToBase: 1,
    source: "unit_name",
  });
  assert.equal(blocked.blocked, true);
  assert.equal(blocked.baseQuantity, null);
});

test("quantity policy and product configuration ownership fail closed", () => {
  const config = {
    product_id: 7,
    is_active: 1,
    main_unit_id: 1,
    base_unit_id: 1,
    website_unit_id: 1,
    quantity_precision: 6,
    quantity_increment: 0.2,
    allow_fractional: 1,
  };
  assert.equal(validateProductUnitConfig({
    product: { id: 8, active_unit_config_id: 3 },
    config: { ...config, id: 3 },
    unitIds: new Set([1]),
  }).reason, "configuration_product_mismatch");
  assert.equal(validateProductUnitConfig({
    product: { id: 7, active_unit_config_id: null },
    config,
    unitIds: new Set([1]),
  }).reason, "missing_configuration_pointer");
  assert.equal(quantityPolicyAllows(0.2, config).ok, true);
  assert.equal(quantityPolicyAllows(0.3, config).reason, "quantity_increment_mismatch");
  assert.equal(quantityPolicyAllows(1.5, { ...config, allow_fractional: 0, quantity_increment: 0.5 }).reason, "fractional_quantity_blocked");
});

test("historical production schema compatibility on isolated MySQL or MariaDB", { timeout: 120000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const connection = await prepareDatabase();
  const query = queryFrom(connection);
  try {
    const [[identity]] = await connection.query("SELECT DATABASE() AS db_name, @@port AS port, @@version AS version");
    assert.equal(identity.db_name, Q4_DB);
    assert.equal(Number(identity.port), Number(process.env.DB_PORT));

    await ensureHistoricalCatalogFixture(connection, Q4_DB);
    await connection.query(
      "INSERT INTO admins (name, email, password) VALUES ('Q4 Admin', 'q4@goldencreation.test', 'x')"
    );
    const [admin] = await connection.query("SELECT id FROM admins LIMIT 1");
    const adminId = admin[0].id;
    await connection.query(
      `INSERT INTO products (sku, name, image, stock_quantity, inventory_imported)
       VALUES ('43Q4-CFG', 'Configured historical product', '', 12.500000, 0),
              ('43Q4-NONE', 'Unconfigured historical product', '', 4.000000, 0)`
    );
    const [products] = await connection.query("SELECT id, sku, stock_quantity FROM products ORDER BY id");
    const configured = products.find((row) => row.sku === "43Q4-CFG");
    const unconfigured = products.find((row) => row.sku === "43Q4-NONE");
    await connection.query(
      "INSERT INTO orders (order_number, sequential_order_no, order_status, payment_status, physical_stock_deducted_at) VALUES ('1458', '1458', 'confirmed', 'paid', NOW())"
    );

    await connection.query("CREATE TABLE busy_stock_snapshot_lines (id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY)");
    const unknown = await detectInventorySchema(query);
    assert.equal(unknown.kind, SCHEMA_KIND.UNKNOWN);
    await assert.rejects(() => assertCompatibleInventorySchema(connection), /historical or incompatible inventory schema/);
    await assert.rejects(() => ensureBusyInventorySchema(connection), /refusing STEP 43 DDL/);
    await connection.query("DROP TABLE busy_stock_snapshot_lines");

    await connection.query("CREATE TABLE busy_stock_snapshots (id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY)");
    await connection.query(`
      CREATE TABLE busy_stock_snapshot_lines (
        id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        snapshot_id BIGINT NOT NULL,
        product_id INT NOT NULL,
        external_item_code VARCHAR(120) NOT NULL,
        original_quantity DECIMAL(20,6) NOT NULL,
        original_unit VARCHAR(80) NOT NULL,
        factor_to_base DECIMAL(28,10) NOT NULL,
        base_quantity DECIMAL(20,6) NOT NULL,
        previous_base_quantity DECIMAL(20,6) NOT NULL,
        unit_config_version_id BIGINT NOT NULL,
        source_sheet VARCHAR(190) NOT NULL,
        source_row INT NOT NULL
      )
    `);
    const incomplete = await detectInventorySchema(query);
    assert.equal([SCHEMA_KIND.INCOMPLETE, SCHEMA_KIND.UNKNOWN].includes(incomplete.kind), true);
    await assert.rejects(() => verifyIsolatedInventoryMigration(connection, Q4_DB, process.env), /historical or incompatible inventory schema/);
    await connection.query("DROP TABLE busy_stock_snapshot_lines");
    await connection.query("DROP TABLE busy_stock_snapshots");

    await ensureHistoricalInventoryFixtureSchema(connection, Q4_DB);
    const seeded = await seedHistoricalInventoryFixture(connection, {
      productId: configured.id,
      unconfiguredProductId: unconfigured.id,
      adminId,
      sku: "43Q4-CFG",
    });

    const detection = await detectInventorySchema(query);
    assert.equal(detection.kind, SCHEMA_KIND.HISTORICAL);
    assert.equal(detection.currentBusyStockReadable, false);
    assert.equal(detection.conversionFactorSourceVerified, true);
    assert.equal(detection.snapshotParentMetadataVerified, true);

    const [[lineCount]] = await connection.query("SELECT COUNT(*) AS n FROM busy_stock_snapshot_lines");
    const [[unitCount]] = await connection.query("SELECT COUNT(*) AS n FROM inventory_unit_master");
    const [[aliasCount]] = await connection.query("SELECT COUNT(*) AS n FROM inventory_unit_aliases");
    assert.equal(Number(lineCount.n), 2);
    assert.equal(Number(unitCount.n), 2);
    assert.equal(Number(aliasCount.n), 3);

    const historical = await readHistoricalSnapshotLines(query);
    assert.equal(historical.lines.length, 2);
    assert.equal(historical.currentBusyStockReadable, false);
    assert.equal(historical.summedHistoricalStock, false);
    assert.equal(historical.currentSnapshotId, null);
    assert.equal(historical.lines[0].originalUnit, "Pcs.");
    assert.equal(Number(historical.lines[0].factorToBase), 0.2);
    assert.equal(Number(historical.lines[0].baseQuantity), 2);
    assert.equal(Number(historical.lines[1].previousBaseQuantity), 2);
    assert.equal(historical.lines[0].conversion.ok, true);
    assert.equal(historical.lines[0].sourceRow, 8);
    const summed = historical.lines.reduce((total, line) => total + Number(line.baseQuantity), 0);
    assert.equal(summed, 3);
    assert.notEqual(historical.lines[1].baseQuantity, summed);

    const busyIdentity = await loadHistoricalBusyIdentityIndex(query);
    assert.equal(busyIdentity.get("43Q4-CFG").includes("Pcs."), true);

    const [beforeStock] = await connection.query("SELECT id, stock_quantity FROM products ORDER BY id");
    const dashboard = await loadInventoryReconciliation(query, { exportAll: true, page: 1, limit: 50 });
    assert.equal(dashboard.readOnly, true);
    assert.equal(dashboard.schemaKind, SCHEMA_KIND.HISTORICAL);
    assert.equal(dashboard.currentBusyStockReadable, false);
    assert.equal(dashboard.busyImported, false);
    const configuredRow = dashboard.items.find((item) => item.itemCode === "43Q4-CFG");
    const missingRow = dashboard.items.find((item) => item.itemCode === "43Q4-NONE");
    assert.equal(configuredRow.busyBookStock, null);
    assert.equal(configuredRow.busyBookStockLabel, "Not Imported");
    assert.equal(configuredRow.inventoryUom, "Pcs.");
    assert.equal(configuredRow.shopStock, null);
    assert.equal(configuredRow.countVerification, "Not Counted");
    assert.equal(configuredRow.reconciliationStatus, "red");
    assert.equal(missingRow.inventoryUom, "Not Configured");
    assert.equal(dashboard.items.every((item) => item.busyBookStock !== 0), true);

    const history = await listBusyImportHistory(query);
    assert.equal(history.length, 2);
    assert.equal(history[0].completeSnapshot, false);
    const detail = await loadBusyImportDetail(query, seeded.secondSnapshotId);
    assert.equal(detail.lines.length, 1);
    assert.equal(detail.lines[0].originalUnit, "Pcs.");

    const stockBuffer = fs.readFileSync(stockFixture);
    const inspected = await inspectBusyWorkbook(stockBuffer, "SYNTHETIC_BUSY_Stock_Status.xlsx");
    const stockMapping = inspected.worksheets[0].headerSuggestions.find((item) => item.headerRow === 2).mapping;
    const stockPreview = await previewBusyStockImport(query, {
      buffer: stockBuffer,
      fileName: "SYNTHETIC_BUSY_Stock_Status.xlsx",
      worksheetName: "Stock Status",
      headerRow: 2,
      mapping: stockMapping,
      snapshotDate: "2026-12-22",
    });
    assert.equal(stockPreview.previewOnly, true);
    assert.equal(stockPreview.historicalCompatibility, true);
    await assert.rejects(
      () => confirmBusyStockImport(query, { previewToken: "x", fileSha256: "y" }),
      /preview-only/
    );

    const purchase = await previewBusyRegisterImport(query, {
      buffer: fs.readFileSync(purchaseFixture),
      fileName: "SYNTHETIC_BUSY_Purchase_Register_GenuineFormat.xlsx",
      worksheetName: "Sales Register",
      headerRow: 1,
      importType: "purchase",
    });
    assert.equal(Array.isArray(purchase.lines), true);
    const sales = await previewBusyRegisterImport(query, {
      buffer: fs.readFileSync(salesFixture),
      fileName: "SYNTHETIC_BUSY_Sales_Register_GenuineFormat.xlsx",
      worksheetName: "Sales Register",
      headerRow: 1,
      importType: "sales",
    });
    const websiteLine = sales.lines.find((line) => String(line.billNo) === "1458");
    assert.equal(Boolean(websiteLine), true);
    assert.equal(websiteLine.websiteAlreadyDeducted, true);
    assert.equal(websiteLine.movementPreviewQty, 0);

    const godown = await previewGodownWarehouseImport(query, {
      buffer: await godownBuffer(),
      fileName: "SYNTHETIC_GODOWN.xlsx",
    });
    assert.equal(godown.operationalApplication, "not_applied");
    assert.equal(godown.rows[0].uom, "Pcs.");

    const report = await loadInventoryReport(query, "complete_reconciliation", {}, { role: "Super Admin" });
    assert.equal(Array.isArray(report.rows), true);
    assert.equal(report.rows.every((row) => row.busy_book_stock !== 0), true);
    const btcCases = await listBtcCases(query);
    assert.equal(btcCases.length, 1);
    assert.equal(btcCases[0].historical, true);
    assert.equal(Number(btcCases[0].original_quantity), 1.25);
    assert.equal(btcCases[0].busy_qty, null);
    assert.equal(btcCases[0].physical_total, null);

    const proposal = buildUomMappingProposal({
      matchedRows: [
        { sku: "43Q4-CFG", busyUom: "Pcs." },
        { sku: "43Q4-NONE", busyUom: "Pcs." },
      ],
    });
    const reconciled = await reconcileProposedUomMappings(query, proposal);
    assert.equal(reconciled.applied, false);
    assert.equal(reconciled.configurationsCreated, 0);
    assert.equal(reconciled.reconciliation.reconciledCount, 1);
    assert.equal(reconciled.reconciliation.blocked.some((row) => row.sku === "43Q4-NONE" && row.reason === "missing_configuration_pointer"), true);
    const direct = reconcileUomMappingsAgainstExistingConfig({
      proposed: proposal.proposed,
      products: (await query("SELECT id, sku, active_unit_config_id FROM products")),
      configs: (await query("SELECT * FROM product_unit_config_versions")),
      aliases: (await query("SELECT * FROM inventory_unit_aliases")),
      units: (await query("SELECT id FROM inventory_unit_master")),
    });
    assert.equal(direct.websitePricesChanged, false);
    assert.equal(direct.conversionFactorsChanged, false);

    await assert.rejects(() => ensureBusyInventorySchema(connection), /refusing STEP 43 DDL/);
    await assert.rejects(() => ensureInventoryHijSchema(connection), /refusing STEP 43 DDL/);
    await assert.rejects(() => assertCompatibleInventorySchema(connection), /historical or incompatible inventory schema/);
    const duplicates = await refuseDuplicateInventoryLedgers(query, detection);
    assert.deepEqual(duplicates, []);
    const [tables] = await connection.query(
      `SELECT TABLE_NAME AS name FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME IN ('inventory_item_map','inventory_stock_transfers','inventory_order_movements')`
    );
    assert.equal(tables.length, 0);

    const [afterStock] = await connection.query("SELECT id, stock_quantity FROM products ORDER BY id");
    assert.deepEqual(afterStock, beforeStock);
    const [[afterLines]] = await connection.query("SELECT COUNT(*) AS n FROM busy_stock_snapshot_lines");
    assert.equal(Number(afterLines.n), 2);

    assert.equal(isolatedOperationalApplicationEnabled({ GC_ISOLATED_TEST: "", DB_NAME: Q4_DB }), false);
    await assert.rejects(
      () => completeTransfer(1, { role: "Super Admin" }, { GC_ISOLATED_TEST: "", DB_NAME: Q4_DB }),
      /disabled outside isolated tests/
    );
    await assert.rejects(
      () => applyWebsiteSync(1, { role: "Super Admin" }, {}, { GC_ISOLATED_TEST: "", DB_NAME: Q4_DB }),
      /disabled outside isolated tests/
    );
    await assert.rejects(
      () => previewSheetSync(query, { kind: "live", live: true }, { spreadsheetId: "x", worksheetKey: "btc" }, { role: "Super Admin" }),
      /fake Google Sheets/
    );
    const fake = createFakeSheetsTransport();
    assert.equal(fake.live, false);

    await connection.query("SET FOREIGN_KEY_CHECKS = 0");
    await connection.query("DROP TABLE inventory_unit_aliases");
    await connection.query("SET FOREIGN_KEY_CHECKS = 1");
    const missingEvidence = await detectInventorySchema(query);
    assert.equal(missingEvidence.kind, SCHEMA_KIND.INCOMPLETE);
    await assert.rejects(() => ensureBusyInventorySchema(connection), /refusing STEP 43 DDL/);
    await assert.rejects(() => assertCompatibleInventorySchema(connection), /historical or incompatible inventory schema/);
  } finally {
    await connection.end();
  }
});
