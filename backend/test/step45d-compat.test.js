import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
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
  allocateBtcResolution,
  approveInventoryAdjustment,
  approveStockTransfer,
  confirmBtcResolutionPosting,
  dispatchStockTransfer,
  cancelStockTransfer,
  listBtcResolutionCases,
  matchBtcSalesVouchers,
  previewStockTransfer,
  receiveStockTransfer,
  resolveBtcResolutionCase,
  reverseInventoryAdjustment,
  saveInventoryAdjustmentDraft,
  saveStockTransferDraft,
  simulateStockTransferExecution,
  stageMovementSheetSync,
  submitInventoryAdjustment,
  submitStockTransfer,
} from "../services/inventory-movement-workflow.service.js";
import { withInventoryWorkflowLock } from "../services/busy-correction-approval.service.js";
import { saveTransferDraft, completeTransfer } from "../services/stock-transfer.service.js";
import { prepareAdjustments } from "../services/busy-adjustment.service.js";
import { openBtcCases } from "../services/btc-reconciliation.service.js";
import { SHEET_WORKSHEETS } from "../services/google-sheets-worksheets.js";

const STEP45_DB = "gc_45d_itest";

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

async function seedApprovedCount(connection, { adminId, bucket, identity, qty, ref }) {
  await connection.query(
    `INSERT INTO inventory_sheet_sync_history
      (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
     VALUES (?, 'count-workflow', ?, 1, 1, 0, 0, 'count_approved', 1, ?, ?)`,
    [ref, bucket === "warehouse" ? "warehouse_physical" : "shop_physical", adminId, JSON.stringify({ bucket })]
  );
  await connection.query(
    `INSERT INTO inventory_sheet_count_staging
      (staging_ref, bucket, item_code, counted_qty, inventory_uom, row_hash, status, actor_id)
     VALUES (?, ?, ?, ?, 'Pcs.', ?, 'approved', ?)`,
    [ref, bucket, identity, qty, "a".repeat(64), adminId]
  );
}

