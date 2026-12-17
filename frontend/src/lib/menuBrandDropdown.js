/**
 * Stable Shop-By-Brand dropdown detection.
 * Uses mega_menu + /brands destination — not position or title alone.
 */

export function normalizeMenuUrl(url = "") {
  return String(url || "")
    .trim()
    .replace(/\/+$/, "")
    .toLowerCase();
}

export function isBrandDropdownMenu(item = {}) {
  if (!item || !item.mega_menu) return false;
  const url = normalizeMenuUrl(item.url);
  const type = String(item.type || "").trim().toLowerCase();
  if (url === "/brands") return true;
  if (type === "page" && (url === "/brands" || url.endsWith("/brands"))) return true;
  if (type === "custom" && url === "/brands") return true;
  return false;
}

export function isLegacyBrokenBrandPenItem(item = {}) {
  const title = String(item?.title || "").trim().toLowerCase();
  if (/^branded pens?$/.test(title)) return false;
  return title === "brand pen";
}

export function removeLegacyBrandPenMenuItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => !isLegacyBrokenBrandPenItem(item))
    .map((item) => ({
      ...item,
      children: Array.isArray(item.children) ? removeLegacyBrandPenMenuItems(item.children) : [],
    }));
}
