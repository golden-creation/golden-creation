function text(value) {
  return String(value ?? "").trim();
}

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

async function tableExists(query, table) {
  const rows = await query(
    "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
    [table]
  ).catch(() => [{ n: 0 }]);
  return Number(rows[0]?.n || 0) > 0;
}

async function tableColumns(query, table) {
  const rows = await query(
    `SELECT COLUMN_NAME AS column_name
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?`,
    [table]
  ).catch(() => []);
  return new Set(rows.map((row) => String(row.column_name)));
}

async function uniqueIndexPresent(query, table, indexName, columns) {
  const rows = await query(
    `SELECT INDEX_NAME AS index_name, NON_UNIQUE AS non_unique, COLUMN_NAME AS column_name, SEQ_IN_INDEX AS seq
       FROM information_schema.STATISTICS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
        AND INDEX_NAME = ?
      ORDER BY SEQ_IN_INDEX`,
    [table, indexName]
  ).catch(() => []);
  if (!rows.length || Number(rows[0].non_unique) !== 0) return false;
  return columns.every((column, index) => String(rows[index]?.column_name) === column);
}

export const LEDGER_KINDS = {
  count_approval: "opening_physical_stock",
  manual_purchase: "purchase",
  manual_sale: "sale",
  transfer_out: "stock_transfer",
  transfer_in: "stock_transfer",
  stock_addition: "stock_adjustment",
  stock_removal: "stock_adjustment",
  isolated_post: "stock_adjustment",
  reversal: "authorized_reversal",
  btc_resolution: "btc_resolution",
  website_sync: "website_stock_sync",
};

export const HISTORICAL_MOVEMENT_COLUMNS = [
  "id",
  "product_id",
  "location_id",
  "signed_base_quantity",
  "balance_after",
  "movement_type",
  "source_type",
  "source_reference",
  "source_line_id",
  "effective_at",
  "original_quantity",
  "original_unit",
  "factor_to_base",
  "unit_config_version_id",
  "reversal_of_id",
  "actor_id",
  "reason",
];

export function ledgerKindFor(adjustmentType, reason = "") {
  if (text(reason) === "btc_resolution") return "btc_resolution";
  return LEDGER_KINDS[text(adjustmentType)] || "stock_adjustment";
}

export function ledgerMovementKey({ identity, bucket, productId, variantId, kind, sequence = 0 }) {
  return `led:${text(identity).slice(0, 80)}:${text(kind).slice(0, 24)}:${text(bucket).slice(0, 12)}:${Number(productId) || 0}:${Number(variantId) || 0}:${Number(sequence) || 0}`.slice(0, 160);
}

export async function historicalStockMovementLedgerReady(query) {
  if (!(await tableExists(query, "inventory_stock_movements"))) {
    return { ok: false, reason: "missing_inventory_stock_movements" };
  }
  const columns = await tableColumns(query, "inventory_stock_movements");
  const missing = HISTORICAL_MOVEMENT_COLUMNS.filter((column) => !columns.has(column));
  if (missing.length) return { ok: false, reason: `inventory_stock_movements missing ${missing.join(",")}` };
  if (!columns.has("posting_identity")) {
    return { ok: false, reason: "missing_posting_identity" };
  }
  if (!(await uniqueIndexPresent(query, "inventory_stock_movements", "uq_inventory_stock_movement_posting_identity", ["posting_identity"]))) {
    return { ok: false, reason: "missing_posting_identity_unique" };
  }
  return { ok: true, reason: null, columns };
}

export async function detectDurableLedger(query) {
  const historical = await historicalStockMovementLedgerReady(query);
  if (historical.ok) {
    if (await tableExists(query, "inventory_order_movements")) {
      throw httpError("Duplicate authoritative ledgers are not allowed: inventory_order_movements and inventory_stock_movements", 409);
    }
    return { mode: "historical_stock_movements", table: "inventory_stock_movements" };
  }
  if (await tableExists(query, "inventory_order_movements")) {
    return { mode: "step43_order_movements", table: "inventory_order_movements" };
  }
  throw httpError(`Durable inventory ledger is not compatible: ${historical.reason}`, 409);
}

export async function requireDurableLedger(query) {
  const ledger = await detectDurableLedger(query);
  if (!(await tableExists(query, "product_stock_audit_logs"))) {
    throw httpError("Durable inventory audit table product_stock_audit_logs is missing", 409);
  }
  return ledger;
}

async function resolveLocationId(query, bucket) {
  if (!(await tableExists(query, "inventory_locations"))) {
    throw httpError("inventory_locations is required to reuse inventory_stock_movements", 409);
  }
  const rows = await query(
    `SELECT id, code, stock_bucket, status
       FROM inventory_locations
      WHERE stock_bucket = ?
        AND status = 'Active'`,
    [bucket]
  );
  if (rows.length !== 1) {
    throw httpError(`Physical location for ${bucket} is missing or ambiguous`, 409);
  }
  return Number(rows[0].id);
}

