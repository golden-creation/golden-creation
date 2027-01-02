import { preserveItemCode } from "./inventory-reconciliation.js";
import { readHistoricalTransferLines } from "./inventory-historical-adapter.js";
import { detectInventorySchema, SCHEMA_KIND } from "./inventory-schema-compat.js";
import { listHistoricalMovements } from "./inventory-q5-compat.js";

async function safeQuery(query, sql, values = []) {
  try {
    return await query(sql, values);
  } catch (error) {
    if (error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146) return [];
    throw error;
  }
}

function matches(row, filters) {
  if (filters.kind && row.kind !== filters.kind) return false;
  if (filters.status && row.status !== filters.status) return false;
  if (filters.sku && !String(row.sku || "").includes(filters.sku)) return false;
  if (filters.applied === "applied" && row.application !== "applied") return false;
  if (filters.applied === "proposed" && row.application === "applied") return false;
  if (filters.location) {
    const wanted = String(filters.location).trim().toLowerCase();
    const actual = String(row.location || "").trim().toLowerCase();
    const wantedBucket = wanted === "godown" || wanted === "warehouse" ? "warehouse" : wanted === "store" ? "shop" : wanted;
    const actualBucket = actual === "godown" || actual === "warehouse" ? "warehouse" : actual === "store" ? "shop" : actual;
    if (actualBucket !== wantedBucket && actual !== wanted) return false;
  }
  if (filters.actor && !String(row.actor || "").toLowerCase().includes(String(filters.actor).trim().toLowerCase())) return false;
  if (filters.reason && !String(row.notes || row.reason || "").toLowerCase().includes(String(filters.reason).trim().toLowerCase())) return false;
  if (filters.from) {
    const from = new Date(`${String(filters.from).slice(0, 10)}T00:00:00`);
    if (row.timestamp && new Date(row.timestamp) < from) return false;
  }
  if (filters.to) {
    const to = new Date(`${String(filters.to).slice(0, 10)}T23:59:59`);
    if (row.timestamp && new Date(row.timestamp) > to) return false;
  }
  return true;
}

