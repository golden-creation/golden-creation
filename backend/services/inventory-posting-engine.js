import { isolatedOperationalApplicationEnabled } from "./physical-count.service.js";
import { requireInternalTransferCompletion } from "./inventory-internal-gates.js";
import { detectInventorySchema, SCHEMA_KIND } from "./inventory-schema-compat.js";
import { convertWithVerifiedFactor } from "./inventory-unit-config.js";
import { integerCompatibleQuantity } from "./inventory-spreadsheet-mapping.js";
import { loadVerifiedConversion, loadVerifiedUnitFactor, recordConversionHistory } from "./inventory-uom-conversion.service.js";
import { loadProductInventoryUom } from "./inventory-unit-config.js";
import {
  assertLedgerMatchesStock,
  detectDurableLedger,
  historicalStockMovementLedgerReady,
  ledgerKindFor,
  ledgerMovementKey,
  recordDurableLedgerEntry,
  requireDurableLedger,
} from "./inventory-ledger.service.js";

export const POSTING_GATES = {
  productionPostingEnabled: false,
  websiteStockWrites: false,
  busyBookStockWrites: false,
  busyApiNetworkEnabled: false,
  googleSheetsSyncEnabled: false,
  assumedFactorOne: false,
};

const VERIFIED_CONVERSION_SOURCE = "product_unit_conversions.factor_to_base";

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function text(value) {
  return String(value ?? "").trim();
}

function qtyNumber(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseJson(value) {
  if (!value) return {};
  if (typeof value === "object") return value;
  try {
    return JSON.parse(value);
  } catch {
    return {};
  }
}

export function isolatedPostingEnabled(env = process.env) {
  return isolatedOperationalApplicationEnabled(env);
}

async function tableExists(query, table) {
  const rows = await query(
    "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
    [table]
  );
  return Number(rows[0]?.n || 0) > 0;
}

async function columnType(query, table, column) {
  const rows = await query(
    `SELECT COLUMN_TYPE AS column_type
       FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = ?
        AND COLUMN_NAME = ?`,
    [table, column]
  ).catch(() => []);
  return String(rows[0]?.column_type || "").toLowerCase();
}

async function historicalPostingReady(query, detection) {
  const stockType = await columnType(query, "product_stock_counts", "stock_on_hand");
  if (!stockType.startsWith("decimal")) {
    return { ok: false, reason: "product_stock_counts.stock_on_hand must remain DECIMAL", detection };
  }
  const variantColumn = await columnType(query, "product_stock_counts", "variant_id");
  if (variantColumn) {
    return { ok: false, reason: "product_stock_counts.variant_id is not a compatible stock identity", detection };
  }
  const tables = [
    "product_stock_counts",
    "product_stock_audit_logs",
    "inventory_sheet_sync_history",
    "inventory_locations",
    "product_unit_conversions",
    "product_unit_config_versions",
    "inventory_unit_master",
  ];
  for (const table of tables) {
    if (!(await tableExists(query, table))) return { ok: false, reason: `missing_${table}`, detection };
  }
  if (await tableExists(query, "inventory_order_movements")) {
    return { ok: false, reason: "duplicate_authoritative_ledger", detection };
  }
  const ledger = await historicalStockMovementLedgerReady(query);
  if (!ledger.ok) return { ok: false, reason: ledger.reason, detection };
  return { ok: true, detection, ledgerMode: "historical_stock_movements" };
}

export async function postingSchemaReady(query) {
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.STEP43) {
    const tables = [
      "product_stock_counts",
      "inventory_variant_stock_counts",
      "product_stock_audit_logs",
      "inventory_sheet_sync_history",
      "inventory_item_map",
      "inventory_order_movements",
    ];
    for (const table of tables) {
      if (!(await tableExists(query, table))) return { ok: false, reason: `missing_${table}`, detection };
    }
    return { ok: true, detection, ledgerMode: "step43_order_movements" };
  }
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    return historicalPostingReady(query, detection);
  }
  return { ok: false, reason: detection?.kind || "unknown", detection };
}

export async function requireIsolatedPosting(query, env = process.env) {
  if (!isolatedPostingEnabled(env)) {
    throw httpError("Operational inventory posting stays disabled outside isolated synthetic databases", 409);
  }
  const ready = await postingSchemaReady(query);
  if (!ready.ok) {
    throw httpError(`Isolated posting schema is not compatible: ${ready.reason}`, 409);
  }
  return ready;
}

export async function requireInternalOrIsolatedTransferPosting(query, { sourceBucket, destinationBucket, approvedWorkflow = false } = {}, env = process.env) {
  if (isolatedPostingEnabled(env)) return requireIsolatedPosting(query, env);
  if (!approvedWorkflow) {
    throw httpError("Approved transfer completion stays disabled outside the internal receipt workflow", 409);
  }
  requireInternalTransferCompletion(sourceBucket, destinationBucket, env);
  const ready = await postingSchemaReady(query);
  if (!ready.ok) {
    throw httpError(`Internal transfer posting schema is not compatible: ${ready.reason}`, 409);
  }
  return ready;
}

