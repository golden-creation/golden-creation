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

export function combinedPhysical(shop, warehouse) {
  if (shop === null || shop === undefined || shop === "" || warehouse === null || warehouse === undefined || warehouse === "") {
    return null;
  }
  return Number(shop) + Number(warehouse);
}

export function proposedBalance({ action, current, quantity }) {
  const mode = mapStockAction(action);
  const qty = Number(quantity);
  if (!mode) return { ok: false, message: "Choose Add, Edit, or Remove" };
  if (!Number.isFinite(qty) || qty < 0) return { ok: false, message: "Enter a valid quantity" };
  if (mode !== "set" && qty === 0) return { ok: false, message: "Enter a quantity greater than zero" };
  const currentValue = current === null || current === undefined || current === "" ? 0 : Number(current);
  const proposed = mode === "set" ? qty : mode === "increase" ? currentValue + qty : currentValue - qty;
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
  return { sku: "", location: "shop", action: "increase", quantity: "", uom: "Pcs.", reason: "" };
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
      uom: values.length >= 6 ? (values[4] || next[index].uom || "Pcs.") : (next[index].uom || "Pcs."),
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
  const uom = String(row.UOM || row.uom || row.Unit || "Pcs.").trim() || "Pcs.";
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

export function productMatchesQuery(product, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return true;
  return [product.name, product.sku, product.barcode, product.brand_name, product.category_name, product.variantLabel]
    .some((value) => String(value || "").toLowerCase().includes(q));
}
