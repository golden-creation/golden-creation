import { catalogIdentityKey, isOperationallyQuarantinedSku, loadOperationalQuarantine } from "./catalog-identity-conflicts.js";
import {
  cutoffCompatible,
  dateOnly,
  listPostSnapshotMovements,
  loadApprovedVerifiedBusySnapshot,
} from "./busy-verified-snapshot.service.js";
import { loadApprovedCountEvidence } from "./physical-count-workflow.service.js";
import {
  DISPLAY,
  classifyReconciliationStatus,
  websitePhysicalComparison,
} from "./inventory-reconciliation.js";
import { SHEET_PERSISTENCE_TABLES } from "../scripts/inventory-sheet-persistence-schema.js";

async function sheetPersistenceReady(query) {
  for (const table of SHEET_PERSISTENCE_TABLES) {
    const rows = await query(
      "SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?",
      [table]
    ).catch(() => [{ n: 0 }]);
    if (Number(rows[0]?.n || 0) === 0) return false;
  }
  return true;
}

function monthKey(value) {
  const date = dateOnly(value);
  return date ? date.slice(0, 7) : "";
}

async function loadPendingCountIdentities(query) {
  const rows = await query(
    `SELECT staging.item_code
       FROM inventory_sheet_count_staging staging
       INNER JOIN inventory_sheet_sync_history history ON history.sync_ref = staging.staging_ref
      WHERE history.status IN ('count_submitted', 'count_under_review', 'count_claim')`
  ).catch(() => []);
  return new Set(rows.map((row) => String(row.item_code || "")));
}

export async function loadPendingInventoryActions(query) {
  if (!(await sheetPersistenceReady(query))) {
    return {
      pendingCountApprovals: 0,
      pendingBusySnapshots: 0,
      pendingBtcCases: 0,
      pendingTransfers: 0,
      pendingAdjustments: 0,
    };
  }
  const countRows = await query(
    "SELECT COUNT(*) AS n FROM inventory_sheet_sync_history WHERE status IN ('count_submitted', 'count_under_review')"
  ).catch(() => [{ n: 0 }]);
  const snapshotRows = await query(
    "SELECT COUNT(*) AS n FROM inventory_sheet_sync_history WHERE worksheet_key = 'busy_verified_snapshot' AND status = 'busy_snapshot_staged'"
  ).catch(() => [{ n: 0 }]);
  const btcRows = await query(
    "SELECT COUNT(*) AS n FROM inventory_sheet_sync_history WHERE worksheet_key = 'btc' AND status IN ('btc_prepared', 'btc_allocated')"
  ).catch(() => [{ n: 0 }]);
  const transferRows = await query(
    "SELECT COUNT(*) AS n FROM inventory_sheet_sync_history WHERE worksheet_key = 'stock_transfer_workflow' AND status IN ('xfer_draft', 'xfer_submitted', 'xfer_approved', 'xfer_in_transit')"
  ).catch(() => [{ n: 0 }]);
  const adjustmentRows = await query(
    "SELECT COUNT(*) AS n FROM inventory_sheet_sync_history WHERE worksheet_key = 'inventory_adjustment_workflow' AND status IN ('adj_draft', 'adj_submitted')"
  ).catch(() => [{ n: 0 }]);
  return {
    pendingCountApprovals: Number(countRows[0]?.n || 0),
    pendingBusySnapshots: Number(snapshotRows[0]?.n || 0),
    pendingBtcCases: Number(btcRows[0]?.n || 0),
    pendingTransfers: Number(transferRows[0]?.n || 0),
    pendingAdjustments: Number(adjustmentRows[0]?.n || 0),
  };
}

