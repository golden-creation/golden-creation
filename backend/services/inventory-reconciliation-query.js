import {
  DISPLAY,
  classifyReconciliationStatus,
  preserveItemCode,
  websitePhysicalComparison,
} from "./inventory-reconciliation.js";
import { attachHistoricalInventoryUom } from "./inventory-historical-adapter.js";
import { detectInventorySchema, SCHEMA_KIND } from "./inventory-schema-compat.js";
import { loadHistoricalBusyEvidence, loadHistoricalLocations } from "./inventory-q5-compat.js";
import { overlayVerifiedInventoryEvidence } from "./verified-inventory-evidence.js";

function number(value, fallback = 0) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function clean(value) {
  return String(value || "").trim();
}

function pagination(query = {}, maximum = 100) {
  const page = Math.max(1, number(query.page, 1));
  const limit = Math.min(maximum, Math.max(1, number(query.limit, 50)));
  return { page, limit, offset: (page - 1) * limit };
}

function isMissingTableError(error) {
  return error?.code === "ER_NO_SUCH_TABLE" || error?.errno === 1146;
}

async function tableExists(query, table) {
  const rows = await query(
    "SELECT 1 AS present FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = ? LIMIT 1",
    [table]
  );
  return Boolean(rows[0]);
}

function recordedQuantity(rowPresent, value) {
  if (!rowPresent) return { recorded: false, quantity: null };
  if (value === null || value === undefined || value === "") return { recorded: true, quantity: null };
  const parsed = Number(value);
  return { recorded: true, quantity: Number.isFinite(parsed) ? parsed : null };
}

export function mapReconciliationSourceRow(row = {}, skuIndex = new Map()) {
  const itemCode = preserveItemCode(row.item_code);
  const skuKey = itemCode.trim();
  const skuMeta = skuIndex.get(skuKey) || { count: skuKey ? 1 : 0 };
  const variantPending = Boolean(Number(row.variant_pending));
  const shop = recordedQuantity(row.shop_id != null && !variantPending, row.shop_stock);
  const warehouse = recordedQuantity(row.warehouse_id != null && !variantPending, row.warehouse_stock);
  const mappedBySnapshot = row.busy_match_status === "mapped" || Boolean(row.busy_product_id);
  const classified = classifyReconciliationStatus({
    itemCode,
    mapped: mappedBySnapshot || (Boolean(skuKey) && skuMeta.count === 1),
    ambiguous: skuMeta.count > 1 || row.busy_match_status === "ambiguous",
    variantPending,
    busyBookStock: row.busy_closing_qty === null || row.busy_closing_qty === undefined ? null : row.busy_closing_qty,
    busyUom: row.busy_uom || null,
    inventoryUom: row.inventory_uom || row.busy_uom || null,
    shopRecorded: shop.recorded,
    shopStock: shop.quantity,
    shopVerified: Boolean(Number(row.shop_verified)),
    warehouseRecorded: warehouse.recorded,
    warehouseStock: warehouse.quantity,
    warehouseVerified: Boolean(Number(row.warehouse_verified)),
    countConflict: Boolean(Number(row.count_conflict)),
    countStale: Boolean(Number(row.count_stale)),
  });
  const websiteStock = row.website_stock === null || row.website_stock === undefined
    ? null
    : Number(row.website_stock);
  const websitePhysical = websitePhysicalComparison({
    websiteStock,
    shopStock: shop.quantity,
    warehouseStock: warehouse.quantity,
    shopVerified: Boolean(Number(row.shop_verified)),
    warehouseVerified: Boolean(Number(row.warehouse_verified)),
    variantPending,
  });

  return {
    id: `${row.product_id}:${row.variant_id || 0}`,
    productId: Number(row.product_id),
    variantId: row.variant_id ? Number(row.variant_id) : null,
    image: row.image || "",
    itemCode,
    productName: row.product_name || "",
    barcode: row.barcode || "",
    brand: row.brand_name || "",
    category: row.category_name || "",
    categoryId: row.category_id ? Number(row.category_id) : null,
    brandId: row.brand_id ? Number(row.brand_id) : null,
    variant: row.variant_title || (variantPending ? "" : "—"),
    inventoryUom: classified.inventoryUom,
    busyBookStock: classified.busyBookStock,
    busyBookStockLabel: classified.busyLabel,
    shopStock: classified.shop.quantity,
    shopStockLabel: classified.shop.quantity === null
      ? (classified.shop.status === "not_recorded" ? DISPLAY.NOT_COUNTED : classified.shop.label)
      : classified.shop.quantity,
    warehouseStock: classified.warehouse.quantity,
    warehouseStockLabel: classified.warehouse.quantity === null ? classified.warehouse.label : classified.warehouse.quantity,
    totalPhysicalStock: classified.totalPhysical,
    totalPhysicalStockLabel: classified.totalPhysical === null ? DISPLAY.NOT_RECORDED : classified.totalPhysical,
    btcDifference: classified.btcDifference,
    btcDifferenceLabel: classified.btcDifference === null ? DISPLAY.NOT_IMPORTED : classified.btcDifference,
    websiteSellableStock: websiteStock,
    countVerification: classified.countVerification,
    reconciliationStatus: classified.reconciliationStatus,
    blockers: classified.blockers,
    skuStatus: classified.skuStatus,
    lastCountedDate: variantPending ? null : (row.last_counted_at || null),
    lastCountedDateLabel: variantPending || !row.last_counted_at ? DISPLAY.NOT_RECORDED : row.last_counted_at,
    lastImportedDate: row.busy_imported_at || null,
    lastImportedDateLabel: row.busy_imported_at || DISPLAY.NOT_IMPORTED,
    pendingCountApproval: Boolean(Number(row.pending_count_approval)),
    busySnapshotId: row.busy_snapshot_id ? Number(row.busy_snapshot_id) : null,
    shopCountSessionId: row.shop_session_id ? Number(row.shop_session_id) : null,
    warehouseCountSessionId: row.warehouse_session_id ? Number(row.warehouse_session_id) : null,
    websitePhysicalStatus: websitePhysical.status,
    websitePhysicalLabel: websitePhysical.label,
    lowWebsiteStock: websiteStock !== null && websiteStock <= number(row.reorder_level, 0),
    variantPending,
  };
}

