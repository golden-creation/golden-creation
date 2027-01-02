import { formatQuantity } from "./formatQuantity.js";

export const DASHBOARD_FILTERS = [
  { value: "", label: "All stock" },
  { value: "shop_low_stock", label: "Shop low stock" },
  { value: "shop_out_of_stock", label: "Shop out of stock" },
  { value: "warehouse_low_stock", label: "Warehouse low stock" },
  { value: "warehouse_out_of_stock", label: "Warehouse out of stock" },
  { value: "shop_uncounted", label: "Shop not counted" },
  { value: "warehouse_uncounted", label: "Warehouse not counted" },
  { value: "shop_zero", label: "Shop zero" },
  { value: "warehouse_zero", label: "Warehouse zero" },
];

export const STOCK_EXCEL_HEADERS = ["SKU", "Location", "Action", "Quantity", "UOM", "Reason"];

export const STOCK_UOM_OPTIONS = ["Pcs.", "Box", "Pack"];

export function adjustmentUomOptions(inventoryUom) {
  const units = Array.isArray(inventoryUom?.units) ? inventoryUom.units : [];
  const labels = units.map((unit) => String(unit.label || unit.code || "").trim()).filter(Boolean);
  if (labels.length) return labels;
  if (inventoryUom?.historical && inventoryUom?.blocked) return [];
  return STOCK_UOM_OPTIONS;
}

export function defaultAdjustmentUom(inventoryUom) {
  const verified = String(inventoryUom?.inventoryUom || "").trim();
  if (verified) return verified;
  return adjustmentUomOptions(inventoryUom)[0] || "";
}

function compactUom(value) {
  return String(value || "").trim().toLowerCase().replace(/[.\s]/g, "");
}

export function findVerifiedUnit(inventoryUom, uom) {
  const needle = compactUom(uom);
  if (!needle) return null;
  const units = Array.isArray(inventoryUom?.units) ? inventoryUom.units : [];
  const matches = units.filter((unit) => [unit.label, unit.code, ...(unit.aliases || [])].some((value) => compactUom(value) === needle));
  return matches.length === 1 ? matches[0] : null;
}

export function uomFactor(inventoryUom, uom) {
  const factor = Number(findVerifiedUnit(inventoryUom, uom)?.factorToBase);
  return Number.isFinite(factor) && factor > 0 ? factor : 1;
}

export function baseAdjustmentUom(inventoryUom) {
  const base = findVerifiedUnit(inventoryUom, inventoryUom?.baseUnit);
  return base?.label || defaultAdjustmentUom(inventoryUom);
}

export function resolveRowUom(summary, uom, sku = "") {
  const entered = String(uom || "").trim();
  if (!summary) return { ok: true, uom: entered || "Pcs.", factor: 1 };
  if (!summary.ready) {
    return { ok: false, message: `SKU ${sku} has no verified stock unit. A Super Admin must confirm it under Configure stock units.` };
  }
  const unit = entered ? findVerifiedUnit(summary, entered) : findVerifiedUnit(summary, summary.inventoryUom);
  if (!unit) {
    const allowed = (summary.units || []).map((row) => row.label).join(", ");
    return { ok: false, message: `UOM "${entered}" is not configured for SKU ${sku}. Use ${allowed}.` };
  }
  return { ok: true, uom: unit.label, factor: uomFactor(summary, unit.label) };
}

export function stockSaveError(error) {
  const message = String(error?.message || "").trim();
  if (!message) return "Stock was not saved. Check your connection and try again.";
  if (/Failed to update product stock|Internal Server Error/i.test(message)) {
    return `${message}. Stock was not saved. Reload the inventory and retry; if it continues, contact the technical team.`;
  }
  if (/disabled|gate/i.test(message)) return `${message}. Ask a Super Admin to review the inventory gates.`;
  return message;
}

export function bulkUnitConfigItems(selection = {}) {
  return Object.entries(selection)
    .filter(([, unitId]) => Number(unitId) > 0)
    .map(([productId, unitId]) => ({ productId: Number(productId), unitId: Number(unitId) }));
}

export function normalizeLocation(value) {
  const key = String(value || "").trim().toLowerCase();
  if (key === "godown" || key === "warehouse") return "warehouse";
  if (key === "shop" || key === "store") return "shop";
  return "";
}