export async function listMovementHistory(query, filters = {}) {
  const rows = [];

  const counts = await safeQuery(
    query,
    `SELECT a.id, a.action, a.previous_qty, a.new_qty, a.notes, a.created_at, a.actor_id, s.bucket,
            COALESCE(l.item_code, session_line.item_code) AS item_code,
            COALESCE(a.new_qty, session_line.proposed_qty) AS counted_qty
       FROM inventory_count_audit_logs a
       LEFT JOIN inventory_count_sessions s ON s.id = a.session_id
       LEFT JOIN inventory_count_lines l ON l.id = a.line_id
       LEFT JOIN inventory_count_lines session_line ON a.line_id IS NULL AND session_line.session_id = a.session_id
      ORDER BY a.id DESC LIMIT 200`
  );
  for (const row of counts) {
    rows.push({
      kind: "physical_count",
      sourceRef: `count:${row.id}`,
      sku: preserveItemCode(row.item_code || ""),
      location: row.bucket || "",
      quantity: row.counted_qty ?? row.new_qty,
      previousBalance: row.previous_qty,
      newBalance: row.counted_qty ?? row.new_qty,
      status: row.action,
      application: row.action === "approved" || row.action === "approve" ? "applied" : "proposed",
      actor: row.actor_id,
      timestamp: row.created_at,
      notes: row.notes || "",
    });
  }

  const btc = await safeQuery(
    query,
    `SELECT a.id, a.action, a.notes, a.created_at, a.actor_id, c.item_code, c.status
       FROM inventory_btc_audit_logs a
       INNER JOIN inventory_reconciliation_cases c ON c.id = a.case_id
      ORDER BY a.id DESC LIMIT 200`
  );
  for (const row of btc) {
    rows.push({
      kind: "btc",
      sourceRef: `btc:${row.id}`,
      sku: preserveItemCode(row.item_code),
      location: "btc",
      quantity: null,
      previousBalance: null,
      newBalance: null,
      status: row.action,
      application: "event",
      actor: row.actor_id,
      timestamp: row.created_at,
      notes: row.notes || "",
    });
  }

  const registers = await safeQuery(
    query,
    `SELECT line.id, line.item_code, line.qty, line.import_kind, line.review_status, line.movement_preview_qty, batch.imported_at, batch.imported_by, batch.posting_enabled
       FROM inventory_register_lines line
       INNER JOIN inventory_register_batches batch ON batch.id = line.batch_id
      ORDER BY line.id DESC LIMIT 200`
  );
  for (const row of registers) {
    rows.push({
      kind: row.import_kind === "sales" ? "sales_staging" : "purchase_staging",
      sourceRef: `register:${row.id}`,
      sku: preserveItemCode(row.item_code),
      location: "staging",
      quantity: row.movement_preview_qty,
      previousBalance: null,
      newBalance: null,
      status: row.review_status,
      application: Number(row.posting_enabled) === 1 ? "applied" : "staged",
      actor: row.imported_by,
      timestamp: row.imported_at,
      notes: "Register staging does not post operational stock",
    });
  }

  const detection = await detectInventorySchema(query).catch(() => null);
  const transfers = detection?.kind === SCHEMA_KIND.HISTORICAL
    ? []
    : await safeQuery(
      query,
      `SELECT a.id, a.action, a.notes, a.created_at, a.actor_id, t.transfer_ref, t.source_bucket, t.destination_bucket,
              t.status, t.operational_application, l.item_code, l.quantity, l.source_before, l.source_after, l.application_status
         FROM inventory_stock_transfer_audit a
         INNER JOIN inventory_stock_transfers t ON t.id = a.transfer_id
         LEFT JOIN inventory_stock_transfer_lines l ON l.transfer_id = t.id
        ORDER BY a.id DESC, l.id ASC LIMIT 400`
    );
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    const historicalMovements = await listHistoricalMovements(query);
    for (const movement of historicalMovements.rows) {
      rows.push({
        kind: "historical_stock_movement",
        sourceRef: `movement:${movement.id}`,
        sku: "",
        location: "",
        quantity: movement.quantity,
        previousBalance: null,
        newBalance: null,
        status: movement.status,
        application: "unverified_semantics",
        actor: null,
        timestamp: movement.createdAt,
        notes: `stored factor ${movement.factorToBase ?? "unverified"}; reversal ${movement.reversalReference ?? "none"}`,
      });
    }
    const historicalTransfers = await readHistoricalTransferLines(query);
    for (const line of historicalTransfers.lines) {
      rows.push({
        kind: "historical_transfer_line",
        sourceRef: `transfer-line:${line.id}`,
        sku: preserveItemCode(line.sku || ""),
        location: "",
        quantity: line.enteredQuantity,
        previousBalance: null,
        newBalance: line.baseQuantity,
        status: "historical_read_only",
        application: "unverified_header",
        actor: null,
        timestamp: line.createdAt,
        notes: `entered ${line.enteredQuantity} ${line.enteredUnitCode}; stored factor ${line.factorToBase}; header status unverified`,
      });
    }
  }
  for (const row of transfers) {
    const applied = row.action === "completed" && (row.application_status === "applied" || row.operational_application === "applied");
    rows.push({
      kind: "stock_transfer",
      sourceRef: row.transfer_ref,
      sku: preserveItemCode(row.item_code || ""),
      location: `${row.source_bucket}->${row.destination_bucket}`,
      quantity: row.quantity,
      previousBalance: row.source_before,
      newBalance: row.source_after,
      status: row.status,
      application: applied ? "applied" : "proposed",
      actor: row.actor_id,
      timestamp: row.created_at,
      notes: row.notes || "",
    });
  }

  const orders = await safeQuery(
    query,
    `SELECT * FROM inventory_order_movements ORDER BY id DESC LIMIT 200`
  );
  for (const row of orders) {
    rows.push({
      kind: row.movement_kind?.includes("restore") ? "cancellation_restore" : row.movement_kind?.includes("return") ? "return_inspection" : "website_order",
      sourceRef: row.movement_key,
      sku: preserveItemCode(row.item_code || ""),
      location: row.location || "",
      quantity: row.quantity,
      previousBalance: row.previous_balance,
      newBalance: row.new_balance,
      status: row.movement_kind,
      application: row.application_status === "applied" ? "applied" : row.application_status,
      actor: row.actor,
      timestamp: row.created_at,
      notes: row.notes || "",
    });
  }

  const adjustments = await safeQuery(
    query,
    `SELECT id, adjustment_ref, item_code, quantity, status, staff_id, created_at
       FROM inventory_busy_adjustments
      ORDER BY id DESC LIMIT 200`
  );
  for (const row of adjustments) {
    rows.push({
      kind: "pending_adjustment",
      sourceRef: row.adjustment_ref,
      sku: preserveItemCode(row.item_code || ""),
      location: "busy",
      quantity: row.quantity,
      previousBalance: null,
      newBalance: null,
      status: row.status,
      application: row.status === "posted_and_verified" ? "applied" : "proposed",
      actor: row.staff_id,
      timestamp: row.created_at,
      notes: "BUSY adjustment proposal does not change website stock",
    });
  }

  const syncLines = await safeQuery(
    query,
    `SELECT line.id, line.item_code, line.current_website_stock, line.proposed_website_stock, line.application_status, batch.batch_ref, batch.created_by, batch.created_at
       FROM inventory_website_sync_lines line
       INNER JOIN inventory_website_sync_batches batch ON batch.id = line.batch_id
      ORDER BY line.id DESC LIMIT 200`
  );
  for (const row of syncLines) {
    rows.push({
      kind: "website_order",
      sourceRef: row.batch_ref,
      sku: preserveItemCode(row.item_code || ""),
      location: "website",
      quantity: row.proposed_website_stock,
      previousBalance: row.current_website_stock,
      newBalance: row.proposed_website_stock,
      status: row.application_status,
      application: row.application_status === "applied" ? "applied" : "preview",
      actor: row.created_by,
      timestamp: row.created_at,
      notes: "Website synchronization preview",
    });
  }

  const stockAudits = await safeQuery(
    query,
    `SELECT a.id, a.bucket, a.previous_stock, a.new_stock, a.quantity_delta, a.adjustment_type, a.reason, a.actor, a.created_at, p.sku
       FROM product_stock_audit_logs a
       LEFT JOIN products p ON p.id = a.product_id
      WHERE a.bucket IN ('shop', 'warehouse')
      ORDER BY a.id DESC LIMIT 200`
  );
  for (const row of stockAudits) {
    rows.push({
      kind: "pending_adjustment",
      sourceRef: `stock-audit:${row.id}`,
      sku: preserveItemCode(row.sku || ""),
      location: row.bucket === "warehouse" ? "Warehouse" : "Shop",
      quantity: row.quantity_delta,
      previousBalance: row.previous_stock,
      newBalance: row.new_stock,
      status: row.adjustment_type || "set",
      application: "applied",
      actor: row.actor,
      timestamp: row.created_at,
      notes: row.reason || "",
    });
  }

  const pending = await safeQuery(
    query,
    `SELECT id, product_id, bucket, counted_qty, operational_application, counted_at
       FROM inventory_verified_product_counts
      WHERE operational_application = 'pending'
      ORDER BY id DESC LIMIT 100`
  );
  for (const row of pending) {
    rows.push({
      kind: "pending_adjustment",
      sourceRef: `verified:${row.id}`,
      sku: String(row.product_id),
      location: row.bucket,
      quantity: row.counted_qty,
      previousBalance: null,
      newBalance: null,
      status: "pending",
      application: "pending",
      actor: null,
      timestamp: row.counted_at,
      notes: "Verified count pending operational application",
    });
  }

  return rows
    .filter((row) => matches(row, filters))
    .sort((left, right) => new Date(right.timestamp || 0) - new Date(left.timestamp || 0))
    .slice(0, 400);
}
