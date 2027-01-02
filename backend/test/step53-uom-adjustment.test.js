import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import {
  ensureHistoricalCatalogFixture,
  ensureHistoricalInventoryFixtureSchema,
  seedHistoricalInventoryFixture,
} from "../scripts/inventory-historical-fixture.js";
import { compactUnitAlias, loadUnitConfigContext, resolveAliasUnitId, resolveEnteredUnitId } from "../services/inventory-unit-config.js";
import { convertDashboardQuantity, writePhysicalStock } from "../services/inventory-stock-write.js";
import {
  confirmProductBaseUnit,
  confirmProductBaseUnitsBulk,
  listMissingProductUom,
  readProductUomStatus,
  readProductUomSummaries,
} from "../services/inventory-product-uom.service.js";
import { simulateTransfer } from "../services/inventory-movement-engine.js";
import { loadVerifiedUnitFactor } from "../services/inventory-uom-conversion.service.js";

const UOM_DB = "gc_step53_uom_itest";

const PRODUCTION_ALIASES = [
  { unit_id: 20, alias: "pcs", normalized_alias: "pcs" },
  { unit_id: 3, alias: "BOX", normalized_alias: "box" },
  { unit_id: 17, alias: "PACK", normalized_alias: "pack" },
  { unit_id: 24, alias: "SET", normalized_alias: "set" },
  { unit_id: 7, alias: "Dozen", normalized_alias: "dozen" },
  { unit_id: 9, alias: "GMS.", normalized_alias: "gms" },
];

const PRODUCTION_UNITS = [
  { id: 20, code: "PCS", print_name: "Pcs.", normalized_code: "pcs", status: "Active" },
  { id: 3, code: "BOX", print_name: "BOX", normalized_code: "box", status: "Active" },
  { id: 17, code: "PACK", print_name: "PACK", normalized_code: "pack", status: "Active" },
  { id: 21, code: "PKT", print_name: "PKT", normalized_code: "pkt", status: "Active" },
  { id: 24, code: "SET", print_name: "SET", normalized_code: "set", status: "Active" },
  { id: 7, code: "DOZEN", print_name: "Dozen", normalized_code: "dozen", status: "Active" },
];

test("dashboard Pcs. resolves to the production PCS alias without treating Pack as PKT", () => {
  assert.equal(compactUnitAlias("Pcs."), "pcs");
  assert.equal(resolveAliasUnitId(PRODUCTION_ALIASES, "Pcs.").unitId, 20);
  assert.equal(resolveEnteredUnitId(PRODUCTION_ALIASES, PRODUCTION_UNITS, "Pcs.").unitId, 20);
  assert.equal(resolveEnteredUnitId(PRODUCTION_ALIASES, PRODUCTION_UNITS, "Box").unitId, 3);
  assert.equal(resolveEnteredUnitId(PRODUCTION_ALIASES, PRODUCTION_UNITS, "Pack").unitId, 17);
  assert.equal(resolveEnteredUnitId(PRODUCTION_ALIASES, PRODUCTION_UNITS, "PKT").unitId, 21);
  assert.equal(resolveEnteredUnitId(PRODUCTION_ALIASES, PRODUCTION_UNITS, "SET").unitId, 24);
  assert.equal(resolveEnteredUnitId(PRODUCTION_ALIASES, PRODUCTION_UNITS, "Dozen").unitId, 7);
  assert.equal(resolveAliasUnitId(PRODUCTION_ALIASES, "GMS.").unitId, 9);
  assert.equal(resolveAliasUnitId([
    { unit_id: 20, alias: "pcs", normalized_alias: "pcs" },
    { unit_id: 99, alias: "pcs.", normalized_alias: "pcs." },
  ], "P.C.S.").reason, "ambiguous_alias");
});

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
  if (Number(port) === 3306) return process.env.DB_PASSWORD || "";
  return "";
}

async function prepareDatabase() {
  const port = Number(process.env.DB_PORT) || 3306;
  const host = process.env.DB_HOST || "127.0.0.1";
  const password = await rootPassword(port);
  const admin = await mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password });
  await admin.query(`DROP DATABASE IF EXISTS \`${UOM_DB}\``);
  await admin.query(`CREATE DATABASE \`${UOM_DB}\``);
  await admin.end();
  refuseInventorySchemaTarget(UOM_DB);
  return mysql.createConnection({ allowPublicKeyRetrieval: true, host, port, user: "root", password, database: UOM_DB });
}

