/**
 * STEP 41-A — Keep category-linked menus aligned with Manage Categories (SSOT).
 * Does not convert custom/collection/page menus. Never overwrites intentional
 * visibility or custom titles. Never hard-deletes menus.
 */
import { cleanString, dbQuery } from "./menu.service.js";

function categoryUrl(categoryId) {
  return `/writing-essentials?category=${Number(categoryId)}`;
}

function statusActive(value) {
  return String(value || "Active").trim().toLowerCase() === "active";
}

export function extractCategoryIdFromMenuUrl(url = "") {
  const text = String(url || "");
  const match = text.match(/[?&]category=(\d+)/i);
  return match ? Number(match[1]) : null;
}

export function resolveMenuCategoryId(menu = {}, categoriesById = new Map(), categoriesByName = new Map()) {
  const type = String(menu.type || "").toLowerCase();
  if (type === "category" && menu.reference_id) {
    return Number(menu.reference_id) || null;
  }
  const fromUrl = extractCategoryIdFromMenuUrl(menu.url);
  if (fromUrl && categoriesById.has(fromUrl)) return fromUrl;
  const nameKey = cleanString(menu.title).toLowerCase();
  if (nameKey && categoriesByName.has(nameKey)) {
    return Number(categoriesByName.get(nameKey).id) || null;
  }
  return null;
}

async function loadCategories() {
  return dbQuery(
    `
      SELECT id, parent_id, name, status, slug
      FROM categories
      ORDER BY parent_id IS NOT NULL, COALESCE(parent_id, 0), name, id
    `
  );
}

async function loadMenus() {
  return dbQuery(
    `
      SELECT id, title, type, reference_id, url, parent_id, sort_order, visibility, deleted_at
      FROM menus
      WHERE deleted_at IS NULL
      ORDER BY id
    `
  );
}

function indexCategories(categories = []) {
  const byId = new Map();
  const byName = new Map();
  for (const row of categories) {
    byId.set(Number(row.id), row);
    byName.set(cleanString(row.name).toLowerCase(), row);
  }
  return { byId, byName };
}

function categoryLinkedMenus(menus = []) {
  return menus.filter((row) => String(row.type || "").toLowerCase() === "category" && row.reference_id);
}

function coveringMenuForCategory(category, menus, byId, byName) {
  const categoryId = Number(category.id);
  const linked = menus.find(
    (row) =>
      String(row.type || "").toLowerCase() === "category" && Number(row.reference_id) === categoryId
  );
  if (linked) return { menu: linked, kind: "category-linked" };

  const byUrl = menus.find((row) => extractCategoryIdFromMenuUrl(row.url) === categoryId);
  if (byUrl) return { menu: byUrl, kind: "url-cover" };

  const title = cleanString(category.name).toLowerCase();
  const byTitle = menus.find((row) => {
    if (String(row.type || "").toLowerCase() === "category") return false;
    return cleanString(row.title).toLowerCase() === title;
  });
  if (byTitle) return { menu: byTitle, kind: "title-cover" };

  void byId;
  void byName;
  return null;
}

async function nextSortOrder(parentId) {
  const rows = await dbQuery(
    `
      SELECT COALESCE(MAX(sort_order), 0) AS max_sort
      FROM menus
      WHERE deleted_at IS NULL
        AND (parent_id <=> ?)
    `,
    [parentId]
  );
  return Number(rows[0]?.max_sort || 0) + 10;
}

async function resolveParentMenuId(category, menus, byId) {
  const parentCategoryId = category.parent_id == null ? null : Number(category.parent_id);
  if (!parentCategoryId) return null;
  const parentCategory = byId.get(parentCategoryId);
  if (!parentCategory) return null;
  const cover = coveringMenuForCategory(parentCategory, menus, byId, new Map());
  return cover?.menu?.id ? Number(cover.menu.id) : null;
}

/**
 * Idempotent sync. Creates missing category-linked menus for uncovered active
 * categories. Refreshes URLs. Reparents linked menus. Updates title only when
 * the menu title still matches the previous/current category name.
 */