export function locationLabel(value) {
  return normalizeLocation(value) === "warehouse" ? "Warehouse" : normalizeLocation(value) === "shop" ? "Shop" : "";
}

export function mapStockAction(action) {
  const key = String(action || "").trim().toLowerCase();
  if (["add", "increase", "add stock"].includes(key)) return "increase";
  if (["edit", "set", "edit stock"].includes(key)) return "set";
  if (["remove", "decrease", "remove stock"].includes(key)) return "decrease";
  return "";
}

export function actionLabel(action) {
  const mode = mapStockAction(action);
  if (mode === "increase") return "Add Stock";
  if (mode === "set") return "Edit Stock";
  if (mode === "decrease") return "Remove Stock";
  return "Stock";
}

export function physicalLabel(value, verified = false) {
  if (value === null || value === undefined || value === "") return "Not Counted";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "Unverified";
  if (numeric === 0 && !verified) return "Unverified zero";
  if (numeric === 0 && verified) return "Verified zero";
  const formatted = formatQuantity(value) || String(value);
  return verified ? formatted : `${formatted} · Unverified`;
}

export const STOCK_STATUS_TONES = {
  listed: {
    card: "border-blue-200 bg-blue-50",
    label: "text-blue-700",
    value: "text-blue-800",
    chip: "border-blue-200 bg-blue-50 text-blue-800",
    chipActive: "border-blue-600 bg-blue-600 text-white",
    cell: "bg-blue-50 text-blue-800",
  },
  not_recorded: {
    card: "border-gray-200 bg-gray-50",
    label: "text-gray-600",
    value: "text-gray-800",
    chip: "border-gray-200 bg-gray-100 text-gray-700",
    chipActive: "border-gray-600 bg-gray-600 text-white",
    cell: "bg-gray-100 text-gray-700",
  },
  unverified: {
    card: "border-purple-200 bg-purple-50",
    label: "text-purple-700",
    value: "text-purple-800",
    chip: "border-purple-200 bg-purple-50 text-purple-800",
    chipActive: "border-purple-600 bg-purple-600 text-white",
    cell: "bg-purple-50 text-purple-800",
  },
  low_stock: {
    card: "border-amber-200 bg-amber-50",
    label: "text-amber-800",
    value: "text-amber-900",
    chip: "border-amber-200 bg-amber-50 text-amber-900",
    chipActive: "border-amber-600 bg-amber-600 text-white",
    cell: "bg-amber-50 text-amber-900",
  },
  in_stock: {
    card: "border-green-200 bg-green-50",
    label: "text-green-700",
    value: "text-green-800",
    chip: "border-green-200 bg-green-50 text-green-800",
    chipActive: "border-green-600 bg-green-600 text-white",
    cell: "bg-green-50 text-green-800",
  },
  out_of_stock: {
    card: "border-red-200 bg-red-50",
    label: "text-red-700",
    value: "text-red-800",
    chip: "border-red-200 bg-red-50 text-red-800",
    chipActive: "border-red-600 bg-red-600 text-white",
    cell: "bg-red-50 text-red-800",
  },
};

export function stockStatusKey(value, { verified = false, reorderLevel = 0 } = {}) {
  if (value === null || value === undefined || value === "") return "not_recorded";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "unverified";
  if (verified && numeric <= 0) return "out_of_stock";
  const reorder = Number(reorderLevel);
  if (Number.isFinite(reorder) && numeric <= reorder) return "low_stock";
  if (!verified) return "unverified";
  return "in_stock";
}

export function stockStatusTone(value, options = {}) {
  return STOCK_STATUS_TONES[stockStatusKey(value, options)] || STOCK_STATUS_TONES.unverified;
}

export function filterToneKey(filterValue) {
  const value = String(filterValue || "");
  if (value.includes("low_stock")) return "low_stock";
  if (value.includes("out_of_stock") || value.includes("zero")) return "out_of_stock";
  if (value.includes("uncounted")) return "not_recorded";
  return "listed";
}

export function combinedPhysical(shop, warehouse) {
  if (shop === null || shop === undefined || shop === "" || warehouse === null || warehouse === undefined || warehouse === "") {
    return null;
  }
  return Number(shop) + Number(warehouse);
}