async function ensureUnit(connection, code, printName, normalized, adminId) {
  const [existing] = await connection.query("SELECT id FROM inventory_unit_master WHERE normalized_code = ? LIMIT 1", [normalized]);
  if (existing[0]) return existing[0].id;
  const [inserted] = await connection.query(
    `INSERT INTO inventory_unit_master (code, print_name, normalized_code, measurement_category, status, created_by)
     VALUES (?, ?, ?, 'count', 'Active', ?)`,
    [code, printName, normalized, adminId]
  );
  return inserted.insertId;
}

async function ensureAlias(connection, unitId, alias, normalized, adminId) {
  const [existing] = await connection.query("SELECT id FROM inventory_unit_aliases WHERE normalized_alias = ? LIMIT 1", [normalized]);
  if (existing[0]) return;
  await connection.query(
    `INSERT INTO inventory_unit_aliases (unit_id, alias, normalized_alias, source_system, created_by)
     VALUES (?, ?, ?, 'busy', ?)`,
    [unitId, alias, normalized, adminId]
  );
}

async function configureProduct(connection, { productId, mainUnitId, baseUnitId, conversions, adminId }) {
  const [config] = await connection.query(
    `INSERT INTO product_unit_config_versions
      (product_id, version_no, main_unit_id, base_unit_id, website_unit_id, website_price,
       quantity_precision, quantity_increment, allow_fractional, change_type, reason, is_active, effective_from, created_by)
     VALUES (?, 1, ?, ?, ?, NULL, 6, 0.000001, 1, 'import', 'STEP53 UOM fixture', 1, NOW(), ?)`,
    [productId, mainUnitId, baseUnitId, baseUnitId, adminId]
  );
  for (const row of conversions) {
    await connection.query(
      "INSERT INTO product_unit_conversions (config_version_id, unit_id, factor_to_base) VALUES (?, ?, ?)",
      [config.insertId, row.unitId, row.factor]
    );
  }
  await connection.query("UPDATE products SET active_unit_config_id = ? WHERE id = ?", [config.insertId, productId]);
  return config.insertId;
}

