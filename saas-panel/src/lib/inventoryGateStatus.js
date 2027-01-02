function pendingStatus(gates) {
  if (!gates) return "checking";
  if (!gates.internalInventory && !gates.isolatedOperationalApplication) return "unavailable";
  return "";
}

export function stockWriteAllowed(gates, source) {
  if (gates?.isolatedOperationalApplication) return true;
  const internal = gates?.internalInventory || {};
  const key = { adjustment: "stockAdjustmentEnabled", bulk: "bulkStockEnabled", excel: "excelStockImportEnabled" }[source];
  return Boolean(internal.stockHistoryWritesEnabled && key && internal[key]);
}

export function transferAllowed(gates, source, destination) {
  if (gates?.isolatedOperationalApplication) return true;
  const internal = gates?.internalInventory || {};
  if (!internal.transferCompletionEnabled || !internal.stockHistoryWritesEnabled) return false;
  if (source === "shop" && destination === "warehouse") return Boolean(internal.transferShopToWarehouseEnabled);
  if (source === "warehouse" && destination === "shop") return Boolean(internal.transferWarehouseToShopEnabled);
  return false;
}

export function stockWriteStatus(gates, on = "enabled", off = "disabled") {
  const pending = pendingStatus(gates);
  if (pending) return pending;
  return ["adjustment", "bulk", "excel"].some((source) => stockWriteAllowed(gates, source)) ? on : off;
}

export function transferStatus(gates, on = "enabled", off = "disabled") {
  const pending = pendingStatus(gates);
  if (pending) return pending;
  const toWarehouse = transferAllowed(gates, "shop", "warehouse");
  const toShop = transferAllowed(gates, "warehouse", "shop");
  if (toWarehouse && toShop) return on;
  if (toWarehouse) return `${on} (Shop to Warehouse only)`;
  if (toShop) return `${on} (Warehouse to Shop only)`;
  return off;
}

export function transferPreviewStatus(gates, source, destination) {
  const pending = pendingStatus(gates);
  if (pending) return `internal transfer posting ${pending} · preview only, stock unchanged`;
  if (gates.isolatedOperationalApplication) return "isolated transfer posting ON · preview only, stock unchanged";
  if (transferAllowed(gates, source, destination)) {
    return "internal transfer posting ON · preview only, stock moves when the transfer is received";
  }
  return "internal transfer posting OFF · preview only, stock unchanged";
}

export function manualEntryPostingNote(section, gates) {
  const own = `This approval workflow's production posting is ${gates?.productionPostingEnabled ? "on" : "off"}. Isolated posting writes Shop/Warehouse physical stock only.`;
  if (section === "transfer") return `${own} Use the transfer form below to complete a live transfer.`;
  if (section === "shop" || section === "warehouse" || section === "adjustment") return `${own} Use the Inventory tab actions to change live stock.`;
  return own;
}