export function proposedBalance({ action, current, quantity, factor = 1 }) {
  const mode = mapStockAction(action);
  const entered = Number(quantity);
  if (!mode) return { ok: false, message: "Choose Add, Edit, or Remove" };
  if (!Number.isFinite(entered) || entered < 0) return { ok: false, message: "Enter a valid quantity" };
  if (mode !== "set" && entered === 0) return { ok: false, message: "Enter a quantity greater than zero" };
  const qty = factor === 1 ? entered : Math.round(entered * factor * 1e6) / 1e6;
  const currentValue = current === null || current === undefined || current === "" ? 0 : Number(current);
  const raw = mode === "set" ? qty : mode === "increase" ? currentValue + qty : currentValue - qty;
  const proposed = Math.round(raw * 1e6) / 1e6;
  if (proposed < 0) return { ok: false, message: "Stock cannot go below zero" };
  return {
    ok: true,
    current: current === null || current === undefined || current === "" ? null : currentValue,
    proposed,
    uncounted: current === null || current === undefined || current === "",
  };
}

export function requireReason(reason) {
  const value = String(reason || "").trim();
  if (value.length < 3) return { ok: false, message: "Enter a reason for this stock change" };
  return { ok: true, value };
}

export function newRequestId() {
  if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  return `req-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function emptyBulkRow() {
  return { sku: "", location: "shop", action: "increase", quantity: "", uom: "", reason: "" };
}

export function pasteStockRows(raw, startRow, currentRows) {
  const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n").filter((line) => line.length);
  const next = currentRows.map((row) => ({ ...row }));
  lines.forEach((line, offset) => {
    const values = line.split("\t");
    const index = startRow + offset;
    if (!next[index]) next[index] = emptyBulkRow();
    next[index] = {
      ...next[index],
      sku: values[0] ?? next[index].sku,
      location: normalizeLocation(values[1]) || next[index].location,
      action: mapStockAction(values[2]) || next[index].action,
      quantity: values[3] ?? next[index].quantity,
      uom: values.length >= 6 ? String(values[4] || "").trim() : (next[index].uom || ""),
      reason: values.length >= 6 ? (values[5] ?? next[index].reason) : (values[4] ?? next[index].reason),
    };
  });
  return next;
}

export function validateStockImportRow(row, index) {
  const sku = String(row.SKU || row.sku || row["Variant SKU"] || "").trim();
  const location = normalizeLocation(row.Location || row.location);
  const action = mapStockAction(row.Action || row.action || row.Mode || row.mode);
  const quantity = row.Quantity ?? row.quantity;
  const reason = requireReason(row.Reason || row.reason);
  const uom = String(row.UOM || row.uom || row.Unit || "").trim();
  if (!sku) return { ok: false, row: index + 2, message: "SKU is required" };
  if (!location) return { ok: false, row: index + 2, message: "Location must be Shop or Warehouse" };
  if (!action) return { ok: false, row: index + 2, message: "Action must be Add, Edit, or Remove" };
  if (!reason.ok) return { ok: false, row: index + 2, message: reason.message };
  const preview = proposedBalance({ action, current: 0, quantity });
  if (!preview.ok && action === "set") return { ok: false, row: index + 2, message: preview.message };
  if (action !== "set" && (!Number.isFinite(Number(quantity)) || Number(quantity) <= 0)) {
    return { ok: false, row: index + 2, message: "Quantity must be greater than zero" };
  }
  if (action === "set" && (!Number.isFinite(Number(quantity)) || Number(quantity) < 0)) {
    return { ok: false, row: index + 2, message: "Corrected quantity cannot be negative" };
  }
  return {
    ok: true,
    sku,
    location,
    action,
    quantity: Number(quantity),
    uom,
    reason: reason.value,
  };
}

export function displayInventoryBusyStock(product = {}) {
  if (product.busyStockSynced !== true) return "Not Synced";
  const formatted = formatQuantity(product.verifiedBusyStock);
  return formatted === "" ? "Not Synced" : formatted;
}

export function productMatchesQuery(product, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  return [product.name, product.sku, product.barcode, product.brand_name, product.category_name, product.variantLabel]
    .some((value) => String(value || "").toLowerCase().includes(q));
}
