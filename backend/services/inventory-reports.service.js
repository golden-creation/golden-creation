import { loadInventoryReconciliation } from "./inventory-reconciliation-query.js";
import { listBtcCases, exportBtcCases } from "./btc-reconciliation.service.js";
import { exportTransfers } from "./stock-transfer.service.js";
import { listMovementHistory } from "./inventory-movement-history.service.js";
import { listSheetHistory } from "./google-sheets-adapter.js";
import { exportAdjustmentProposal, listAdjustments } from "./busy-adjustment.service.js";
import { listWebsiteSyncHistory } from "./website-stock-sync.service.js";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { detectInventorySchema, SCHEMA_KIND } from "./inventory-schema-compat.js";
import { listHistoricalBtcRecords, listHistoricalRegisterBatches } from "./inventory-q5-compat.js";
import { listTransfers } from "./stock-transfer.service.js";
import { omitPurchaseCost } from "./inventory-excel.js";

export const INVENTORY_REPORTS = [
  { key: "complete_reconciliation", label: "Complete stock reconciliation report" },
  { key: "monthly_stock_reconciliation", label: "Monthly stock reconciliation report" },
  { key: "busy_vs_physical", label: "BUSY versus physical stock report" },
  { key: "shop_stock", label: "Shop stock report" },
  { key: "warehouse_stock", label: "Warehouse stock report" },
  { key: "website_sellable", label: "Website sellable stock report" },
  { key: "btc_cases", label: "BTC pending and resolved report" },
  { key: "damaged", label: "Damaged stock report" },
  { key: "untraceable", label: "Untraceable stock report" },
  { key: "bill_to_cut", label: "Bill to Cut report" },
  { key: "purchase_register", label: "Purchase Register" },
  { key: "sales_register", label: "Sales Register" },
  { key: "stock_transfers", label: "Stock Transfer report" },
  { key: "movement_history", label: "Stock Movement History" },
  { key: "missing_sku_uom", label: "Missing SKU and UOM mapping report" },
  { key: "missing_physical_count", label: "Missing physical count report" },
  { key: "sheets_history", label: "Google Sheets sync history" },
  { key: "adjustment_history", label: "Stock adjustment history" },
  { key: "website_sync_history", label: "Website synchronization history" },
];

function matchesText(value, wanted) {
  if (!wanted) return true;
  return String(value || "").toLowerCase().includes(String(wanted).toLowerCase());
}

function filterRows(rows, filters = {}) {
  return rows.filter((row) => {
    if (filters.sku && !matchesText(row.item_code || row.sku, filters.sku)) return false;
    if (filters.brand && !matchesText(row.brand, filters.brand)) return false;
    if (filters.category && !matchesText(row.category, filters.category)) return false;
    if (filters.location && !matchesText(row.location || row.bucket, filters.location)) return false;
    if (filters.status && !matchesText(row.status, filters.status)) return false;
    if (filters.dateFrom && String(row.date || row.imported_at || row.created_at || "") < String(filters.dateFrom)) return false;
    if (filters.dateTo && String(row.date || row.imported_at || row.created_at || "") > `${filters.dateTo} 23:59:59`) return false;
    return true;
  });
}

