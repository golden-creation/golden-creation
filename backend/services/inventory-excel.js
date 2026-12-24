import { preserveItemCode } from "./inventory-reconciliation.js";

export function sanitizeExcelValue(value) {
  if (value === null || value === undefined) return "";
  const text = String(value);
  if (/^[=+\-@]/.test(text)) return `'${text}`;
  return value;
}

export function sanitizeExcelRow(row = {}) {
  const next = {};
  for (const [key, value] of Object.entries(row)) {
    next[key] = key === "item_code" || key === "sku" ? preserveItemCode(value) : sanitizeExcelValue(value);
  }
  return next;
}

export function canViewPurchaseCost(admin) {
  const role = String(admin?.role || "").trim().toLowerCase();
  if (role === "super admin" || role === "technical developer") return true;
  const permissions = Array.isArray(admin?.permissions)
    ? admin.permissions
    : String(admin?.permissions || "").split(",").map((item) => item.trim()).filter(Boolean);
  try {
    const parsed = typeof admin?.permissions === "string" && admin.permissions.trim().startsWith("[")
      ? JSON.parse(admin.permissions)
      : permissions;
    return Array.isArray(parsed) && (parsed.includes("purchase_cost") || parsed.includes("finance"));
  } catch {
    return permissions.includes("purchase_cost") || permissions.includes("finance");
  }
}

export function omitPurchaseCost(row = {}, admin) {
  if (canViewPurchaseCost(admin)) return row;
  const next = { ...row };
  for (const key of Object.keys(next)) {
    if (/cost|purchase_price|margin/i.test(key)) delete next[key];
  }
  return next;
}
