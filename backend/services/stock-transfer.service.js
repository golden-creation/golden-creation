import crypto from "node:crypto";
import { connectionQuery, getConnection } from "./commerce.service.js";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { integerCompatibleQuantity } from "./inventory-spreadsheet-mapping.js";
import { canApproveCounts, isolatedOperationalApplicationEnabled } from "./physical-count.service.js";
import { refuseHistoricalInventoryWrite } from "./inventory-schema-compat.js";

const BUCKETS = new Set(["shop", "warehouse"]);
const OPEN_STATES = new Set(["draft", "submitted", "approved"]);

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function transferRef() {
  return `TRF-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
}

async function schemaReady(query) {
  try {
    await query("SELECT id FROM inventory_stock_transfers LIMIT 0");
    return true;
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) return false;
    throw error;
  }
}

async function writeAudit(query, transferId, action, admin, notes = "", evidence = null) {
  await query(
    "INSERT INTO inventory_stock_transfer_audit (transfer_id, action, actor_id, notes, evidence_json) VALUES (?, ?, ?, ?, ?)",
    [transferId, action, admin?.id || null, notes, evidence ? JSON.stringify(evidence) : null]
  );
}

async function mappedUom(query, productId, variantId) {
  const rows = await query(
    `SELECT inventory_uom FROM inventory_item_map
      WHERE product_id = ? AND (variant_id <=> ?) AND mapping_status = 'mapped'
      LIMIT 1`,
    [productId, variantId]
  ).catch(() => []);
  return String(rows[0]?.inventory_uom || "").trim();
}

async function currentQty(query, { productId, variantId, bucket, forUpdate = false }) {
  if (variantId) {
    const rows = await query(
      `SELECT stock_on_hand FROM inventory_variant_stock_counts
        WHERE variant_id = ? AND bucket = ? LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
      [variantId, bucket]
    ).catch(() => []);
    return rows[0] ? Number(rows[0].stock_on_hand) : null;
  }
  const rows = await query(
    `SELECT stock_on_hand FROM product_stock_counts
      WHERE product_id = ? AND bucket = ? LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
    [productId, bucket]
  ).catch(() => []);
  return rows[0] ? Number(rows[0].stock_on_hand) : null;
}

async function writeQty(query, { productId, variantId, bucket, quantity, uom }) {
  if (variantId) {
    await query(
      `INSERT INTO inventory_variant_stock_counts
        (product_id, variant_id, bucket, stock_on_hand, inventory_uom, verified)
       VALUES (?, ?, ?, ?, ?, 1)
       ON DUPLICATE KEY UPDATE stock_on_hand = VALUES(stock_on_hand)`,
      [productId, variantId, bucket, quantity, uom]
    );
    return;
  }
  await query(
    `INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level)
     VALUES (?, ?, ?, 0, 0)
     ON DUPLICATE KEY UPDATE stock_on_hand = VALUES(stock_on_hand)`,
    [productId, bucket, quantity]
  );
}

export async function listTransferCatalog(query, { q = "" } = {}) {
  const like = `%${String(q || "").trim()}%`;
  const products = await query(
    `SELECT p.id AS productId, NULL AS variantId, p.sku AS itemCode, p.name AS productName, NULL AS variant
       FROM products p
      WHERE p.deleted_at IS NULL AND p.sku IS NOT NULL AND p.sku <> ''
        AND (? = '%%' OR p.sku LIKE ? OR p.name LIKE ?)
      ORDER BY p.sku
      LIMIT 100`,
    [like, like, like]
  );
  let variants = [];
  try {
    variants = await query(
      `SELECT v.product_id AS productId, v.id AS variantId, v.sku AS itemCode, p.name AS productName, COALESCE(v.barcode, v.sku) AS variant
         FROM product_variants v
         INNER JOIN products p ON p.id = v.product_id AND p.deleted_at IS NULL
        WHERE v.sku IS NOT NULL AND v.sku <> ''
          AND (? = '%%' OR v.sku LIKE ? OR p.name LIKE ?)
        ORDER BY v.sku
        LIMIT 100`,
      [like, like, like]
    );
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
  }
  const items = [];
  for (const row of [...products, ...variants]) {
    const shop = await currentQty(query, { productId: row.productId, variantId: row.variantId, bucket: "shop" });
    const warehouse = await currentQty(query, { productId: row.productId, variantId: row.variantId, bucket: "warehouse" });
    items.push({
      ...row,
      itemCode: preserveItemCode(row.itemCode),
      inventoryUom: await mappedUom(query, row.productId, row.variantId),
      shopQty: shop,
      warehouseQty: warehouse,
    });
  }
  return items;
}

async function normalizeLines(query, lines = []) {
  if (!Array.isArray(lines) || !lines.length) throw httpError("At least one transfer line is required", 422);
  const normalized = [];
  for (const line of lines) {
    const productId = Number(line.productId || line.product_id);
    const variantId = line.variantId || line.variant_id ? Number(line.variantId || line.variant_id) : null;
    const quantity = Number(line.quantity);
    const uom = String(line.inventoryUom || line.inventory_uom || "").trim();
    if (!productId) throw httpError("Product identity is required", 422);
    if (!Number.isFinite(quantity) || quantity <= 0) throw httpError("Transfer quantity must be greater than zero", 422);
    if (!uom) throw httpError("Inventory UOM is required", 422);
    const mapped = await mappedUom(query, productId, variantId);
    if (mapped && mapped.toLowerCase() !== uom.toLowerCase()) {
      throw httpError("Incompatible inventory UOM", 422);
    }
    const skuRows = variantId
      ? await query("SELECT sku FROM product_variants WHERE id = ? LIMIT 1", [variantId]).catch(() => [])
      : await query("SELECT sku FROM products WHERE id = ? LIMIT 1", [productId]);
    normalized.push({
      productId,
      variantId,
      itemCode: preserveItemCode(line.itemCode || line.item_code || skuRows[0]?.sku || ""),
      quantity,
      inventoryUom: uom,
    });
  }
  return normalized;
}

export async function saveTransferDraft(query, payload, admin) {
  await refuseHistoricalInventoryWrite(query, "Historical transfers stay read-only");
  if (!(await schemaReady(query))) throw httpError("Stock transfer schema is not installed on this isolated database", 503);
  const source = String(payload.sourceBucket || payload.source_bucket || "").trim();
  const destination = String(payload.destinationBucket || payload.destination_bucket || "").trim();
  if (!BUCKETS.has(source) || !BUCKETS.has(destination)) throw httpError("Source and destination must be shop or warehouse", 422);
  if (source === destination) throw httpError("Same-location transfer is not allowed", 422);
  const lines = await normalizeLines(query, payload.lines);
  const transferDate = String(payload.transferDate || payload.transfer_date || new Date().toISOString().slice(0, 10));
  let transferId = Number(payload.transferId || payload.id || 0);
  if (transferId) {
    const existing = await query("SELECT * FROM inventory_stock_transfers WHERE id = ? LIMIT 1", [transferId]);
    if (!existing[0]) throw httpError("Transfer was not found", 404);
    if (existing[0].status !== "draft") throw httpError("Only draft transfers can be edited", 409);
    await query(
      `UPDATE inventory_stock_transfers
          SET source_bucket = ?, destination_bucket = ?, transfer_date = ?, remarks = ?
        WHERE id = ?`,
      [source, destination, transferDate, String(payload.remarks || "").slice(0, 500), transferId]
    );
    await query("DELETE FROM inventory_stock_transfer_lines WHERE transfer_id = ?", [transferId]);
  } else {
    const inserted = await query(
      `INSERT INTO inventory_stock_transfers
        (transfer_ref, source_bucket, destination_bucket, transfer_date, status, remarks, staff_id, staff_name)
       VALUES (?, ?, ?, ?, 'draft', ?, ?, ?)`,
      [transferRef(), source, destination, transferDate, String(payload.remarks || "").slice(0, 500), admin?.id || null, admin?.name || admin?.email || ""]
    );
    transferId = inserted.insertId;
  }
  for (const line of lines) {
    const sourceQty = await currentQty(query, { productId: line.productId, variantId: line.variantId, bucket: source });
    await query(
      `INSERT INTO inventory_stock_transfer_lines
        (transfer_id, product_id, variant_id, item_code, quantity, inventory_uom, expected_source_qty)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [transferId, line.productId, line.variantId, line.itemCode, line.quantity, line.inventoryUom, sourceQty]
    );
  }
  await writeAudit(query, transferId, "draft_saved", admin, payload.remarks || "");
  return loadTransfer(query, transferId);
}

