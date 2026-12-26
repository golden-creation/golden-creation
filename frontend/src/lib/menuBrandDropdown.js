/**
 * Stable Shop-By-Brand dropdown detection.
 * Uses mega_menu + /brands destination — not position or title alone.
 */

/** Canonical storefront destinations for known menu aliases. */
const STOREFRONT_MENU_ALIASES = Object.freeze({
  "/bundlekits": "/bundles",
  "/bundle-kits": "/bundles",
  "/shop-bundles": "/bundles",
  "/bundles": "/bundles",
  "/corporate-order": "/corporate-orders",
  "/corporate-orders": "/corporate-orders",
  "/corporateorders": "/corporate-orders",
});

export function normalizeMenuUrl(url = "") {
  return String(url || "")
    .trim()
    .replace(/\/+$/, "")
    .toLowerCase();
}

/**
 * Normalize navbar / CTA destinations so Shop Bundles and Corporate Orders
 * always open the live storefront pages (never blank or relative dead links).
 */
export function resolveStorefrontMenuUrl(url = "") {
  const raw = String(url || "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw) || raw.startsWith("mailto:") || raw.startsWith("tel:")) {
    return raw;
  }
  const withSlash = raw.startsWith("/") ? raw : `/${raw}`;
  const key = withSlash.replace(/\/+$/, "").toLowerCase();
  if (STOREFRONT_MENU_ALIASES[key]) return STOREFRONT_MENU_ALIASES[key];
  return withSlash;
}

export function isBrandDropdownMenu(item = {}) {
  if (!item) return false;
  const display = String(item.dropdown_display || item.dropdownDisplay || "").trim().toLowerCase();
  if (display === "brands" || display === "brands_and_categories") return true;
  if (display === "categories" || display === "custom_links" || display === "direct") return false;
  if (!item.mega_menu) return false;
  const url = normalizeMenuUrl(item.url);
  const type = String(item.type || "").trim().toLowerCase();
  if (url === "/brands") return true;
  if (type === "page" && (url === "/brands" || url.endsWith("/brands"))) return true;
  if (type === "custom" && url === "/brands") return true;
  const title = String(item.title || "").trim().toLowerCase();
  if (url === "/branded-pens" || url.endsWith("/branded-pens") || /^branded pens?$/.test(title)) return true;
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
