import { formatQuantity } from "./formatQuantity.js";

export const INVENTORY_MODULES = [
  { key: "dashboard", label: "Inventory", status: "active", view: "dashboard" },
  { key: "overview", label: "Inventory Overview", status: "active", view: "overview", primary: false },
  { key: "busy-import", label: "BUSY Stock Import", status: "active", view: "busy-import", primary: false },
  { key: "busy-correction", label: "BUSY Correction Review", status: "active", view: "busy-correction", primary: false },
  { key: "shop", label: "Shop Stock", status: "active", view: "shop" },
  { key: "warehouse", label: "Warehouse Stock", status: "active", view: "warehouse" },
  { key: "btc", label: "BTC Reconciliation", status: "active", view: "btc", primary: false },
  { key: "purchase", label: "Purchase Register", status: "active", view: "purchase", primary: false },
  { key: "sales", label: "Sales Register", status: "active", view: "sales", primary: false },
  { key: "busy-api", label: "BUSY API Integration", status: "active", view: "busy-api", primary: false },
  { key: "delivery-challan", label: "Delivery Challan", status: "active", view: "delivery-challan", primary: false },
  { key: "transfer", label: "Stock Transfer", status: "active", view: "transfer" },
  { key: "lifecycle", label: "Order Inventory Lifecycle", status: "active", view: "lifecycle", primary: false },
  { key: "sheets", label: "Google Sheets", status: "active", view: "sheets", primary: false },
  { key: "adjustment", label: "Inventory Adjustments", status: "active", view: "adjustment", primary: false },
  { key: "website-sync", label: "Website Stock Synchronization", status: "active", view: "website-sync", primary: false },
  { key: "history", label: "Stock Movement History", status: "active", view: "history" },
  { key: "reports", label: "Inventory Reports", status: "active", view: "reports", primary: false },
  { key: "operational", label: "Operational Stock", status: "active", view: "operational", primary: false },
];

export const PRIMARY_INVENTORY_MODULES = INVENTORY_MODULES.filter((module) => module.primary !== false);
export const SECONDARY_INVENTORY_MODULES = INVENTORY_MODULES.filter((module) => module.primary === false && module.key !== "operational");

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

export function displayStockEvidence(value, { missingLabel = "Not Counted", verified = false } = {}) {
  if (value === null || value === undefined || value === "") return missingLabel;
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "Unverified";
  if (!verified && numeric === 0) return "Unverified zero";
  if (verified && numeric === 0) return "Verified zero";
  if (!verified) return `${formatQuantity(value) || String(value)} · Unverified`;
  return formatQuantity(value) || String(value);
}

export function displayPhysicalEvidence(value, verified, missingLabel = "Not Counted") {
  return displayStockEvidence(value, { verified: Boolean(verified), missingLabel });
}

export function staffFacingStatus(value) {
  const key = String(value || "").trim();
  const labels = {
    unverified_recorded_balance: "Unverified recorded balance",
    pending_staff_verification: "Pending staff verification",
    staff_review_required: "Staff review required",
    manual_review_required: "Manual review required",
    pending_owner_approval: "Pending owner approval",
    not_applied: "Not applied",
    preview_only: "Preview only",
    blocked: "Blocked",
  };
  return labels[key] || key.replaceAll("_", " ");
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