export async function listTransfers(query, filters = {}) {
  const { detectInventorySchema, SCHEMA_KIND } = await import("./inventory-schema-compat.js");
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    const { listHistoricalTransferHeaders } = await import("./inventory-q5-compat.js");
    const historical = await listHistoricalTransferHeaders(query);
    const historicalRows = historical.lines.map((line) => ({
      id: line.transferId,
      transfer_ref: `historical-transfer-${line.transferId}`,
      status: "historical_unverified_header",
      source_bucket: "",
      destination_bucket: "",
      operational_application: "disabled",
      item_code: line.sku,
      quantity: line.enteredQuantity,
      factor_to_base: line.factorToBase,
      historical: true,
    }));
    const evidence = await query(
      "SELECT id, sync_ref, status, error_json, created_at FROM inventory_sheet_sync_history WHERE worksheet_key = 'stock_transfer_workflow' ORDER BY id DESC LIMIT 200"
    ).catch(() => []);
    const workflowRows = evidence.map((row) => {
      const payload = typeof row.error_json === "string" ? JSON.parse(row.error_json || "{}") : (row.error_json || {});
      return {
        id: row.id,
        transfer_ref: payload.batchRef || row.sync_ref,
        status: String(row.status || "").replace(/^xfer_/, ""),
        source_bucket: payload.sourceBucket || "",
        destination_bucket: payload.destinationBucket || "",
        operational_application: "disabled",
        item_code: payload.lines?.[0]?.itemCode || "",
        quantity: payload.lines?.[0]?.quantity ?? null,
        transfer_date: row.created_at,
        historical: false,
        evidenceOnly: true,
      };
    });
    return [...workflowRows, ...historicalRows];
  }
  if (!(await schemaReady(query))) throw httpError("Stock transfer schema is not installed on this isolated database", 503);
  const clauses = [];
  const values = [];
  if (filters.status) {
    clauses.push("status = ?");
    values.push(filters.status);
  }
  if (filters.q) {
    clauses.push("(transfer_ref LIKE ? OR remarks LIKE ?)");
    values.push(`%${filters.q}%`, `%${filters.q}%`);
  }
  if (filters.sourceBucket) {
    clauses.push("source_bucket = ?");
    values.push(filters.sourceBucket);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return query(`SELECT * FROM inventory_stock_transfers ${where} ORDER BY id DESC LIMIT 200`, values);
}

