import { isDatabaseUnavailable } from "../services/brand-fallback.js";
import {
  canUseDevelopmentMenuFallback,
  loadDevelopmentNavbar,
} from "../services/menu-fallback.js";
import { removeLegacyBrandPenItems } from "../services/menu-brand-dropdown.js";
import {
  buildMenuTree,
  mergeCategoryChildren,
  menuParentCreatesCycle,
  cleanString,
  dbQuery,
  getMenuRows,
  getStaticPages,
  normalizeMenu,
  normalizeMenuPayload,
  resolveMenuUrl,
  validateMenuPayload,
} from "../services/menu.service.js";
import { ensureCategoryMenusSynced } from "../services/category-menu-sync.service.js";
import {
  attachAdminNavigation,
  copyMenuNavigationEntry,
  deleteMenuNavigationEntries,
  hydrateMenuNavigation,
  loadMenuBrandManagement,
  readMenuNavigationConfig,
  saveMenuBrandMemberships,
  saveMenuNavigationEntry,
  validateBrandMembershipPayload,
  validateNavigationConfig,
} from "../services/menu-navigation.service.js";
import { isBrandDropdownMenu } from "../services/menu-brand-dropdown.js";
import {
  beginTransaction,
  commit,
  connectionQuery,
  getConnection,
  rollback,
} from "../services/commerce.service.js";

function clearMenuCache() {}

async function collectDescendantMenuIds(rootId) {
  const rows = await dbQuery("SELECT id, parent_id FROM menus WHERE deleted_at IS NULL");
  const ids = new Set([Number(rootId)]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const row of rows) {
      const id = Number(row.id);
      const parentId = Number(row.parent_id) || 0;
      if (ids.has(parentId) && !ids.has(id)) {
        ids.add(id);
        grew = true;
      }
    }
  }
  return [...ids];
}

function moduleError(res, error, message) {
  console.log(`${message}:`, error);
  res.status(500).json({ message });
}

async function logMenuActivity(req, action, detail) {
  try {
    await dbQuery(
      `
        INSERT INTO admin_activity (admin_id, actor, action, module, detail)
        VALUES (?, ?, ?, 'Menu Management', ?)
      `,
      [
        req.admin?.id || null,
        req.admin?.name || req.admin?.email || "Admin",
        action,
        detail,
      ]
    );
  } catch (error) {
    console.log("Menu activity skipped:", error.message);
  }
}

export async function getNavbarMenus(_req, res) {
  try {
    const rows = await getMenuRows();
    const categories = await dbQuery(
      `SELECT id, parent_id, name, slug, status
         FROM categories
        WHERE COALESCE(status, 'Active') = 'Active'`
    );
    const activeCategoryIds = new Set(categories.map((row) => Number(row.id)));
    const visibleRows = rows.filter((row) => {
      if (String(row.type || "").toLowerCase() !== "category") return true;
      const referenceId = Number(row.reference_id);
      return referenceId > 0 && activeCategoryIds.has(referenceId);
    });
    const merged = mergeCategoryChildren(
      removeLegacyBrandPenItems(buildMenuTree(visibleRows, { promoteOrphans: false })),
      categories
    );
    const menus = await hydrateMenuNavigation(merged, { categories });
    res.set("Cache-Control", "no-store");
    res.json({ menus, cached: false });
  } catch (error) {
    if (canUseDevelopmentMenuFallback() && isDatabaseUnavailable(error)) {
      console.log("Navbar is using the local development menu because MySQL is unavailable.");
      return res.json({ menus: loadDevelopmentNavbar(), cached: false });
    }

    moduleError(res, error, "Failed to load menu");
  }
}

export async function getAdminMenus(req, res) {
  try {
    const includeDeleted = ["1", "true", "yes", "on"].includes(
      String(req.query?.includeDeleted || req.query?.include_deleted || "").trim().toLowerCase()
    );
    const sync = await ensureCategoryMenusSynced();
    const rows = await getMenuRows({ admin: true, includeDeleted });
    const activeRows = rows.filter((row) => !row.deleted_at);
    const deletedRows = rows.filter((row) => row.deleted_at);
    const categories = await dbQuery(
      `SELECT id, parent_id, name, slug, status FROM categories`
    );
    const stored = await readMenuNavigationConfig();
    const tree = mergeCategoryChildren(buildMenuTree(activeRows), categories);
    const previewTree = await hydrateMenuNavigation(tree, { categories, stored });
    res.json({
      menus: attachAdminNavigation(
        activeRows.map((row) => ({
          ...normalizeMenu(row),
          linked_category: String(row.type || "").toLowerCase() === "category",
        })),
        categories,
        stored
      ),
      tree,
      previewTree,
      deleted: deletedRows.map(normalizeMenu),
      pages: getStaticPages(),
      categorySync: sync,
    });
  } catch (error) {
    moduleError(res, error, "Failed to load menus");
  }
}

