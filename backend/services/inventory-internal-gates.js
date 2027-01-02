import { isolatedOperationalApplicationEnabled } from "./physical-count.service.js";

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

function flagOn(value) {
  return ["1", "true", "yes", "on"].includes(String(value || "").trim().toLowerCase());
}

export const INTERNAL_INVENTORY_ENV = {
  master: "INTERNAL_PHYSICAL_INVENTORY_ENABLED",
  adjustment: "INTERNAL_STOCK_ADJUSTMENT_ENABLED",
  bulk: "INTERNAL_BULK_STOCK_ENABLED",
  excel: "INTERNAL_EXCEL_STOCK_IMPORT_ENABLED",
  shopToWarehouse: "INTERNAL_TRANSFER_SHOP_TO_WAREHOUSE_ENABLED",
  warehouseToShop: "INTERNAL_TRANSFER_WAREHOUSE_TO_SHOP_ENABLED",
  transferCompletion: "INTERNAL_TRANSFER_COMPLETION_ENABLED",
  historyWrites: "INTERNAL_STOCK_HISTORY_WRITES_ENABLED",
};

export function internalInventoryGates(env = process.env) {
  const master = flagOn(env[INTERNAL_INVENTORY_ENV.master]);
  return {
    internalPhysicalInventoryEnabled: master,
    stockAdjustmentEnabled: master && flagOn(env[INTERNAL_INVENTORY_ENV.adjustment]),
    bulkStockEnabled: master && flagOn(env[INTERNAL_INVENTORY_ENV.bulk]),
    excelStockImportEnabled: master && flagOn(env[INTERNAL_INVENTORY_ENV.excel]),
    transferShopToWarehouseEnabled: master && flagOn(env[INTERNAL_INVENTORY_ENV.shopToWarehouse]),
    transferWarehouseToShopEnabled: master && flagOn(env[INTERNAL_INVENTORY_ENV.warehouseToShop]),
    transferCompletionEnabled: master && flagOn(env[INTERNAL_INVENTORY_ENV.transferCompletion]),
    stockHistoryWritesEnabled: master && flagOn(env[INTERNAL_INVENTORY_ENV.historyWrites]),
    websiteStockWrites: false,
    busyApiNetworkEnabled: false,
    googleSheetsSyncEnabled: false,
    busyBookStockWrites: false,
  };
}

export function isolatedInternalWritesAllowed(env = process.env) {
  return isolatedOperationalApplicationEnabled(env);
}

function stockWriteGateName(source) {
  const key = String(source || "adjustment").trim().toLowerCase();
  if (key === "bulk" || key === "bulk_entry") return "bulkStockEnabled";
  if (key === "excel" || key === "excel_import") return "excelStockImportEnabled";
  return "stockAdjustmentEnabled";
}

export function internalStockWriteAllowed(source, env = process.env) {
  if (isolatedInternalWritesAllowed(env)) return true;
  const gates = internalInventoryGates(env);
  return Boolean(gates.stockHistoryWritesEnabled && gates[stockWriteGateName(source)]);
}

export function requireInternalStockWrite(source, env = process.env) {
  if (internalStockWriteAllowed(source, env)) return internalInventoryGates(env);
  throw httpError("Internal Shop and Warehouse stock writes stay disabled until the matching production gate is enabled", 409);
}

export function anyInternalTransferGateEnabled(env = process.env) {
  const gates = internalInventoryGates(env);
  return Boolean(
    gates.transferCompletionEnabled
    || gates.transferShopToWarehouseEnabled
    || gates.transferWarehouseToShopEnabled
  );
}

export function transferDirectionAllowed(sourceBucket, destinationBucket, env = process.env) {
  if (isolatedInternalWritesAllowed(env)) return true;
  const gates = internalInventoryGates(env);
  if (!gates.transferCompletionEnabled || !gates.stockHistoryWritesEnabled) return false;
  if (sourceBucket === "shop" && destinationBucket === "warehouse") return gates.transferShopToWarehouseEnabled;
  if (sourceBucket === "warehouse" && destinationBucket === "shop") return gates.transferWarehouseToShopEnabled;
  return false;
}

export function requireInternalTransferCompletion(sourceBucket, destinationBucket, env = process.env) {
  if (transferDirectionAllowed(sourceBucket, destinationBucket, env)) return internalInventoryGates(env);
  throw httpError("Internal Shop and Warehouse transfer completion stays disabled until the matching production gate is enabled", 409);
}