export function resolveInventoryQuantity(line = {}) {
  const quantity = qtyNumber(line.quantity ?? line.inventoryQuantity ?? line.closingQty ?? line.newCount);
  if (quantity === null) return { ok: false, reason: "Quantity is required", assumedFactorOne: false };
  const entered = text(line.uom || line.inventoryUom);
  const verified = text(line.verifiedUom || line.inventoryUom);
  if (!verified) return { ok: false, reason: "Verified UOM is missing", assumedFactorOne: false };
  if (!entered || entered.toLowerCase() === verified.toLowerCase()) {
    return { ok: true, quantity, inventoryUom: verified, assumedFactorOne: false, converted: false };
  }
  if (line.factorToBase == null || line.factorToBase === "") {
    return { ok: false, reason: "Verified UOM conversion is missing", assumedFactorOne: false };
  }
  const converted = convertWithVerifiedFactor({
    quantity,
    factorToBase: line.factorToBase,
    source: line.factorSource || VERIFIED_CONVERSION_SOURCE,
  });
  if (!converted.ok) return { ok: false, reason: converted.reason || "UOM conversion is blocked", assumedFactorOne: false };
  const inventoryQuantity = Number(converted.baseQuantity);
  if (!Number.isFinite(inventoryQuantity)) {
    return { ok: false, reason: "Converted inventory quantity is invalid", assumedFactorOne: false };
  }
  return {
    ok: true,
    quantity: inventoryQuantity,
    inventoryUom: verified,
    assumedFactorOne: false,
    converted: true,
  };
}

async function loadMappedUom(query, { productId, variantId }) {
  const rows = await query(
    `SELECT inventory_uom FROM inventory_item_map
      WHERE product_id = ?
        AND ((variant_id IS NULL AND ? IS NULL) OR variant_id = ?)
        AND mapping_status = 'mapped'
      LIMIT 1`,
    [productId, variantId || null, variantId || null]
  ).catch(() => []);
  return text(rows[0]?.inventory_uom);
}

export async function hydratePostingLine(query, line = {}) {
  const productId = Number(line.productId);
  const variantId = line.variantId ? Number(line.variantId) : null;
  if (!productId) throw httpError("Product identity is required", 422);
  if (variantId) {
    const ledger = await detectDurableLedger(query).catch(() => null);
    if (ledger?.mode === "historical_stock_movements" || !(await tableExists(query, "inventory_variant_stock_counts"))) {
      throw httpError("Variant-level posting is blocked until a compatible stock identity model exists", 409);
    }
  }
  let verifiedUom = text(line.verifiedUom) || await loadMappedUom(query, { productId, variantId });
  if (!verifiedUom) {
    const historicalUom = await loadProductInventoryUom(query, productId);
    if (historicalUom.blocked) throw httpError(historicalUom.reason || "Verified UOM is missing", 422);
    verifiedUom = text(historicalUom.uom);
  }
  const hydrated = { ...line, productId, variantId, verifiedUom };
  const entered = text(line.uom || line.inventoryUom);
  if (entered && verifiedUom && entered.toLowerCase() !== verifiedUom.toLowerCase() && (hydrated.factorToBase == null || hydrated.factorToBase === "")) {
    const loaded = await loadVerifiedConversion(query, {
      productId,
      variantId,
      fromUom: entered,
      toUom: verifiedUom,
    });
    if (!loaded.ok) throw httpError(loaded.reason, 422);
    hydrated.factorToBase = loaded.factor;
    hydrated.factorSource = loaded.source;
    hydrated.conversionApprovalStatus = loaded.approvalStatus;
  }
  const conversion = resolveInventoryQuantity({
    ...hydrated,
    quantity: line.quantity ?? line.inventoryQuantity ?? line.closingQty ?? line.newCount,
  });
  if (!conversion.ok) throw httpError(conversion.reason, 422);
  const unitFactor = await loadVerifiedUnitFactor(query, {
    productId,
    unit: text(line.uom || line.inventoryUom || verifiedUom),
  });
  if (!unitFactor.ok && (await detectDurableLedger(query).catch(() => null))?.mode === "historical_stock_movements") {
    throw httpError(unitFactor.reason || "Verified UOM conversion is missing", 422);
  }
  return {
    ...hydrated,
    conversion,
    factorToBase: unitFactor.factor ?? hydrated.factorToBase,
    conversionFactor: hydrated.factorToBase ?? null,
    factorSource: hydrated.factorSource || unitFactor.source,
    unitConfigVersionId: unitFactor.unitConfigVersionId || hydrated.unitConfigVersionId || null,
    originalQuantity: line.quantity ?? line.inventoryQuantity ?? line.closingQty ?? line.newCount,
    originalUnit: text(line.uom || line.inventoryUom || verifiedUom),
  };
}