export async function getMenuReferences(_req, res) {
  try {
    const [categories, collections, brands] = await Promise.all([
      dbQuery(`
        SELECT c.id, c.parent_id, c.name AS title,
               CASE WHEN pc.name IS NULL THEN c.name ELSE CONCAT(pc.name, ' > ', c.name) END AS path
        FROM categories c
        LEFT JOIN categories pc ON pc.id = c.parent_id
        WHERE COALESCE(c.status, 'Active') = 'Active'
        ORDER BY COALESCE(pc.name, c.name), c.parent_id IS NOT NULL, c.name
      `),
      dbQuery("SELECT id, name AS title, slug FROM collections WHERE deleted_at IS NULL AND status = 'Active' ORDER BY name"),
      dbQuery("SELECT id, name AS title, slug FROM brands WHERE deleted_at IS NULL AND status = 'Active' ORDER BY name"),
    ]);

    res.json({
      categories,
      collections,
      brands,
      pages: getStaticPages(),
    });
  } catch (error) {
    moduleError(res, error, "Failed to load menu references");
  }
}

async function menuParentCreatesCycleFor(menuId, parentId) {
  const rows = await dbQuery("SELECT id, parent_id FROM menus WHERE deleted_at IS NULL");
  return menuParentCreatesCycle(rows, menuId, parentId);
}

async function findDuplicateMenu(payload, ignoreId = null) {
  if (!["category", "collection", "brand"].includes(payload.type) || !payload.referenceId) return null;
  const rows = await dbQuery(
    `
      SELECT id FROM menus
      WHERE deleted_at IS NULL
        AND type = ?
        AND reference_id = ?
        AND (parent_id <=> ?)
        AND (? IS NULL OR id <> ?)
      LIMIT 1
    `,
    [payload.type, payload.referenceId, payload.parentId, ignoreId, ignoreId]
  );
  return rows[0] || null;
}

