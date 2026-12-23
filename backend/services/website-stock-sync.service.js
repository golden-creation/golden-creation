import crypto from "node:crypto";
import { connectionQuery, getConnection } from "./commerce.service.js";
import { canApproveCounts, isolatedOperationalApplicationEnabled } from "./physical-count.service.js";
import { loadInventoryReconciliation } from "./inventory-reconciliation-query.js";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { integerCompatibleQuantity } from "./inventory-spreadsheet-mapping.js";
import { websiteStockWasDeducted } from "./order-cancellation.js";
import { detectInventorySchema, refuseHistoricalInventoryWrite, SCHEMA_KIND } from "./inventory-schema-compat.js";
import { isOperationallyQuarantinedSku, loadOperationalQuarantine } from "./catalog-identity-conflicts.js";
import { quantityKind } from "./inventory-xlsx.js";

export const SELLABLE_POLICIES = [
  "pending_owner_approval",
  "keep_website_stock",
  "physical_minus_outstanding_commitments",
];

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function batchRef() {
  return `SYNWEB-${Date.now()}-${crypto.randomBytes(3).toString("hex")}`;
}

async function schemaReady(query) {
  try {
    await query("SELECT batch_ref FROM inventory_website_sync_batches LIMIT 0");
    return true;
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) return false;
    throw error;
  }
}

export async function getSellableStockPolicy(query) {
  const rows = await query(
    "SELECT policy_value, owner_approved FROM inventory_website_sync_policies WHERE policy_key = 'sellable_stock_policy' LIMIT 1"
  ).catch(() => []);
  return {
    policy: rows[0]?.policy_value || "pending_owner_approval",
    ownerApproved: Number(rows[0]?.owner_approved) === 1,
    productionActivation: false,
  };
}

export async function setSellableStockPolicy(query, payload, admin) {
  if (!canApproveCounts(admin)) throw httpError("Sellable-stock policy changes require Super Admin or inventory_approve", 403);
  await refuseHistoricalInventoryWrite(query, "Historical website synchronization stays preview-only");
  const policy = String(payload.policy || "").trim();
  if (!SELLABLE_POLICIES.includes(policy)) throw httpError("Unknown sellable-stock policy", 422);
  const ownerApproved = policy !== "pending_owner_approval" && payload.ownerApproved === true;
  if (policy !== "pending_owner_approval" && !ownerApproved) {
    throw httpError("Sellable-stock policy requires explicit owner approval", 422);
  }
  await query(
    `INSERT INTO inventory_website_sync_policies (policy_key, policy_value, owner_approved, updated_by)
     VALUES ('sellable_stock_policy', ?, ?, ?)
     ON DUPLICATE KEY UPDATE policy_value = VALUES(policy_value), owner_approved = VALUES(owner_approved), updated_by = VALUES(updated_by)`,
    [policy, ownerApproved ? 1 : 0, admin?.id || null]
  );
  return getSellableStockPolicy(query);
}

async function outstandingCommitments(query, productId, variantId) {
  const rows = await query(
    `SELECT o.id, o.order_number, o.payment_method, o.payment_status, o.order_status, o.razorpay_order_id,
            o.quote_snapshot, o.stock_restored_at, o.physical_stock_deducted_at, i.quantity, i.product_id, i.variant_id
       FROM orders o
       INNER JOIN order_items i ON i.order_id = o.id
      WHERE i.product_id = ? AND (i.variant_id <=> ?)
        AND o.stock_restored_at IS NULL
        AND o.order_status NOT IN ('Cancelled', 'Delivered')`,
    [productId, variantId]
  ).catch(() => []);
  let websiteAlreadyDeducted = 0;
  let physicalStillOutstanding = 0;
  const refs = [];
  for (const row of rows) {
    if (!websiteStockWasDeducted(row)) continue;
    const qty = Number(row.quantity || 0);
    websiteAlreadyDeducted += qty;
    if (!row.physical_stock_deducted_at) physicalStillOutstanding += qty;
    refs.push(row.order_number || String(row.id));
  }
  return { websiteAlreadyDeducted, physicalStillOutstanding, refs };
}

async function damagedQuantity(query, itemCode) {
  const rows = await query(
    `SELECT COALESCE(SUM(line.quantity), 0) AS qty
       FROM inventory_busy_adjustment_lines line
       INNER JOIN inventory_busy_adjustments adj ON adj.id = line.adjustment_id
      WHERE adj.item_code = ? AND line.reason_category IN ('damaged', 'untraceable')
        AND adj.status IN ('approved', 'awaiting_busy_posting', 'posting_confirmation_pending', 'posted_and_verified')`,
    [itemCode]
  ).catch(() => [{ qty: 0 }]);
  return Number(rows[0]?.qty || 0);
}