test("STEP45-D movements stay evidence-only on historical MySQL and MariaDB schema", { timeout: 180000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const connection = await prepareDatabase();
  const query = queryFrom(connection);
  try {
    await ensureHistoricalCatalogFixture(connection, STEP45_DB);
    await connection.query("INSERT INTO admins (name, email, password, role) VALUES ('STEP45D Admin', 'step45d@goldencreation.test', 'x', 'Super Admin')");
    const [adminRows] = await connection.query("SELECT id FROM admins LIMIT 1");
    const admin = { id: adminRows[0].id, role: "Super Admin" };
    const staff = { id: adminRows[0].id, role: "Staff", permissions: ["inventory"] };
    await connection.query(
      "INSERT INTO products (sku, name, image, stock_quantity, inventory_imported) VALUES ('45D-SAFE', 'Safe item', '', 9.000000, 0)"
    );
    const [products] = await connection.query("SELECT id, sku, stock_quantity FROM products WHERE sku = '45D-SAFE'");
    const product = products[0];
    const identity = `p${product.id}:v0:45D-SAFE`;
    await ensureHistoricalInventoryFixtureSchema(connection, STEP45_DB);
    await seedHistoricalInventoryFixture(connection, { productId: product.id, adminId: admin.id, sku: "45D-SAFE" });
    const detection = await detectInventorySchema(query);
    assert.equal(detection.kind, SCHEMA_KIND.HISTORICAL, detection.issues?.join("; "));
    await ensureInventorySheetPersistenceSchema(connection);
    await seedApprovedCount(connection, { adminId: admin.id, bucket: "shop", identity, qty: 8, ref: "CNT-45DSHOP000000000000000000000000" });
    await seedApprovedCount(connection, { adminId: admin.id, bucket: "warehouse", identity, qty: 2, ref: "CNT-45DWH0000000000000000000000000" });
    await connection.query(
      `INSERT INTO inventory_sheet_row_versions
        (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
       VALUES ('authorized', 'quarantine_exclusion', 'p999:v0:QUAR-45D', 1, ?, ?)`,
      ["b".repeat(64), JSON.stringify({ itemCode: "QUAR-45D", approvedMapping: false, operationalEligible: false })]
    );

    const preview = await previewStockTransfer(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      lines: [{ itemCode: "45D-SAFE", catalogIdentity: identity, productId: product.id, quantity: "3", uom: "Pcs." }],
    });
    assert.equal(preview.blocked, false, preview.errors?.join("; ") || preview.lines?.[0]?.errors?.join("; "));
    assert.equal(preview.companyStockConserved, true);
    assert.equal(preview.operationalStockChanged, false);

    await assert.rejects(() => previewStockTransfer(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      lines: [{ itemCode: "45D-SAFE", catalogIdentity: identity, productId: product.id, quantity: "20", uom: "Pcs." }],
    }).then((blocked) => {
      if (blocked.blocked) throw Object.assign(new Error(blocked.lines[0].errors[0]), { status: 422 });
      return blocked;
    }), /negative source stock/);

    const draft = await saveStockTransferDraft(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      transferDate: "2026-12-22",
      clientRequestId: "45d-transfer-1",
      lines: [{ itemCode: "45D-SAFE", catalogIdentity: identity, productId: product.id, quantity: "3", uom: "Pcs." }],
    }, admin);
    assert.equal(draft.transfer.status, "draft");
    await assert.rejects(() => saveStockTransferDraft(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      transferDate: "2026-12-22",
      clientRequestId: "45d-transfer-1",
      lines: [{ itemCode: "45D-SAFE", catalogIdentity: identity, productId: product.id, quantity: "3", uom: "Pcs." }],
    }, admin), /already staged/);
    const genuineRepeat = await saveStockTransferDraft(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      transferDate: "2026-12-22",
      clientRequestId: "45d-transfer-2",
      lines: [{ itemCode: "45D-SAFE", catalogIdentity: identity, productId: product.id, quantity: "3", uom: "Pcs." }],
    }, admin);
    assert.equal(genuineRepeat.transfer.status, "draft");
    assert.notEqual(genuineRepeat.transfer.id, draft.transfer.id);
    await cancelStockTransfer(query, genuineRepeat.transfer.id, admin, "release genuine repeat reservation");

    await submitStockTransfer(query, draft.transfer.id, admin);
    const concurrent = await Promise.allSettled([
      approveStockTransfer(query, draft.transfer.id, admin),
      approveStockTransfer(query, draft.transfer.id, admin),
    ]);
    assert.equal(concurrent.filter((item) => item.status === "fulfilled").length, 1);
    await dispatchStockTransfer(query, draft.transfer.id, admin);
    const received = await receiveStockTransfer(query, draft.transfer.id, admin, [{ itemCode: "45D-SAFE", receivedQuantity: "2" }]);
    assert.equal(received.transfer.status, "received");
    assert.equal(received.transfer.discrepancyReported, true);
    const simulation = await simulateStockTransferExecution(query, draft.transfer.id);
    assert.equal(simulation.executionEnabled, false);
    assert.equal(simulation.operationalStockChanged, false);

    await assert.rejects(() => approveInventoryAdjustment(query, 1, staff), /requires Super Admin|not found|Adjustment/);

    const adjustment = await saveInventoryAdjustmentDraft(query, {
      itemCode: "45D-SAFE",
      catalogIdentity: identity,
      productId: product.id,
      quantity: "1",
      uom: "Pcs.",
      reason: "damaged",
      evidence: "photo-45d",
      adjustmentDate: "2026-12-22",
    }, admin);
    await submitInventoryAdjustment(query, adjustment.adjustment.id, admin);
    const approvedAdj = await approveInventoryAdjustment(query, adjustment.adjustment.id, admin);
    assert.equal(approvedAdj.adjustment.status, "approved");
    const reversed = await reverseInventoryAdjustment(query, adjustment.adjustment.id, admin, "count restored");
    assert.equal(reversed.adjustment.status, "reversed");
    const restaged = await saveInventoryAdjustmentDraft(query, {
      itemCode: "45D-SAFE",
      catalogIdentity: identity,
      productId: product.id,
      quantity: "1",
      uom: "Pcs.",
      reason: "damaged",
      evidence: "photo-45d",
      adjustmentDate: "2026-12-22",
    }, admin);
    assert.equal(restaged.adjustment.status, "draft");
    assert.notEqual(restaged.adjustment.batchRef, adjustment.adjustment.batchRef);

    await connection.query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES ('BTC-45DCASE000000000000000000000000', 'count-reconciliation', 'btc', 1, 1, 0, 0, 'btc_prepared', 1, ?, ?)`,
      [admin.id, JSON.stringify({
        caseRef: "BTC-45DCASE000000000000000000000000",
        itemCode: "45D-SAFE",
        catalogIdentity: identity,
        difference: 4,
        remainingQuantity: 4,
        category: "shortage",
        status: "prepared",
        allocations: [],
        postingEnabled: false,
      })]
    );
    const [btcRows] = await connection.query("SELECT id FROM inventory_sheet_sync_history WHERE sync_ref = 'BTC-45DCASE000000000000000000000000'");
    const partial = await allocateBtcResolution(query, btcRows[0].id, admin, [{ reasonCategory: "bill_to_cut", quantity: 2, remarks: "partial" }]);
    assert.equal(partial.resolutionStatus, "allocated");
    const complete = await allocateBtcResolution(query, btcRows[0].id, admin, [{ reasonCategory: "damaged", quantity: 2, remarks: "complete remaining" }]);
    assert.equal(complete.resolutionStatus, "awaiting_busy_posting");
    await connection.query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES ('BIT-45DSALES0000000000000000000000', 'busy-sales', 'busy_sales_register_txn', 1, 1, 0, 0, 'txn_batch_approved', 1, ?, ?)`,
      [admin.id, JSON.stringify({ importType: "sales", approved: true })]
    );
    await connection.query(
      `INSERT INTO inventory_sheet_row_versions
        (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
       VALUES ('BIT-45DSALES0000000000000000000000', 'busy_sales_register_txn', 'S-45D|11', 1, ?, ?)`,
      ["c".repeat(64), JSON.stringify({
        importType: "sales",
        transactionType: "sale",
        itemCode: "45D-SAFE",
        productId: product.id,
        quantity: "2",
        uom: "Pcs.",
        conversion: { ok: true, assumedFactorOne: false, inventoryQuantity: "2.000000", inventoryUom: "Pcs." },
        voucherIdentity: "S-45D",
        voucherLineId: "11",
        stableVoucherLineIdentity: "S-45D|11",
        status: "eligible",
        stockImpactPreview: "-2.000000",
      })]
    );
    const matched = await matchBtcSalesVouchers(query, btcRows[0].id, admin);
    assert.equal(matched.salesMatch.duplicateDeductionPrevented, true);
    assert.equal(matched.salesMatch.matches.some((row) => row.status === "matched"), true);
    assert.equal(matched.busyStockChanged, false);
    const rematch = await matchBtcSalesVouchers(query, btcRows[0].id, admin);
    assert.equal(rematch.salesMatch.matches.some((row) => row.status === "already_matched"), true);
    assert.equal(rematch.remainingQuantity, matched.remainingQuantity);
    await assert.rejects(() => resolveBtcResolutionCase(query, btcRows[0].id, admin), /verified confirmation/);
    await assert.rejects(() => confirmBtcResolutionPosting(query, btcRows[0].id, admin, {}), /Authoritative BUSY evidence/);
    await confirmBtcResolutionPosting(query, btcRows[0].id, admin, { reference: "BUSY-SNAP-45D" });
    const resolved = await resolveBtcResolutionCase(query, btcRows[0].id, admin);
    assert.equal(resolved.resolutionStatus, "resolved");
    assert.equal(resolved.busyStockChanged, false);

    const [stock] = await connection.query("SELECT stock_quantity FROM products WHERE id = ?", [product.id]);
    assert.equal(Number(stock[0].stock_quantity), 9);
  } finally {
    await connection.end();
  }
});

