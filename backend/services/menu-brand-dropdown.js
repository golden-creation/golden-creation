/**
 * Stable Shop-By-Brand dropdown detection for storefront + admin preview.
 * Uses menu configuration (mega_menu + brands destination), not position or title alone.
 */

export function normalizeMenuUrl(url = "") {
  return String(url || "")
    .trim()
    .replace(/\/+$/, "")
    .toLowerCase();
}

/**
 * Brand dropdown menus are admin-configured with mega_menu enabled and a brands listing URL.
 * Renaming the label or moving the item must not break dropdown behaviour.
 */
export function isBrandDropdownMenu(item = {}) {
  if (!item || !item.mega_menu) return false;
  const url = normalizeMenuUrl(item.url);
  const type = String(item.type || "").trim().toLowerCase();
  if (url === "/brands") return true;
  if (type === "page" && (url === "/brands" || url.endsWith("/brands"))) return true;
  // Top-level brand-index style custom links that explicitly target the brands page.
  if (type === "custom" && url === "/brands") return true;
  return false;
}

/** Legacy typo strip only — never remove intentional Branded Pen(s) listings. */
export function isLegacyBrokenBrandPenItem(item = {}) {
  const title = String(item?.title || "").trim().toLowerCase();
  if (/^branded pens?$/.test(title)) return false;
  if (title === "brand pen") return true;
  return false;
}

export function removeLegacyBrandPenItems(items) {
  if (!Array.isArray(items)) return [];
  return items
    .filter((item) => !isLegacyBrokenBrandPenItem(item))
    .map((item) => ({
      ...item,
      children: removeLegacyBrandPenItems(item.children),
    }));
}