export async function ensureCategoryMenusSynced({
  previousNamesById = new Map(),
  /** Bulk backfill defaults Hidden so navbar order stays intentional until admin Shows items. */
  createVisibility = "Hidden",
} = {}) {
  const categories = await loadCategories();
  const menus = await loadMenus();
  const { byId, byName } = indexCategories(categories);
  const summary = {
    created: [],
    updated: [],
    skippedCovered: [],
    duplicatesHidden: [],
  };

  // STEP 41-B8C: the same category may appear under multiple independent parents.
  // Hide only true duplicates that share both category and parent. Soft-hide only.
  const seenPlacements = new Map();
  for (const row of categoryLinkedMenus(menus).sort((a, b) => Number(a.id) - Number(b.id))) {
    const ref = Number(row.reference_id);
    const parentKey = `${ref}:${row.parent_id == null ? "root" : Number(row.parent_id)}`;
    if (seenPlacements.has(parentKey)) {
      if (String(row.visibility) !== "Hidden") {
        await dbQuery(
          `UPDATE menus SET visibility = 'Hidden', updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
          [row.id]
        );
        summary.duplicatesHidden.push({ menuId: Number(row.id), categoryId: ref });
      }
    } else {
      seenPlacements.set(parentKey, row);
    }
  }

  const freshMenus = await loadMenus();

  for (const category of categories) {
    const categoryId = Number(category.id);
    const active = statusActive(category.status);
    const cover = coveringMenuForCategory(category, freshMenus, byId, byName);
    const linkedRows = categoryLinkedMenus(freshMenus).filter(
      (row) => Number(row.reference_id) === categoryId
    );
    const desiredParentId = await resolveParentMenuId(category, freshMenus, byId);
    const linked =
      linkedRows.find(
        (row) => (row.parent_id == null ? null : Number(row.parent_id)) === (desiredParentId == null ? null : Number(desiredParentId))
      ) || linkedRows[0] || null;

    if (linked) {
      const extraPlacements = linkedRows.filter((row) => Number(row.id) !== Number(linked.id));
      void extraPlacements;
      const previousName = previousNamesById.get(categoryId) || category.name;
      const titleIsCustom =
        cleanString(linked.title) &&
        cleanString(linked.title).toLowerCase() !== cleanString(previousName).toLowerCase() &&
        cleanString(linked.title).toLowerCase() !== cleanString(category.name).toLowerCase();
      const nextTitle = titleIsCustom ? linked.title : category.name;
      const nextUrl = categoryUrl(categoryId);
      const parentChanged =
        (linked.parent_id == null ? null : Number(linked.parent_id)) !==
        (desiredParentId == null ? null : Number(desiredParentId));
      const titleChanged = cleanString(linked.title) !== cleanString(nextTitle);
      const urlChanged = cleanString(linked.url) !== cleanString(nextUrl);

      if (parentChanged || titleChanged || urlChanged) {
        // Avoid cycles when reparenting
        if (desiredParentId && Number(desiredParentId) === Number(linked.id)) {
          // skip invalid parent
        } else {
          await dbQuery(
            `
              UPDATE menus
                 SET title = ?,
                     url = ?,
                     parent_id = ?,
                     reference_id = ?,
                     type = 'category',
                     updated_at = CURRENT_TIMESTAMP
               WHERE id = ?
            `,
            [nextTitle, nextUrl, desiredParentId, categoryId, linked.id]
          );
          summary.updated.push({
            menuId: Number(linked.id),
            categoryId,
            titleChanged,
            parentChanged,
            urlChanged,
            preservedCustomTitle: titleIsCustom,
          });
          linked.title = nextTitle;
          linked.url = nextUrl;
          linked.parent_id = desiredParentId;
        }
      }

      // Inactive categories stay in Menu Management but drop from public via filters.
      void active;
      continue;
    }

    if (!active) continue;

    if (cover && cover.kind !== "category-linked") {
      summary.skippedCovered.push({
        categoryId,
        name: category.name,
        coveredByMenuId: Number(cover.menu.id),
        coverKind: cover.kind,
      });
      continue;
    }

    const parentMenuId = await resolveParentMenuId(category, freshMenus, byId);
    const sortOrder = await nextSortOrder(parentMenuId);
    const visibility = createVisibility === "Visible" ? "Visible" : "Hidden";
    const result = await dbQuery(
      `
        INSERT INTO menus
          (title, type, reference_id, url, icon, image, parent_id, mega_menu, sort_order, visibility)
        VALUES (?, 'category', ?, ?, NULL, NULL, ?, 0, ?, ?)
      `,
      [category.name, categoryId, categoryUrl(categoryId), parentMenuId, sortOrder, visibility]
    );
    const created = {
      id: result.insertId,
      title: category.name,
      type: "category",
      reference_id: categoryId,
      url: categoryUrl(categoryId),
      parent_id: parentMenuId,
      sort_order: sortOrder,
      visibility,
      deleted_at: null,
    };
    freshMenus.push(created);
    summary.created.push({ menuId: Number(created.id), categoryId, name: category.name });
  }

  return summary;
}

export async function syncMenusAfterCategoryChange({
  categoryId,
  previousName = null,
  createVisibility = "Visible",
} = {}) {
  const previousNamesById = new Map();
  if (categoryId && previousName) {
    previousNamesById.set(Number(categoryId), previousName);
  }
  return ensureCategoryMenusSynced({ previousNamesById, createVisibility });
}
