import { cleanString, dbQuery, slugify } from "./merchandising.service.js";

export { cleanString, dbQuery };

const staticPages = {
  home: "/home",
  products: "/writing-essentials",
  "branded-pens": "/branded-pens",
  brands: "/brands",
  cart: "/cart",
  orders: "/orders",
  about: "/about",
  contact: "/contact",
  blog: "/blog",
  faqs: "/faqs",
  // Shop Bundles canonical route is /bundles (BundleShopping). Keep legacy aliases.
  bundles: "/bundles",
  "shop-bundles": "/bundles",
  "bundle-kits": "/bundles",
  // Corporate Orders page must be selectable in Admin Menu Management.
  "corporate-orders": "/corporate-orders",
  "corporate-order": "/corporate-orders",
  "shipping-policy": "/shipping-policy",
  "return-policy": "/return-policy",
  "privacy-policy": "/privacy-policy",
  "terms-and-conditions": "/terms-and-conditions",
};

export function normalizeMenu(row = {}) {
  return {
    ...row,
    id: Number(row.id || 0),
    reference_id: row.reference_id == null ? null : Number(row.reference_id),
    parent_id: row.parent_id == null ? null : Number(row.parent_id),
    mega_menu: Boolean(row.mega_menu),
    sort_order: Number(row.sort_order || 0),
    children: [],
  };
}

export function normalizeMenuPayload(body = {}) {
  const type = cleanString(body.type || "custom").toLowerCase();

  return {
    title: cleanString(body.title),
    type: ["category", "collection", "brand", "page", "custom"].includes(type) ? type : "custom",
    referenceId: Number(body.reference_id ?? body.referenceId) || null,
    url: cleanString(body.url),
    icon: cleanString(body.icon),
    image: cleanString(body.image),
    parentId: Number(body.parent_id ?? body.parentId) || null,
    megaMenu: Boolean(body.mega_menu ?? body.megaMenu),
    sortOrder: Number(body.sort_order ?? body.sortOrder ?? 0) || 0,
    visibility: cleanString(body.visibility) || "Visible",
  };
}

export function validateMenuPayload(payload) {
  if (!payload.title) return "Menu title is required";
  if (["category", "collection", "brand"].includes(payload.type) && !payload.referenceId) {
    return "Select a linked item for this menu type";
  }
  if (payload.type === "custom" && !payload.url) return "Custom URL is required";
  if (payload.type === "page" && !payload.url) return "Select or enter a page URL";
  return "";
}

export async function resolveMenuUrl(payload) {
  if (payload.type === "category") {
    const rows = await dbQuery("SELECT id FROM categories WHERE id = ? LIMIT 1", [payload.referenceId]);
    return rows.length ? `/writing-essentials?category=${payload.referenceId}` : payload.url;
  }

  if (payload.type === "collection") {
    const rows = await dbQuery("SELECT slug FROM collections WHERE id = ? LIMIT 1", [payload.referenceId]);
    return rows[0]?.slug ? `/collections/${rows[0].slug}` : payload.url;
  }

  if (payload.type === "brand") {
    const rows = await dbQuery("SELECT slug FROM brands WHERE id = ? LIMIT 1", [payload.referenceId]);
    return rows[0]?.slug ? `/brand/${rows[0].slug}` : payload.url;
  }

  if (payload.type === "page") {
    return staticPages[slugify(payload.url)] || payload.url;
  }

  return payload.url;
}

export function menuParentCreatesCycle(rows = [], menuId, parentId) {
  const parents = new Map(rows.map((row) => [Number(row.id), row.parent_id == null ? null : Number(row.parent_id)]));
  let current = Number(parentId) || null;
  const seen = new Set();
  while (current) {
    if (current === Number(menuId) || seen.has(current)) return true;
    seen.add(current);
    current = parents.get(current) || null;
  }
  return false;
}

export function buildMenuTree(rows = [], { promoteOrphans = true } = {}) {
  const byId = new Map();
  const roots = [];

  rows.map(normalizeMenu).forEach((item) => byId.set(item.id, item));

  for (const item of byId.values()) {
    if (item.parent_id && byId.has(item.parent_id)) {
      byId.get(item.parent_id).children.push(item);
    } else if (!item.parent_id || promoteOrphans) {
      roots.push(item);
    }
  }

  const sortTree = (items) =>
    items
      .sort((left, right) => left.sort_order - right.sort_order || left.title.localeCompare(right.title))
      .map((item) => ({ ...item, children: sortTree(item.children || []) }));

  return sortTree(roots);
}

