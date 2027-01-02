import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import mysql from "mysql2/promise";
import { refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { applyStep49f4IsolatedMigration } from "../scripts/step49f4-apply-isolated-migration.js";
import {
  seedStep49f4ProductionSchemaReplica,
  STEP49F4_BOX_SKU,
  STEP49F4_SKU,
} from "../scripts/step49f4-production-schema-fixture.js";
import { inspectMovementIdempotency } from "../services/inventory-q5-compat.js";
import { postingSchemaReady, readCombinedStock } from "../services/inventory-posting-engine.js";
import {
  postApprovedCounts,
  postInventoryAdjustment,
  postManualTransactions,
  postStockTransfer,
} from "../services/inventory-posting.service.js";
import { listDurableInventoryLedger } from "../services/inventory-ledger.service.js";
import { loadVerifiedConversion, loadVerifiedUnitFactor } from "../services/inventory-uom-conversion.service.js";
import { POSTING_GATES } from "../services/inventory-posting-engine.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH, override: true });

function isolatedReady() {
  try {
    refuseInventorySchemaTarget(process.env.DB_NAME);
    return ["127.0.0.1", "localhost"].includes(String(process.env.DB_HOST || ""))
      && [3308, 3312].includes(Number(process.env.DB_PORT))
      && process.env.DB_NAME === "gc_49f4_itest";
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
    multipleStatements: true,
  });
}

function queryFrom(conn) {
  return async (sql, values = []) => {
    const [rows] = await conn.query(sql, values);
    return rows;
  };
}