export async function loadTransfer(query, transferId) {
  const { detectInventorySchema, SCHEMA_KIND } = await import("./inventory-schema-compat.js");
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    const { listHistoricalTransferHeaders } = await import("./inventory-q5-compat.js");
    const historical = await listHistoricalTransferHeaders(query);
    const lines = historical.lines.filter((line) => Number(line.transferId) === Number(transferId));
    if (!lines.length) throw httpError("Transfer was not found", 404);
    return {
      transfer: {
        id: Number(transferId),
        transfer_ref: `historical-transfer-${transferId}`,
        status: "historical_unverified_header",
        source_bucket: "",
        destination_bucket: "",
        historical: true,
        operational_application: "disabled",
      },
      lines: lines.map((line) => ({
        id: line.id,
        item_code: line.sku,
        quantity: line.enteredQuantity,
        inventory_uom: line.enteredUnitCode,
        factor_to_base: line.factorToBase,
        base_quantity: line.baseQuantity,
        source_before: null,
        source_after: null,
      })),
      audit: [],
      executionEnabled: false,
    };
  }
  const rows = await query("SELECT * FROM inventory_stock_transfers WHERE id = ? LIMIT 1", [transferId]);
  if (!rows[0]) throw httpError("Transfer was not found", 404);
  const lines = await query("SELECT * FROM inventory_stock_transfer_lines WHERE transfer_id = ? ORDER BY id", [transferId]);
  const audit = await query("SELECT * FROM inventory_stock_transfer_audit WHERE transfer_id = ? ORDER BY id", [transferId]);
  return { transfer: rows[0], lines, audit };
}

