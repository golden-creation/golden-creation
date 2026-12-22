import { formatQuantity } from "./formatQuantity.js";

export const INVENTORY_MODULES = [
  { key: "overview", label: "Inventory Overview", status: "active", view: "overview" },
  { key: "busy-import", label: "BUSY Stock Import", status: "active", view: "busy-import" },
  { key: "shop", label: "Shop Stock", status: "active", view: "shop" },
  { key: "warehouse", label: "Warehouse Stock", status: "active", view: "warehouse" },
  { key: "godown", label: "Godown Recorded Stock", status: "active", view: "godown" },
  { key: "btc", label: "BTC Reconciliation", status: "active", view: "btc" },
  { key: "purchase", label: "Purchase Register", status: "active", view: "purchase" },
  { key: "sales", label: "Sales Register", status: "active", view: "sales" },
  { key: "delivery-challan", label: "Delivery Challan", status: "active", view: "delivery-challan" },
  { key: "transfer", label: "Stock Transfer", status: "active", view: "transfer" },
  { key: "lifecycle", label: "Order Inventory Lifecycle", status: "active", view: "lifecycle" },
  { key: "sheets", label: "Google Sheets", status: "active", view: "sheets" },
  { key: "adjustment", label: "BUSY Adjustment", status: "active", view: "adjustment" },
  { key: "website-sync", label: "Website Stock Synchronization", status: "active", view: "website-sync" },
  { key: "history", label: "Stock Movement History", status: "active", view: "history" },
  { key: "reports", label: "Inventory Reports", status: "active", view: "reports" },
  { key: "operational", label: "Operational Stock", status: "active", view: "operational" },
];

export function moduleStatusLabel(status) {
  if (status === "coming_soon") return "Coming Soon";
  if (status === "pending_configuration") return "Pending Configuration";
  return "";
}

export function displayBusyStock(value) {
  if (value === null || value === undefined || value === "") return "Not Imported";
  return formatQuantity(value) || "0";
}

export function displayPhysicalCount(value, label) {
  if (value === null || value === undefined || value === "") return label || "Not Recorded";
  return formatQuantity(value) || "0";
}

export function displayConfiguredValue(value, missingLabel) {
  if (value === null || value === undefined || value === "") return missingLabel;
  return value;
}

export function reconciliationTone(status) {
  if (status === "green") return "bg-green-50 text-green-800 border-green-200";
  if (status === "orange") return "bg-orange-50 text-orange-800 border-orange-200";
  return "bg-red-50 text-red-800 border-red-200";
}

export function reconciliationRowTone(status) {
  if (status === "green") return "bg-green-50";
  if (status === "orange") return "bg-orange-50";
  return "bg-red-50";
}