test("historical adjustment uses verified UOM mappings and confirmed 1:1 identity", { timeout: 120000 }, async (t) => {
  const ciDatabase = process.env.GITHUB_ACTIONS === "true" && String(process.env.DB_PORT) === "3306" && process.env.DB_USER === "root";
  if (!ciDatabase && (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT)))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const connection = await prepareDatabase();
  const query = queryFrom(connection);
  try {
    await ensureHistoricalCatalogFixture(connection, UOM_DB);
    await connection.query("INSERT INTO admins (name, email, password, role) VALUES ('UOM Admin', 'uom@goldencreation.test', 'x', 'Super Admin')");
    const [adminRows] = await connection.query("SELECT id FROM admins LIMIT 1");
    const adminId = adminRows[0].id;
    await connection.query(
      `INSERT INTO products (sku, name, stock_quantity, reorder_level)
       VALUES ('53-PCS', 'PCS product', 10, 0),
              ('53-SET', 'SET product', 4, 0),
              ('53-BOX', 'BOX product', 24, 0),
              ('53-NONE', 'Unconfigured product', 7, 0)`
    );
    await ensureHistoricalInventoryFixtureSchema(connection, UOM_DB);
    const [products] = await connection.query("SELECT id, sku, stock_quantity FROM products ORDER BY id");
    const pcsProduct = products.find((row) => row.sku === "53-PCS");
    const setProduct = products.find((row) => row.sku === "53-SET");
    const boxProduct = products.find((row) => row.sku === "53-BOX");
    const noneProduct = products.find((row) => row.sku === "53-NONE");
    await seedHistoricalInventoryFixture(connection, {
      productId: pcsProduct.id,
      unconfiguredProductId: noneProduct.id,
      adminId,
      sku: "53-PCS",
    });
    await connection.query("DELETE FROM inventory_unit_aliases WHERE normalized_alias = 'pcs.'");
    await connection.query("UPDATE inventory_unit_master SET print_name = 'Pcs.' WHERE normalized_code = 'pcs'");
    const pcsUnitId = (await connection.query("SELECT id FROM inventory_unit_master WHERE normalized_code = 'pcs'"))[0][0].id;
    const boxUnitId = (await connection.query("SELECT id FROM inventory_unit_master WHERE normalized_code = 'box'"))[0][0].id;
    const setUnitId = await ensureUnit(connection, "SET", "SET", "set", adminId);
    const packUnitId = await ensureUnit(connection, "PACK", "PACK", "pack", adminId);
    const dozenUnitId = await ensureUnit(connection, "DOZEN", "Dozen", "dozen", adminId);
    await ensureAlias(connection, setUnitId, "SET", "set", adminId);
    await ensureAlias(connection, packUnitId, "PACK", "pack", adminId);
    await ensureAlias(connection, dozenUnitId, "Dozen", "dozen", adminId);
    await connection.query("DELETE FROM product_unit_conversions WHERE config_version_id = (SELECT active_unit_config_id FROM products WHERE id = ?)", [pcsProduct.id]);
    const pcsConfigId = (await connection.query("SELECT active_unit_config_id AS id FROM products WHERE id = ?", [pcsProduct.id]))[0][0].id;
    await connection.query(
      "INSERT INTO product_unit_conversions (config_version_id, unit_id, factor_to_base) VALUES (?, ?, 1.0000000000), (?, ?, 12.0000000000)",
      [pcsConfigId, pcsUnitId, pcsConfigId, boxUnitId]
    );
    await configureProduct(connection, {
      productId: setProduct.id,
      mainUnitId: setUnitId,
      baseUnitId: setUnitId,
      conversions: [{ unitId: setUnitId, factor: "1.0000000000" }],
      adminId,
    });
    await configureProduct(connection, {
      productId: boxProduct.id,
      mainUnitId: boxUnitId,
      baseUnitId: pcsUnitId,
      conversions: [
        { unitId: pcsUnitId, factor: "1.0000000000" },
        { unitId: boxUnitId, factor: "12.0000000000" },
      ],
      adminId,
    });
    await connection.query("DROP TABLE IF EXISTS inventory_stock_movements");
    await connection.query(`
      CREATE TABLE inventory_stock_movements (
        id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        location_id BIGINT NOT NULL,
        signed_base_quantity DECIMAL(20,6) NOT NULL,
        balance_after DECIMAL(20,6) NOT NULL,
        movement_type VARCHAR(40) NOT NULL,
        source_type VARCHAR(40) NOT NULL,
        source_reference VARCHAR(190) NOT NULL,
        source_line_id BIGINT NULL,
        effective_at DATETIME NOT NULL,
        original_quantity DECIMAL(20,6) NOT NULL,
        original_unit VARCHAR(80) NOT NULL,
        factor_to_base DECIMAL(28,10) NOT NULL,
        unit_config_version_id BIGINT NOT NULL,
        reversal_of_id BIGINT NULL,
        actor_id INT NULL,
        reason VARCHAR(500) NULL,
        posting_identity VARCHAR(160) NULL,
        UNIQUE KEY uq_inventory_stock_movement_posting_identity (posting_identity)
      )
    `);
    await connection.query(`
      CREATE TABLE IF NOT EXISTS product_stock_audit_logs (
        id INT AUTO_INCREMENT PRIMARY KEY,
        product_id INT NOT NULL,
        bucket VARCHAR(30) NOT NULL,
        previous_stock DECIMAL(20,6) NULL,
        new_stock DECIMAL(20,6) NULL,
        previous_reorder_level INT NULL,
        new_reorder_level INT NULL,
        adjustment_type VARCHAR(40) NULL,
        quantity_delta DECIMAL(20,6) NULL,
        reason VARCHAR(500) NULL,
        changed_by INT NULL,
        actor VARCHAR(160) NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
      )
    `);

    const pcsFactor = await loadVerifiedUnitFactor(query, { productId: pcsProduct.id, unit: "Pcs." });
    assert.equal(pcsFactor.ok, true);
    assert.equal(Number(pcsFactor.factor), 1);
    const pcsConverted = await convertDashboardQuantity(query, { productId: pcsProduct.id, quantity: 2, uom: "Pcs." });
    assert.equal(pcsConverted.quantity, 2);
    assert.equal(pcsConverted.unitConfigVersionId, pcsConfigId);

    await assert.rejects(
      () => convertDashboardQuantity(query, { productId: setProduct.id, quantity: 1, uom: "Pcs." }),
      /Verified UOM conversion is missing/
    );
    const setConverted = await convertDashboardQuantity(query, { productId: setProduct.id, quantity: 1, uom: "SET" });
    assert.equal(setConverted.quantity, 1);
    const boxConverted = await convertDashboardQuantity(query, { productId: boxProduct.id, quantity: 2, uom: "Box" });
    assert.equal(boxConverted.quantity, 24);
    assert.equal(boxConverted.factorToBase, 12);

    const missing = await readProductUomStatus(query, noneProduct.id);
    assert.equal(missing.blocked, true);
    assert.equal(missing.canConfirmIdentity, true);
    await assert.rejects(
      () => convertDashboardQuantity(query, { productId: noneProduct.id, quantity: 1, uom: "Pcs." }),
      /Verified UOM conversion is missing/
    );
    await assert.rejects(
      () => confirmProductBaseUnit(query, { productId: noneProduct.id, unitId: setUnitId, confirmed: false, reason: "count", actorId: adminId }),
      /Confirm the product stock unit/
    );
    const beforeStock = Number((await connection.query("SELECT stock_quantity FROM products WHERE id = ?", [noneProduct.id]))[0][0].stock_quantity);
    const confirmed = await confirmProductBaseUnit(query, {
      productId: noneProduct.id,
      unitId: setUnitId,
      confirmed: true,
      reason: "Physical stock is counted in SET",
      actorId: adminId,
    });
    assert.equal(confirmed.duplicate, false);
    assert.equal(confirmed.status.inventoryUom, "SET");
    assert.equal(confirmed.status.units[0].factorToBase, "1.0000000000");
    const afterStock = Number((await connection.query("SELECT stock_quantity FROM products WHERE id = ?", [noneProduct.id]))[0][0].stock_quantity);
    assert.equal(afterStock, beforeStock);
    const duplicate = await confirmProductBaseUnit(query, {
      productId: noneProduct.id,
      unitId: setUnitId,
      confirmed: true,
      reason: "Physical stock is counted in SET",
      actorId: adminId,
    });
    assert.equal(duplicate.duplicate, true);
    await assert.rejects(
      () => confirmProductBaseUnit(query, { productId: setProduct.id, unitId: pcsUnitId, confirmed: true, reason: "overwrite", actorId: adminId }),
      /already has a verified unit configuration/
    );
    const setAfterConfirm = await convertDashboardQuantity(query, { productId: noneProduct.id, quantity: 3, uom: "SET" });
    assert.equal(setAfterConfirm.quantity, 3);

    const written = await writePhysicalStock(query, {
      productId: pcsProduct.id,
      bucket: "shop",
      action: "add",
      quantity: 1.5,
      uom: "Pcs.",
      reason: "Verified PCS receipt",
      requestId: "step53-uom-001",
    });
    assert.equal(written.stockOnHand, 1.5);
    const again = await writePhysicalStock(query, {
      productId: pcsProduct.id,
      bucket: "shop",
      action: "add",
      quantity: 1.5,
      uom: "Pcs.",
      reason: "Verified PCS receipt",
      requestId: "step53-uom-001",
    });
    assert.equal(again.duplicate, true);
    assert.equal(again.stockOnHand, 1.5);
    const [movements] = await connection.query(
      "SELECT original_unit, factor_to_base, unit_config_version_id FROM inventory_stock_movements WHERE product_id = ?",
      [pcsProduct.id]
    );
    assert.equal(movements.length, 1);
    assert.equal(movements[0].original_unit, "Pcs.");
    assert.equal(Number(movements[0].factor_to_base), 1);
    assert.equal(Number(movements[0].unit_config_version_id), pcsConfigId);

    const edited = await writePhysicalStock(query, {
      productId: pcsProduct.id, bucket: "shop", action: "edit", stockOnHand: 2, uom: "BOX", reason: "Count in boxes", requestId: "step53-uom-002",
    });
    assert.equal(edited.stockOnHand, 24);
    const removed = await writePhysicalStock(query, {
      productId: pcsProduct.id, bucket: "shop", action: "remove", quantity: 0.5, uom: "BOX", reason: "Half box removed", requestId: "step53-uom-003",
    });
    assert.equal(removed.stockOnHand, 18);
    const [audit] = await connection.query("SELECT reason FROM product_stock_audit_logs WHERE product_id = ? ORDER BY id", [pcsProduct.id]);
    assert.deepEqual(audit.map((row) => row.reason), ["Verified PCS receipt", "Count in boxes", "Half box removed"]);

    const unitIds = {};
    for (const code of ["PCS", "SET", "PKT", "GRO", "BOX", "PACK"]) {
      unitIds[code] = await ensureUnit(connection, code, code, code.toLowerCase(), adminId);
      await connection.query("INSERT INTO products (sku, name, stock_quantity, reorder_level) VALUES (?, ?, 5, 0)", [`53-BULK-${code}`, `${code} bulk`]);
    }
    const missingList = await listMissingProductUom(query, { q: "53-BULK-" });
    assert.equal(missingList.historical, true);
    assert.equal(missingList.total, 6);
    const items = missingList.products.map((row) => ({ productId: row.id, unitId: unitIds[row.sku.replace("53-BULK-", "")] }));
    await assert.rejects(() => confirmProductBaseUnitsBulk(query, { items, reason: "Verified count units" }), /Confirm that each/);
    await assert.rejects(
      () => confirmProductBaseUnitsBulk(query, { items: [{ productId: items[0].productId }], confirmed: true, reason: "Verified count units" }),
      /Select the verified stock unit/
    );
    await connection.beginTransaction();
    await assert.rejects(
      () => confirmProductBaseUnitsBulk(query, { items: [...items, { productId: setProduct.id, unitId: pcsUnitId }], confirmed: true, reason: "Verified count units", actorId: adminId }),
      /already has a verified unit configuration/
    );
    await connection.rollback();
    assert.equal((await listMissingProductUom(query, { q: "53-BULK-" })).total, 6);
    await connection.beginTransaction();
    const bulk = await confirmProductBaseUnitsBulk(query, { items, confirmed: true, reason: "Verified count units", actorId: adminId });
    await connection.commit();
    assert.equal(bulk.confirmed, 6);
    const replay = await confirmProductBaseUnitsBulk(query, { items, confirmed: true, reason: "Verified count units", actorId: adminId });
    assert.equal(replay.duplicates, 6);
    const summaries = await readProductUomSummaries(query, items.map((item) => item.productId));
    for (const row of missingList.products) {
      const code = row.sku.replace("53-BULK-", "");
      const summary = summaries.get(row.id);
      assert.equal(summary.ready, true);
      assert.equal(summary.units[0].unitId, Number(unitIds[code]));
      const converted = await convertDashboardQuantity(query, { productId: row.id, quantity: 1.25, uom: summary.inventoryUom });
      assert.equal(converted.quantity, 1.25);
      const fallback = await convertDashboardQuantity(query, { productId: row.id, quantity: 1 });
      assert.equal(fallback.quantity, 1);
    }

    const unitConfig = await loadUnitConfigContext(query);
    const identity = `p${boxProduct.id}:v0:53-BOX`;
    const transfer = simulateTransfer({
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      lines: [{ itemCode: "53-BOX", catalogIdentity: identity, productId: boxProduct.id, quantity: "1", uom: "BOX" }],
    }, {
      catalog: [{ catalogIdentity: identity, itemCode: "53-BOX", productId: boxProduct.id, variantId: null }],
      unitConfig,
      sourceQtyByIdentity: new Map([[identity, 30]]),
      destinationQtyByIdentity: new Map([[identity, 0]]),
    });
    assert.equal(transfer.blocked, false, JSON.stringify(transfer.lines[0].errors));
    assert.equal(Number(transfer.lines[0].inventoryQuantity), 12);
    assert.equal(compactUnitAlias(transfer.lines[0].conversion.inventoryUom), "pcs");
    const pkt = missingList.products.find((row) => row.sku === "53-BULK-PKT");
    const pktIdentity = `p${pkt.id}:v0:53-BULK-PKT`;
    const pktTransfer = simulateTransfer({
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      lines: [{ itemCode: "53-BULK-PKT", catalogIdentity: pktIdentity, productId: pkt.id, quantity: "2", uom: "PKT" }],
    }, {
      catalog: [{ catalogIdentity: pktIdentity, itemCode: "53-BULK-PKT", productId: pkt.id, variantId: null }],
      unitConfig,
      sourceQtyByIdentity: new Map([[pktIdentity, 5]]),
      destinationQtyByIdentity: new Map([[pktIdentity, 0]]),
    });
    assert.equal(pktTransfer.blocked, false, JSON.stringify(pktTransfer.lines[0].errors));
    assert.equal(pktTransfer.lines[0].conversion.inventoryUom, "PKT");
  } finally {
    await connection.end();
    const port = Number(process.env.DB_PORT);
    const admin = await mysql.createConnection({
      allowPublicKeyRetrieval: true,
      host: process.env.DB_HOST || "127.0.0.1",
      port,
      user: "root",
      password: await rootPassword(port),
    });
    await admin.query(`DROP DATABASE IF EXISTS \`${UOM_DB}\``);
    await admin.end();
  }
});
