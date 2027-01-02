import assert from "node:assert/strict";
import test from "node:test";
import {
  loadManualEntryDraft,
  previewManualEntryBatch,
  saveManualEntryDraft,
} from "../services/inventory-manual-entry.service.js";

function createMemoryQuery() {
  const history = [];
  let nextId = 1;
  const product = {
    product_id: 11,
    variant_id: null,
    item_code: "SKU-11",
    barcode: "BC-11",
    product_name: "Gold Pen",
    image: "",
    brand_name: "GC",
    category_name: "Pens",
    variant_title: "",
    has_variants: 0,
  };

  return async function query(sql, values = []) {
    const text = String(sql).replace(/\s+/g, " ").trim();
    if (text.includes("information_schema.TABLES") || text.includes("information_schema.tables")) {
      if (text.includes("busy_stock_snapshots") || text.includes("busy_stock_snapshot_lines") || text.includes("product_unit_config") || text.includes("inventory_unit_master") || text.includes("product_unit_conversions")) {
        return [];
      }
      return [{ n: 1, present: 1 }];
    }
    if (text.includes("information_schema.COLUMNS") || text.includes("information_schema.columns")) {
      return [{ present: 1, COLUMN_NAME: values[1] || "barcode", column_name: values[1] || "barcode" }];
    }
    if (text.includes("FROM inventory_count_sessions LIMIT 0") || text.includes("FROM inventory_count_lines LIMIT 0")) {
      return [];
    }
    if (text.includes("FROM products p") || text.includes("FROM products")) {
      return [product];
    }
    if (text.includes("FROM product_stock_counts") || text.includes("FROM inventory_verified_product_counts") || text.includes("FROM inventory_variant_stock_counts")) {
      return [];
    }
    if (text.includes("FROM inventory_item_map")) {
      return [{ product_id: 11, variant_id: null, item_code: "BUSY-11", inventory_uom: "Pcs." }];
    }
    if (text.startsWith("SELECT * FROM inventory_sheet_sync_history WHERE sync_ref")) {
      return history.filter((row) => row.sync_ref === values[0] && row.worksheet_key === values[1]);
    }
    if (text.startsWith("SELECT id, spreadsheet_id, error_json, created_at FROM inventory_sheet_sync_history WHERE sync_ref")) {
      return history.filter((row) => row.sync_ref === values[0] && row.worksheet_key === "workflow_lock");
    }
    if (text.startsWith("INSERT INTO inventory_sheet_sync_history")) {
      if (text.includes("'workflow_lock'")) {
        if (history.some((row) => row.sync_ref === values[0])) {
          const error = new Error("Duplicate");
          error.code = "ER_DUP_ENTRY";
          error.errno = 1062;
          throw error;
        }
        const row = {
          id: nextId++,
          sync_ref: values[0],
          spreadsheet_id: values[1],
          worksheet_key: "workflow_lock",
          error_json: values[2],
          created_at: new Date().toISOString(),
        };
        history.push(row);
        return { insertId: row.id, affectedRows: 1 };
      }
      const row = {
        id: nextId++,
        sync_ref: values[0],
        spreadsheet_id: "manual-entry",
        worksheet_key: values[1],
        row_count: values[2],
        accepted_count: values[3],
        rejected_count: values[4],
        conflict_count: values[5],
        status: "manual_draft",
        preview_only: 1,
        actor_id: values[6],
        error_json: values[7],
        created_at: new Date().toISOString(),
      };
      history.push(row);
      return { insertId: row.id, affectedRows: 1 };
    }
    if (text.startsWith("UPDATE inventory_sheet_sync_history SET row_count")) {
      const row = history.find((item) => item.id === values[6] && item.worksheet_key === values[7]);
      if (!row) return { affectedRows: 0 };
      row.row_count = values[0];
      row.accepted_count = values[1];
      row.rejected_count = values[2];
      row.conflict_count = values[3];
      row.actor_id = values[4];
      row.error_json = values[5];
      return { affectedRows: 1 };
    }
    if (text.startsWith("UPDATE inventory_sheet_sync_history SET error_json")) {
      return { affectedRows: 1 };
    }
    if (text.startsWith("DELETE FROM inventory_sheet_sync_history WHERE sync_ref")) {
      const index = history.findIndex((row) => row.sync_ref === values[0] && row.worksheet_key === "workflow_lock" && row.spreadsheet_id === values[1]);
      if (index >= 0) history.splice(index, 1);
      return { affectedRows: index >= 0 ? 1 : 0 };
    }
    return [];
  };
}

const admin = { id: 7, name: "Counter", role: "Staff", permissions: ["inventory"] };

test("manual count draft persists, resumes, and rejects stale versions", async () => {
  const query = createMemoryQuery();
  const saved = await saveManualEntryDraft(query, {
    section: "shop",
    context: { countDate: "2026-12-25" },
    rows: [{ productId: 11, itemCode: "SKU-11", newCount: "0", uom: "Pcs.", countDate: "2026-12-25" }],
  }, admin);
  assert.equal(saved.version, 1);
  assert.equal(saved.review.accepted, 1);
  const loaded = await loadManualEntryDraft(query, "shop", admin);
  assert.equal(loaded.rows[0].newCount, "0");
  assert.equal(loaded.version, 1);
  await assert.rejects(
    () => saveManualEntryDraft(query, {
      section: "shop",
      expectedVersion: 0,
      context: { countDate: "2026-12-25" },
      rows: loaded.rows,
    }, admin),
    /changed in another session/
  );
  const preview = await previewManualEntryBatch(query, {
    section: "shop",
    context: { countDate: "2026-12-25" },
    rows: [{ productId: 11, itemCode: "SKU-11", newCount: "", uom: "Pcs." }],
  }, admin);
  assert.equal(preview.pending, 1);
  assert.equal(preview.actualStockPosting, false);
});