export async function createAdminMenu(req, res) {
  const payload = normalizeMenuPayload(req.body);
  const validation = validateMenuPayload(payload);
  const navigationError = validateNavigationConfig(payload, req.body);

  if (validation) return res.status(400).json({ message: validation });
  if (navigationError) return res.status(400).json({ message: navigationError });

  try {
    if (await findDuplicateMenu(payload)) {
      return res.status(409).json({ message: "This item is already in the menu at this level" });
    }
    const url = await resolveMenuUrl(payload);
    const result = await dbQuery(
      `
        INSERT INTO menus (
          title, type, reference_id, url, icon, image, parent_id,
          mega_menu, sort_order, visibility
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        payload.title,
        payload.type,
        payload.referenceId,
        url,
        payload.icon || null,
        payload.image || null,
        payload.parentId,
        payload.megaMenu,
        payload.sortOrder,
        payload.visibility,
      ]
    );

    await saveMenuNavigationEntry(result.insertId, req.body);
    clearMenuCache();
    await logMenuActivity(req, "Created menu item", payload.title);
    res.status(201).json({ message: "Menu item created", menu: { id: result.insertId, ...payload, url } });
  } catch (error) {
    moduleError(res, error, "Failed to create menu item");
  }
}

export async function updateAdminMenu(req, res) {
  const payload = normalizeMenuPayload(req.body);
  const validation = validateMenuPayload(payload);
  const navigationError = validateNavigationConfig(payload, req.body);
  const id = Number(req.params.id);

  if (!id) return res.status(400).json({ message: "Invalid menu id" });
  if (validation) return res.status(400).json({ message: validation });
  if (navigationError) return res.status(400).json({ message: navigationError });
  if (payload.parentId === id) return res.status(400).json({ message: "Menu cannot be its own parent" });
  if (await menuParentCreatesCycleFor(id, payload.parentId)) {
    return res.status(400).json({ message: "Menu cannot be moved under one of its own items" });
  }

  try {
    if (await findDuplicateMenu(payload, id)) {
      return res.status(409).json({ message: "This item is already in the menu at this level" });
    }
    const url = await resolveMenuUrl(payload);
    const result = await dbQuery(
      `
        UPDATE menus
        SET
          title = ?,
          type = ?,
          reference_id = ?,
          url = ?,
          icon = ?,
          image = ?,
          parent_id = ?,
          mega_menu = ?,
          sort_order = ?,
          visibility = ?
        WHERE id = ? AND deleted_at IS NULL
      `,
      [
        payload.title,
        payload.type,
        payload.referenceId,
        url,
        payload.icon || null,
        payload.image || null,
        payload.parentId,
        payload.megaMenu,
        payload.sortOrder,
        payload.visibility,
        id,
      ]
    );

    if (!result.affectedRows) return res.status(404).json({ message: "Menu item not found" });

    if (
      req.body?.dropdownDisplay ||
      req.body?.dropdown_display ||
      req.body?.dataSource ||
      req.body?.data_source
    ) {
      await saveMenuNavigationEntry(id, req.body);
    }
    clearMenuCache();
    await logMenuActivity(req, "Updated menu item", payload.title);
    res.json({ message: "Menu item updated" });
  } catch (error) {
    moduleError(res, error, "Failed to update menu item");
  }
}

export async function deleteAdminMenu(req, res) {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Invalid menu id" });

  try {
    const descendantIds = await collectDescendantMenuIds(id);
    if (!descendantIds.length) return res.status(404).json({ message: "Menu item not found" });
    await dbQuery(
      `UPDATE menus
          SET deleted_at = NOW(), visibility = 'Hidden'
        WHERE deleted_at IS NULL
          AND id IN (${descendantIds.map(() => "?").join(",")})`,
      descendantIds
    );
    await deleteMenuNavigationEntries(descendantIds);
    clearMenuCache();
    await logMenuActivity(req, "Deleted menu item", `Menu ${id} (+${descendantIds.length - 1} descendants)`);
    res.json({ message: "Menu item deleted", deletedIds: descendantIds });
  } catch (error) {
    moduleError(res, error, "Failed to delete menu item");
  }
}

export async function restoreAdminMenu(req, res) {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Invalid menu id" });

  try {
    const rows = await dbQuery("SELECT id, parent_id, deleted_at FROM menus WHERE id = ? LIMIT 1", [id]);
    if (!rows.length) return res.status(404).json({ message: "Menu item not found" });
    if (!rows[0].deleted_at) {
      return res.status(409).json({ message: "Menu item is not deleted" });
    }

    const parentId = rows[0].parent_id == null ? null : Number(rows[0].parent_id);
    if (parentId) {
      const parents = await dbQuery(
        "SELECT id FROM menus WHERE id = ? AND deleted_at IS NULL LIMIT 1",
        [parentId]
      );
      if (!parents.length) {
        return res.status(400).json({
          message: "Restore the parent menu item before restoring this child",
        });
      }
    }

    const result = await dbQuery(
      `UPDATE menus
          SET deleted_at = NULL,
              visibility = 'Visible',
              updated_at = CURRENT_TIMESTAMP
        WHERE id = ? AND deleted_at IS NOT NULL`,
      [id]
    );
    if (!result.affectedRows) return res.status(404).json({ message: "Menu item not found" });

    clearMenuCache();
    await logMenuActivity(req, "Restored menu item", `Menu ${id}`);
    res.json({ message: "Menu item restored", id });
  } catch (error) {
    moduleError(res, error, "Failed to restore menu item");
  }
}

export async function reorderAdminMenus(req, res) {
  const items = Array.isArray(req.body?.items) ? req.body.items : [];

  if (!items.length) return res.status(400).json({ message: "No menu order supplied" });

  const normalized = [];
  const seen = new Set();
  for (const item of items) {
    const id = Number(item.id);
    if (!id) return res.status(400).json({ message: "Every reorder item needs a valid menu id" });
    if (seen.has(id)) return res.status(400).json({ message: "Duplicate menu ids in reorder payload" });
    seen.add(id);
    normalized.push({
      id,
      parentId: Number(item.parent_id ?? item.parentId) || null,
      sortOrder: Number(item.sort_order ?? item.sortOrder ?? 0) || 0,
    });
  }

  let connection;
  try {
    const existing = await dbQuery("SELECT id, parent_id FROM menus WHERE deleted_at IS NULL");
    const existingIds = new Set(existing.map((row) => Number(row.id)));
    for (const item of normalized) {
      if (!existingIds.has(item.id)) {
        return res.status(400).json({ message: `Unknown or deleted menu id: ${item.id}` });
      }
    }

    const proposed = existing.map((row) => ({
      id: Number(row.id),
      parent_id: row.parent_id == null ? null : Number(row.parent_id),
    }));
    for (const item of normalized) {
      const match = proposed.find((row) => row.id === item.id);
      if (!match) continue;
      match.parent_id = item.parentId;
    }
    for (const item of normalized) {
      if (item.parentId === item.id) {
        return res.status(400).json({ message: "Menu cannot be its own parent" });
      }
      if (menuParentCreatesCycle(proposed, item.id, item.parentId)) {
        return res.status(400).json({ message: "Menu order would create a circular relationship" });
      }
    }

    connection = await getConnection();
    await beginTransaction(connection);
    for (const item of normalized) {
      const result = await connectionQuery(
        connection,
        `UPDATE menus
            SET sort_order = ?, parent_id = ?, updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND deleted_at IS NULL`,
        [item.sortOrder, item.parentId, item.id]
      );
      if (!result.affectedRows) {
        throw new Error(`Failed to update menu id ${item.id}`);
      }
    }
    await commit(connection);
    connection.release();
    connection = null;

    clearMenuCache();
    await logMenuActivity(req, "Reordered menu items", `${normalized.length} items`);
    res.json({ message: "Menu order updated", updated: normalized.length });
  } catch (error) {
    if (connection) {
      await rollback(connection);
      connection.release();
    }
    moduleError(res, error, "Failed to reorder menu items");
  }
}

export async function duplicateAdminMenu(req, res) {
  try {
    const rows = await dbQuery("SELECT * FROM menus WHERE id = ? AND deleted_at IS NULL LIMIT 1", [req.params.id]);
    if (!rows.length) return res.status(404).json({ message: "Menu item not found" });

    const item = rows[0];
    const result = await dbQuery(
      `
        INSERT INTO menus (
          title, type, reference_id, url, icon, image, parent_id,
          mega_menu, sort_order, visibility
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      [
        `${cleanString(item.title)} Copy`,
        item.type,
        item.reference_id,
        item.url,
        item.icon,
        item.image,
        item.parent_id,
        item.mega_menu,
        Number(item.sort_order || 0) + 1,
        item.visibility,
      ]
    );

    await copyMenuNavigationEntry(item.id, result.insertId);
    clearMenuCache();
    await logMenuActivity(req, "Duplicated menu item", item.title);
    res.status(201).json({ message: "Menu item duplicated", id: result.insertId });
  } catch (error) {
    moduleError(res, error, "Failed to duplicate menu item");
  }
}

async function loadActiveMenuRow(id) {
  const rows = await dbQuery("SELECT * FROM menus WHERE id = ? AND deleted_at IS NULL LIMIT 1", [id]);
  return rows[0] || null;
}

export async function getAdminMenuBrands(req, res) {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Invalid menu id" });
  try {
    const menu = await loadActiveMenuRow(id);
    if (!menu) return res.status(404).json({ message: "Menu item not found" });
    const stored = await readMenuNavigationConfig();
    const categories = await dbQuery(`SELECT id, parent_id, name, slug, status FROM categories`);
    const hydrated = attachAdminNavigation([normalizeMenu(menu)], categories, stored)[0];
    if (!isBrandDropdownMenu(hydrated) && !isBrandDropdownMenu(menu)) {
      return res.status(400).json({ message: "Brand management is available only for brand dropdown menus" });
    }
    const payload = await loadMenuBrandManagement(hydrated, categories);
    res.json(payload);
  } catch (error) {
    moduleError(res, error, "Failed to load menu brands");
  }
}

export async function updateAdminMenuBrands(req, res) {
  const id = Number(req.params.id);
  if (!id) return res.status(400).json({ message: "Invalid menu id" });
  try {
    const menu = await loadActiveMenuRow(id);
    if (!menu) return res.status(404).json({ message: "Menu item not found" });
    const stored = await readMenuNavigationConfig();
    const categories = await dbQuery(`SELECT id, parent_id, name, slug, status FROM categories`);
    const hydrated = attachAdminNavigation([normalizeMenu(menu)], categories, stored)[0];
    if (!isBrandDropdownMenu(hydrated) && !isBrandDropdownMenu(menu)) {
      return res.status(400).json({ message: "Brand management is available only for brand dropdown menus" });
    }
    const catalog = await dbQuery(
      `SELECT id FROM brands WHERE deleted_at IS NULL AND COALESCE(status, 'Active') = 'Active'`
    );
    const validation = validateBrandMembershipPayload(req.body || {}, catalog.map((row) => Number(row.id)));
    if (validation) return res.status(400).json({ message: validation });
    await saveMenuBrandMemberships(id, {
      dropdownDisplay: hydrated.dropdown_display,
      dataSource: hydrated.data_source,
      sourceIds: hydrated.source_ids,
      brandLanding: hydrated.brand_landing,
      brandSortMode: req.body?.brandSortMode ?? req.body?.brand_sort_mode,
      brandMemberships: req.body?.brandMemberships ?? req.body?.brand_memberships,
    });
    clearMenuCache();
    await logMenuActivity(req, "Updated menu brands", `${menu.title} (#${id})`);
    const payload = await loadMenuBrandManagement(hydrated, categories);
    res.json({ message: "Menu brands updated", ...payload });
  } catch (error) {
    moduleError(res, error, "Failed to update menu brands");
  }
}
