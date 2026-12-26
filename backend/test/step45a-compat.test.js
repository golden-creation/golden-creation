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
  approveCountSession,
  rejectCountSession,
  reviewCountSession,
  saveCountDraft,
  submitCountSession,
} from "../services/physical-count.service.js";
import {
  allocatePreparedBtcCase,
  buildCountReconciliation,
  prepareBtcCasesFromReconciliation,
  previewSheetCountImport,
  stageSheetCountImport,
} from "../services/physical-count-workflow.service.js";

const STEP45_DB = "gc_45a_itest";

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

test("STEP45-A count import, approval, reconciliation and BTC stay evidence-only on MySQL or MariaDB", { timeout: 180000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const connection = await prepareDatabase();
  const query = queryFrom(connection);
  try {
    await ensureHistoricalCatalogFixture(connection, STEP45_DB);
    await connection.query("INSERT INTO admins (name, email, password) VALUES ('STEP45 Admin', 'step45@goldencreation.test', 'x')");
    const [adminRows] = await connection.query("SELECT id FROM admins LIMIT 1");
    const admin = { id: adminRows[0].id, role: "Super Admin" };
    await connection.query(
      `INSERT INTO products (sku, name, image, stock_quantity, inventory_imported)
       VALUES ('45A-SAFE', 'Safe item', '', 9.000000, 0),
              ('9627', 'Duplicate A', '', 1.000000, 0),
              ('9627', 'Duplicate B', '', 1.000000, 0)`
    );
    const [products] = await connection.query("SELECT id, sku, stock_quantity FROM products ORDER BY id");
    const safe = products.find((row) => row.sku === "45A-SAFE");
    await ensureHistoricalInventoryFixtureSchema(connection, STEP45_DB);
    await seedHistoricalInventoryFixture(connection, {
      productId: safe.id,
      adminId: admin.id,
      sku: "45A-SAFE",
    });
    const detection = await detectInventorySchema(query);
    assert.equal(detection.kind, SCHEMA_KIND.HISTORICAL, detection.issues?.join("; "));
    await ensureInventorySheetPersistenceSchema(connection);
    await connection.query(
      `INSERT INTO inventory_sheet_row_versions
        (spreadsheet_id, worksheet_key, row_identity, row_version, row_hash, payload_json)
       VALUES ('authorized', 'quarantine_exclusion', 'p2:v0:9627', 1, ?, ?)`,
      ["a".repeat(64), JSON.stringify({ itemCode: "9627", approvedMapping: false, operationalEligible: false })]
    );

    const preview = await previewSheetCountImport(query, {
      worksheetKey: "shop_physical",
      batchIdentity: "BAT-STEP45-SHOP",
      rows: [
        { "Item Code": "45A-SAFE", "Catalog Identity": `p${safe.id}:v0:45A-SAFE`, "Counted Quantity": 0, UOM: "PCS" },
        { "Item Code": "45A-SAFE", "Catalog Identity": `p${safe.id}:v0:45A-SAFE`, "Counted Quantity": 3, UOM: "KG" },
        { "Item Code": "9627", "Counted Quantity": 1, UOM: "PCS" },
        { "Item Code": "45A-SAFE", "Counted Quantity": -2, UOM: "PCS" },
      ],
    }, admin);
    assert.equal(preview.summary.explicitZero, 1);
    assert.equal(preview.accepted[0].qty, 0);
    assert.equal(preview.rejected.some((row) => /Quarantined/.test(row.error)), true);
    assert.equal(preview.rejected.some((row) => /Negative/.test(row.error)), true);
    assert.equal(preview.rejected.some((row) => /UOM/.test(row.error)), true);
    assert.equal(preview.googleNetworkUsed, false);

    const blankPreview = await previewSheetCountImport(query, {
      worksheetKey: "warehouse_physical",
      batchIdentity: "BAT-STEP45-WH-BLANK",
      rows: [{ "Item Code": "45A-SAFE", "Catalog Identity": `p${safe.id}:v0:45A-SAFE`, "Counted Quantity": "", UOM: "PCS" }],
    }, admin);
    assert.equal(blankPreview.summary.blank, 1);
    assert.equal(blankPreview.blank[0].qty, null);

    const concurrent = await previewSheetCountImport(query, {
      worksheetKey: "shop_physical",
      batchIdentity: "BAT-STEP45-SHOP-EDIT",
      rows: [{ "Item Code": "45A-SAFE", "Catalog Identity": `p${safe.id}:v0:45A-SAFE`, "Counted Quantity": 4, UOM: "PCS" }],
    }, admin);
    assert.equal(preview.summary.conflicts, 0);

    const staged = await stageSheetCountImport(query, { preview }, admin);
    assert.equal(staged.operationalStockChanged, false);
    await assert.rejects(() => stageSheetCountImport(query, { preview }, admin), /already submitted|duplicate|conflict/i);
    const afterStage = await previewSheetCountImport(query, {
      worksheetKey: "shop_physical",
      batchIdentity: "BAT-STEP45-SHOP-EDIT",
      rows: [{ "Item Code": "45A-SAFE", "Catalog Identity": `p${safe.id}:v0:45A-SAFE`, "Counted Quantity": 4, UOM: "PCS" }],
    }, admin);
    assert.equal(afterStage.conflicts.some((row) => /Concurrent/.test(row.error)), true);
    assert.equal(concurrent.summary.accepted, 1);

    const submitted = await submitCountSession(query, staged.sessionId, admin);
    assert.equal(submitted.session.status, "pending_verification");
    const reviewed = await reviewCountSession(query, staged.sessionId, admin);
    assert.equal(reviewed.session.status, "under_review");
    await assert.rejects(() => rejectCountSession(query, staged.sessionId, admin, ""), /reason is required/);
    const [before] = await connection.query("SELECT stock_quantity FROM products WHERE sku = '45A-SAFE'");
    const approved = await approveCountSession(query, staged.sessionId, admin, { notes: "evidence only" });
    assert.equal(approved.session.status, "approved");
    assert.equal(approved.websiteStockChanged, false);
    const [after] = await connection.query("SELECT stock_quantity FROM products WHERE sku = '45A-SAFE'");
    assert.equal(Number(after[0].stock_quantity), Number(before[0].stock_quantity));

    const warehouseDraft = await saveCountDraft(query, {
      bucket: "warehouse",
      lines: [{ itemCode: "45A-SAFE", productId: safe.id, proposedQty: 2, uom: "Pcs." }],
    }, admin);
    await submitCountSession(query, warehouseDraft.session.id, admin);
    await approveCountSession(query, warehouseDraft.session.id, admin, { notes: "warehouse evidence" });

    const reconciliation = await buildCountReconciliation(query);
    assert.equal(reconciliation.shopPhysicalFromBusyMinusWarehouse, false);
    assert.equal(reconciliation.historicalBusyTreatedAsCurrent, false);
    assert.equal(reconciliation.currentBusyStockReadable, false);
    assert.equal(reconciliation.rows[0].category, "unverified_busy");
    assert.equal(reconciliation.rows[0].tone, "red");

    const blocked = await prepareBtcCasesFromReconciliation(query, admin);
    assert.equal(blocked.blocked, true);
    assert.equal(blocked.postingEnabled, false);

    const prepared = await prepareBtcCasesFromReconciliation(query, admin, {
      verifiedBusyByIdentity: { [`p${safe.id}:v0:45A-SAFE`]: 5 },
    });
    assert.equal(prepared.blocked, false);
    assert.equal(prepared.prepared, 1);
    const again = await prepareBtcCasesFromReconciliation(query, admin, {
      verifiedBusyByIdentity: { [`p${safe.id}:v0:45A-SAFE`]: 5 },
    });
    assert.equal(again.prepared, 0);
    const allocated = await allocatePreparedBtcCase(query, prepared.cases[0].id, {
      admin,
      allocations: [
        { reasonCategory: "bill_to_cut", quantity: 2 },
        { reasonCategory: "damaged", quantity: 1 },
      ],
    });
    assert.equal(allocated.postingEnabled, false);
    const [stockAfterBtc] = await connection.query("SELECT stock_quantity FROM products WHERE sku = '45A-SAFE'");
    assert.equal(Number(stockAfterBtc[0].stock_quantity), Number(before[0].stock_quantity));
  } finally {
    await connection.end();
  }
});
