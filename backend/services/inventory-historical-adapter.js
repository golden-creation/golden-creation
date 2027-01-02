import { asRowQuery, detectInventorySchema, isMissingSchemaError, SCHEMA_KIND } from "./inventory-schema-compat.js";
import {
  convertWithVerifiedFactor,
  displayUnitForConfig,
  loadUnitConfigContext,
  lookupConversionFactor,
  validateProductUnitConfig,
} from "./inventory-unit-config.js";
import { preserveItemCode } from "./inventory-reconciliation.js";

export async function readHistoricalSnapshotLines(queryLike, { snapshotId = null } = {}) {
  const query = asRowQuery(queryLike);
  const detection = await detectInventorySchema(query);
  if (detection.kind !== SCHEMA_KIND.HISTORICAL) {
    return { detection, lines: [], currentSnapshotId: null, currentBusyStockReadable: false };
  }
  const values = [];
  let sql = `
    SELECT id, snapshot_id, product_id, external_item_code, original_quantity, original_unit,
           factor_to_base, base_quantity, previous_base_quantity, unit_config_version_id,
           source_sheet, source_row
      FROM busy_stock_snapshot_lines
  `;
  if (snapshotId != null) {
    sql += " WHERE snapshot_id = ?";
    values.push(snapshotId);
  }
  sql += " ORDER BY snapshot_id, source_row, id";
  const rows = await query(sql, values);
  const lines = rows.map((row) => {
    const conversion = convertWithVerifiedFactor({
      quantity: row.original_quantity,
      factorToBase: row.factor_to_base,
      source: "busy_stock_snapshot_lines.factor_to_base",
      expectedBaseQuantity: row.base_quantity,
    });
    return {
      id: Number(row.id),
      snapshotId: Number(row.snapshot_id),
      productId: Number(row.product_id),
      itemCode: preserveItemCode(row.external_item_code),
      originalQuantity: row.original_quantity,
      originalUnit: row.original_unit,
      factorToBase: row.factor_to_base,
      baseQuantity: row.base_quantity,
      previousBaseQuantity: row.previous_base_quantity,
      unitConfigVersionId: Number(row.unit_config_version_id),
      sourceSheet: row.source_sheet,
      sourceRow: Number(row.source_row),
      conversion,
    };
  });
  return {
    detection,
    lines,
    currentSnapshotId: null,
    currentBusyStockReadable: false,
    summedHistoricalStock: false,
    blockedReason: "current_busy_snapshot_coverage_unverified",
  };
}

export async function loadHistoricalBusyIdentityIndex(queryLike) {
  const index = new Map();
  const query = asRowQuery(queryLike);
  try {
    const detection = await detectInventorySchema(query);
    if (detection.kind === SCHEMA_KIND.HISTORICAL) {
      const rows = await query(
        `SELECT external_item_code, original_unit
           FROM busy_stock_snapshot_lines`
      );
      for (const row of rows) {
        const code = preserveItemCode(row.external_item_code).trim();
        if (!code) continue;
        const current = index.get(code) || [];
        current.push(String(row.original_unit || "").trim());
        index.set(code, current);
      }
      return index;
    }
    if (detection.kind !== SCHEMA_KIND.STEP43) return index;
    const rows = await query(`
      SELECT line_row.item_code, line_row.uom
        FROM busy_stock_snapshot_lines line_row
        INNER JOIN busy_stock_snapshots snapshot_row
          ON snapshot_row.id = line_row.snapshot_id
         AND snapshot_row.status = 'confirmed'
    `);
    for (const row of rows) {
      const code = preserveItemCode(row.item_code).trim();
      if (!code) continue;
      const current = index.get(code) || [];
      current.push(String(row.uom || "").trim());
      index.set(code, current);
    }
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
  }
  return index;
}

export async function loadLatestVerifiedSnapshotDate(queryLike) {
  const query = asRowQuery(queryLike);
  try {
    const detection = await detectInventorySchema(query);
    if (detection.kind !== SCHEMA_KIND.STEP43) return "";
    const rows = await query(
      "SELECT snapshot_date FROM busy_stock_snapshots WHERE status = 'confirmed' ORDER BY snapshot_date DESC, id DESC LIMIT 1"
    );
    const value = rows[0]?.snapshot_date;
    if (!value) return "";
    if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
    return String(value).slice(0, 10);
  } catch (error) {
    if (!isMissingSchemaError(error)) throw error;
    return "";
  }
}