async function recordHistoricalLedgerEntry(query, entry, movementKey) {
  const existing = await query(
    "SELECT id FROM inventory_stock_movements WHERE posting_identity = ? LIMIT 1",
    [movementKey]
  );
  if (existing[0]) throw httpError("Duplicate ledger entry already recorded", 409);
  if (entry.variantId) {
    throw httpError("Variant-level posting is blocked until a compatible stock identity model exists", 409);
  }
  const factor = Number(entry.factorToBase);
  if (!Number.isFinite(factor) || factor <= 0) {
    throw httpError("Verified UOM conversion is missing", 422);
  }
  if (!entry.unitConfigVersionId) {
    throw httpError("Verified unit configuration is missing", 422);
  }
  const locationId = await resolveLocationId(query, entry.bucket);
  const signed = Number(entry.after) - Number(entry.before);
  await query(
    `INSERT INTO inventory_stock_movements
      (product_id, location_id, signed_base_quantity, balance_after, movement_type, source_type, source_reference,
       source_line_id, effective_at, original_quantity, original_unit, factor_to_base, unit_config_version_id,
       reversal_of_id, actor_id, reason, posting_identity)
     VALUES (?, ?, ?, ?, ?, 'inventory_posting', ?, NULL, CURRENT_TIMESTAMP, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    [
      entry.productId,
      locationId,
      signed,
      entry.after,
      text(entry.kind).slice(0, 40) || "stock_adjustment",
      text(entry.identity).slice(0, 190) || movementKey,
      entry.originalQuantity ?? Math.abs(signed),
      text(entry.originalUnit).slice(0, 80) || null,
      factor,
      entry.unitConfigVersionId,
      entry.actorId || null,
      text(entry.reason || entry.notes).slice(0, 500) || entry.kind,
      movementKey,
    ]
  );
  return { movementKey, kind: entry.kind, previousBalance: entry.before, newBalance: entry.after, locationId };
}

async function recordStep43LedgerEntry(query, entry, movementKey, kind) {
  const existing = await query(
    "SELECT id FROM inventory_order_movements WHERE movement_key = ? LIMIT 1",
    [movementKey]
  );
  if (existing[0]) throw httpError("Duplicate ledger entry already recorded", 409);
  await query(
    `INSERT INTO inventory_order_movements
      (movement_key, order_id, order_number, item_code, product_id, variant_id, location, quantity,
       previous_balance, new_balance, movement_kind, application_status, actor, notes)
     VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'applied', ?, ?)`,
    [
      movementKey,
      text(entry.identity).slice(0, 80) || null,
      text(entry.itemCode).slice(0, 120) || null,
      entry.productId || null,
      entry.variantId || null,
      text(entry.bucket).slice(0, 40) || null,
      Number(entry.after) - Number(entry.before),
      entry.before,
      entry.after,
      kind,
      text(entry.actor).slice(0, 160) || "inventory-posting",
      text(entry.reason || entry.notes).slice(0, 500) || kind,
    ]
  );
  return { movementKey, kind, previousBalance: entry.before, newBalance: entry.after };
}

export async function recordDurableLedgerEntry(query, entry = {}) {
  const ledger = await requireDurableLedger(query);
  const kind = entry.kind || ledgerKindFor(entry.adjustmentType, entry.reason);
  const movementKey = entry.movementKey || ledgerMovementKey({
    identity: entry.identity,
    bucket: entry.bucket,
    productId: entry.productId,
    variantId: entry.variantId,
    kind,
    sequence: entry.sequence,
  });
  if (ledger.mode === "historical_stock_movements") {
    return recordHistoricalLedgerEntry(query, { ...entry, kind }, movementKey);
  }
  return recordStep43LedgerEntry(query, entry, movementKey, kind);
}

export async function assertLedgerMatchesStock(query, entry = {}) {
  const rows = entry.variantId
    ? await query(
      "SELECT stock_on_hand FROM inventory_variant_stock_counts WHERE variant_id = ? AND bucket = ? LIMIT 1",
      [entry.variantId, entry.bucket]
    )
    : await query(
      "SELECT stock_on_hand FROM product_stock_counts WHERE product_id = ? AND bucket = ? LIMIT 1",
      [entry.productId, entry.bucket]
    );
  const stock = Number(rows[0]?.stock_on_hand);
  if (!Number.isFinite(stock) || stock !== Number(entry.after)) {
    throw httpError("Ledger entry does not match the posted physical stock", 409);
  }
  const ledger = await detectDurableLedger(query);
  if (ledger.mode === "historical_stock_movements") {
    const movement = await query(
      `SELECT balance_after, signed_base_quantity, posting_identity
         FROM inventory_stock_movements
        WHERE posting_identity = ?
        LIMIT 1`,
      [entry.movementKey]
    );
    const previous = Number(movement[0]?.balance_after) - Number(movement[0]?.signed_base_quantity);
    if (!movement[0] || Number(movement[0].balance_after) !== Number(entry.after) || previous !== Number(entry.before)) {
      throw httpError("Durable ledger entry is missing or inconsistent", 409);
    }
    return true;
  }
  const orderLedger = await query(
    "SELECT previous_balance, new_balance, application_status FROM inventory_order_movements WHERE movement_key = ? LIMIT 1",
    [entry.movementKey]
  );
  if (!orderLedger[0] || Number(orderLedger[0].new_balance) !== Number(entry.after) || Number(orderLedger[0].previous_balance) !== Number(entry.before)) {
    throw httpError("Durable ledger entry is missing or inconsistent", 409);
  }
  return true;
}

export async function listOpeningPhysicalStock(query) {
  const products = await query(
    `SELECT p.id AS product_id, p.sku, c.bucket, c.stock_on_hand, c.reserved_stock
       FROM product_stock_counts c
       INNER JOIN products p ON p.id = c.product_id
      ORDER BY p.id, c.bucket`
  ).catch(() => []);
  const variants = await query(
    `SELECT product_id, variant_id, bucket, stock_on_hand, inventory_uom
       FROM inventory_variant_stock_counts
      ORDER BY variant_id, bucket`
  ).catch(() => []);
  return {
    fabricatedTransactions: false,
    note: "Opening balances are the currently recorded physical quantities. Historical transactions are not invented.",
    products,
    variants,
  };
}

export async function listDurableInventoryLedger(query, filters = {}) {
  const ledger = await detectDurableLedger(query).catch(() => null);
  const sku = text(filters.sku);
  const kind = text(filters.kind);
  let rows = [];
  if (ledger?.mode === "historical_stock_movements") {
    const movements = await query(
      `SELECT m.id, m.posting_identity, m.product_id, p.sku AS item_code, loc.stock_bucket AS location,
              m.signed_base_quantity, m.balance_after, m.movement_type, m.source_type, m.source_reference,
              m.original_quantity, m.original_unit, m.factor_to_base, m.actor_id, m.reason, m.effective_at
         FROM inventory_stock_movements m
         LEFT JOIN products p ON p.id = m.product_id
         LEFT JOIN inventory_locations loc ON loc.id = m.location_id
        ORDER BY m.id DESC
        LIMIT 300`
    ).catch(() => []);
    rows = movements
      .filter((row) => !sku || text(row.item_code).includes(sku))
      .filter((row) => !kind || text(row.movement_type) === kind)
      .map((row) => ({
        source: "inventory_stock_movements",
        kind: row.movement_type,
        identity: row.posting_identity || row.source_reference,
        sku: row.item_code,
        location: row.location,
        quantity: row.signed_base_quantity,
        previousBalance: Number(row.balance_after) - Number(row.signed_base_quantity),
        newBalance: row.balance_after,
        status: row.posting_identity ? "applied" : "historical_read_only",
        actor: row.actor_id,
        notes: row.reason,
        factorToBase: row.factor_to_base,
        timestamp: row.effective_at,
      }));
  } else {
    const movements = await query(
      `SELECT id, movement_key, order_number, item_code, product_id, variant_id, location, quantity,
              previous_balance, new_balance, movement_kind, application_status, actor, notes, created_at
         FROM inventory_order_movements
        ORDER BY id DESC
        LIMIT 300`
    ).catch(() => []);
    rows = movements
      .filter((row) => !sku || text(row.item_code).includes(sku))
      .filter((row) => !kind || text(row.movement_kind) === kind)
      .map((row) => ({
        source: "inventory_order_movements",
        kind: row.movement_kind,
        identity: row.order_number,
        sku: row.item_code,
        location: row.location,
        quantity: row.quantity,
        previousBalance: row.previous_balance,
        newBalance: row.new_balance,
        status: row.application_status,
        actor: row.actor,
        notes: row.notes,
        timestamp: row.created_at,
      }));
  }
  const website = await query(
    `SELECT b.id, b.batch_ref, b.status, b.applied, b.website_stock_changed, b.created_at, l.item_code,
            l.current_website_stock, l.proposed_website_stock, l.application_status
       FROM inventory_website_sync_batches b
       LEFT JOIN inventory_website_sync_lines l ON l.batch_id = b.id
      ORDER BY b.id DESC
      LIMIT 200`
  ).catch(() => []);
  const websiteRows = website.map((row) => ({
    source: "inventory_website_sync_batches",
    kind: "website_stock_sync",
    identity: row.batch_ref,
    sku: row.item_code,
    location: "website",
    quantity: row.proposed_website_stock,
    previousBalance: row.current_website_stock,
    newBalance: Number(row.applied) === 1 ? row.proposed_website_stock : row.current_website_stock,
    status: row.application_status || row.status,
    actor: null,
    notes: Number(row.website_stock_changed) === 1 ? "Website stock changed" : "Website stock unchanged",
    timestamp: row.created_at,
  }));
  return {
    opening: await listOpeningPhysicalStock(query),
    rows,
    websiteSyncHistory: websiteRows,
    websiteSyncExecutionEnabled: false,
    fabricatedTransactions: false,
    ledgerSource: ledger?.table || null,
  };
}