export async function loadVerifiedInventoryEvidence(query, filters = {}) {
  const empty = {
    persistenceReady: false,
    currentBusyStockReadable: false,
    snapshot: null,
    snapshotDate: null,
    shop: new Map(),
    warehouse: new Map(),
    pendingIdentities: new Set(),
    laterMovements: [],
    quarantine: { quarantinedSkus: [] },
    month: String(filters.month || "").trim(),
    monthCompatible: true,
  };
  if (!(await sheetPersistenceReady(query))) return empty;
  const approved = await loadApprovedVerifiedBusySnapshot(query).catch(() => ({
    currentBusyStockReadable: false,
    snapshot: null,
    byIdentity: new Map(),
    snapshotDate: null,
  }));
  const shop = await loadApprovedCountEvidence(query, "shop").catch(() => new Map());
  const warehouse = await loadApprovedCountEvidence(query, "warehouse").catch(() => new Map());
  const pendingIdentities = await loadPendingCountIdentities(query);
  const quarantine = await loadOperationalQuarantine(query).catch(() => ({ quarantinedSkus: [] }));
  const snapshotDate = approved.snapshotDate || approved.snapshot?.snapshotDate || null;
  const requestedMonth = String(filters.month || "").trim();
  const monthCompatible = !requestedMonth || monthKey(snapshotDate) === requestedMonth;
  const later = approved.currentBusyStockReadable && snapshotDate
    ? await listPostSnapshotMovements(query, snapshotDate).catch(() => ({ laterMovements: [] }))
    : { laterMovements: [] };
  return {
    persistenceReady: true,
    currentBusyStockReadable: Boolean(approved.currentBusyStockReadable && monthCompatible),
    snapshot: approved.snapshot || null,
    snapshotDate,
    byIdentity: approved.byIdentity || new Map(),
    shop,
    warehouse,
    pendingIdentities,
    laterMovements: later.laterMovements || [],
    quarantine,
    month: requestedMonth,
    monthCompatible,
    historicalSnapshotsTreatedAsCurrent: false,
    shopPhysicalFromBusyMinusWarehouse: false,
  };
}

function reclassifyItem(item, overlay) {
  const classified = classifyReconciliationStatus({
    itemCode: item.itemCode,
    mapped: item.skuStatus === "mapped",
    ambiguous: item.skuStatus === "ambiguous",
    variantPending: item.variantPending === true,
    busyBookStock: overlay.busyBookStock,
    busyUom: overlay.busyUom,
    inventoryUom: overlay.inventoryUom,
    shopRecorded: overlay.shopRecorded,
    shopStock: overlay.shopStock,
    shopVerified: overlay.shopVerified,
    warehouseRecorded: overlay.warehouseRecorded,
    warehouseStock: overlay.warehouseStock,
    warehouseVerified: overlay.warehouseVerified,
    countConflict: item.countConflict === true,
    countStale: overlay.countStale,
  });
  const websitePhysical = websitePhysicalComparison({
    websiteStock: item.websiteSellableStock,
    shopStock: classified.shop.quantity,
    warehouseStock: classified.warehouse.quantity,
    shopVerified: classified.shop.verified,
    warehouseVerified: classified.warehouse.verified,
    variantPending: item.variantPending === true,
  });
  let reconciliationStatus = classified.reconciliationStatus;
  const blockers = [...classified.blockers];
  if (overlay.quarantined) {
    blockers.push("quarantined");
    reconciliationStatus = "red";
  }
  if (overlay.laterMovements) {
    blockers.push("later_movements");
    reconciliationStatus = "red";
  }
  if (overlay.monthIncompatible) {
    blockers.push("month_incompatible");
    reconciliationStatus = "red";
  }
  if (overlay.countStale) {
    blockers.push("stale_counts");
    reconciliationStatus = "red";
  }
  return {
    ...item,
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
    btcDifference: overlay.laterMovements || overlay.quarantined || overlay.monthIncompatible || overlay.countStale
      ? null
      : classified.btcDifference,
    btcDifferenceLabel: overlay.laterMovements || overlay.quarantined || overlay.monthIncompatible || overlay.countStale || classified.btcDifference === null
      ? DISPLAY.NOT_IMPORTED
      : classified.btcDifference,
    countVerification: classified.countVerification,
    reconciliationStatus,
    blockers,
    shopVerified: classified.shop.verified,
    warehouseVerified: classified.warehouse.verified,
    lastCountedDate: overlay.lastCountedDate || item.lastCountedDate,
    lastCountedDateLabel: overlay.lastCountedDate || item.lastCountedDateLabel,
    lastImportedDate: overlay.lastImportedDate || item.lastImportedDate,
    lastImportedDateLabel: overlay.lastImportedDate || item.lastImportedDateLabel,
    pendingCountApproval: overlay.pendingCountApproval || item.pendingCountApproval,
    busySnapshotId: overlay.busySnapshotId || item.busySnapshotId,
    shopCountSessionId: overlay.shopCountSessionId || item.shopCountSessionId,
    warehouseCountSessionId: overlay.warehouseCountSessionId || item.warehouseCountSessionId,
    websitePhysicalStatus: websitePhysical.status,
    websitePhysicalLabel: websitePhysical.label,
    quarantined: overlay.quarantined,
    countStale: overlay.countStale,
    shopPhysicalFromBusyMinusWarehouse: false,
  };
}