async function allocationReport(query, reason) {
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    const historical = await listHistoricalBtcRecords(query);
    const historicalRows = historical.records
      .filter((row) => !reason || String(row.reason || "") === reason || (reason === "bill_to_cut" && String(row.reason || "").includes("bill")))
      .map((row) => ({
        case_ref: row.case_ref,
        item_code: row.item_code,
        status: row.status,
        quantity: row.remaining_quantity,
        reason: row.reason,
        date: row.created_at,
      }));
    const prepared = await query(
      "SELECT id, sync_ref, status, error_json, created_at FROM inventory_sheet_sync_history WHERE worksheet_key = 'btc' AND status LIKE 'btc_%' ORDER BY id DESC LIMIT 200"
    ).catch(() => []);
    const evidenceRows = [];
    for (const row of prepared) {
      const payload = typeof row.error_json === "string" ? JSON.parse(row.error_json || "{}") : (row.error_json || {});
      for (const allocation of payload.allocations || []) {
        if (reason && allocation.reasonCategory !== reason) continue;
        evidenceRows.push({
          case_ref: payload.caseRef || row.sync_ref,
          item_code: payload.itemCode || "",
          status: String(row.status || "").replace(/^btc_/, ""),
          quantity: allocation.quantity,
          reason: allocation.reasonCategory,
          date: row.created_at,
        });
      }
    }
    return [...evidenceRows, ...historicalRows];
  }
  const rows = await query(
    `SELECT c.case_ref, c.item_code, c.status, c.busy_snapshot_id, a.reason_category, a.quantity, a.remarks, c.opened_at AS date
       FROM inventory_btc_allocations a
       INNER JOIN inventory_reconciliation_cases c ON c.id = a.case_id
      WHERE a.reason_category = ?
      ORDER BY c.id DESC`,
    [reason]
  ).catch(() => []);
  return rows.map((row) => ({
    case_ref: row.case_ref,
    item_code: preserveItemCode(row.item_code),
    status: row.status,
    quantity: row.quantity,
    reason: row.reason_category,
    busy_snapshot_id: row.busy_snapshot_id,
    remarks: row.remarks || "",
    date: row.date,
  }));
}

async function registerReport(query, kind) {
  const detection = await detectInventorySchema(query).catch(() => null);
  if (detection?.kind === SCHEMA_KIND.HISTORICAL) {
    return (await listHistoricalRegisterBatches(query)).map((row) => ({
      batch_ref: row.id,
      date: row.createdAt,
      status: row.status,
      import_kind: row.importKind || kind,
    }));
  }
  const rows = await query(
    `SELECT batch.batch_ref, batch.imported_at AS date, line.item_code, line.qty, line.review_status AS status, line.bill_no
       FROM inventory_register_lines line
       INNER JOIN inventory_register_batches batch ON batch.id = line.batch_id
      WHERE batch.import_kind = ?
      ORDER BY line.id DESC LIMIT 500`,
    [kind]
  ).catch(() => []);
  return rows.map((row) => ({
    batch_ref: row.batch_ref,
    item_code: preserveItemCode(row.item_code),
    quantity: row.qty,
    status: row.status,
    bill_no: row.bill_no,
    date: row.date,
  }));
}