export async function submitTransfer(query, transferId, admin) {
  await refuseHistoricalInventoryWrite(query, "Historical transfers stay read-only");
  const detail = await loadTransfer(query, transferId);
  if (detail.transfer.status !== "draft") throw httpError("Only draft transfers can be submitted", 409);
  await query(
    "UPDATE inventory_stock_transfers SET status = 'submitted', submitted_by = ?, submitted_at = NOW() WHERE id = ?",
    [admin?.id || null, transferId]
  );
  await writeAudit(query, transferId, "submitted", admin);
  return loadTransfer(query, transferId);
}

export async function approveTransfer(query, transferId, admin) {
  if (!canApproveCounts(admin)) throw httpError("Transfer approval requires Super Admin or inventory_approve", 403);
  await refuseHistoricalInventoryWrite(query, "Historical transfers stay read-only");
  const detail = await loadTransfer(query, transferId);
  if (detail.transfer.status === "approved") throw httpError("Transfer was already approved", 409);
  if (detail.transfer.status !== "submitted") throw httpError("Only submitted transfers can be approved", 409);
  await query(
    "UPDATE inventory_stock_transfers SET status = 'approved', approved_by = ?, approved_at = NOW() WHERE id = ? AND status = 'submitted'",
    [admin?.id || null, transferId]
  );
  await writeAudit(query, transferId, "approved", admin, "Approval did not move stock");
  return loadTransfer(query, transferId);
}

export async function rejectTransfer(query, transferId, admin, reason = "") {
  if (!canApproveCounts(admin)) throw httpError("Transfer rejection requires Super Admin or inventory_approve", 403);
  await refuseHistoricalInventoryWrite(query, "Historical transfers stay read-only");
  const detail = await loadTransfer(query, transferId);
  if (!["submitted", "approved"].includes(detail.transfer.status)) throw httpError("This transfer cannot be rejected", 409);
  await query(
    "UPDATE inventory_stock_transfers SET status = 'rejected', rejected_by = ?, rejected_at = NOW() WHERE id = ?",
    [admin?.id || null, transferId]
  );
  await writeAudit(query, transferId, "rejected", admin, reason);
  return loadTransfer(query, transferId);
}

export async function cancelTransfer(query, transferId, admin, reason = "") {
  await refuseHistoricalInventoryWrite(query, "Historical transfers stay read-only");
  const detail = await loadTransfer(query, transferId);
  if (!OPEN_STATES.has(detail.transfer.status)) throw httpError("This transfer cannot be cancelled", 409);
  await query(
    "UPDATE inventory_stock_transfers SET status = 'cancelled', cancelled_by = ?, cancelled_at = NOW() WHERE id = ?",
    [admin?.id || null, transferId]
  );
  await writeAudit(query, transferId, "cancelled", admin, reason);
  return loadTransfer(query, transferId);
}

