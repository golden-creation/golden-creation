import assert from "node:assert/strict";
import test from "node:test";
import dotenv from "dotenv";
import mysql from "mysql2/promise";
import ExcelJS from "exceljs";
import { ensureBusyInventorySchema, refuseInventorySchemaTarget } from "../scripts/inventory-busy-schema.js";
import { previewGodownWarehouseImport, reviewGodownWarehousePreview, confirmGodownWarehouseImport } from "../services/godown-warehouse-preview.js";

dotenv.config({ path: process.env.DOTENV_CONFIG_PATH });

function isolatedReady() {
  try {
    refuseInventorySchemaTarget(process.env.DB_NAME);
    return process.env.GC_ISOLATED_TEST === "true" || process.env.GC_ISOLATED_TEST === "1";
  } catch {
    return false;
  }
}

async function workbookBuffer() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet("Products");
  sheet.addRow(["Handle", "Title", "Brand", "Variant SKU", "QTY", "IN", "OUT", "balance", "Variant Price", "Variant Barcode"]);
  sheet.addRow(["syn-a", "Synthetic A", "Brand", "001242", 4, "", "", 4, 10, "111"]);
  sheet.addRow(["syn-b", "Synthetic B", "Brand", "16906", 5, "", "", "", 10, "222"]);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test("isolated Godown staging preview writes no operational warehouse stock", async (t) => {
  if (!isolatedReady()) {
    t.skip("isolated inventory database is not configured");
    return;
  }
  const connection = await mysql.createConnection({ allowPublicKeyRetrieval: true,
    host: process.env.DB_HOST,
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: refuseInventorySchemaTarget(process.env.DB_NAME),
  });
  const query = async (sql, values = []) => {
    const [rows] = await connection.query(sql, values);
    return rows;
  };
  try {
    await ensureBusyInventorySchema(connection);
    const before = await query("SELECT COALESCE(SUM(stock_on_hand),0) AS qty FROM product_stock_counts").catch(() => [{ qty: null }]);
    const preview = await previewGodownWarehouseImport(query, {
      buffer: await workbookBuffer(),
      fileName: "SYNTHETIC_GODOWN.xlsx",
      busyIdentityRows: [{ itemCode: "001242", uom: "PCS" }],
    });
    assert.equal(preview.operationalApplication, "not_applied");
    assert.equal(preview.rows[0].variantSku, "001242");
    assert.equal(preview.rows[0].uom, "PCS");
    assert.equal(preview.rows[1].balance, null);
    assert.equal(preview.rows[1].balanceMissing, true);
    const reviewed = await reviewGodownWarehousePreview(query, { previewToken: preview.previewToken, staffNote: "synthetic review" });
    assert.equal(reviewed.staffReview.status, "staff_reviewed_staging_only");
    assert.equal(reviewed.warehouseQuantitiesApplied, false);
    await assert.rejects(() => confirmGodownWarehouseImport(), /staging-only/);
    const after = await query("SELECT COALESCE(SUM(stock_on_hand),0) AS qty FROM product_stock_counts").catch(() => [{ qty: null }]);
    assert.equal(String(after[0].qty), String(before[0].qty));
  } finally {
    await connection.end();
  }
});