test("STEP45-D1 safety closes reservation, lock, BTC voucher and namespace gaps", { timeout: 180000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const connection = await prepareDatabase();
  const query = queryFrom(connection);
  try {
    await ensureHistoricalCatalogFixture(connection, STEP45_DB);
    await connection.query("INSERT INTO admins (name, email, password, role) VALUES ('STEP45D1 Admin', 'step45d1@goldencreation.test', 'x', 'Super Admin')");
    const [adminRows] = await connection.query("SELECT id FROM admins LIMIT 1");
    const admin = { id: adminRows[0].id, role: "Super Admin" };
    await connection.query(
      "INSERT INTO products (sku, name, image, stock_quantity, inventory_imported) VALUES ('45D-SAFE', 'Safe item', '', 9.000000, 0)"
    );
    const [products] = await connection.query("SELECT id, sku, stock_quantity FROM products WHERE sku = '45D-SAFE'");
    const product = products[0];
    const identity = `p${product.id}:v0:45D-SAFE`;
    await ensureHistoricalInventoryFixtureSchema(connection, STEP45_DB);
    await seedHistoricalInventoryFixture(connection, { productId: product.id, adminId: admin.id, sku: "45D-SAFE" });
    await ensureInventorySheetPersistenceSchema(connection);
    await seedApprovedCount(connection, { adminId: admin.id, bucket: "shop", identity, qty: 8, ref: "CNT-45D1SHOP00000000000000000000000" });
    await seedApprovedCount(connection, { adminId: admin.id, bucket: "warehouse", identity, qty: 2, ref: "CNT-45D1WH000000000000000000000000" });

    const first = await saveStockTransferDraft(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      transferDate: "2026-12-22",
      lines: [{ itemCode: "45D-SAFE", catalogIdentity: identity, productId: product.id, quantity: "5", uom: "Pcs." }],
    }, admin);
    const overlap = await previewStockTransfer(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      lines: [{ itemCode: "45D-SAFE", catalogIdentity: identity, productId: product.id, quantity: "4", uom: "Pcs." }],
    });
    assert.equal(overlap.blocked, true);
    assert.match(overlap.lines[0].errors.join(" "), /overcommit reserved source stock/);
    await assert.rejects(() => saveStockTransferDraft(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      transferDate: "2026-12-23",
      lines: [{ itemCode: "45D-SAFE", catalogIdentity: identity, productId: product.id, quantity: "4", uom: "Pcs." }],
    }, admin), /overcommit reserved source stock/);
    await submitStockTransfer(query, first.transfer.id, admin);
    await assert.rejects(() => receiveStockTransfer(query, first.transfer.id, admin, [{ itemCode: "45D-SAFE", receivedQuantity: "5" }]), /in-transit|Only in-transit/);
    await cancelStockTransfer(query, first.transfer.id, admin, "release reservation");
    const afterCancel = await previewStockTransfer(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      lines: [{ itemCode: "45D-SAFE", catalogIdentity: identity, productId: product.id, quantity: "4", uom: "Pcs." }],
    });
    assert.equal(afterCancel.blocked, false, afterCancel.lines?.[0]?.errors?.join("; "));

    const now = new Date().toISOString();
    await connection.query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES ('XFER-MUTATE-LOCK', 'owner-active', 'workflow_lock', 0, 0, 0, 0, 'workflow_lock', 1, NULL, ?)`,
      [JSON.stringify({ kind: "workflow_lock", lockRef: "XFER-MUTATE-LOCK", ownerToken: "owner-active", heartbeatAt: now })]
    );
    await connection.query("UPDATE inventory_sheet_sync_history SET created_at = DATE_SUB(NOW(), INTERVAL 120 SECOND) WHERE sync_ref = 'XFER-MUTATE-LOCK'");
    await assert.rejects(() => saveStockTransferDraft(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      transferDate: "2026-12-24",
      lines: [{ itemCode: "45D-SAFE", catalogIdentity: identity, productId: product.id, quantity: "1", uom: "Pcs." }],
    }, admin), /already running/);
    await connection.query(
      "UPDATE inventory_sheet_sync_history SET error_json = ? WHERE sync_ref = 'XFER-MUTATE-LOCK'",
      [JSON.stringify({
        kind: "workflow_lock",
        lockRef: "XFER-MUTATE-LOCK",
        ownerToken: "owner-active",
        heartbeatAt: new Date(Date.now() - 120000).toISOString(),
      })]
    );
    const recovered = await saveStockTransferDraft(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      transferDate: "2026-12-24",
      lines: [{ itemCode: "45D-SAFE", catalogIdentity: identity, productId: product.id, quantity: "1", uom: "Pcs." }],
    }, admin);
    assert.equal(recovered.transfer.status, "draft");
    const [lockLeft] = await connection.query("SELECT id FROM inventory_sheet_sync_history WHERE sync_ref = 'XFER-MUTATE-LOCK'");
    assert.equal(lockLeft.length, 0);

    await withInventoryWorkflowLock(query, "D1-OWNER-LOCK", async () => {
      await connection.query(
        "UPDATE inventory_sheet_sync_history SET spreadsheet_id = 'successor-owner', error_json = ? WHERE sync_ref = 'D1-OWNER-LOCK'",
        [JSON.stringify({ kind: "workflow_lock", ownerToken: "successor-owner", heartbeatAt: new Date().toISOString() })]
      );
    });
    const [successor] = await connection.query("SELECT spreadsheet_id FROM inventory_sheet_sync_history WHERE sync_ref = 'D1-OWNER-LOCK'");
    assert.equal(successor[0].spreadsheet_id, "successor-owner");
    await connection.query("DELETE FROM inventory_sheet_sync_history WHERE sync_ref = 'D1-OWNER-LOCK'");

    await connection.query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES ('BVS-45D1SNAP000000000000000000000', 'busy-snapshot', 'busy_verified_snapshot', 1, 1, 0, 0, 'busy_snapshot_approved', 1, ?, ?)`,
      [admin.id, JSON.stringify({ snapshotDate: "2026-12-19", coverage: "full" })]
    );
    const stale = await previewStockTransfer(query, {
      sourceBucket: "shop",
      destinationBucket: "warehouse",
      lines: [{ itemCode: "45D-SAFE", catalogIdentity: identity, productId: product.id, quantity: "1", uom: "Pcs." }],
    });
    assert.equal(stale.blocked, true);
    assert.match(stale.lines[0].errors.join(" "), /cutoff is incompatible/);
    await connection.query("DELETE FROM inventory_sheet_sync_history WHERE sync_ref = 'BVS-45D1SNAP000000000000000000000'");

    await connection.query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES ('BTC-45D1CASEA00000000000000000000', 'count-reconciliation', 'btc', 1, 1, 0, 0, 'btc_prepared', 1, ?, ?),
              ('BTC-45D1CASEB00000000000000000000', 'count-reconciliation', 'btc', 1, 1, 0, 0, 'btc_prepared', 1, ?, ?)`,
      [
        admin.id, JSON.stringify({ caseRef: "BTC-45D1CASEA", itemCode: "45D-SAFE", catalogIdentity: identity, productId: product.id, difference: 4, remainingQuantity: 4, allocations: [] }),
        admin.id, JSON.stringify({ caseRef: "BTC-45D1CASEB", itemCode: "45D-SAFE", catalogIdentity: identity, productId: product.id, difference: 4, remainingQuantity: 4, allocations: [] }),
      ]
    );
    const [caseRows] = await connection.query("SELECT id, sync_ref FROM inventory_sheet_sync_history WHERE sync_ref IN ('BTC-45D1CASEA00000000000000000000', 'BTC-45D1CASEB00000000000000000000') ORDER BY sync_ref");
    await connection.query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES ('BIT-45D1SALES00000000000000000000', 'busy-sales', 'busy_sales_register_txn', 1, 1, 0, 0, 'txn_batch_approved', 1, ?, ?)`,
      [admin.id, JSON.stringify({ importType: "sales" })]
    );
    await connection.query(
      `INSERT INTO inventory_sheet_row_versions
        (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
       VALUES ('BIT-45D1SALES00000000000000000000', 'busy_sales_register_txn', 'S-45D1|11', 1, ?, ?)`,
      ["d".repeat(64), JSON.stringify({
        importType: "sales",
        transactionType: "sale",
        itemCode: "45D-SAFE",
        productId: product.id,
        quantity: "2",
        uom: "Pcs.",
        conversion: { ok: true, assumedFactorOne: false, inventoryQuantity: "2.000000", inventoryUom: "Pcs." },
        voucherIdentity: "S-45D1",
        voucherLineId: "11",
        stableVoucherLineIdentity: "S-45D1|11",
        status: "eligible",
        stockImpactPreview: "-2.000000",
      })]
    );
    const firstMatch = await matchBtcSalesVouchers(query, caseRows[0].id, admin);
    assert.equal(firstMatch.salesMatch.matches.some((row) => row.status === "matched"), true);
    const secondMatch = await matchBtcSalesVouchers(query, caseRows[1].id, admin);
    assert.equal(secondMatch.salesMatch.matches.some((row) => row.status === "matched"), false);
    assert.equal(secondMatch.salesMatch.matches.some((row) => /another BTC case/.test(row.reason || "")), true);

    await stageMovementSheetSync(query, {
      worksheetKey: "btc",
      rows: [{ rowIdentity: "SHEET-BTC-1", remainingQuantity: "1", status: "prepared", staffRemarks: "keep" }],
    }, admin);
    const listed = await listBtcResolutionCases(query);
    assert.equal(listed.some((row) => row.caseRef === "SHEET-BTC-1"), false);
    assert.equal(listed.filter((row) => String(row.caseRef || "").startsWith("BTC-45D1CASE")).length, 2);
    const [previewRows] = await connection.query("SELECT worksheet_key FROM inventory_sheet_sync_history WHERE sync_ref LIKE 'BSH-%'");
    assert.equal(previewRows[0].worksheet_key, "btc_sheet_preview");

    const transfersSheet = SHEET_WORKSHEETS.find((sheet) => sheet.key === "transfers");
    const btcSheet = SHEET_WORKSHEETS.find((sheet) => sheet.key === "btc");
    assert.deepEqual(transfersSheet.headers, ["Transfer Ref", "Item Code", "From Bucket", "To Bucket", "Quantity", "Status", "Row Hash"]);
    assert.deepEqual(btcSheet.headers, ["Case Ref", "Item Code", "Original BTC Quantity", "Remaining Quantity", "Awaiting BUSY Synchronization", "Quarantined Quantity", "Reason", "Historical Status", "Row Hash"]);
    assert.deepEqual(transfersSheet.protectedFields, ["status"]);
    assert.deepEqual(btcSheet.protectedFields, ["btc_difference", "status"]);

    await assert.rejects(() => saveTransferDraft(query, { sourceBucket: "shop", destinationBucket: "warehouse", lines: [] }, admin), /Historical transfers stay read-only/);
    await assert.rejects(() => completeTransfer(1, admin, { GC_ISOLATED_TEST: "false", DB_NAME: "gc_production" }), /disabled outside isolated tests|Historical transfers/);
    await assert.rejects(() => prepareAdjustments(query, admin, {}), /Historical BUSY adjustments stay blocked/);
    await assert.rejects(() => openBtcCases(query, admin), /Historical BTC records are read-only/);

    const [stock] = await connection.query("SELECT stock_quantity FROM products WHERE id = ?", [product.id]);
    assert.equal(Number(stock[0].stock_quantity), 9);
  } finally {
    await connection.end();
  }
});
