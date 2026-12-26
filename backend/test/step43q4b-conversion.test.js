import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget, ensureBusyInventorySchema } from "../scripts/inventory-busy-schema.js";
import {
  assertCompatibleInventorySchema,
} from "../scripts/inventory-production-migration-runner.js";
import {
  ensureHistoricalCatalogFixture,
  ensureHistoricalInventoryFixtureSchema,
  seedHistoricalInventoryFixture,
} from "../scripts/inventory-historical-fixture.js";
import { SCHEMA_KIND, detectInventorySchema } from "../services/inventory-schema-compat.js";
import {
  convertBaseToWebsiteQuantity,
  convertWithVerifiedFactor,
  lookupConversionFactor,
  resolveProductUnitConversion,
  resolveProductUnitConversionFromQuery,
} from "../services/inventory-unit-config.js";
import { readHistoricalSnapshotLines, readHistoricalTransferLines } from "../services/inventory-historical-adapter.js";
import { listMovementHistory } from "../services/inventory-movement-history.service.js";
import { loadInventoryReconciliation } from "../services/inventory-reconciliation-query.js";
import { listBtcCases } from "../services/btc-reconciliation.service.js";
import { buildUomMappingProposal, reconcileProposedUomMappings } from "../services/uom-mapping-proposal.js";
import { isolatedOperationalApplicationEnabled } from "../services/physical-count.service.js";