export async function loadInventoryReport(query, reportKey, filters = {}, admin) {
  const report = INVENTORY_REPORTS.find((item) => item.key === reportKey);
  if (!report) {
    const error = new Error("Unknown inventory report");
    error.status = 404;
    throw error;
  }
  let rows = [];
  if (["complete_reconciliation", "monthly_stock_reconciliation", "busy_vs_physical", "shop_stock", "warehouse_stock", "website_sellable", "missing_sku_uom", "missing_physical_count"].includes(reportKey)) {
    const dashboard = await loadInventoryReconciliation(query, {
      q: filters.sku || filters.q,
      brandId: filters.brandId,
      categoryId: filters.categoryId,
      month: filters.month || (filters.dateFrom ? String(filters.dateFrom).slice(0, 7) : ""),
      exportAll: true,
    });
    rows = dashboard.items.map((item) => ({
      item_code: preserveItemCode(item.itemCode),
      product_name: item.productName,
      brand: item.brand,
      category: item.category,
      inventory_uom: item.inventoryUom,
      busy_book_stock: item.busyBookStockLabel,
      shop_stock: item.shopStockLabel,
      warehouse_stock: item.warehouseStockLabel,
      total_physical_stock: item.totalPhysicalStockLabel,
      btc_difference: item.btcDifferenceLabel,
      website_sellable_stock: item.websiteSellableStock,
      sku_status: item.skuStatus,
      count_verification: item.countVerification,
      status: item.reconciliationStatus,
    }));
    if (reportKey === "shop_stock") rows = rows.map((row) => ({ item_code: row.item_code, brand: row.brand, category: row.category, shop_stock: row.shop_stock, location: "shop", status: row.count_verification }));
    if (reportKey === "warehouse_stock") rows = rows.map((row) => ({ item_code: row.item_code, brand: row.brand, category: row.category, warehouse_stock: row.warehouse_stock, location: "warehouse", status: row.count_verification }));
    if (reportKey === "website_sellable") rows = rows.map((row) => ({ item_code: row.item_code, brand: row.brand, category: row.category, website_sellable_stock: row.website_sellable_stock, status: row.sku_status }));
    if (reportKey === "busy_vs_physical") rows = rows.map((row) => ({ item_code: row.item_code, busy_book_stock: row.busy_book_stock, total_physical_stock: row.total_physical_stock, btc_difference: row.btc_difference, status: row.status }));
    if (reportKey === "missing_sku_uom") rows = rows.filter((row) => row.sku_status !== "mapped" || !row.inventory_uom || row.inventory_uom === "Not Configured");
    if (reportKey === "missing_physical_count") rows = rows.filter((row) => ["Not Recorded", "Not Counted", "Unverified", "Variant count pending"].includes(row.count_verification));
  } else if (reportKey === "btc_cases") {
    rows = (await listBtcCases(query, { status: filters.status, q: filters.sku })).map((row) => ({
      case_ref: row.case_ref || row.caseRef,
      item_code: preserveItemCode(row.item_code || row.itemCode),
      status: row.status,
      btc_difference: row.btc_difference ?? row.difference,
      date: row.opened_at || row.createdAt,
    }));
  } else if (reportKey === "damaged") rows = await allocationReport(query, "damaged");
  else if (reportKey === "untraceable") rows = await allocationReport(query, "untraceable");
  else if (reportKey === "bill_to_cut") rows = await allocationReport(query, "bill_to_cut");
  else if (reportKey === "purchase_register") rows = await registerReport(query, "purchase");
  else if (reportKey === "sales_register") rows = await registerReport(query, "sales");
  else if (reportKey === "stock_transfers") {
    rows = (await listTransfers(query).catch(() => exportTransfers(query))).map((row) => ({ ...row, date: row.transfer_date, location: row.source_bucket }));
  } else if (reportKey === "movement_history") {
    rows = (await listMovementHistory(query, filters)).map((row) => ({
      source: row.sourceRef,
      item_code: row.sku,
      location: row.location,
      quantity: row.quantity,
      status: row.status,
      application: row.application,
      date: row.timestamp,
    }));
  } else if (reportKey === "sheets_history") {
    rows = (await listSheetHistory(query).catch(() => [])).map((row) => ({
      sync_ref: row.sync_ref,
      worksheet_key: row.worksheet_key,
      status: row.status,
      date: row.created_at,
    }));
  } else if (reportKey === "adjustment_history") {
    rows = (await listAdjustments(query, { status: filters.status, q: filters.sku })).map((row) => ({
      adjustment_ref: row.adjustment_ref,
      item_code: preserveItemCode(row.item_code),
      quantity: row.quantity,
      status: row.status,
      date: row.created_at,
    }));
  } else if (reportKey === "website_sync_history") {
    rows = (await listWebsiteSyncHistory(query)).map((row) => ({
      batch_ref: row.batch_ref,
      status: row.status,
      policy: row.policy_value,
      website_stock_changed: row.website_stock_changed,
      date: row.created_at,
    }));
  }
  return {
    report,
    rows: filterRows(rows, filters).map((row) => omitPurchaseCost(row, admin)),
    purchaseCostExposed: false,
  };
}

export async function exportInventoryReport(query, reportKey, filters = {}, admin) {
  const payload = await loadInventoryReport(query, reportKey, filters, admin);
  return payload.rows;
}

export { exportBtcCases, exportAdjustmentProposal };