export async function completeTransfer(transferId, admin, env = process.env) {
  if (!canApproveCounts(admin)) throw httpError("Transfer execution requires Super Admin or inventory_approve", 403);
  if (!isolatedOperationalApplicationEnabled(env)) {
    throw httpError("Operational transfer execution is disabled outside isolated tests", 409);
  }
  const connection = await getConnection();
  const query = (sql, values = []) => connectionQuery(connection, sql, values);
  try {
    await refuseHistoricalInventoryWrite(query, "Historical transfers stay read-only");
    await connectionQuery(connection, "START TRANSACTION");
    const rows = await query("SELECT * FROM inventory_stock_transfers WHERE id = ? FOR UPDATE", [transferId]);
    const transfer = rows[0];
    if (!transfer) throw httpError("Transfer was not found", 404);
    if (transfer.status === "completed") throw httpError("Transfer was already executed", 409);
    if (transfer.status !== "approved") throw httpError("Only approved transfers can be completed", 409);
    const lines = await query("SELECT * FROM inventory_stock_transfer_lines WHERE transfer_id = ? FOR UPDATE", [transferId]);
    const evidence = [];
    let pending = false;
    for (const line of lines) {
      const quantity = Number(line.quantity);
      if (!integerCompatibleQuantity(quantity) && !line.variant_id) {
        pending = true;
        await query(
          "UPDATE inventory_stock_transfer_lines SET application_status = 'pending' WHERE id = ?",
          [line.id]
        );
        evidence.push({ lineId: line.id, application: "pending_decimal" });
        continue;
      }
      const sourceBefore = await currentQty(query, {
        productId: line.product_id,
        variantId: line.variant_id,
        bucket: transfer.source_bucket,
        forUpdate: true,
      });
      const destinationBefore = await currentQty(query, {
        productId: line.product_id,
        variantId: line.variant_id,
        bucket: transfer.destination_bucket,
        forUpdate: true,
      });
      if (sourceBefore === null) throw httpError("Source physical stock is not recorded", 409);
      if (line.expected_source_qty !== null && Number(line.expected_source_qty) !== sourceBefore) {
        throw httpError("Stale quantity conflict: source stock changed after the draft was saved", 409);
      }
      if (sourceBefore < quantity) throw httpError("Insufficient source stock", 409);
      const sourceAfter = sourceBefore - quantity;
      const destinationAfter = (destinationBefore || 0) + quantity;
      if (sourceAfter < 0) throw httpError("Transfer would create negative stock", 409);
      await writeQty(query, {
        productId: line.product_id,
        variantId: line.variant_id,
        bucket: transfer.source_bucket,
        quantity: sourceAfter,
        uom: line.inventory_uom,
      });
      await writeQty(query, {
        productId: line.product_id,
        variantId: line.variant_id,
        bucket: transfer.destination_bucket,
        quantity: destinationAfter,
        uom: line.inventory_uom,
      });
      await query(
        `UPDATE inventory_stock_transfer_lines
            SET source_before = ?, source_after = ?, destination_before = ?, destination_after = ?, application_status = 'applied'
          WHERE id = ?`,
        [sourceBefore, sourceAfter, destinationBefore, destinationAfter, line.id]
      );
      evidence.push({
        itemCode: line.item_code,
        sourceBefore,
        sourceAfter,
        destinationBefore,
        destinationAfter,
        conserved: sourceBefore + (destinationBefore || 0) === sourceAfter + destinationAfter,
      });
    }
    await query(
      `UPDATE inventory_stock_transfers
          SET status = 'completed', completed_by = ?, completed_at = NOW(), operational_application = ?
        WHERE id = ? AND status = 'approved'`,
      [admin?.id || null, pending ? "pending" : "applied", transferId]
    );
    await writeAudit(query, transferId, "completed", admin, "Atomic source deduction and destination addition", evidence);
    await connectionQuery(connection, "COMMIT");
    return loadTransfer(query, transferId);
  } catch (error) {
    await connectionQuery(connection, "ROLLBACK").catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
}

export async function exportTransfers(query) {
  const transfers = await listTransfers(query);
  const rows = [];
  for (const transfer of transfers) {
    if (transfer.historical) {
      rows.push({
        transfer_ref: transfer.transfer_ref,
        transfer_date: null,
        status: transfer.status,
        item_code: transfer.item_code,
        quantity: transfer.quantity,
        factor_to_base: transfer.factor_to_base,
      });
      continue;
    }
    const lines = await query("SELECT * FROM inventory_stock_transfer_lines WHERE transfer_id = ?", [transfer.id]);
    for (const line of lines) {
      rows.push({
        transfer_ref: transfer.transfer_ref,
        transfer_date: transfer.transfer_date,
        source_bucket: transfer.source_bucket,
        destination_bucket: transfer.destination_bucket,
        status: transfer.status,
        item_code: preserveItemCode(line.item_code),
        quantity: line.quantity,
        inventory_uom: line.inventory_uom,
        staff_name: transfer.staff_name,
        remarks: transfer.remarks || "",
      });
    }
  }
  return rows;
}