export function overlayVerifiedInventoryItem(item, evidence) {
  if (!evidence?.persistenceReady) return item;
  const identity = catalogIdentityKey({
    productId: item.productId,
    variantId: item.variantId,
    itemCode: item.itemCode,
  });
  const shop = evidence.shop.get(identity) || evidence.shop.get(item.itemCode) || null;
  const warehouse = evidence.warehouse.get(identity) || evidence.warehouse.get(item.itemCode) || null;
  const busyLine = evidence.currentBusyStockReadable
    ? (evidence.byIdentity.get(identity) || null)
    : null;
  const shopDate = shop?.countDate || null;
  const warehouseDate = warehouse?.countDate || null;
  const snapshotDate = evidence.snapshotDate;
  const shopStale = Boolean(shop && evidence.snapshotDate && !cutoffCompatible(shopDate, snapshotDate));
  const warehouseStale = Boolean(warehouse && evidence.snapshotDate && !cutoffCompatible(warehouseDate, snapshotDate));
  const countStale = Boolean(
    (shop || warehouse)
    && evidence.currentBusyStockReadable
    && (shopStale || warehouseStale || !cutoffCompatible(shopDate || warehouseDate, snapshotDate))
  );
  const inventoryUom = busyLine?.inventoryUom || item.inventoryUom;
  return reclassifyItem(item, {
    busyBookStock: busyLine ? Number(busyLine.inventoryQuantity) : (evidence.currentBusyStockReadable ? item.busyBookStock : null),
    busyUom: busyLine ? (busyLine.inventoryUom || busyLine.uom) : (evidence.currentBusyStockReadable ? item.inventoryUom : null),
    inventoryUom: evidence.currentBusyStockReadable ? inventoryUom : item.inventoryUom,
    shopRecorded: shop ? true : item.shopStock !== null && item.shopStock !== undefined,
    shopStock: shop ? Number(shop.counted_qty) : item.shopStock,
    shopVerified: shop ? true : Boolean(item.shopVerified),
    warehouseRecorded: warehouse ? true : item.warehouseStock !== null && item.warehouseStock !== undefined,
    warehouseStock: warehouse ? Number(warehouse.counted_qty) : item.warehouseStock,
    warehouseVerified: warehouse ? true : Boolean(item.warehouseVerified),
    countStale: countStale || item.countStale === true,
    quarantined: isOperationallyQuarantinedSku(item.itemCode, evidence.quarantine),
    laterMovements: evidence.currentBusyStockReadable && (evidence.laterMovements || []).length > 0,
    monthIncompatible: Boolean(evidence.month && !evidence.monthCompatible),
    lastCountedDate: shopDate || warehouseDate || item.lastCountedDate,
    lastImportedDate: evidence.currentBusyStockReadable ? snapshotDate : item.lastImportedDate,
    pendingCountApproval: evidence.pendingIdentities.has(identity) || evidence.pendingIdentities.has(item.itemCode) || item.pendingCountApproval,
    busySnapshotId: evidence.snapshot?.id || item.busySnapshotId,
    shopCountSessionId: shop?.session_id || item.shopCountSessionId,
    warehouseCountSessionId: warehouse?.session_id || item.warehouseCountSessionId,
  });
}

export async function overlayVerifiedInventoryEvidence(query, items, filters = {}) {
  const evidence = await loadVerifiedInventoryEvidence(query, filters);
  return {
    evidence,
    items: items.map((item) => overlayVerifiedInventoryItem(item, evidence)),
    pendingActions: await loadPendingInventoryActions(query),
  };
}
