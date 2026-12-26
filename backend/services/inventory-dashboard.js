import { parseStockQuantity, stockWritePlan } from "./stock-detail.js";

const SORT_SQL = {
  name: "p.name",
  sku: "p.sku",
  barcode: "p.barcode",
  brand: "b.name",
  category: "c.name",
  shop: "shop_stock.stock_on_hand",
  warehouse: "warehouse_stock.stock_on_hand",
  combined: "(COALESCE(shop_stock.stock_on_hand, 0) + COALESCE(warehouse_stock.stock_on_hand, 0))",
  website: "p.stock_quantity",
  updated: "p.updated_at",
};

export function normalizeStockLocation(value) {
  const key = String(value || "").trim().toLowerCase();
  if (key === "godown" || key === "warehouse") return "warehouse";
  if (key === "shop" || key === "store") return "shop";
  if (key === "website" || key === "busy") return "website";
  return "";
}

export function mapStockAction(action) {
  const key = String(action || "").trim().toLowerCase();
  if (key === "add" || key === "increase") return "increase";
  if (key === "edit" || key === "set") return "set";
  if (key === "remove" || key === "decrease") return "decrease";
  return "";
}

export function catalogOrderSql(sort, order, options = {}) {
  const key = String(sort || "").trim().toLowerCase();
  let column = SORT_SQL[key] || (options.updatedReady === false ? "p.id" : SORT_SQL.updated);
  if (key === "barcode" && options.barcodeReady === false) column = "p.sku";
  if (column === SORT_SQL.updated && options.updatedReady === false) column = "p.id";
  const direction = String(order || "").trim().toLowerCase() === "asc" ? "ASC" : "DESC";
  if (column === SORT_SQL.updated) return "p.updated_at DESC, p.id DESC";
  if (column === "p.id") return "p.id DESC";
  return `${column} ${direction}, p.id DESC`;
}

export function physicalLocationStatusFilter(alias, stockStatus) {
  const status = String(stockStatus || "").trim().toLowerCase();
  if (!alias) return "";
  if (status === "in_stock") return `${alias}.id IS NOT NULL AND ${alias}.stock_on_hand > 0`;
  if (status === "out_of_stock") return `${alias}.id IS NOT NULL AND ${alias}.stock_on_hand <= 0`;
  if (status === "low_stock") return `${alias}.id IS NOT NULL AND ${alias}.stock_on_hand <= COALESCE(${alias}.reorder_level, 0)`;
  if (status === "uncounted" || status === "not_recorded" || status === "not_counted") return `${alias}.id IS NULL`;
  if (status === "zero" || status === "zero_stock") return `${alias}.id IS NOT NULL AND ${alias}.stock_on_hand = 0`;
  return "";
}

export function dashboardStockStatusFilter(stockStatus) {
  const status = String(stockStatus || "").trim().toLowerCase();
  const shop = physicalLocationStatusFilter("shop_stock", status.replace(/^shop_/, ""));
  const warehouse = physicalLocationStatusFilter("warehouse_stock", status.replace(/^warehouse_/, ""));
  if (status.startsWith("shop_")) return shop;
  if (status.startsWith("warehouse_")) return warehouse;
  return "";
}

export function requireAdjustmentReason(reason) {
  const value = String(reason || "").trim();
  if (value.length < 3) return { ok: false, message: "Enter a reason for this stock change" };
  return { ok: true, value };
}

export function normalizeRequestId(requestId) {
  const value = String(requestId || "").trim();
  if (!value) return "";
  if (!/^[A-Za-z0-9._:-]{8,80}$/.test(value)) return null;
  return value;
}

export function auditReasonWithRequest(reason, requestId) {
  const text = String(reason || "").trim();
  return requestId ? `${text} [request:${requestId}]` : text;
}

export function requestMarker(requestId) {
  return requestId ? `[request:${requestId}]` : "";
}

export function proposedStockBalance({ mode, current, quantity, stockOnHand }) {
  const parsedMode = mapStockAction(mode) || String(mode || "set").toLowerCase();
  const currentValue = current === null || current === undefined || current === "" ? 0 : Number(current);
  if (!Number.isFinite(currentValue)) return { ok: false, message: "Current stock is invalid" };
  if (parsedMode === "set") {
    const parsed = parseStockQuantity(stockOnHand);
    if (!parsed.ok) return parsed;
    return { ok: true, current: currentValue, proposed: parsed.value, uncounted: current === null || current === undefined || current === "" };
  }
  const parsed = parseStockQuantity(quantity);
  if (!parsed.ok) return parsed;
  if (parsed.value === 0) return { ok: false, message: "Enter a quantity to increase or decrease" };
  const proposed = parsedMode === "increase" ? currentValue + parsed.value : currentValue - parsed.value;
  if (proposed < 0) return { ok: false, message: "Stock cannot go below zero" };
  return { ok: true, current: currentValue, proposed, uncounted: current === null || current === undefined || current === "" };
}

export function planDashboardStockWrite(input = {}) {
  const bucket = normalizeStockLocation(input.bucket || input.location);
  if (!bucket || bucket === "website") {
    return { ok: false, message: "Choose Shop or Warehouse" };
  }
  const mode = mapStockAction(input.action || input.mode) || String(input.mode || "").toLowerCase();
  const plan = stockWritePlan({
    bucket,
    mode,
    stockOnHand: input.stockOnHand ?? input.stock_on_hand ?? input.quantity,
    quantity: input.quantity ?? input.delta,
  });
  if (!plan.ok) return plan;
  const reason = requireAdjustmentReason(input.reason);
  if (!reason.ok) return reason;
  const requestId = normalizeRequestId(input.requestId || input.request_id);
  if (requestId === null) return { ok: false, message: "Stock request identity is invalid" };
  return {
    ok: true,
    bucket,
    mode: plan.mode,
    quantity: plan.quantity,
    reason: reason.value,
    requestId,
  };
}

export function displayPhysicalQuantity(value, verified = false) {
  if (value === null || value === undefined || value === "") return "Not Counted";
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return "Unverified";
  if (numeric === 0 && !verified) return "Unverified zero";
  if (numeric === 0 && verified) return "Verified zero";
  return String(numeric);
}