const Q4B_DB = "gc_43q4b_itest";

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
  await admin.query(`DROP DATABASE IF EXISTS \`${Q4B_DB}\``);
  await admin.query(`CREATE DATABASE \`${Q4B_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await admin.query(`GRANT ALL PRIVILEGES ON \`${Q4B_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
  await admin.query(`GRANT ALL PRIVILEGES ON \`${Q4B_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
  await admin.end();
  return mysql.createConnection({ allowPublicKeyRetrieval: true,
    host,
    port,
    user: process.env.DB_USER || "gc_ci_user",
    password: process.env.DB_PASSWORD || "gc-ci-local-only",
    database: refuseInventorySchemaTarget(Q4B_DB),
  });
}

test("current conversion uses stored factors, precise decimals, and never assumes factor 1", () => {
  const converted = convertWithVerifiedFactor({
    quantity: "10.000000",
    factorToBase: "0.2000000000",
    source: "product_unit_conversions.factor_to_base",
  });
  assert.equal(converted.ok, true);
  assert.equal(converted.baseQuantity, "2.000000");

  const fractional = convertWithVerifiedFactor({
    quantity: "0.200000",
    factorToBase: "0.2000000000",
    source: "product_unit_conversions.factor_to_base",
  });
  assert.equal(fractional.ok, true);
  assert.equal(fractional.baseQuantity, "0.040000");

  const website = convertBaseToWebsiteQuantity({
    baseQuantity: "2.000000",
    websiteFactorToBase: "10.0000000000",
  });
  assert.equal(website.ok, true);
  assert.equal(website.websiteQuantity, "0.200000");

  const missing = convertWithVerifiedFactor({
    quantity: "10.000000",
    factorToBase: null,
    source: "product_unit_conversions.factor_to_base",
  });
  assert.equal(missing.blocked, true);
  assert.equal(missing.baseQuantity, null);

  const zero = convertWithVerifiedFactor({
    quantity: "10.000000",
    factorToBase: "0.0000000000",
    source: "product_unit_conversions.factor_to_base",
  });
  assert.equal(zero.reason, "invalid_verified_factor");

  const negative = convertWithVerifiedFactor({
    quantity: "10.000000",
    factorToBase: "-1.0000000000",
    source: "product_unit_conversions.factor_to_base",
  });
  assert.equal(negative.reason, "invalid_verified_factor");

  const assumed = convertWithVerifiedFactor({
    quantity: "10.000000",
    factorToBase: "1.0000000000",
    source: "default_factor_1",
  });
  assert.equal(assumed.blocked, true);
  assert.equal(assumed.baseQuantity, null);

  const duplicate = lookupConversionFactor([
    { config_version_id: 1, unit_id: 2, factor_to_base: "0.2000000000" },
    { config_version_id: 1, unit_id: 2, factor_to_base: "0.3000000000" },
  ], 1, 2);
  assert.equal(duplicate.reason, "ambiguous_conversion_factor");
});

test("product conversion resolution fails closed on ownership, inactivity, and missing factors", () => {
  const context = {
    products: [{ id: 7, sku: "43Q4B-CFG", active_unit_config_id: 3 }],
    configs: [{
      id: 3,
      product_id: 7,
      is_active: 1,
      main_unit_id: 1,
      base_unit_id: 1,
      website_unit_id: 2,
      quantity_precision: 6,
      quantity_increment: "0.200000",
      allow_fractional: 1,
    }],
    aliases: [
      { unit_id: 1, alias: "Pcs.", normalized_alias: "pcs.", source_system: "busy" },
      { unit_id: 2, alias: "BOX", normalized_alias: "box", source_system: "busy" },
    ],
    units: [{ id: 1 }, { id: 2 }],
    conversions: [
      { config_version_id: 3, unit_id: 1, factor_to_base: "0.2000000000" },
      { config_version_id: 3, unit_id: 2, factor_to_base: "10.0000000000" },
    ],
  };

  const resolved = resolveProductUnitConversion({
    sku: "43Q4B-CFG",
    enteredUnit: "Pcs.",
    enteredQuantity: "10.000000",
    ...context,
  });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.baseQuantity, "2.000000");
  assert.equal(resolved.websiteQuantity, "0.200000");
  assert.equal(resolved.websitePriceUnchanged, true);

  const fractional = resolveProductUnitConversion({
    sku: "43Q4B-CFG",
    enteredUnit: "Pcs.",
    enteredQuantity: "0.200000",
    ...context,
  });
  assert.equal(fractional.ok, true);
  assert.equal(fractional.baseQuantity, "0.040000");

  const wrongOwner = resolveProductUnitConversion({
    sku: "43Q4B-CFG",
    enteredUnit: "Pcs.",
    enteredQuantity: "10.000000",
    ...context,
    configs: [{ ...context.configs[0], product_id: 8 }],
  });
  assert.equal(wrongOwner.reason, "configuration_product_mismatch");

  const inactive = resolveProductUnitConversion({
    sku: "43Q4B-CFG",
    enteredUnit: "Pcs.",
    enteredQuantity: "10.000000",
    ...context,
    configs: [{ ...context.configs[0], is_active: 0 }],
  });
  assert.equal(inactive.reason, "inactive_configuration");

  const missing = resolveProductUnitConversion({
    sku: "43Q4B-CFG",
    enteredUnit: "Pcs.",
    enteredQuantity: "10.000000",
    ...context,
    conversions: [{ config_version_id: 3, unit_id: 2, factor_to_base: "10.0000000000" }],
  });
  assert.equal(missing.reason, "missing_conversion_factor");

  const missingWebsite = resolveProductUnitConversion({
    sku: "43Q4B-CFG",
    enteredUnit: "Pcs.",
    enteredQuantity: "10.000000",
    ...context,
    conversions: [{ config_version_id: 3, unit_id: 1, factor_to_base: "0.2000000000" }],
  });
  assert.equal(missingWebsite.reason, "missing_website_conversion_factor");
});

test("Q4-B conversion compatibility on isolated MySQL or MariaDB", { timeout: 120000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const connection = await prepareDatabase();
  const query = queryFrom(connection);
  try {
    const [[identity]] = await connection.query("SELECT DATABASE() AS db_name, @@port AS port, @@version AS version");
    assert.equal(identity.db_name, Q4B_DB);
    assert.equal(Number(identity.port), Number(process.env.DB_PORT));

    await ensureHistoricalCatalogFixture(connection, Q4B_DB);
    await connection.query(
      "INSERT INTO admins (name, email, password) VALUES ('Q4B Admin', 'q4b@goldencreation.test', 'x')"
    );
    const [admin] = await connection.query("SELECT id FROM admins LIMIT 1");
    const adminId = admin[0].id;
    await connection.query(
      `INSERT INTO products (sku, name, image, stock_quantity, inventory_imported)
       VALUES ('43Q4B-CFG', 'Configured conversion product', '', 12.500000, 0),
              ('43Q4B-NONE', 'Unconfigured conversion product', '', 4.000000, 0),
              ('43Q4B-OWN', 'Wrong ownership conversion product', '', 3.000000, 0),
              ('43Q4B-INACT', 'Inactive conversion product', '', 3.000000, 0),
              ('43Q4B-MISS', 'Missing factor conversion product', '', 3.000000, 0)`
    );
    const [products] = await connection.query("SELECT id, sku, stock_quantity FROM products ORDER BY id");
    const configured = products.find((row) => row.sku === "43Q4B-CFG");
    const unconfigured = products.find((row) => row.sku === "43Q4B-NONE");
    const wrongOwner = products.find((row) => row.sku === "43Q4B-OWN");
    const inactive = products.find((row) => row.sku === "43Q4B-INACT");
    const missingFactor = products.find((row) => row.sku === "43Q4B-MISS");

    await ensureHistoricalInventoryFixtureSchema(connection, Q4B_DB);
    const seeded = await seedHistoricalInventoryFixture(connection, {
      productId: configured.id,
      unconfiguredProductId: unconfigured.id,
      adminId,
      sku: "43Q4B-CFG",
    });

    await connection.query(
      "UPDATE products SET active_unit_config_id = ? WHERE id = ?",
      [seeded.configId, wrongOwner.id]
    );
    const [inactiveConfig] = await connection.query(
      `INSERT INTO product_unit_config_versions
        (product_id, version_no, main_unit_id, base_unit_id, website_unit_id, website_price,
         quantity_precision, quantity_increment, allow_fractional, change_type, reason, is_active, effective_from, created_by)
       VALUES (?, 1, ?, ?, ?, 11.00, 6, 0.200000, 1, 'import', 'inactive Q4B fixture', 0, NOW(), ?)`,
      [inactive.id, seeded.pcsId, seeded.pcsId, seeded.boxId, adminId]
    );
    await connection.query(
      `INSERT INTO product_unit_conversions (config_version_id, unit_id, factor_to_base)
       VALUES (?, ?, 0.2000000000), (?, ?, 10.0000000000)`,
      [inactiveConfig.insertId, seeded.pcsId, inactiveConfig.insertId, seeded.boxId]
    );
    await connection.query(
      "UPDATE products SET active_unit_config_id = ? WHERE id = ?",
      [inactiveConfig.insertId, inactive.id]
    );
    const [missingConfig] = await connection.query(
      `INSERT INTO product_unit_config_versions
        (product_id, version_no, main_unit_id, base_unit_id, website_unit_id, website_price,
         quantity_precision, quantity_increment, allow_fractional, change_type, reason, is_active, effective_from, created_by)
       VALUES (?, 1, ?, ?, ?, 12.00, 6, 0.200000, 1, 'import', 'missing factor Q4B fixture', 1, NOW(), ?)`,
      [missingFactor.id, seeded.pcsId, seeded.pcsId, seeded.boxId, adminId]
    );
    await connection.query(
      "UPDATE products SET active_unit_config_id = ? WHERE id = ?",
      [missingConfig.insertId, missingFactor.id]
    );

    const detection = await detectInventorySchema(query);
    assert.equal(detection.kind, SCHEMA_KIND.HISTORICAL);
    assert.equal(detection.conversionFactorSourceVerified, true);
    assert.equal(detection.currentBusyStockReadable, false);
    assert.equal(detection.snapshotParentMetadataVerified, true);

    const [[conversionCountBefore]] = await connection.query("SELECT COUNT(*) AS n FROM product_unit_conversions");
    const [[configCountBefore]] = await connection.query("SELECT COUNT(*) AS n FROM product_unit_config_versions");
    const [[aliasCountBefore]] = await connection.query("SELECT COUNT(*) AS n FROM inventory_unit_aliases");
    const [[unitCountBefore]] = await connection.query("SELECT COUNT(*) AS n FROM inventory_unit_master");
    const [[priceBefore]] = await connection.query(
      "SELECT website_price FROM product_unit_config_versions WHERE id = ?",
      [seeded.configId]
    );
    const [beforeStock] = await connection.query("SELECT id, stock_quantity FROM products ORDER BY id");

    const resolved = await resolveProductUnitConversionFromQuery(query, {
      sku: "43Q4B-CFG",
      enteredUnit: "Pcs.",
      enteredQuantity: "10.000000",
    });
    assert.equal(resolved.ok, true);
    assert.equal(resolved.baseQuantity, "2.000000");
    assert.equal(resolved.websiteQuantity, "0.200000");
    assert.equal(resolved.source, "product_unit_conversions.factor_to_base");
    assert.equal(Number(resolved.factorToBase), 0.2);

    const fractional = await resolveProductUnitConversionFromQuery(query, {
      sku: "43Q4B-CFG",
      enteredUnit: "Pcs.",
      enteredQuantity: "0.200000",
    });
    assert.equal(fractional.ok, true);
    assert.equal(fractional.baseQuantity, "0.040000");

    const missing = await resolveProductUnitConversionFromQuery(query, {
      sku: "43Q4B-MISS",
      enteredUnit: "Pcs.",
      enteredQuantity: "10.000000",
    });
    assert.equal(missing.blocked, true);
    assert.equal(missing.reason, "missing_conversion_factor");

    const ownership = await resolveProductUnitConversionFromQuery(query, {
      sku: "43Q4B-OWN",
      enteredUnit: "Pcs.",
      enteredQuantity: "10.000000",
    });
    assert.equal(ownership.blocked, true);
    assert.equal(ownership.reason, "configuration_product_mismatch");

    const inactiveResolve = await resolveProductUnitConversionFromQuery(query, {
      sku: "43Q4B-INACT",
      enteredUnit: "Pcs.",
      enteredQuantity: "10.000000",
    });
    assert.equal(inactiveResolve.blocked, true);
    assert.equal(inactiveResolve.reason, "inactive_configuration");

    await connection.query(
      "UPDATE product_unit_conversions SET factor_to_base = 0 WHERE config_version_id = ? AND unit_id = ?",
      [seeded.configId, seeded.pcsId]
    );
    const zero = await resolveProductUnitConversionFromQuery(query, {
      sku: "43Q4B-CFG",
      enteredUnit: "Pcs.",
      enteredQuantity: "10.000000",
    });
    assert.equal(zero.blocked, true);
    assert.equal(zero.reason, "invalid_verified_factor");
    await connection.query(
      "UPDATE product_unit_conversions SET factor_to_base = -1 WHERE config_version_id = ? AND unit_id = ?",
      [seeded.configId, seeded.pcsId]
    );
    const negative = await resolveProductUnitConversionFromQuery(query, {
      sku: "43Q4B-CFG",
      enteredUnit: "Pcs.",
      enteredQuantity: "10.000000",
    });
    assert.equal(negative.blocked, true);
    assert.equal(negative.reason, "invalid_verified_factor");
    await connection.query(
      "UPDATE product_unit_conversions SET factor_to_base = 5.0000000000 WHERE config_version_id = ? AND unit_id = ?",
      [seeded.configId, seeded.pcsId]
    );

    const historical = await readHistoricalSnapshotLines(query);
    assert.equal(historical.lines.length, 2);
    assert.equal(Number(historical.lines[0].factorToBase), 0.2);
    assert.equal(Number(historical.lines[0].baseQuantity), 2);
    assert.equal(historical.lines[0].conversion.ok, true);
    assert.equal(historical.currentBusyStockReadable, false);
    assert.equal(historical.summedHistoricalStock, false);

    const transfers = await readHistoricalTransferLines(query);
    assert.equal(transfers.headerStatusAssumed, false);
    assert.equal(transfers.movementSemanticsAssumed, false);
    assert.equal(transfers.lines.length, 1);
    assert.equal(Number(transfers.lines[0].factorToBase), 0.2);
    assert.equal(Number(transfers.lines[0].baseQuantity), 2);
    assert.equal(transfers.lines[0].conversion.ok, true);
    assert.equal(transfers.lines[0].sku, "43Q4B-CFG");

    const currentAfterChange = await resolveProductUnitConversionFromQuery(query, {
      sku: "43Q4B-CFG",
      enteredUnit: "Pcs.",
      enteredQuantity: "10.000000",
    });
    assert.equal(currentAfterChange.ok, true);
    assert.equal(currentAfterChange.baseQuantity, "50.000000");
    assert.equal(Number(historical.lines[0].factorToBase), 0.2);
    assert.equal(Number(transfers.lines[0].factorToBase), 0.2);

    await connection.query(
      "UPDATE product_unit_conversions SET factor_to_base = 0.2000000000 WHERE config_version_id = ? AND unit_id = ?",
      [seeded.configId, seeded.pcsId]
    );

    const movements = await listMovementHistory(query, { sku: "43Q4B-CFG" });
    const transferHistory = movements.filter((row) => row.kind === "historical_transfer_line");
    assert.equal(transferHistory.length, 1);
    assert.equal(transferHistory[0].application, "unverified_header");
    assert.equal(Number(transferHistory[0].quantity), 10);
    assert.match(String(transferHistory[0].notes), /header status unverified/);

    const dashboard = await loadInventoryReconciliation(query, { exportAll: true, page: 1, limit: 50 });
    assert.equal(dashboard.readOnly, true);
    assert.equal(dashboard.currentBusyStockReadable, false);
    const configuredRow = dashboard.items.find((item) => item.itemCode === "43Q4B-CFG");
    assert.equal(configuredRow.busyBookStock, null);
    assert.equal(configuredRow.busyBookStockLabel, "Not Imported");
    assert.equal(configuredRow.conversionBlocked, false);
    const btcCases = await listBtcCases(query);
    assert.equal(btcCases.length, 1);
    assert.equal(btcCases[0].historical, true);
    assert.equal(Number(btcCases[0].original_quantity), 1.25);
    assert.equal(btcCases[0].busy_qty, null);

    const proposal = buildUomMappingProposal({
      matchedRows: [
        { sku: "43Q4B-CFG", busyUom: "Pcs." },
        { sku: "43Q4B-NONE", busyUom: "Pcs." },
        { sku: "43Q4B-MISS", busyUom: "Pcs." },
      ],
    });
    const reconciled = await reconcileProposedUomMappings(query, proposal);
    assert.equal(reconciled.applied, false);
    assert.equal(reconciled.configurationsCreated, 0);
    assert.equal(reconciled.reconciliation.reconciledCount, 1);
    assert.equal(reconciled.reconciliation.reconciled[0].conversionFactorSource, "product_unit_conversions.factor_to_base");
    assert.equal(reconciled.reconciliation.blocked.some((row) => row.sku === "43Q4B-NONE"), true);
    assert.equal(reconciled.reconciliation.blocked.some((row) => row.sku === "43Q4B-MISS" && row.reason === "missing_conversion_factor"), true);
    const [itemMap] = await connection.query(
      `SELECT TABLE_NAME AS name FROM information_schema.TABLES
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_item_map'`
    );
    assert.equal(itemMap.length, 0);

    await assert.rejects(() => ensureBusyInventorySchema(connection), /refusing STEP 43 DDL/);
    await assert.rejects(() => assertCompatibleInventorySchema(connection), /historical or incompatible inventory schema|product_unit_conversions/);

    await connection.query("SET FOREIGN_KEY_CHECKS = 0");
    await connection.query("DROP TABLE product_unit_conversions");
    await connection.query("SET FOREIGN_KEY_CHECKS = 1");
    const missingConversions = await detectInventorySchema(query);
    assert.equal(missingConversions.kind, SCHEMA_KIND.INCOMPLETE);
    const blockedResolve = await resolveProductUnitConversionFromQuery(query, {
      sku: "43Q4B-CFG",
      enteredUnit: "Pcs.",
      enteredQuantity: "10.000000",
    });
    assert.equal(blockedResolve.blocked, true);

    await ensureHistoricalInventoryFixtureSchema(connection, Q4B_DB);
    await connection.query(
      `INSERT INTO product_unit_conversions (config_version_id, unit_id, factor_to_base)
       VALUES (?, ?, 0.2000000000), (?, ?, 10.0000000000),
              (?, ?, 0.2000000000), (?, ?, 10.0000000000)`,
      [
        seeded.configId, seeded.pcsId, seeded.configId, seeded.boxId,
        inactiveConfig.insertId, seeded.pcsId, inactiveConfig.insertId, seeded.boxId,
      ]
    );
    const restored = await detectInventorySchema(query);
    assert.equal(restored.kind, SCHEMA_KIND.HISTORICAL);

    await connection.query("ALTER TABLE product_unit_conversions MODIFY factor_to_base DECIMAL(18,6) NOT NULL");
    const wrongSchema = await detectInventorySchema(query);
    assert.equal(wrongSchema.kind, SCHEMA_KIND.UNKNOWN);
    await assert.rejects(() => ensureBusyInventorySchema(connection), /refusing STEP 43 DDL/);

    const [[conversionCountAfter]] = await connection.query("SELECT COUNT(*) AS n FROM product_unit_conversions");
    const [[configCountAfter]] = await connection.query("SELECT COUNT(*) AS n FROM product_unit_config_versions");
    const [[aliasCountAfter]] = await connection.query("SELECT COUNT(*) AS n FROM inventory_unit_aliases");
    const [[unitCountAfter]] = await connection.query("SELECT COUNT(*) AS n FROM inventory_unit_master");
    const [[priceAfter]] = await connection.query(
      "SELECT website_price FROM product_unit_config_versions WHERE id = ?",
      [seeded.configId]
    );
    const [afterStock] = await connection.query("SELECT id, stock_quantity FROM products ORDER BY id");
    const [[snapshotFactor]] = await connection.query(
      "SELECT factor_to_base FROM busy_stock_snapshot_lines ORDER BY id LIMIT 1"
    );
    assert.equal(Number(conversionCountAfter.n), Number(conversionCountBefore.n));
    assert.equal(Number(configCountAfter.n), Number(configCountBefore.n));
    assert.equal(Number(aliasCountAfter.n), Number(aliasCountBefore.n));
    assert.equal(Number(unitCountAfter.n), Number(unitCountBefore.n));
    assert.equal(String(priceAfter.website_price), String(priceBefore.website_price));
    assert.deepEqual(afterStock, beforeStock);
    assert.equal(Number(snapshotFactor.factor_to_base), 0.2);
    assert.equal(isolatedOperationalApplicationEnabled({ GC_ISOLATED_TEST: "", DB_NAME: Q4B_DB }), false);
  } finally {
    await connection.end();
  }
});