export function extractCategoryIdFromMenuUrl(url = "") {
  const match = String(url || "").match(/[?&]category=(\d+)/i);
  return match ? Number(match[1]) : null;
}

/**
 * Resolve the Manage Categories id that a navbar/menu item represents.
 * Supports type=category, ?category= URL covers, and title match to a category name.
 */
export function resolveMenuCategoryId(item = {}, categories = []) {
  const type = String(item.type || "").toLowerCase();
  if (type === "category" && item.reference_id) {
    return Number(item.reference_id) || null;
  }
  const fromUrl = extractCategoryIdFromMenuUrl(item.url);
  if (fromUrl) return fromUrl;
  const title = cleanString(item.title).toLowerCase();
  if (!title) return null;
  const match = categories.find(
    (category) => cleanString(category.name || category.title).toLowerCase() === title
  );
  return match ? Number(match.id) : null;
}

export function mergeCategoryChildren(tree = [], categories = []) {
  const active = categories.filter((category) => {
    const status = String(category.status || "Active").trim().toLowerCase();
    return status === "active" && !category.deleted_at;
  });
  const byParent = new Map();
  for (const category of active) {
    const parentId = Number(category.parent_id) || 0;
    const list = byParent.get(parentId) || [];
    list.push(category);
    byParent.set(parentId, list);
  }

  const generated = (parentCategoryId) =>
    (byParent.get(Number(parentCategoryId)) || [])
      .sort((left, right) => String(left.name || left.title).localeCompare(String(right.name || right.title)))
      .map((category) => ({
        id: `category-${category.id}`,
        title: category.name || category.title,
        type: "category",
        reference_id: Number(category.id),
        url: `/writing-essentials?category=${category.id}`,
        linked_category: true,
        children: generated(category.id),
      }));

  const walk = (items) =>
    items.map((item) => {
      const manual = walk(item.children || []);
      const categoryId = resolveMenuCategoryId(item, active);
      if (!categoryId) {
        return { ...item, children: manual, linked_category: String(item.type || "").toLowerCase() === "category" };
      }
      const seen = new Set(
        manual.flatMap((child) => {
          const childCategoryId = resolveMenuCategoryId(child, active);
          return [
            childCategoryId ? `id:${childCategoryId}` : "",
            child.reference_id ? `id:${child.reference_id}` : "",
            child.url || "",
          ].filter(Boolean);
        })
      );
      const extra = generated(categoryId).filter(
        (child) => !seen.has(`id:${child.reference_id}`) && !seen.has(child.url)
      );
      const preferCategoryUrl = (() => {
        const url = String(item.url || "");
        if (!url) return true;
        if (/\/branded-pens(?:\?|$)|\/brands(?:\?|$)|\/bundles(?:\?|$)|\/corporate-orders(?:\?|$)/i.test(url)) {
          return false;
        }
        if (String(item.type || "").toLowerCase() === "category") return true;
        if (url.includes("?q=") || url.includes("/collections/")) return true;
        return false;
      })();

      return {
        ...item,
        linked_category: true,
        // STEP 41-B2: category-covered parents navigate by Manage Categories id, not keyword/q or unrelated collections.
        url: preferCategoryUrl ? `/writing-essentials?category=${categoryId}` : item.url,
        children: [...manual, ...extra],
      };
    });

  return walk(tree);
}

export async function getMenuRows({ admin = false, includeDeleted = false } = {}) {
  let where = "deleted_at IS NULL AND visibility = 'Visible'";
  if (admin && includeDeleted) {
    where = "1 = 1";
  } else if (admin) {
    where = "deleted_at IS NULL";
  }

  return dbQuery(
    `
      SELECT *
      FROM menus
      WHERE ${where}
      ORDER BY COALESCE(parent_id, 0), sort_order, title, id
    `
  );
}

export function getStaticPages() {
  return Object.entries(staticPages).map(([key, url]) => ({
    key,
    title: key.replace(/-/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase()),
    url,
  }));
}
