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
import { saveCountDraft, submitCountSession } from "../services/physical-count.service.js";
import { loadOperationalQuarantine } from "../services/catalog-identity-conflicts.js";

const R6J_DB = "gc_43r6j_itest";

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
  await admin.query(`DROP DATABASE IF EXISTS \`${R6J_DB}\``);
  await admin.query(`CREATE DATABASE \`${R6J_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
  await admin.query(`GRANT ALL PRIVILEGES ON \`${R6J_DB}\`.* TO 'gc_ci_user'@'127.0.0.1'`).catch(() => {});
  await admin.query(`GRANT ALL PRIVILEGES ON \`${R6J_DB}\`.* TO 'gc_ci_user'@'localhost'`).catch(() => {});
  await admin.end();
  return mysql.createConnection({ allowPublicKeyRetrieval: true,
    host,
    port,
    user: process.env.DB_USER || "gc_ci_user",
    password: process.env.DB_PASSWORD || "gc-ci-local-only",
    database: refuseInventorySchemaTarget(R6J_DB),
  });
}

test("R6-J persistence, quarantine records, and historical count staging on MySQL or MariaDB", { timeout: 180000 }, async (t) => {
  if (!process.env.DB_PORT || !["3308", "3312"].includes(String(process.env.DB_PORT))) {
    t.skip("Isolated MySQL 3308 or MariaDB 3312 is required");
    return;
  }
  const connection = await prepareDatabase();
  const query = queryFrom(connection);
  try {
    await ensureHistoricalCatalogFixture(connection, R6J_DB);
    await connection.query("INSERT INTO admins (name, email, password) VALUES ('R6J Admin', 'r6j@goldencreation.test', 'x')");
    const [admin] = await connection.query("SELECT id FROM admins LIMIT 1");
    await connection.query(
      `INSERT INTO products (sku, name, image, stock_quantity, inventory_imported)
       VALUES ('43R6J-SAFE', 'Safe item', '', 9.000000, 0),
              ('9627', 'Duplicate A', '', 1.000000, 0),
              ('9627', 'Duplicate B', '', 1.000000, 0)`
    );
    const [products] = await connection.query("SELECT id, sku, stock_quantity FROM products ORDER BY id");
    const safe = products.find((row) => row.sku === "43R6J-SAFE");
    await ensureHistoricalInventoryFixtureSchema(connection, R6J_DB);
    await seedHistoricalInventoryFixture(connection, {
      productId: safe.id,
      adminId: admin[0].id,
      sku: "43R6J-SAFE",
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
    const quarantine = await loadOperationalQuarantine(query);
    assert.equal(quarantine.quarantinedSkus.includes("9627"), true);
    const [before] = await connection.query("SELECT stock_quantity FROM products WHERE sku = '43R6J-SAFE'");
    const draft = await saveCountDraft(query, {
      bucket: "shop",
      lines: [{ itemCode: "43R6J-SAFE", productId: safe.id, proposedQty: 0, uom: "PCS" }],
    }, { id: admin[0].id });
    assert.equal(draft.session.status, "draft");
    assert.equal(draft.lines[0].proposed_qty == 0, true);
    const submitted = await submitCountSession(query, draft.session.id, { id: admin[0].id });
    assert.equal(submitted.session.status, "pending_verification");
    assert.equal(submitted.operationalStockChanged, false);
    const [after] = await connection.query("SELECT stock_quantity FROM products WHERE sku = '43R6J-SAFE'");
    assert.equal(Number(after[0].stock_quantity), Number(before[0].stock_quantity));
    await assert.rejects(
      () => saveCountDraft(query, {
        bucket: "warehouse",
        lines: [{ itemCode: "9627", proposedQty: 1, uom: "PCS" }],
      }, { id: admin[0].id }),
      /Quarantined identity/
    );
    const [history] = await connection.query(
      "SELECT error_json, status FROM inventory_sheet_sync_history WHERE status = 'count_submitted'"
    );
    assert.equal(history.length, 1);
  } finally {
    await connection.end();
  }
});