function websiteVersion(item) {
  return sha256(JSON.stringify({
    itemCode: item.itemCode,
    website: item.websiteSellableStock,
    busySnapshotId: item.busySnapshotId,
    shopSessionId: item.shopCountSessionId,
    warehouseSessionId: item.warehouseCountSessionId,
  }));
}

export async function previewWebsiteSync(query, admin, filters = {}) {
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    const dashboard = await loadInventoryReconciliation(query, { ...filters, exportAll: true, page: 1, limit: 50 });
    const quarantine = await loadOperationalQuarantine(query).catch(() => ({ quarantinedSkus: [] }));
    const policy = await getSellableStockPolicy(query);
    const lines = [];
    for (const item of dashboard.items) {
      const quarantined = isOperationallyQuarantinedSku(item.itemCode, quarantine) || item.quarantined === true;
      const commitments = item.productId
        ? await outstandingCommitments(query, item.productId, item.variantId)
        : { websiteAlreadyDeducted: 0, physicalStillOutstanding: 0, refs: [] };
      const verifiedPhysical = item.shopVerified === true
        && item.warehouseVerified === true
        && item.totalPhysicalStock !== null
        && item.totalPhysicalStock !== undefined
        && item.countStale !== true;
      let proposed = null;
      let reason = "Owner policy is pending; website stock is unchanged";
      if (quarantined) {
        reason = "Quarantined identity cannot participate in website stock updates";
      } else if (item.skuStatus === "ambiguous" || item.skuStatus === "unmapped") {
        reason = item.skuStatus === "ambiguous" ? "Ambiguous SKU" : "Missing SKU mapping";
      } else if (!item.inventoryUom || item.inventoryUom === "Not Configured") {
        reason = "Inventory UOM is not configured";
      } else if (item.countStale) {
        reason = "Stale physical counts cannot overwrite website stock";
      } else if (!dashboard.currentBusyStockReadable) {
        reason = item.countVerification === "Not Counted"
          ? "Missing physical count; website synchronization stays preview-only"
          : "Current BUSY book stock is unverified; website synchronization stays preview-only";
      } else if (!verifiedPhysical) {
        reason = "Verified physical stock is incomplete";
      } else if (!policy.ownerApproved || policy.policy === "pending_owner_approval") {
        reason = "Owner policy is pending; website stock is unchanged";
      } else if (policy.policy === "keep_website_stock") {
        proposed = item.websiteSellableStock;
        reason = "Keep current website sellable stock";
      } else if (policy.policy === "physical_minus_outstanding_commitments") {
        proposed = Number(item.totalPhysicalStock) - Number(commitments.physicalStillOutstanding || 0);
        reason = "Verified physical stock minus outstanding commitments not yet reflected in physical stock";
      }
      if (proposed !== null && proposed < 0) {
        proposed = 0;
        reason = "Negative website quantity prevented";
      }
      const difference = proposed === null || item.websiteSellableStock === null
        ? null
        : Number(proposed) - Number(item.websiteSellableStock);
      lines.push({
        itemCode: preserveItemCode(item.itemCode),
        item_code: preserveItemCode(item.itemCode),
        busyBookStock: item.busyBookStock,
        busy_book_stock: item.busyBookStock,
        shopStock: item.shopStock,
        shop_stock: item.shopStock,
        shopEvidence: quantityKind(item.shopStock, { missing: item.shopStock === null || item.shopStock === undefined, verified: item.shopVerified }),
        warehouseStock: item.warehouseStock,
        warehouse_stock: item.warehouseStock,
        warehouseEvidence: quantityKind(item.warehouseStock, { missing: item.warehouseStock === null || item.warehouseStock === undefined, verified: item.warehouseVerified }),
        damagedNonSellable: null,
        damaged_non_sellable: null,
        outstandingCommitments: commitments.physicalStillOutstanding,
        outstanding_commitments: commitments.physicalStillOutstanding,
        currentWebsiteStock: item.websiteSellableStock,
        current_website_stock: item.websiteSellableStock,
        proposedWebsiteStock: proposed,
        proposed_website_stock: proposed,
        difference,
        applicationStatus: proposed === null ? "blocked" : "preview",
        application_status: proposed === null ? "blocked" : "preview",
        shopVerified: Boolean(item.shopVerified),
        warehouseVerified: Boolean(item.warehouseVerified),
        quarantined,
        reason,
      });
    }
    const previewRef = `WEB-PREVIEW-${Date.now()}`.slice(0, 40);
    await query(
      `INSERT INTO inventory_sheet_sync_history
        (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
       VALUES (?, 'authorized', 'website_sync_preview', ?, ?, ?, 0, 'website_preview_ready', 1, ?, ?)`,
      [
        previewRef,
        lines.length,
        lines.filter((line) => line.proposedWebsiteStock !== null).length,
        lines.filter((line) => line.proposedWebsiteStock === null).length,
        admin?.id || null,
        JSON.stringify({
          policy: policy.policy,
          ownerApproved: policy.ownerApproved,
          websiteStockChanged: false,
          productionActivation: false,
          lines: lines.slice(0, 200),
        }),
      ]
    ).catch(() => {});
    return {
      batch: { id: null, batch_ref: previewRef, status: "blocked" },
      lines,
      policy,
      previewOnly: true,
      productionActivation: false,
      websiteStockChanged: false,
    };
  }
  if (!(await schemaReady(query))) throw httpError("Website synchronization schema is not installed on this isolated database", 503);
  const policy = await getSellableStockPolicy(query);
  const dashboard = await loadInventoryReconciliation(query, { ...filters, exportAll: true, page: 1, limit: 50 });
  const lines = [];
  for (const item of dashboard.items) {
    const skuStatus = item.skuStatus || (item.itemCode ? "mapped" : "missing");
    const commitments = item.productId
      ? await outstandingCommitments(query, item.productId, item.variantId)
      : { websiteAlreadyDeducted: 0, physicalStillOutstanding: 0, refs: [] };
    const damaged = await damagedQuantity(query, item.itemCode);
    const physical = item.totalPhysicalStock;
    let proposed = item.websiteSellableStock;
    let reason = "Owner policy is pending; website stock is unchanged";
    if (skuStatus === "missing" || skuStatus === "unmapped" || skuStatus === "ambiguous") {
      proposed = null;
      reason = skuStatus === "ambiguous" ? "Ambiguous SKU" : "Missing SKU mapping";
    } else if (!item.inventoryUom || item.inventoryUom === "Not Configured") {
      proposed = null;
      reason = "Inventory UOM is not configured";
    } else if (policy.policy === "keep_website_stock") {
      proposed = item.websiteSellableStock;
      reason = "Keep current website sellable stock";
    } else if (policy.policy === "physical_minus_outstanding_commitments") {
      if (physical === null) {
        proposed = null;
        reason = "Verified physical stock is incomplete";
      } else {
        proposed = Number(physical) - damaged - commitments.physicalStillOutstanding;
        reason = "Verified physical stock minus damaged/non-sellable quantity and outstanding commitments not yet reflected in physical stock";
      }
    }
    if (proposed !== null && proposed < 0) {
      reason = "Negative website quantity prevented";
      proposed = 0;
    }
    const application = proposed === null
      ? "blocked"
      : !integerCompatibleQuantity(proposed) && !item.variantId
        ? "pending_precision"
        : "preview";
    lines.push({
      itemCode: preserveItemCode(item.itemCode),
      productId: item.productId,
      variantId: item.variantId,
      inventoryUom: item.inventoryUom,
      busyBookStock: item.busyBookStock,
      shopStock: item.shopStock,
      warehouseStock: item.warehouseStock,
      shopVerified: Boolean(item.shopVerified),
      warehouseVerified: Boolean(item.warehouseVerified),
      shopEvidence: quantityKind(item.shopStock, { missing: item.shopStock === null || item.shopStock === undefined, verified: item.shopVerified }),
      warehouseEvidence: quantityKind(item.warehouseStock, { missing: item.warehouseStock === null || item.warehouseStock === undefined, verified: item.warehouseVerified }),
      damagedNonSellable: damaged,
      outstandingCommitments: commitments.physicalStillOutstanding,
      websiteAlreadyDeducted: commitments.websiteAlreadyDeducted,
      currentWebsiteStock: item.websiteSellableStock,
      proposedWebsiteStock: proposed,
      websiteVersion: websiteVersion(item),
      skuStatus,
      applicationStatus: application,
      reason,
      sourceRefs: {
        busySnapshotId: item.busySnapshotId,
        shopSessionId: item.shopCountSessionId,
        warehouseSessionId: item.warehouseCountSessionId,
        orders: commitments.refs,
      },
    });
  }
  const previewHash = sha256(JSON.stringify({
    policy: policy.policy,
    lines: lines.map((line) => [line.itemCode, line.currentWebsiteStock, line.proposedWebsiteStock, line.websiteVersion]),
  }));
  const existing = await query("SELECT * FROM inventory_website_sync_batches WHERE preview_hash = ? LIMIT 1", [previewHash]);
  if (existing[0]) {
    const stored = await query("SELECT * FROM inventory_website_sync_lines WHERE batch_id = ? ORDER BY id", [existing[0].id]);
    return {
      batch: existing[0],
      lines: stored,
      policy,
      idempotent: true,
      productionActivation: false,
    };
  }
  const inserted = await query(
    `INSERT INTO inventory_website_sync_batches
      (batch_ref, policy_value, busy_snapshot_id, preview_hash, status, applied, website_stock_changed, created_by)
     VALUES (?, ?, ?, ?, 'preview', 0, 0, ?)`,
    [batchRef(), policy.policy, dashboard.items[0]?.busySnapshotId || null, previewHash, admin?.id || null]
  );
  for (const line of lines) {
    await query(
      `INSERT INTO inventory_website_sync_lines
        (batch_id, item_code, product_id, variant_id, inventory_uom, busy_book_stock, shop_stock, warehouse_stock,
         damaged_non_sellable, outstanding_commitments, current_website_stock, proposed_website_stock, website_version,
         sku_status, application_status, reason, source_refs_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        inserted.insertId,
        line.itemCode,
        line.productId,
        line.variantId,
        line.inventoryUom,
        line.busyBookStock,
        line.shopStock,
        line.warehouseStock,
        line.damagedNonSellable,
        line.outstandingCommitments,
        line.currentWebsiteStock,
        line.proposedWebsiteStock,
        line.websiteVersion,
        line.skuStatus,
        line.applicationStatus,
        line.reason,
        JSON.stringify(line.sourceRefs),
      ]
    );
  }
  await query(
    "INSERT INTO inventory_website_sync_audit (batch_id, action, actor_id, notes) VALUES (?, 'preview', ?, ?)",
    [inserted.insertId, admin?.id || null, "Preview did not change website stock"]
  );
  const batch = await query("SELECT * FROM inventory_website_sync_batches WHERE id = ?", [inserted.insertId]);
  const stored = await query("SELECT * FROM inventory_website_sync_lines WHERE batch_id = ? ORDER BY id", [inserted.insertId]);
  return { batch: batch[0], lines: stored, policy, idempotent: false, productionActivation: false };
}

export async function applyWebsiteSync(batchId, admin, payload = {}, env = process.env) {
  if (!canApproveCounts(admin)) throw httpError("Website synchronization approval requires Super Admin or inventory_approve", 403);
  if (!isolatedOperationalApplicationEnabled(env)) {
    throw httpError("Website stock synchronization is disabled outside isolated tests", 409);
  }
  const connection = await getConnection();
  const query = (sql, values = []) => connectionQuery(connection, sql, values);
  try {
    await refuseHistoricalInventoryWrite(query, "Historical website synchronization stays preview-only");
    await connectionQuery(connection, "START TRANSACTION");
    const batches = await query("SELECT * FROM inventory_website_sync_batches WHERE id = ? FOR UPDATE", [batchId]);
    const batch = batches[0];
    if (!batch) throw httpError("Synchronization batch was not found", 404);
    if (Number(batch.applied) === 1) {
      await connectionQuery(connection, "COMMIT");
      return { idempotent: true, websiteStockChanged: false, batch };
    }
    const policy = await getSellableStockPolicy(query);
    if (!policy.ownerApproved || policy.policy === "pending_owner_approval") {
      throw httpError("Website synchronization requires an owner-approved sellable-stock policy", 409);
    }
    const selected = Array.isArray(payload.lineIds) && payload.lineIds.length
      ? payload.lineIds.map((id) => Number(id))
      : null;
    const lines = await query("SELECT * FROM inventory_website_sync_lines WHERE batch_id = ? FOR UPDATE", [batchId]);
    const quarantine = await loadOperationalQuarantine(query).catch(() => ({ quarantinedSkus: [] }));
    const evidence = [];
    for (const line of lines) {
      if (selected && !selected.includes(Number(line.id))) continue;
      if (isOperationallyQuarantinedSku(line.item_code, quarantine)) {
        throw httpError(`Quarantined identity ${line.item_code} cannot participate in website stock updates`, 409);
      }
      if (line.application_status === "blocked" || line.proposed_website_stock === null) continue;
      if (line.application_status === "pending_precision") {
        throw httpError("Quantities that cannot be represented safely stay pending; silent rounding is not allowed", 409);
      }
      const productRows = line.variant_id
        ? await query("SELECT stock FROM product_variants WHERE id = ? FOR UPDATE", [line.variant_id])
        : await query("SELECT stock_quantity FROM products WHERE id = ? FOR UPDATE", [line.product_id]);
      const current = Number(line.variant_id ? productRows[0]?.stock : productRows[0]?.stock_quantity);
      if (Number(line.current_website_stock) !== current) {
        throw httpError("Stale website quantity or concurrent checkout deduction detected", 409);
      }
      const sourceRefs = typeof line.source_refs_json === "string"
        ? JSON.parse(line.source_refs_json || "{}")
        : (line.source_refs_json || {});
      const liveVersion = websiteVersion({
        itemCode: line.item_code,
        websiteSellableStock: current,
        busySnapshotId: sourceRefs.busySnapshotId,
        shopCountSessionId: sourceRefs.shopSessionId,
        warehouseCountSessionId: sourceRefs.warehouseSessionId,
      });
      if (line.website_version && liveVersion !== line.website_version) {
        throw httpError("Website stock version check failed", 409);
      }
      const newer = await query(
        `SELECT id FROM inventory_order_movements
          WHERE product_id = ? AND created_at > (SELECT created_at FROM inventory_website_sync_batches WHERE id = ?)
          LIMIT 1`,
        [line.product_id, batchId]
      ).catch(() => []);
      if (newer[0]) throw httpError("Concurrent order movement detected after the preview", 409);
      const proposed = Number(line.proposed_website_stock);
      if (proposed < 0) throw httpError("Negative website quantity is not allowed", 409);
      if (line.variant_id) await query("UPDATE product_variants SET stock = ? WHERE id = ?", [proposed, line.variant_id]);
      else await query("UPDATE products SET stock_quantity = ? WHERE id = ?", [proposed, line.product_id]);
      await query(
        `UPDATE inventory_website_sync_lines
            SET application_status = 'applied', previous_website_stock = ?, new_website_stock = ?
          WHERE id = ?`,
        [current, proposed, line.id]
      );
      evidence.push({ itemCode: line.item_code, previous: current, next: proposed });
    }
    await query(
      `UPDATE inventory_website_sync_batches
          SET status = 'applied', applied = 1, website_stock_changed = 1, applied_by = ?, applied_at = NOW()
        WHERE id = ?`,
      [admin?.id || null, batchId]
    );
    await query(
      "INSERT INTO inventory_website_sync_audit (batch_id, action, actor_id, notes, evidence_json) VALUES (?, 'applied', ?, ?, ?)",
      [batchId, admin?.id || null, "Isolated website synchronization applied", JSON.stringify(evidence)]
    );
    await connectionQuery(connection, "COMMIT");
    const stored = await query("SELECT * FROM inventory_website_sync_batches WHERE id = ?", [batchId]);
    return { idempotent: false, websiteStockChanged: evidence.length > 0, batch: stored[0], evidence };
  } catch (error) {
    await connectionQuery(connection, "ROLLBACK").catch(() => {});
    throw error;
  } finally {
    connection.release();
  }
}

export async function listWebsiteSyncHistory(query) {
  if (!(await schemaReady(query))) {
    const detection = await detectInventorySchema(query).catch(() => null);
    if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
      const rows = await query(
        "SELECT id, sync_ref, status, created_at, error_json FROM inventory_sheet_sync_history WHERE worksheet_key = 'website_sync_preview' ORDER BY id DESC LIMIT 100"
      ).catch(() => []);
      return rows.map((row) => ({
        id: row.id,
        batch_ref: row.sync_ref,
        status: row.status,
        policy_value: "pending_owner_approval",
        website_stock_changed: 0,
        created_at: row.created_at,
      }));
    }
    throw httpError("Website synchronization schema is not installed on this isolated database", 503);
  }
  return query("SELECT * FROM inventory_website_sync_batches ORDER BY id DESC LIMIT 100");
}

export async function exportWebsiteSyncCorrection(query, batchId) {
  let lines = [];
  try {
    lines = await query("SELECT * FROM inventory_website_sync_lines WHERE batch_id = ? ORDER BY id", [batchId]);
  } catch (error) {
    if (error?.code !== "ER_NO_SUCH_TABLE" && error?.errno !== 1146) throw error;
    lines = [];
  }
  return lines.map((line) => ({
    item_code: preserveItemCode(line.item_code),
    current_website_stock: line.current_website_stock,
    proposed_website_stock: line.proposed_website_stock,
    sku_status: line.sku_status,
    reason: line.reason,
    application_status: line.application_status,
  }));
}

export function websiteSyncGates(env = process.env) {
  return {
    productionActivation: false,
    isolatedApplicationEnabled: isolatedOperationalApplicationEnabled(env),
    defaultPolicy: "pending_owner_approval",
  };
}