async function readStock(query, { productId, variantId, bucket, forUpdate = false }) {
  if (variantId) {
    if (!(await tableExists(query, "inventory_variant_stock_counts"))) {
      throw httpError("Variant-level posting is blocked until a compatible stock identity model exists", 409);
    }
    const rows = await query(
      `SELECT stock_on_hand, inventory_uom FROM inventory_variant_stock_counts WHERE variant_id = ? AND bucket = ? LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
      [variantId, bucket]
    );
    if (!rows[0]) return { recorded: false, quantity: null, reserved: 0 };
    return { recorded: true, quantity: Number(rows[0].stock_on_hand), reserved: 0, uom: rows[0].inventory_uom };
  }
  const rows = await query(
    `SELECT stock_on_hand, reserved_stock FROM product_stock_counts WHERE product_id = ? AND bucket = ? LIMIT 1${forUpdate ? " FOR UPDATE" : ""}`,
    [productId, bucket]
  );
  if (!rows[0] || rows[0].stock_on_hand === null || rows[0].stock_on_hand === undefined) {
    return { recorded: false, quantity: null, reserved: Number(rows[0]?.reserved_stock || 0) };
  }
  return {
    recorded: true,
    quantity: Number(rows[0].stock_on_hand),
    reserved: Number(rows[0].reserved_stock || 0),
  };
}

async function writeStock(query, { productId, variantId, bucket, quantity, uom, decimalStock = false }) {
  if (variantId) {
    if (decimalStock || !(await tableExists(query, "inventory_variant_stock_counts"))) {
      throw httpError("Variant-level posting is blocked until a compatible stock identity model exists", 409);
    }
    await query(
      `INSERT INTO inventory_variant_stock_counts
        (product_id, variant_id, bucket, stock_on_hand, inventory_uom, verified)
       VALUES (?, ?, ?, ?, ?, 1)
       ON DUPLICATE KEY UPDATE stock_on_hand = VALUES(stock_on_hand), inventory_uom = VALUES(inventory_uom), verified = 1`,
      [productId, variantId, bucket, quantity, uom || ""]
    );
    return;
  }
  if (!decimalStock && !integerCompatibleQuantity(quantity)) {
    throw httpError("Product-level physical stock requires an integer-compatible quantity", 422);
  }
  await query(
    `INSERT INTO product_stock_counts (product_id, bucket, stock_on_hand, reserved_stock, reorder_level)
     VALUES (?, ?, ?, 0, 0)
     ON DUPLICATE KEY UPDATE stock_on_hand = VALUES(stock_on_hand)`,
    [productId, bucket, decimalStock ? quantity : Math.round(quantity)]
  );
}

async function writeAudit(query, entry) {
  await query(
    `INSERT INTO product_stock_audit_logs
      (product_id, bucket, previous_stock, new_stock, previous_reorder_level, new_reorder_level, adjustment_type, quantity_delta, reason, changed_by, actor)
     VALUES (?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?)`,
    [
      entry.productId,
      entry.bucket,
      entry.before,
      entry.after,
      entry.adjustmentType,
      entry.after - entry.before,
      String(entry.reason || "").slice(0, 255),
      entry.actorId || null,
      entry.actor || "isolated-posting",
    ]
  );
}

export async function postingIdentityExists(query, identity) {
  const rows = await query(
    "SELECT id, status, error_json FROM inventory_sheet_sync_history WHERE sync_ref = ? LIMIT 1",
    [identity]
  );
  if (!rows[0]) return null;
  return { ...rows[0], payload: parseJson(rows[0].error_json) };
}

export async function recordPostingIdentity(query, { identity, status, payload, actorId }) {
  await query(
    `INSERT INTO inventory_sheet_sync_history
      (sync_ref, spreadsheet_id, worksheet_key, row_count, accepted_count, rejected_count, conflict_count, status, preview_only, actor_id, error_json)
     VALUES (?, 'inventory-posting', 'inventory_posting', ?, ?, 0, 0, ?, 0, ?, ?)`,
    [identity, payload.lines?.length || 1, payload.lines?.length || 1, status, actorId || null, JSON.stringify(payload)]
  );
}

export async function websiteOrderAlreadyDeducted(query, websiteOrderRef, productId) {
  const ref = text(websiteOrderRef);
  if (!ref) return false;
  const orders = await query(
    "SELECT id, physical_stock_deducted_at, stock_restored_at FROM orders WHERE order_number = ? LIMIT 1",
    [ref]
  );
  if (!orders[0]) return false;
  if (orders[0].stock_restored_at) return false;
  const items = await query(
    "SELECT id FROM order_items WHERE order_id = ? AND product_id = ? LIMIT 1",
    [orders[0].id, productId]
  );
  return Boolean(items[0] && orders[0].physical_stock_deducted_at);
}

export async function applyPhysicalDelta(query, line, admin = null) {
  const bucket = text(line.bucket);
  if (!["shop", "warehouse"].includes(bucket)) throw httpError("Physical posting is limited to Shop and Warehouse", 422);
  const hydrated = line.conversion ? line : await hydratePostingLine(query, line);
  const conversion = hydrated.conversion;
  const current = await readStock(query, { ...hydrated, bucket, forUpdate: true });
  if (!current.recorded && line.requireRecorded !== false) {
    throw httpError("Physical stock is not recorded. Missing counts are not treated as zero.", 409);
  }
  const before = current.recorded ? current.quantity : 0;
  const after = line.setQuantity != null ? Number(line.setQuantity) : before + Number(line.delta);
  if (!Number.isFinite(after)) throw httpError("Posted quantity is invalid", 422);
  if (after < 0) throw httpError("Posting would create negative physical stock", 409);
  if (after - current.reserved < 0) throw httpError("Posting would overcommit reserved stock", 409);
  if (line.expectedBefore != null && Number(line.expectedBefore) !== before) {
    throw httpError("Concurrent stock change detected", 409);
  }
  const ledger = await requireDurableLedger(query);
  await writeStock(query, {
    productId: hydrated.productId,
    variantId: hydrated.variantId,
    bucket,
    quantity: after,
    uom: conversion.inventoryUom,
    decimalStock: ledger.mode === "historical_stock_movements",
  });
  await writeAudit(query, {
    productId: hydrated.productId,
    bucket,
    before,
    after,
    adjustmentType: String(line.adjustmentType || "isolated_post").slice(0, 30),
    reason: line.reason || line.reference || "Isolated inventory posting",
    actorId: admin?.id,
    actor: admin?.name || admin?.email,
  });
  const kind = ledgerKindFor(line.adjustmentType, line.reason);
  const identity = text(line.ledgerIdentity || line.reference || line.sessionRef || `${kind}:${hydrated.productId}:${bucket}`);
  const movementKey = ledgerMovementKey({
    identity,
    bucket,
    productId: hydrated.productId,
    variantId: hydrated.variantId,
    kind,
    sequence: line.ledgerSequence || 0,
  });
  await recordDurableLedgerEntry(query, {
    identity,
    itemCode: hydrated.itemCode || hydrated.sku,
    productId: hydrated.productId,
    variantId: hydrated.variantId,
    bucket,
    before,
    after,
    adjustmentType: line.adjustmentType,
    reason: line.reason || line.reference || kind,
    actor: admin?.name || admin?.email,
    actorId: admin?.id,
    kind,
    movementKey,
    factorToBase: hydrated.factorToBase,
    unitConfigVersionId: hydrated.unitConfigVersionId,
    originalQuantity: hydrated.originalQuantity,
    originalUnit: hydrated.originalUnit,
  });
  await assertLedgerMatchesStock(query, {
    productId: hydrated.productId,
    variantId: hydrated.variantId,
    bucket,
    before,
    after,
    movementKey,
  });
  if (conversion.converted) {
    await recordConversionHistory(query, {
      productId: hydrated.productId,
      variantId: hydrated.variantId,
      fromUom: hydrated.uom || hydrated.inventoryUom,
      toUom: conversion.inventoryUom,
      factor: hydrated.factorToBase,
      approvalStatus: hydrated.conversionApprovalStatus || "approved",
      source: hydrated.factorSource,
      postingIdentity: identity,
    });
  }
  return {
    productId: hydrated.productId,
    variantId: hydrated.variantId || null,
    itemCode: hydrated.itemCode || hydrated.sku || null,
    bucket,
    before,
    after,
    quantity: conversion.quantity,
    reserved: current.reserved,
    assumedFactorOne: false,
    converted: conversion.converted,
    ledgerKey: movementKey,
    ledgerKind: kind,
  };
}

export async function readCombinedStock(query, { productId, variantId }) {
  const shop = await readStock(query, { productId, variantId, bucket: "shop" });
  const warehouse = await readStock(query, { productId, variantId, bucket: "warehouse" });
  return {
    shop: shop.recorded ? shop.quantity : null,
    warehouse: warehouse.recorded ? warehouse.quantity : null,
    combined: shop.recorded && warehouse.recorded ? shop.quantity + warehouse.quantity : null,
    shopReserved: shop.reserved,
    warehouseReserved: warehouse.reserved,
  };
}

export { httpError as postingError };