test("STEP49-F4 production schema compatibility", { skip: !isolatedReady() }, async () => {
  process.env.GC_ISOLATED_TEST = "true";
  if (!process.env.DOTENV_CONFIG_PATH) {
    const { ensureIsolatedInventoryEnvFile } = await import("./isolated-admin-api-runtime.js");
    process.env.DOTENV_CONFIG_PATH = ensureIsolatedInventoryEnvFile();
  }
  const conn = await connection();
  const query = queryFrom(conn);
  try {
    const seed = await seedStep49f4ProductionSchemaReplica(conn, process.env.DB_NAME);
    const approver = {
      id: seed.adminId,
      role: "Super Admin",
      permissions: ["dashboard", "inventory", "inventory_approve"],
      name: "STEP49F4 Approver",
    };

    const [orderLedger] = await conn.query(
      "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_order_movements'"
    );
    const [verifiedUom] = await conn.query(
      "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_verified_uom_conversions'"
    );
    assert.equal(Number(orderLedger[0].n), 0);
    assert.equal(Number(verifiedUom[0].n), 0);

    const [stockType] = await conn.query(
      "SELECT COLUMN_TYPE AS column_type FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'product_stock_counts' AND COLUMN_NAME = 'stock_on_hand'"
    );
    assert.match(String(stockType[0].column_type).toLowerCase(), /^decimal\(20,6\)$/);

    const [identityColumn] = await conn.query(
      "SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_stock_movements' AND COLUMN_NAME = 'posting_identity'"
    );
    if (Number(identityColumn[0].n) > 0) {
      const [identityIndex] = await conn.query(
        "SELECT COUNT(*) AS n FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_stock_movements' AND INDEX_NAME = 'uq_inventory_stock_movement_posting_identity'"
      );
      if (Number(identityIndex[0].n) > 0) {
        await conn.query("ALTER TABLE inventory_stock_movements DROP INDEX uq_inventory_stock_movement_posting_identity");
      }
      await conn.query("ALTER TABLE inventory_stock_movements DROP COLUMN posting_identity");
    }
    const beforeReady = await postingSchemaReady(query);
    assert.equal(beforeReady.ok, false);
    assert.equal(beforeReady.reason, "missing_posting_identity");

    await applyStep49f4IsolatedMigration(conn, process.env.DB_NAME);
    await applyStep49f4IsolatedMigration(conn, process.env.DB_NAME);
    const ready = await postingSchemaReady(query);
    assert.equal(ready.ok, true, ready.reason);
    assert.equal(ready.ledgerMode, "historical_stock_movements");

    const idempotency = await inspectMovementIdempotency(query);
    assert.equal(idempotency.nullableUniqueUnsafe, true);
    assert.equal(idempotency.relyOnNullableUnique, false);

    const stamp = `${process.env.DB_PORT}-${Date.now()}`;
    const nullProbeRef = `F4-NULL-UNIQUE-${stamp}`.slice(0, 40);
    const [websiteBefore] = await conn.query("SELECT stock_quantity FROM products WHERE id = ?", [seed.productId]);
    await conn.query(
      `INSERT INTO inventory_stock_movements
        (product_id, location_id, signed_base_quantity, balance_after, movement_type, source_type, source_reference,
         source_line_id, effective_at, original_quantity, original_unit, factor_to_base, unit_config_version_id, reason)
       VALUES (?, ?, 0.000000, 10.500000, 'historical_import', 'busy_voucher', ?,
               NULL, NOW(), 0.000000, 'Pcs.', 1.0000000000, ?, 'nullable unique probe')`,
      [seed.productId, seed.shopLocationId, nullProbeRef, seed.configId]
    );
    await conn.query(
      `INSERT INTO inventory_stock_movements
        (product_id, location_id, signed_base_quantity, balance_after, movement_type, source_type, source_reference,
         source_line_id, effective_at, original_quantity, original_unit, factor_to_base, unit_config_version_id, reason)
       VALUES (?, ?, 0.000000, 10.500000, 'historical_import', 'busy_voucher', ?,
               NULL, NOW(), 0.000000, 'Pcs.', 1.0000000000, ?, 'nullable unique probe duplicate')`,
      [seed.productId, seed.shopLocationId, nullProbeRef, seed.configId]
    );
    const [nullDupes] = await conn.query(
      "SELECT COUNT(*) AS n FROM inventory_stock_movements WHERE source_reference = ? AND source_line_id IS NULL",
      [nullProbeRef]
    );
    assert.equal(Number(nullDupes[0].n), 2);

    const purchase = await postManualTransactions(query, {
      importType: "purchase",
      clientRequestId: `f4-purchase-${stamp}`,
      lines: [{
        productId: seed.productId,
        itemCode: STEP49F4_SKU,
        voucherNo: `P-49F4-${stamp}`,
        voucherLineId: "1",
        quantity: "1.250000",
        uom: "Pcs.",
        verifiedUom: "Pcs.",
        bucket: "warehouse",
      }],
    }, approver);
    assert.equal(purchase.posted, true);
    const afterPurchase = await readCombinedStock(query, { productId: seed.productId });
    assert.equal(afterPurchase.warehouse, 21.5);

    const replay = await postManualTransactions(query, {
      importType: "purchase",
      clientRequestId: `f4-purchase-${stamp}`,
      lines: [{
        productId: seed.productId,
        itemCode: STEP49F4_SKU,
        voucherNo: `P-49F4-${stamp}`,
        voucherLineId: "1",
        quantity: "1.250000",
        uom: "Pcs.",
        verifiedUom: "Pcs.",
        bucket: "warehouse",
      }],
    }, approver);
    assert.equal(replay.idempotentReplay, true);

    const boxFactor = await loadVerifiedConversion(query, {
      productId: seed.boxProductId,
      fromUom: "BOX",
      toUom: "Pcs.",
    });
    assert.equal(boxFactor.ok, true);
    assert.equal(Number(boxFactor.factor), 12);
    assert.equal(boxFactor.assumedFactorOne, false);
    const unitFactor = await loadVerifiedUnitFactor(query, { productId: seed.boxProductId, unit: "BOX" });
    assert.equal(Number(unitFactor.factor), 12);

    const boxPurchase = await postManualTransactions(query, {
      importType: "purchase",
      clientRequestId: `f4-box-${stamp}`,
      lines: [{
        productId: seed.boxProductId,
        itemCode: STEP49F4_BOX_SKU,
        voucherNo: `P-49F4-BOX-${stamp}`,
        voucherLineId: "1",
        quantity: "2",
        uom: "BOX",
        verifiedUom: "Pcs.",
        bucket: "warehouse",
      }],
    }, approver);
    assert.equal(boxPurchase.posted, true);
    const afterBox = await readCombinedStock(query, { productId: seed.boxProductId });
    assert.equal(afterBox.warehouse, 32);

    await assert.rejects(
      () => postManualTransactions(query, {
        importType: "purchase",
        clientRequestId: `f4-variant-${stamp}`,
        lines: [{
          productId: seed.productId,
          variantId: 99,
          itemCode: STEP49F4_SKU,
          voucherNo: `P-49F4-VAR-${stamp}`,
          voucherLineId: "1",
          quantity: "1",
          uom: "Pcs.",
          verifiedUom: "Pcs.",
        }],
      }, approver),
      /Variant-level posting is blocked/
    );

    const transfer = await postStockTransfer(query, {
      clientRequestId: `f4-xfer-${stamp}`,
      sourceBucket: "warehouse",
      destinationBucket: "shop",
      lines: [{
        productId: seed.productId,
        itemCode: STEP49F4_SKU,
        quantity: "1.250000",
        uom: "Pcs.",
        verifiedUom: "Pcs.",
      }],
    }, approver);
    assert.equal(transfer.posted, true);
    assert.equal(transfer.companyStockConserved, true);

    const count = await postApprovedCounts(query, {
      bucket: "shop",
      sessionRef: `F4-CNT-${stamp}`,
      lines: [{
        productId: seed.productId,
        itemCode: STEP49F4_SKU,
        newCount: "10.750000",
        uom: "Pcs.",
        verifiedUom: "Pcs.",
      }],
    }, approver);
    assert.equal(count.posted, true);

    const [historicalMovement] = await conn.query(
      "SELECT signed_base_quantity, reason, posting_identity FROM inventory_stock_movements WHERE id = ?",
      [seed.historicalMovementId]
    );
    assert.equal(Number(historicalMovement[0].signed_base_quantity), 1.25);
    assert.equal(historicalMovement[0].reason, "Preserved historical movement");
    assert.equal(historicalMovement[0].posting_identity, null);

    const [physical] = await conn.query(
      "SELECT counted_quantity, movement_id FROM inventory_physical_counts WHERE movement_id = ?",
      [seed.historicalMovementId]
    );
    assert.equal(Number(physical[0].counted_quantity), 10.5);
    const [transferLine] = await conn.query(
      "SELECT entered_quantity, factor_to_base FROM inventory_transfer_lines WHERE transfer_id = ?",
      [seed.transferId]
    );
    assert.equal(Number(transferLine[0].factor_to_base), 12);

    const [posted] = await conn.query(
      `SELECT posting_identity, factor_to_base, original_unit, source_line_id, signed_base_quantity
         FROM inventory_stock_movements
        WHERE posting_identity IS NOT NULL
        ORDER BY id DESC`
    );
    assert.ok(posted.length >= 4);
    assert.equal(posted.every((row) => row.source_line_id == null), true);
    assert.equal(posted.every((row) => Number(row.factor_to_base) > 0), true);

    const identities = posted.map((row) => row.posting_identity);
    assert.equal(new Set(identities).size, identities.length);

    const [orderStillAbsent] = await conn.query(
      "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'inventory_order_movements'"
    );
    assert.equal(Number(orderStillAbsent[0].n), 0);

    const [websiteAfter] = await conn.query("SELECT stock_quantity FROM products WHERE id = ?", [seed.productId]);
    assert.equal(Number(websiteAfter[0].stock_quantity), Number(websiteBefore[0].stock_quantity));

    const ledger = await listDurableInventoryLedger(query, { sku: STEP49F4_SKU });
    assert.equal(ledger.ledgerSource, "inventory_stock_movements");
    assert.equal(ledger.fabricatedTransactions, false);
    assert.equal(ledger.websiteSyncExecutionEnabled, false);
    assert.equal(POSTING_GATES.productionPostingEnabled, false);
    assert.equal(POSTING_GATES.assumedFactorOne, false);

    await assert.rejects(
      () => postInventoryAdjustment(query, {
        clientRequestId: `f4-neg-${stamp}`,
        lines: [{
          productId: seed.productId,
          itemCode: STEP49F4_SKU,
          quantity: "9999",
          uom: "Pcs.",
          verifiedUom: "Pcs.",
          bucket: "shop",
          reason: "damaged",
        }],
      }, approver),
      /negative physical stock/
    );
  } finally {
    await conn.end();
  }
});