async function columnExists(query, table, column) {
  const rows = await query(
    `SELECT COUNT(*) AS n FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
    [table, column]
  );
  return Number(rows[0]?.n || rows[0]?.present || 0) > 0;
}

function itemUnionSql({ variantsAvailable, auditAvailable, busyAvailable, countAvailable, barcodeAvailable, variantBarcodeAvailable }) {
  const productBarcode = barcodeAvailable ? "p.barcode" : "NULL";
  const variantBarcode = variantBarcodeAvailable
    ? (barcodeAvailable ? "COALESCE(NULLIF(v.barcode, ''), p.barcode)" : "v.barcode")
    : productBarcode;
  const busyJoin = busyAvailable
    ? `LEFT JOIN busy_stock_snapshot_lines busy_line
         ON busy_line.snapshot_id = (SELECT id FROM busy_stock_snapshots WHERE status = 'confirmed' ORDER BY snapshot_date DESC, id DESC LIMIT 1)
        AND busy_line.product_id = p.id
        AND busy_line.variant_id IS NULL
        AND busy_line.match_status = 'mapped'
       LEFT JOIN inventory_item_map busy_map
         ON busy_map.product_id = p.id AND busy_map.variant_id IS NULL
       LEFT JOIN busy_stock_snapshots busy_snapshot
         ON busy_snapshot.id = busy_line.snapshot_id`
    : "";
  const variantBusyJoin = busyAvailable
    ? `LEFT JOIN busy_stock_snapshot_lines busy_line
         ON busy_line.snapshot_id = (SELECT id FROM busy_stock_snapshots WHERE status = 'confirmed' ORDER BY snapshot_date DESC, id DESC LIMIT 1)
        AND busy_line.variant_id = v.id
        AND busy_line.match_status = 'mapped'
       LEFT JOIN inventory_item_map busy_map
         ON busy_map.variant_id = v.id
       LEFT JOIN busy_stock_snapshots busy_snapshot
         ON busy_snapshot.id = busy_line.snapshot_id`
    : "";
  const busySelect = busyAvailable
    ? `busy_line.closing_qty AS busy_closing_qty,
      busy_line.uom AS busy_uom,
      busy_line.match_status AS busy_match_status,
      busy_line.product_id AS busy_product_id,
      busy_map.inventory_uom AS inventory_uom,
      busy_snapshot.imported_at AS busy_imported_at`
    : `NULL AS busy_closing_qty,
      NULL AS busy_uom,
      NULL AS busy_match_status,
      NULL AS busy_product_id,
      NULL AS inventory_uom,
      NULL AS busy_imported_at`;
  const shopVerified = auditAvailable
    ? "EXISTS (SELECT 1 FROM product_stock_audit_logs shop_audit WHERE shop_audit.product_id = p.id AND shop_audit.bucket = 'shop')"
    : "0";
  const warehouseVerified = auditAvailable
    ? "EXISTS (SELECT 1 FROM product_stock_audit_logs warehouse_audit WHERE warehouse_audit.product_id = p.id AND warehouse_audit.bucket = 'warehouse')"
    : "0";
  const lastCounted = auditAvailable
    ? `(SELECT MAX(counted.created_at) FROM product_stock_audit_logs counted WHERE counted.product_id = p.id AND counted.bucket IN ('shop', 'warehouse'))`
    : "NULL";

  const productSelect = `
    SELECT
      p.id AS product_id,
      NULL AS variant_id,
      p.sku AS item_code,
      p.name AS product_name,
      ${productBarcode} AS barcode,
      p.image AS image,
      p.category_id,
      p.brand_id,
      c.name AS category_name,
      b.name AS brand_name,
      '' AS variant_title,
      0 AS variant_pending,
      p.stock_quantity AS website_stock,
      COALESCE(p.reorder_level, 0) AS reorder_level,
      ${countAvailable ? "COALESCE(shop_verified_count.id, shop_stock.id)" : "shop_stock.id"} AS shop_id,
      ${countAvailable ? "COALESCE(shop_verified_count.counted_qty, shop_stock.stock_on_hand)" : "shop_stock.stock_on_hand"} AS shop_stock,
      ${countAvailable ? "COALESCE(warehouse_verified_count.id, warehouse_stock.id)" : "warehouse_stock.id"} AS warehouse_id,
      ${countAvailable ? "COALESCE(warehouse_verified_count.counted_qty, warehouse_stock.stock_on_hand)" : "warehouse_stock.stock_on_hand"} AS warehouse_stock,
      ${countAvailable ? `CASE WHEN shop_verified_count.id IS NOT NULL THEN 1 ELSE ${shopVerified} END` : shopVerified} AS shop_verified,
      ${countAvailable ? `CASE WHEN warehouse_verified_count.id IS NOT NULL THEN 1 ELSE ${warehouseVerified} END` : warehouseVerified} AS warehouse_verified,
      ${countAvailable ? "COALESCE(shop_verified_count.counted_at, warehouse_verified_count.counted_at, " + lastCounted + ")" : lastCounted} AS last_counted_at,
      ${countAvailable ? "shop_verified_count.session_id" : "NULL"} AS shop_session_id,
      ${countAvailable ? "warehouse_verified_count.session_id" : "NULL"} AS warehouse_session_id,
      ${busyAvailable ? "busy_snapshot.id" : "NULL"} AS busy_snapshot_id,
      ${countAvailable ? "CASE WHEN pending_count.id IS NOT NULL THEN 1 ELSE 0 END" : "0"} AS pending_count_approval,
      ${countAvailable ? "CASE WHEN conflict_count.id IS NOT NULL THEN 1 ELSE 0 END" : "0"} AS count_conflict,
      ${countAvailable && busyAvailable ? "CASE WHEN shop_verified_count.counted_at IS NOT NULL AND busy_snapshot.snapshot_date IS NOT NULL AND DATE(shop_verified_count.counted_at) < busy_snapshot.snapshot_date THEN 1 WHEN warehouse_verified_count.counted_at IS NOT NULL AND busy_snapshot.snapshot_date IS NOT NULL AND DATE(warehouse_verified_count.counted_at) < busy_snapshot.snapshot_date THEN 1 ELSE 0 END" : "0"} AS count_stale,
      ${busySelect}
    FROM products p
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN brands b ON b.id = p.brand_id
    LEFT JOIN product_stock_counts shop_stock
      ON shop_stock.product_id = p.id AND shop_stock.bucket = 'shop'
    LEFT JOIN product_stock_counts warehouse_stock
      ON warehouse_stock.product_id = p.id AND warehouse_stock.bucket = 'warehouse'
    ${countAvailable ? `LEFT JOIN inventory_verified_product_counts shop_verified_count
      ON shop_verified_count.product_id = p.id AND shop_verified_count.bucket = 'shop' AND shop_verified_count.verified = 1
    LEFT JOIN inventory_verified_product_counts warehouse_verified_count
      ON warehouse_verified_count.product_id = p.id AND warehouse_verified_count.bucket = 'warehouse' AND warehouse_verified_count.verified = 1
    LEFT JOIN inventory_count_sessions pending_count
      ON pending_count.status = 'pending_verification'
     AND EXISTS (SELECT 1 FROM inventory_count_lines pending_line WHERE pending_line.session_id = pending_count.id AND pending_line.product_id = p.id AND pending_line.variant_id IS NULL)
    LEFT JOIN inventory_count_sessions conflict_count
      ON conflict_count.status = 'conflict'
     AND EXISTS (SELECT 1 FROM inventory_count_lines conflict_line WHERE conflict_line.session_id = conflict_count.id AND conflict_line.product_id = p.id AND conflict_line.variant_id IS NULL)` : ""}
    ${busyJoin}
    WHERE p.deleted_at IS NULL
      ${variantsAvailable ? "AND NOT EXISTS (SELECT 1 FROM product_variants existing_variant WHERE existing_variant.product_id = p.id)" : ""}
  `;

  if (!variantsAvailable) return productSelect;

  return `
    ${productSelect}
    UNION ALL
    SELECT
      p.id AS product_id,
      v.id AS variant_id,
      v.sku AS item_code,
      p.name AS product_name,
      ${variantBarcode} AS barcode,
      COALESCE(NULLIF(v.image, ''), p.image) AS image,
      p.category_id,
      p.brand_id,
      c.name AS category_name,
      b.name AS brand_name,
      COALESCE(v.sku, '') AS variant_title,
      ${countAvailable
        ? `CASE
            WHEN shop_variant_count.id IS NULL OR warehouse_variant_count.id IS NULL THEN 1
            WHEN (shop_hist.id IS NOT NULL OR warehouse_hist.id IS NOT NULL)
             AND (shop_recon.status IS NULL OR shop_recon.status <> 'reviewed' OR warehouse_recon.status IS NULL OR warehouse_recon.status <> 'reviewed')
            THEN 1
            ELSE 0
          END`
        : "1"} AS variant_pending,
      v.stock AS website_stock,
      COALESCE(p.reorder_level, 0) AS reorder_level,
      ${countAvailable ? "shop_variant_count.id" : "NULL"} AS shop_id,
      ${countAvailable ? "shop_variant_count.stock_on_hand" : "NULL"} AS shop_stock,
      ${countAvailable ? "warehouse_variant_count.id" : "NULL"} AS warehouse_id,
      ${countAvailable ? "warehouse_variant_count.stock_on_hand" : "NULL"} AS warehouse_stock,
      ${countAvailable ? "CASE WHEN shop_variant_count.verified = 1 THEN 1 ELSE 0 END" : "0"} AS shop_verified,
      ${countAvailable ? "CASE WHEN warehouse_variant_count.verified = 1 THEN 1 ELSE 0 END" : "0"} AS warehouse_verified,
      ${countAvailable ? "COALESCE(shop_variant_count.counted_at, warehouse_variant_count.counted_at)" : "NULL"} AS last_counted_at,
      ${countAvailable ? "shop_variant_count.session_id" : "NULL"} AS shop_session_id,
      ${countAvailable ? "warehouse_variant_count.session_id" : "NULL"} AS warehouse_session_id,
      ${busyAvailable ? "busy_snapshot.id" : "NULL"} AS busy_snapshot_id,
      ${countAvailable ? "CASE WHEN pending_variant.id IS NOT NULL THEN 1 ELSE 0 END" : "0"} AS pending_count_approval,
      ${countAvailable ? "CASE WHEN conflict_variant.id IS NOT NULL THEN 1 ELSE 0 END" : "0"} AS count_conflict,
      ${countAvailable && busyAvailable ? "CASE WHEN shop_variant_count.counted_at IS NOT NULL AND busy_snapshot.snapshot_date IS NOT NULL AND DATE(shop_variant_count.counted_at) < busy_snapshot.snapshot_date THEN 1 WHEN warehouse_variant_count.counted_at IS NOT NULL AND busy_snapshot.snapshot_date IS NOT NULL AND DATE(warehouse_variant_count.counted_at) < busy_snapshot.snapshot_date THEN 1 ELSE 0 END" : "0"} AS count_stale,
      ${busySelect}
    FROM products p
    INNER JOIN product_variants v ON v.product_id = p.id
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN brands b ON b.id = p.brand_id
    ${countAvailable ? `LEFT JOIN inventory_variant_stock_counts shop_variant_count
      ON shop_variant_count.variant_id = v.id AND shop_variant_count.bucket = 'shop' AND shop_variant_count.verified = 1
    LEFT JOIN inventory_variant_stock_counts warehouse_variant_count
      ON warehouse_variant_count.variant_id = v.id AND warehouse_variant_count.bucket = 'warehouse' AND warehouse_variant_count.verified = 1
    LEFT JOIN product_stock_counts shop_hist
      ON shop_hist.product_id = p.id AND shop_hist.bucket = 'shop'
    LEFT JOIN product_stock_counts warehouse_hist
      ON warehouse_hist.product_id = p.id AND warehouse_hist.bucket = 'warehouse'
    LEFT JOIN inventory_variant_reconciliations shop_recon
      ON shop_recon.product_id = p.id AND shop_recon.bucket = 'shop'
    LEFT JOIN inventory_variant_reconciliations warehouse_recon
      ON warehouse_recon.product_id = p.id AND warehouse_recon.bucket = 'warehouse'
    LEFT JOIN inventory_count_sessions pending_variant
      ON pending_variant.status = 'pending_verification'
     AND EXISTS (SELECT 1 FROM inventory_count_lines pending_variant_line WHERE pending_variant_line.session_id = pending_variant.id AND pending_variant_line.variant_id = v.id)
    LEFT JOIN inventory_count_sessions conflict_variant
      ON conflict_variant.status = 'conflict'
     AND EXISTS (SELECT 1 FROM inventory_count_lines conflict_variant_line WHERE conflict_variant_line.session_id = conflict_variant.id AND conflict_variant_line.variant_id = v.id)` : ""}
    ${variantBusyJoin}
    WHERE p.deleted_at IS NULL
  `;
}

async function loadSkuIndex(query, variantsAvailable) {
  const productRows = await query(
    "SELECT sku FROM products WHERE deleted_at IS NULL AND sku IS NOT NULL AND sku <> ''"
  );
  const variantRows = variantsAvailable
    ? await query("SELECT sku FROM product_variants WHERE sku IS NOT NULL AND sku <> ''")
    : [];
  const index = new Map();
  for (const row of [...productRows, ...variantRows]) {
    const key = preserveItemCode(row.sku).trim();
    if (!key) continue;
    const current = index.get(key) || { count: 0 };
    current.count += 1;
    index.set(key, current);
  }
  return index;
}

function filterSql(query, { membershipReady }) {
  const where = [];
  const values = [];
  const q = clean(query.q);
  if (q) {
    where.push("(item_code LIKE ? OR product_name LIKE ? OR brand_name LIKE ? OR variant_title LIKE ? OR barcode LIKE ? OR category_name LIKE ?)");
    values.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
  }
  if (query.brandId) {
    where.push("brand_id = ?");
    values.push(number(query.brandId));
  }
  if (query.categoryId) {
    if (membershipReady) {
      where.push(`(
        category_id = ?
        OR EXISTS (
          SELECT 1 FROM product_categories filter_pc
          WHERE filter_pc.product_id = product_id AND filter_pc.category_id = ?
        )
      )`);
      values.push(number(query.categoryId), number(query.categoryId));
    } else {
      where.push("category_id = ?");
      values.push(number(query.categoryId));
    }
  }
  const stockStatus = clean(query.stockStatus).toLowerCase();
  if (stockStatus === "in_stock") where.push("website_stock > 0");
  if (stockStatus === "out_of_stock") where.push("website_stock <= 0");
  if (stockStatus === "low_stock") where.push("website_stock <= reorder_level");
  return { where, values };
}

function matchesComputedFilters(item, query) {
  const reconciliationStatus = clean(query.reconciliationStatus).toLowerCase();
  if (reconciliationStatus && item.reconciliationStatus !== reconciliationStatus) return false;
  const stockStatus = clean(query.stockStatus).toLowerCase();
  if (["missing_busy", "missing-busy"].includes(stockStatus) && item.busyBookStock !== null) return false;
  if (["missing_counts", "not_recorded", "not_counted"].includes(stockStatus) && item.countVerification !== DISPLAY.NOT_RECORDED && item.countVerification !== DISPLAY.NOT_COUNTED && item.countVerification !== DISPLAY.VARIANT_PENDING) {
    return false;
  }
  if (stockStatus === "unverified" && item.countVerification !== DISPLAY.UNVERIFIED) return false;
  if (["unmapped", "ambiguous"].includes(stockStatus) && item.skuStatus !== stockStatus) return false;
  if (["variant_pending", "variant-pending"].includes(stockStatus) && !item.variantPending) return false;
  return true;
}

async function loadSourceRows(query, filters, options) {
  const unionSql = itemUnionSql(options);
  const { where, values } = filterSql(filters, options);
  const sql = `
    SELECT *
    FROM (${unionSql}) inventory_items
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY product_name ASC, item_code ASC, variant_id ASC
  `;
  return query(sql, values);
}

export async function loadInventoryReconciliation(query, filters = {}) {
  const variantsAvailable = await tableExists(query, "product_variants");
  const barcodeAvailable = await columnExists(query, "products", "barcode");
  const variantBarcodeAvailable = variantsAvailable && await columnExists(query, "product_variants", "barcode");
  const auditAvailable = await tableExists(query, "product_stock_audit_logs");
  const membershipReady = await tableExists(query, "product_categories");
  const detection = await detectInventorySchema(query);
  const busyAvailable = detection.kind === SCHEMA_KIND.STEP43
    && await tableExists(query, "busy_stock_snapshots")
    && await tableExists(query, "busy_stock_snapshot_lines")
    && await tableExists(query, "inventory_item_map");
  const countAvailable = await tableExists(query, "inventory_verified_product_counts")
    && await tableExists(query, "inventory_variant_stock_counts")
    && await tableExists(query, "inventory_count_sessions")
    && await tableExists(query, "inventory_count_lines")
    && await tableExists(query, "inventory_variant_reconciliations");
  const skuIndex = await loadSkuIndex(query, variantsAvailable);
  const sourceRows = await loadSourceRows(query, filters, {
    variantsAvailable,
    auditAvailable,
    membershipReady,
    busyAvailable,
    countAvailable,
    barcodeAvailable,
    variantBarcodeAvailable,
  });
  const mapped = await attachHistoricalInventoryUom(
    query,
    sourceRows.map((row) => mapReconciliationSourceRow(row, skuIndex))
  );
  const historicalEvidence = detection.kind === SCHEMA_KIND.HISTORICAL
    ? await loadHistoricalBusyEvidence(query)
    : { byProduct: new Map(), conflicts: [] };
  const locations = detection.kind === SCHEMA_KIND.HISTORICAL
    ? await loadHistoricalLocations(query)
    : { mainStoreConflict: false, reviewRequired: false };
  const withHistorical = mapped.map((item) => {
    if (detection.kind !== SCHEMA_KIND.HISTORICAL) return item;
    const history = [...(historicalEvidence.byProduct.get(Number(item.productId)) || [])]
      .sort((left, right) => Number(left.snapshotId) - Number(right.snapshotId));
    const latestEvidence = history.filter((row) => !row.excludedFromCurrentStock).slice(-1)[0] || history[history.length - 1] || null;
    return {
      ...item,
      historicalBusyQuantity: latestEvidence ? latestEvidence.baseQuantity : null,
      historicalBusyCutoff: latestEvidence ? latestEvidence.cutoff : null,
      historicalBusyStatus: latestEvidence ? latestEvidence.status : null,
      historicalBusyCoverage: latestEvidence ? latestEvidence.coverageStatus : "missing",
      historicalBusyHistory: history,
      historicalBusyConflict: historicalEvidence.conflicts.some((row) => Number(row.productId) === Number(item.productId)),
      locationConflict: locations.mainStoreConflict,
      locationReviewRequired: locations.reviewRequired,
    };
  });
  const overlaid = detection.kind === SCHEMA_KIND.HISTORICAL
    ? await overlayVerifiedInventoryEvidence(query, withHistorical, filters)
    : { evidence: { currentBusyStockReadable: detection.currentBusyStockReadable === true, snapshotDate: null }, items: withHistorical, pendingActions: null };
  const withEvidence = overlaid.items;
  const filtered = withEvidence.filter((item) => matchesComputedFilters(item, filters));
  const pendingActions = overlaid.pendingActions || {
    pendingCountApprovals: filtered.filter((item) => item.pendingCountApproval).length,
    pendingBusySnapshots: 0,
    pendingBtcCases: 0,
    pendingTransfers: 0,
    pendingAdjustments: 0,
  };

  const summary = {
    totalInventoryItems: filtered.length,
    matchedInventory: filtered.filter((item) => item.reconciliationStatus === "green").length,
    inventoryDifferences: filtered.filter((item) => item.reconciliationStatus === "orange").length,
    missingOrUnverifiedCounts: filtered.filter((item) =>
      [DISPLAY.NOT_RECORDED, DISPLAY.NOT_COUNTED, DISPLAY.UNVERIFIED, DISPLAY.VARIANT_PENDING].includes(item.countVerification)
    ).length,
    missingBusyStock: filtered.filter((item) => item.busyBookStock === null).length,
    unmappedOrAmbiguousSku: filtered.filter((item) => item.skuStatus !== "mapped").length,
    variantLevelPending: filtered.filter((item) => item.variantPending).length,
    lowWebsiteStock: filtered.filter((item) => item.lowWebsiteStock).length,
    pendingCountApprovals: pendingActions.pendingCountApprovals,
    pendingBusySnapshots: pendingActions.pendingBusySnapshots,
    pendingBtcCases: pendingActions.pendingBtcCases,
    pendingTransfers: pendingActions.pendingTransfers,
    pendingAdjustments: pendingActions.pendingAdjustments,
  };

  const exportAll = filters.exportAll === true;
  const { page, limit, offset } = pagination(filters);
  return {
    summary,
    items: exportAll ? filtered : filtered.slice(offset, offset + limit),
    pagination: { page, limit: exportAll ? filtered.length : limit, total: filtered.length },
    readOnly: true,
    busyImported: filtered.some((item) => item.busyBookStock !== null),
    schemaKind: detection.kind,
    missingEvidence: detection.missingEvidence || [],
    currentBusyStockReadable: detection.kind === SCHEMA_KIND.HISTORICAL
      ? overlaid.evidence.currentBusyStockReadable === true
      : detection.currentBusyStockReadable === true,
    verifiedSnapshotDate: overlaid.evidence.snapshotDate || null,
    pendingActions,
    conversionBlocked: detection.kind === SCHEMA_KIND.HISTORICAL && overlaid.evidence.currentBusyStockReadable !== true,
    shopPhysicalFromBusyMinusWarehouse: false,
    historicalSnapshotsTreatedAsCurrent: false,
    locationReviewRequired: locations.reviewRequired === true,
    integrityExceptions: historicalEvidence.integrityExceptions || [],
    sameCutoffConflicts: historicalEvidence.conflicts || [],
    uomReview: {
      persistence: "read_only",
      mapped: withEvidence.filter((item) => item.inventoryUom && item.inventoryUom !== "Not Configured").length,
      blocked: withEvidence.filter((item) => !item.inventoryUom || item.inventoryUom === "Not Configured").length,
    },
  };
}

export async function loadInventoryReconciliationExport(query, filters = {}) {
  const payload = await loadInventoryReconciliation(query, { ...filters, page: 1, limit: 50, exportAll: true });
  return payload.items;
}

export function reconciliationExportRows(items = []) {
  return items.map((item) => ({
    item_code: preserveItemCode(item.itemCode),
    product_name: item.productName,
    brand: item.brand,
    variant: item.variant || "",
    inventory_uom: item.inventoryUom,
    busy_book_stock: item.busyBookStockLabel,
    shop_stock: item.shopStock === null ? item.shopStockLabel : item.shopStock,
    warehouse_stock: item.warehouseStock === null ? item.warehouseStockLabel : item.warehouseStock,
    total_physical_stock: item.totalPhysicalStock === null ? item.totalPhysicalStockLabel : item.totalPhysicalStock,
    btc_difference: item.btcDifferenceLabel,
    website_sellable_stock: item.websiteSellableStock,
    count_verification: item.countVerification,
    reconciliation_status: String(item.reconciliationStatus || "").toUpperCase(),
    last_counted_date: item.lastCountedDateLabel,
    last_imported_date: item.lastImportedDateLabel,
    sku_status: item.skuStatus,
    website_physical_status: item.websitePhysicalLabel,
  }));
}

export { isMissingTableError };