export async function listHistoricalBusySnapshots(queryLike) {
  const query = asRowQuery(queryLike);
  const detection = await detectInventorySchema(query);
  if (detection.kind !== SCHEMA_KIND.HISTORICAL) return [];
  const snapshots = await query(
    `SELECT snapshot_row.id, snapshot_row.batch_id, snapshot_row.effective_cutoff, snapshot_row.source_name,
            snapshot_row.status, snapshot_row.actor_id, snapshot_row.created_at, batch_row.status AS batch_status
       FROM busy_stock_snapshots snapshot_row
       LEFT JOIN inventory_import_batches batch_row ON batch_row.id = snapshot_row.batch_id
      ORDER BY snapshot_row.id DESC
      LIMIT 50`
  );
  const counts = await query(
    "SELECT snapshot_id, COUNT(*) AS n FROM busy_stock_snapshot_lines GROUP BY snapshot_id"
  );
  const countById = new Map(counts.map((row) => [Number(row.snapshot_id), Number(row.n)]));
  const latestId = snapshots[0] ? Number(snapshots[0].id) : null;
  return snapshots.map((row) => {
    const lineCount = countById.get(Number(row.id)) || 0;
    const status = String(row.status || "");
    const superseded = status === "Superseded";
    const integrityException = status === "Posted" && lineCount === 0;
    return {
      id: Number(row.id),
      historical: true,
      batchId: row.batch_id == null ? null : Number(row.batch_id),
      batchStatus: row.batch_status || null,
      row_count: lineCount,
      accepted_count: lineCount,
      rejected_count: 0,
      snapshot_date: row.effective_cutoff,
      effectiveCutoff: row.effective_cutoff,
      source_name: row.source_name,
      file_name: row.source_name,
      status,
      actorId: row.actor_id,
      createdAt: row.created_at,
      currentBusyStockReadable: false,
      completeSnapshot: false,
      excludedFromCurrentStock: superseded,
      integrityException,
      coverageStatus: integrityException
        ? "integrity_exception"
        : superseded
          ? "superseded"
          : Number(row.id) === latestId
            ? "latest_unverified_coverage"
            : "historical_unverified_coverage",
    };
  });
}

export async function loadHistoricalBusyImportDetail(queryLike, snapshotId) {
  const historical = await readHistoricalSnapshotLines(queryLike, { snapshotId });
  if (historical.detection.kind !== SCHEMA_KIND.HISTORICAL) return null;
  const query = asRowQuery(queryLike);
  const snapshots = await query(
    `SELECT id, batch_id, effective_cutoff, source_name, status, actor_id, created_at
       FROM busy_stock_snapshots WHERE id = ? LIMIT 1`,
    [snapshotId]
  );
  if (!snapshots[0]) return null;
  return {
    snapshot: {
      id: Number(snapshots[0].id),
      historical: true,
      batchId: snapshots[0].batch_id,
      snapshot_date: snapshots[0].effective_cutoff,
      effectiveCutoff: snapshots[0].effective_cutoff,
      source_name: snapshots[0].source_name,
      status: snapshots[0].status,
      currentBusyStockReadable: false,
      completeSnapshot: false,
    },
    lines: historical.lines,
    errors: [],
    currentBusyStockReadable: false,
    summedHistoricalStock: false,
  };
}

export async function readHistoricalTransferLines(queryLike) {
  const query = asRowQuery(queryLike);
  const detection = await detectInventorySchema(query);
  if (detection.kind !== SCHEMA_KIND.HISTORICAL || !detection.tables?.inventory_transfer_lines) {
    return { detection, lines: [], headerStatusAssumed: false };
  }
  const rows = await query(
    `SELECT line_row.id, line_row.transfer_id, line_row.product_id, product_row.sku,
            line_row.entered_quantity, line_row.entered_unit_code, line_row.actual_unit_code,
            line_row.factor_to_base, line_row.base_quantity, line_row.created_at
       FROM inventory_transfer_lines line_row
       LEFT JOIN products product_row ON product_row.id = line_row.product_id
      ORDER BY line_row.id`
  );
  return {
    detection,
    headerStatusAssumed: false,
    movementSemanticsAssumed: false,
    lines: rows.map((row) => ({
      id: String(row.id),
      transferId: String(row.transfer_id),
      productId: Number(row.product_id),
      sku: preserveItemCode(row.sku),
      enteredQuantity: row.entered_quantity,
      enteredUnitCode: row.entered_unit_code,
      actualUnitCode: row.actual_unit_code,
      factorToBase: row.factor_to_base,
      baseQuantity: row.base_quantity,
      createdAt: row.created_at,
      conversion: convertWithVerifiedFactor({
        quantity: row.entered_quantity,
        factorToBase: row.factor_to_base,
        source: "inventory_transfer_lines.factor_to_base",
        expectedBaseQuantity: row.base_quantity,
      }),
    })),
  };
}

export async function attachHistoricalInventoryUom(queryLike, items = []) {
  const context = await loadUnitConfigContext(queryLike);
  if (context.detection.kind !== SCHEMA_KIND.HISTORICAL) return items;
  const unitIds = new Set(context.units.map((row) => Number(row.id)));
  const products = new Map(context.products.map((row) => [Number(row.id), row]));
  const configs = new Map(context.configs.map((row) => [Number(row.id), row]));
  return items.map((item) => {
    const product = products.get(Number(item.productId));
    const config = configs.get(Number(product?.active_unit_config_id));
    const validation = validateProductUnitConfig({ product, config, unitIds });
    const enteredFactor = validation.ok
      ? lookupConversionFactor(context.conversions, config.id, config.main_unit_id)
      : { factor: null };
    const websiteFactor = validation.ok
      ? lookupConversionFactor(context.conversions, config.id, config.website_unit_id)
      : { factor: null };
    return {
      ...item,
      inventoryUom: validation.ok ? (displayUnitForConfig(config, context.aliases) || item.inventoryUom) : item.inventoryUom,
      uomSource: "product_unit_config_versions",
      conversionBlocked: !(enteredFactor.factor && websiteFactor.factor),
      historicalBusyEvidence: true,
      busyBookStock: null,
      busyBookStockLabel: "Not Imported",
      shopStockLabel: item.shopStock == null ? "Not Counted" : item.shopStockLabel,
      warehouseStockLabel: item.warehouseStock == null ? "Not Counted" : item.warehouseStockLabel,
      countVerification: item.shopStock == null || item.warehouseStock == null ? "Not Counted" : item.countVerification,
      reconciliationStatus: "red",
    };
  });
}
