/**
 * STEP 41-B8C — configurable navbar dropdowns without a schema migration.
 * Persists display type, data source and brand landing in store_settings.
 * Existing menus.url / mega_menu / type remain the landing and compatibility fields.
 */
import { dbQuery, cleanString } from "./menu.service.js";
import {
  categoryMembershipMatchSql,
  isProductCategoryMembershipReady,
  probeProductCategoryMembership,
  unionDescendantCategoryIds,
} from "./category-membership.service.js";
import { resolveMenuCategoryId } from "./menu.service.js";

export const MENU_NAVIGATION_SETTING_KEY = "menu_navigation_config";
export const MENU_NAVIGATION_SETTING_CATEGORY = "menus";

export const DROPDOWN_DISPLAYS = Object.freeze([
  "brands",
  "categories",
  "brands_and_categories",
  "custom_links",
  "direct",
]);

export const DATA_SOURCES = Object.freeze([
  "catalog",
  "categories",
  "brands",
  "collection",
  "custom",
]);

export const BRAND_LANDINGS = Object.freeze(["complete", "scoped"]);
export const BRAND_SORT_MODES = Object.freeze(["alphabetical", "manual"]);

function parseJson(value) {
  if (!value) return {};
  if (typeof value === "object") return value;
  try {
    const parsed = JSON.parse(String(value));
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function normalizeIdList(value) {
  const raw = Array.isArray(value)
    ? value
    : String(value || "")
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
  return [...new Set(raw.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
}

export function normalizeBrandSortMode(value) {
  const mode = String(value || "").trim().toLowerCase();
  return BRAND_SORT_MODES.includes(mode) ? mode : "alphabetical";
}

export function normalizeBrandMemberships(value) {
  const rows = Array.isArray(value) ? value : [];
  const seen = new Set();
  const next = [];
  for (const row of rows) {
    const brandId = Number(row?.brandId ?? row?.brand_id ?? row?.id);
    if (!Number.isInteger(brandId) || brandId <= 0 || seen.has(brandId)) continue;
    seen.add(brandId);
    const sortOrder = Number(row?.sortOrder ?? row?.sort_order);
    next.push({
      brandId,
      displayName: cleanString(row?.displayName ?? row?.display_name).slice(0, 120),
      logoOverride: cleanString(row?.logoOverride ?? row?.logo_override).slice(0, 500),
      sortOrder: Number.isFinite(sortOrder) ? sortOrder : (next.length + 1) * 10,
      visible: !(row?.visible === false || row?.visible === 0 || String(row?.visibility || "").toLowerCase() === "hidden"),
    });
  }
  return next;
}

export function findDuplicateBrandMembershipIds(value) {
  const rows = Array.isArray(value) ? value : [];
  const seen = new Set();
  const duplicates = [];
  for (const row of rows) {
    const brandId = Number(row?.brandId ?? row?.brand_id ?? row?.id);
    if (!Number.isInteger(brandId) || brandId <= 0) continue;
    if (seen.has(brandId)) duplicates.push(brandId);
    else seen.add(brandId);
  }
  return [...new Set(duplicates)];
}

export function normalizeNavigationConfig(input = {}) {
  const dropdownDisplay = DROPDOWN_DISPLAYS.includes(String(input.dropdownDisplay || input.dropdown_display || "").trim())
    ? String(input.dropdownDisplay || input.dropdown_display).trim()
    : "";
  const dataSource = DATA_SOURCES.includes(String(input.dataSource || input.data_source || "").trim())
    ? String(input.dataSource || input.data_source).trim()
    : "";
  const brandLanding = BRAND_LANDINGS.includes(String(input.brandLanding || input.brand_landing || "").trim())
    ? String(input.brandLanding || input.brand_landing).trim()
    : "";
  return {
    dropdownDisplay,
    dataSource,
    sourceIds: normalizeIdList(input.sourceIds ?? input.source_ids),
    brandLanding,
    brandSortMode: normalizeBrandSortMode(input.brandSortMode ?? input.brand_sort_mode),
    brandMemberships: normalizeBrandMemberships(input.brandMemberships ?? input.brand_memberships),
    brandMembershipsCurated: Boolean(
      input.brandMembershipsCurated ??
        input.brand_memberships_curated ??
        (Array.isArray(input.brandMemberships ?? input.brand_memberships) &&
          (input.brandMemberships ?? input.brand_memberships).length)
    ),
  };
}

export function isBrandedPenMenu(item = {}) {
  const url = String(item.url || "")
    .trim()
    .replace(/\/+$/, "")
    .toLowerCase();
  const title = cleanString(item.title).toLowerCase();
  return url === "/branded-pens" || url.endsWith("/branded-pens") || /^branded pens?$/.test(title);
}

export function isShopByBrandMenu(item = {}) {
  const url = String(item.url || "")
    .trim()
    .replace(/\/+$/, "")
    .toLowerCase();
  return Boolean(item.mega_menu) && (url === "/brands" || url.endsWith("/brands"));
}

export function findBrandedPenCategoryIds(categories = []) {
  return categories
    .filter((category) => {
      const name = cleanString(category.name || category.title).toLowerCase();
      const slug = cleanString(category.slug).toLowerCase();
      return name === "branded pen" || name === "branded pens" || slug === "branded-pen" || slug === "branded-pens";
    })
    .map((category) => Number(category.id))
    .filter((id) => id > 0);
}

export function inferMenuNavigation(item = {}, categories = [], stored = {}) {
  const saved = normalizeNavigationConfig(stored);
  const categoryId = resolveMenuCategoryId(item, categories);
  const hasChildren = Array.isArray(item.children) && item.children.length > 0;
  const brandedPenIds = findBrandedPenCategoryIds(categories);

  let dropdownDisplay = saved.dropdownDisplay;
  let dataSource = saved.dataSource;
  let sourceIds = saved.sourceIds;
  let brandLanding = saved.brandLanding;

  if (!dropdownDisplay) {
    if (isShopByBrandMenu(item) || isBrandedPenMenu(item)) dropdownDisplay = "brands";
    else if (item.linked_category || String(item.type || "").toLowerCase() === "category" || categoryId) {
      dropdownDisplay = "categories";
    } else if (hasChildren) dropdownDisplay = "custom_links";
    else dropdownDisplay = "direct";
  }

  if (!dataSource) {
    if (isShopByBrandMenu(item) || dropdownDisplay === "brands" && !isBrandedPenMenu(item) && !categoryId) {
      dataSource = "catalog";
    } else if (isBrandedPenMenu(item) || categoryId || sourceIds.length) {
      dataSource = "categories";
    } else if (String(item.type || "").toLowerCase() === "collection") {
      dataSource = "collection";
    } else if (String(item.type || "").toLowerCase() === "brand") {
      dataSource = "brands";
    } else if (dropdownDisplay === "custom_links") {
      dataSource = "custom";
    } else {
      dataSource = "catalog";
    }
  }

  if (!sourceIds.length) {
    if (isBrandedPenMenu(item) && brandedPenIds.length) sourceIds = brandedPenIds;
    else if (categoryId) sourceIds = [categoryId];
    else if (item.reference_id && ["category", "brand", "collection"].includes(String(item.type || "").toLowerCase())) {
      sourceIds = [Number(item.reference_id)];
    }
  }

  if (!brandLanding) {
    brandLanding = "complete";
  }

  return {
    dropdownDisplay,
    dataSource,
    sourceIds,
    brandLanding,
    brandSortMode: saved.brandSortMode,
    brandMemberships: saved.brandMemberships,
    brandMembershipsCurated: saved.brandMembershipsCurated,
    inferred: !saved.dropdownDisplay,
  };
}

export function validateNavigationConfig(item = {}, config = {}) {
  const nav = normalizeNavigationConfig(config);
  if (!nav.dropdownDisplay) return "";
  if (nav.dropdownDisplay === "direct") return "";
  if (nav.dropdownDisplay === "custom_links" && !cleanString(item.url) && !(item.children || []).length) {
    return "Custom link dropdowns need a landing URL or child links";
  }
  if (["brands", "brands_and_categories", "categories"].includes(nav.dropdownDisplay)) {
    if (nav.dataSource === "categories" && !nav.sourceIds.length) {
      return "Select at least one category for this dropdown";
    }
    if (nav.dataSource === "brands" && !nav.sourceIds.length) {
      return "Select at least one brand for this dropdown";
    }
    if (nav.dataSource === "collection" && !nav.sourceIds.length && !item.referenceId && !item.reference_id) {
      return "Select a collection for this dropdown";
    }
  }
  return "";
}

export function brandedPensBrandListingUrl(brand = {}) {
  const slug = String(brand.slug || "").trim();
  const name = String(brand.name || brand.title || brand.displayName || "").trim();
  const token = slug || name;
  return token ? `/branded-pens?brands=${encodeURIComponent(token)}` : "/branded-pens";
}

export function brandLandingUrl(brand = {}, { brandLanding = "complete", scopeCategoryIds = [], brandedPens = false } = {}) {
  if (brandedPens) return brandedPensBrandListingUrl(brand);
  const slug = String(brand.slug || "").trim();
  const name = String(brand.name || brand.title || "").trim();
  const complete = slug ? `/brand/${slug}` : `/writing-essentials?brands=${encodeURIComponent(name)}`;
  if (brandLanding !== "scoped") return complete;
  const ids = normalizeIdList(scopeCategoryIds);
  if (!ids.length) return complete;
  if (!slug) {
    return ids.length === 1
      ? `/writing-essentials?brands=${encodeURIComponent(name)}&category=${ids[0]}`
      : `/writing-essentials?brands=${encodeURIComponent(name)}&categories=${ids.join(",")}`;
  }
  return `/brand/${slug}?categories=${ids.join(",")}`;
}

export function applyBrandMemberships(brands = [], memberships = [], sortMode = "alphabetical") {
  const byId = new Map((Array.isArray(brands) ? brands : []).map((brand) => [Number(brand.id), brand]));
  const applied = [];
  for (const membership of normalizeBrandMemberships(memberships)) {
    if (!membership.visible) continue;
    const brand = byId.get(membership.brandId);
    if (!brand) continue;
    const status = String(brand.status || "Active").trim().toLowerCase();
    if (status === "inactive" || brand.deleted_at) continue;
    applied.push({
      ...brand,
      name: membership.displayName || brand.name,
      logo: membership.logoOverride || brand.logo || "",
      sort_order: membership.sortOrder,
      display_name: membership.displayName,
      logo_override: membership.logoOverride,
    });
  }
  if (normalizeBrandSortMode(sortMode) === "manual") {
    return applied.sort((left, right) => {
      const order = Number(left.sort_order || 0) - Number(right.sort_order || 0);
      if (order) return order;
      return String(left.name || "").localeCompare(String(right.name || ""), "en", { sensitivity: "base", numeric: true });
    });
  }
  return applied.sort((left, right) =>
    String(left.name || "").localeCompare(String(right.name || ""), "en", { sensitivity: "base", numeric: true })
  );
}

export function brandMenuChildrenFromRows(brands = [], landingOptions = {}) {
  const curated = landingOptions.preserveOrder === true;
  const visible = (Array.isArray(brands) ? brands : [])
    .filter((brand) => {
      const status = String(brand.status || "Active").trim().toLowerCase();
      return status !== "inactive" && !brand.deleted_at;
    });
  if (!curated) {
    visible.sort((left, right) =>
      String(left.name || "").localeCompare(String(right.name || ""), "en", { sensitivity: "base", numeric: true })
    );
  }

  if (!visible.length) {
    return [{ id: "no-brands", title: "No brands available", url: landingOptions.brandedPens ? "/branded-pens" : "/brands", children: [] }];
  }

  return visible.map((brand) => ({
    id: `brand-${brand.id || brand.slug || brand.name}`,
    title: brand.name,
    type: "brand",
    reference_id: brand.id,
    slug: brand.slug || "",
    url: brandLandingUrl(brand, { ...landingOptions, brandLanding: "complete" }),
    icon: brand.logo || "",
    product_count: Number(brand.product_count || brand.productCount || 0) || 0,
    expandable: false,
    children: [],
  }));
}

export function categoryScopeIds(categories = [], sourceIds = []) {
  return [...unionDescendantCategoryIds(categories, sourceIds)];
}

export async function readMenuNavigationConfig() {
  try {
    const rows = await dbQuery(
      `SELECT setting_value FROM store_settings WHERE setting_key = ? LIMIT 1`,
      [MENU_NAVIGATION_SETTING_KEY]
    );
    const parsed = parseJson(rows[0]?.setting_value);
    const menus = parsed.menus && typeof parsed.menus === "object" ? parsed.menus : parsed;
    const next = {};
    for (const [id, value] of Object.entries(menus || {})) {
      const menuId = Number(id);
      if (!menuId) continue;
      next[menuId] = normalizeNavigationConfig(value);
    }
    return next;
  } catch {
    return {};
  }
}

export async function writeMenuNavigationConfig(allConfig = {}) {
  const menus = {};
  for (const [id, value] of Object.entries(allConfig || {})) {
    const menuId = Number(id);
    if (!menuId) continue;
    const normalized = normalizeNavigationConfig(value);
    if (!normalized.dropdownDisplay && !normalized.brandMemberships.length && !normalized.brandMembershipsCurated) continue;
    menus[menuId] = normalized;
  }
  const payload = JSON.stringify({ menus });
  await dbQuery(
    `
      INSERT INTO store_settings (setting_key, setting_value, category)
      VALUES (?, ?, ?)
      ON DUPLICATE KEY UPDATE
        setting_value = VALUES(setting_value),
        category = VALUES(category)
    `,
    [MENU_NAVIGATION_SETTING_KEY, payload, MENU_NAVIGATION_SETTING_CATEGORY]
  );
  return menus;
}

export async function saveMenuNavigationEntry(menuId, config = {}) {
  const id = Number(menuId);
  if (!id) return null;
  const current = await readMenuNavigationConfig();
  const previous = current[id] || {};
  const incomingHasMemberships = Array.isArray(config.brandMemberships) || Array.isArray(config.brand_memberships);
  const incomingHasSortMode = config.brandSortMode != null || config.brand_sort_mode != null;
  const normalized = normalizeNavigationConfig({
    ...previous,
    ...config,
    brandMemberships: incomingHasMemberships
      ? (config.brandMemberships ?? config.brand_memberships)
      : previous.brandMemberships,
    brandSortMode: incomingHasSortMode
      ? (config.brandSortMode ?? config.brand_sort_mode)
      : previous.brandSortMode,
    brandMembershipsCurated: incomingHasMemberships ? true : previous.brandMembershipsCurated,
  });
  if (!normalized.dropdownDisplay) {
    delete current[id];
  } else {
    current[id] = normalized;
  }
  await writeMenuNavigationConfig(current);
  return current[id] || null;
}

export async function saveMenuBrandMemberships(menuId, config = {}) {
  const id = Number(menuId);
  if (!id) return null;
  const current = await readMenuNavigationConfig();
  const previous = current[id] || normalizeNavigationConfig({});
  current[id] = normalizeNavigationConfig({
    ...previous,
    ...config,
    dropdownDisplay: config.dropdownDisplay || previous.dropdownDisplay || "brands",
    dataSource: config.dataSource || previous.dataSource,
    sourceIds: config.sourceIds || previous.sourceIds,
    brandLanding: config.brandLanding || previous.brandLanding,
    brandSortMode: config.brandSortMode ?? config.brand_sort_mode ?? previous.brandSortMode,
    brandMemberships: config.brandMemberships ?? config.brand_memberships ?? previous.brandMemberships,
    brandMembershipsCurated: true,
  });
  await writeMenuNavigationConfig(current);
  return current[id];
}

export async function deleteMenuNavigationEntries(menuIds = []) {
  const current = await readMenuNavigationConfig();
  let changed = false;
  for (const menuId of menuIds) {
    if (current[Number(menuId)]) {
      delete current[Number(menuId)];
      changed = true;
    }
  }
  if (changed) await writeMenuNavigationConfig(current);
}

export async function copyMenuNavigationEntry(fromId, toId) {
  const current = await readMenuNavigationConfig();
  const source = current[Number(fromId)];
  if (!source || !Number(toId)) return null;
  current[Number(toId)] = { ...source };
  await writeMenuNavigationConfig(current);
  return current[Number(toId)];
}

async function loadActiveCategories() {
  return dbQuery(
    `SELECT id, parent_id, name, slug, status
       FROM categories
      WHERE COALESCE(status, 'Active') = 'Active'`
  );
}

async function loadCatalogBrands() {
  return dbQuery(
    `
      SELECT b.id, b.name, b.slug, b.logo, b.status,
             COUNT(DISTINCT CASE WHEN p.status = 'Active' AND p.deleted_at IS NULL THEN p.id END) AS product_count
        FROM brands b
        LEFT JOIN products p ON p.brand_id = b.id
       WHERE b.deleted_at IS NULL
         AND COALESCE(b.status, 'Active') = 'Active'
       GROUP BY b.id, b.name, b.slug, b.logo, b.status
       ORDER BY b.name, b.id
    `
  );
}

async function loadBrandsForCategoryScope(categoryIds = []) {
  const ids = normalizeIdList(categoryIds);
  if (!ids.length) return [];
  await probeProductCategoryMembership();
  const match = categoryMembershipMatchSql(ids, { ready: isProductCategoryMembershipReady() });
  return dbQuery(
    `
      SELECT b.id, b.name, b.slug, b.logo, b.status,
             COUNT(DISTINCT p.id) AS product_count
        FROM brands b
        INNER JOIN products p ON p.brand_id = b.id
       WHERE b.deleted_at IS NULL
         AND COALESCE(b.status, 'Active') = 'Active'
         AND p.status = 'Active'
         AND p.deleted_at IS NULL
         AND ${match.sql}
       GROUP BY b.id, b.name, b.slug, b.logo, b.status
       ORDER BY b.name, b.id
    `,
    match.values
  );
}

async function loadBrandsByIds(brandIds = [], { includeInactive = false } = {}) {
  const ids = normalizeIdList(brandIds);
  if (!ids.length) return [];
  return dbQuery(
    `
      SELECT b.id, b.name, b.slug, b.logo, b.status,
             COUNT(DISTINCT CASE WHEN p.status = 'Active' AND p.deleted_at IS NULL THEN p.id END) AS product_count
        FROM brands b
        LEFT JOIN products p ON p.brand_id = b.id
       WHERE b.deleted_at IS NULL
         ${includeInactive ? "" : "AND COALESCE(b.status, 'Active') = 'Active'"}
         AND b.id IN (${ids.map(() => "?").join(",")})
       GROUP BY b.id, b.name, b.slug, b.logo, b.status
       ORDER BY b.name, b.id
    `,
    ids
  );
}

async function loadBrandsForCollection(collectionId) {
  const id = Number(collectionId);
  if (!id) return [];
  return dbQuery(
    `
      SELECT b.id, b.name, b.slug, b.logo, b.status,
             COUNT(DISTINCT p.id) AS product_count
        FROM collections c
        INNER JOIN collection_products cp ON cp.collection_id = c.id
        INNER JOIN products p ON p.id = cp.product_id
        INNER JOIN brands b ON b.id = p.brand_id
       WHERE c.id = ?
         AND c.deleted_at IS NULL
         AND p.status = 'Active'
         AND p.deleted_at IS NULL
         AND b.deleted_at IS NULL
         AND COALESCE(b.status, 'Active') = 'Active'
       GROUP BY b.id, b.name, b.slug, b.logo, b.status
       ORDER BY b.name, b.id
    `,
    [id]
  );
}

export function categoryListingUrl(category = {}) {
  const slug = String(category.slug || "").trim();
  const id = Number(category.id || category.reference_id || 0);
  if (slug) return `/category/${slug}`;
  if (id > 0) return `/writing-essentials?category=${id}`;
  return "";
}

export function categoryScopeListingUrl(categories = [], sourceIds = []) {
  const ids = normalizeIdList(sourceIds);
  if (!ids.length) return "";
  if (ids.length === 1) {
    const category = categories.find((row) => Number(row.id) === ids[0]) || { id: ids[0] };
    return categoryListingUrl(category);
  }
  return `/writing-essentials?categories=${ids.join(",")}`;
}

function generatedCategoryChildren(categories = [], sourceIds = []) {
  const scope = new Set(categoryScopeIds(categories, sourceIds));
  const byParent = new Map();
  for (const category of categories) {
    const id = Number(category.id);
    if (!scope.has(id)) continue;
    const parentId = Number(category.parent_id) || 0;
    const list = byParent.get(parentId) || [];
    list.push(category);
    byParent.set(parentId, list);
  }

  const roots = sourceIds
    .map((id) => categories.find((category) => Number(category.id) === Number(id)))
    .filter(Boolean);

  const build = (category) => ({
    id: `category-${category.id}`,
    title: category.name || category.title,
    type: "category",
    reference_id: Number(category.id),
    url: categoryListingUrl(category),
    linked_category: true,
    children: (byParent.get(Number(category.id)) || [])
      .sort((left, right) => String(left.name).localeCompare(String(right.name), "en", { sensitivity: "base" }))
      .map(build),
  });

  return roots
    .sort((left, right) => String(left.name).localeCompare(String(right.name), "en", { sensitivity: "base" }))
    .flatMap((root) => {
      const children = (byParent.get(Number(root.id)) || [])
        .sort((left, right) => String(left.name).localeCompare(String(right.name), "en", { sensitivity: "base" }))
        .map(build);
      return children.length ? children : [build(root)];
    });
}

export async function resolveDropdownBrands(nav, categories = [], cache = new Map()) {
  const source = nav.dataSource;
  if (source === "catalog") {
    if (!cache.has("catalog")) cache.set("catalog", await loadCatalogBrands());
    return cache.get("catalog");
  }
  if (source === "brands") {
    const key = `brands:${nav.sourceIds.join(",")}`;
    if (!cache.has(key)) cache.set(key, await loadBrandsByIds(nav.sourceIds));
    return cache.get(key);
  }
  if (source === "collection") {
    const collectionId = nav.sourceIds[0];
    const key = `collection:${collectionId || 0}`;
    if (!cache.has(key)) cache.set(key, await loadBrandsForCollection(collectionId));
    return cache.get(key);
  }
  const scopeIds = categoryScopeIds(categories, nav.sourceIds);
  const key = `categories:${scopeIds.join(",")}`;
  if (!cache.has(key)) cache.set(key, await loadBrandsForCategoryScope(scopeIds));
  return cache.get(key);
}

function attachNavigation(item, nav) {
  return {
    ...item,
    dropdown_display: nav.dropdownDisplay,
    data_source: nav.dataSource,
    source_ids: nav.sourceIds,
    brand_landing: nav.brandLanding,
    mega_menu:
      nav.dropdownDisplay === "direct"
        ? Boolean(item.mega_menu)
        : nav.dropdownDisplay === "brands" || nav.dropdownDisplay === "brands_and_categories"
          ? true
          : Boolean(item.mega_menu) || nav.dropdownDisplay === "categories",
  };
}

export async function hydrateMenuNavigation(tree = [], { categories = null, stored = null } = {}) {
  const activeCategories = categories || (await loadActiveCategories());
  const config = stored || (await readMenuNavigationConfig());
  const cache = new Map();

  const walk = async (items) => {
    const next = [];
    for (const item of items) {
      const storedNav = config[Number(item.id)] || {};
      const nav = inferMenuNavigation(item, activeCategories, storedNav);
      const hydratedChildren = await walk(item.children || []);
      let children = hydratedChildren;
      let categoryChildren = hydratedChildren;

      if (nav.dropdownDisplay === "direct") {
        children = [];
      } else if (nav.dropdownDisplay === "custom_links") {
        children = hydratedChildren;
      } else if (nav.dropdownDisplay === "categories") {
        children =
          nav.dataSource === "categories" && nav.sourceIds.length
            ? generatedCategoryChildren(activeCategories, nav.sourceIds)
            : hydratedChildren;
        categoryChildren = children;
      } else if (nav.dropdownDisplay === "brands" || nav.dropdownDisplay === "brands_and_categories") {
        const memberships = Array.isArray(nav.brandMemberships) ? nav.brandMemberships : [];
        const brandedPens = isBrandedPenMenu(item);
        const curated = Boolean(nav.brandMembershipsCurated) || memberships.length > 0;
        let brands;
        if (curated) {
          const ids = memberships.map((row) => row.brandId);
          const key = `membership:${ids.join(",")}`;
          if (!cache.has(key)) cache.set(key, await loadBrandsByIds(ids));
          brands = applyBrandMemberships(cache.get(key), memberships, nav.brandSortMode);
        } else {
          brands = await resolveDropdownBrands(nav, activeCategories, cache);
        }
        const brandChildren = brandMenuChildrenFromRows(brands, {
          brandLanding: "complete",
          scopeCategoryIds: [],
          brandedPens,
          preserveOrder: curated && nav.brandSortMode === "manual",
        });
        categoryChildren =
          nav.dropdownDisplay === "brands_and_categories"
            ? nav.dataSource === "categories" && nav.sourceIds.length
              ? generatedCategoryChildren(activeCategories, nav.sourceIds)
              : hydratedChildren
            : [];
        children = brandChildren;
      }

      const landingUrl = (() => {
        if (nav.dropdownDisplay === "brands" || nav.dropdownDisplay === "brands_and_categories") {
          return item.url;
        }
        if (isBrandedPenMenu(item) || isShopByBrandMenu(item)) return item.url;
        const sourceIds = nav.dataSource === "categories" && nav.sourceIds.length
          ? nav.sourceIds
          : resolveMenuCategoryId(item, activeCategories)
            ? [resolveMenuCategoryId(item, activeCategories)]
            : [];
        const scopedUrl = categoryScopeListingUrl(activeCategories, sourceIds);
        if (!scopedUrl) return item.url;
        const current = String(item.url || "");
        if (!current || current.includes("?q=") || current.includes("category=") || current.includes("/collections/") || current.startsWith("/category/")) {
          return scopedUrl;
        }
        if (nav.dropdownDisplay === "categories" || item.linked_category || String(item.type || "").toLowerCase() === "category") {
          return scopedUrl;
        }
        return item.url;
      })();

      next.push({
        ...attachNavigation(item, nav),
        url: landingUrl,
        children,
        category_children: categoryChildren,
      });
    }
    return next;
  };

  return walk(tree);
}

export function attachAdminNavigation(menus = [], categories = [], stored = {}) {
  return menus.map((menu) => {
    const nav = inferMenuNavigation(menu, categories, stored[Number(menu.id)] || {});
    return {
      ...menu,
      dropdown_display: nav.dropdownDisplay,
      data_source: nav.dataSource,
      source_ids: nav.sourceIds,
      brand_landing: nav.brandLanding,
      brand_sort_mode: nav.brandSortMode,
      brand_memberships: nav.brandMemberships,
      brand_memberships_curated: nav.brandMembershipsCurated,
      navigation_inferred: nav.inferred,
    };
  });
}

export async function loadMenuBrandManagement(menu, categories = []) {
  const stored = await readMenuNavigationConfig();
  const nav = inferMenuNavigation(menu, categories, stored[Number(menu.id)] || {});
  const curated = Boolean(nav.brandMembershipsCurated) || nav.brandMemberships.length > 0;
  const resolved = curated
    ? await loadBrandsByIds(nav.brandMemberships.map((row) => row.brandId), { includeInactive: true })
    : await resolveDropdownBrands(nav, categories);
  const byId = new Map(resolved.map((brand) => [Number(brand.id), brand]));
  const memberships = curated
    ? nav.brandMemberships.map((row) => {
        const brand = byId.get(row.brandId) || {};
        return {
          ...row,
          name: brand.name || "",
          slug: brand.slug || "",
          logo: brand.logo || "",
          status: brand.status || "",
          missing: !brand.id,
        };
      })
    : resolved.map((brand, index) => ({
        brandId: Number(brand.id),
        displayName: "",
        logoOverride: "",
        sortOrder: (index + 1) * 10,
        visible: true,
        name: brand.name || "",
        slug: brand.slug || "",
        logo: brand.logo || "",
        status: brand.status || "Active",
        missing: false,
      }));
  const catalog = await loadCatalogBrands();
  return {
    menuId: Number(menu.id),
    title: menu.title,
    url: menu.url,
    brandedPens: isBrandedPenMenu(menu),
    curated,
    brandSortMode: nav.brandSortMode,
    memberships,
    availableBrands: catalog.map((brand) => ({
      id: Number(brand.id),
      name: brand.name,
      slug: brand.slug,
      logo: brand.logo || "",
    })),
  };
}

export function validateBrandMembershipPayload(payload = {}, catalogIds = []) {
  const duplicates = findDuplicateBrandMembershipIds(payload.brandMemberships ?? payload.brand_memberships);
  if (duplicates.length) return "Each brand can appear only once in this dropdown";
  const memberships = normalizeBrandMemberships(payload.brandMemberships ?? payload.brand_memberships);
  const allowed = new Set((catalogIds || []).map(Number));
  for (const row of memberships) {
    if (allowed.size && !allowed.has(row.brandId)) {
      return `Brand ${row.brandId} is not an active Brand Master record`;
    }
    if (row.logoOverride && !/^(https?:\/\/|\/)/i.test(row.logoOverride)) {
      return "Logo override must be an uploaded image URL";
    }
  }
  const sortMode = String(payload.brandSortMode ?? payload.brand_sort_mode ?? "alphabetical").trim().toLowerCase();
  if (sortMode && !BRAND_SORT_MODES.includes(sortMode)) return "Brand sort mode must be alphabetical or manual";
  return "";
}
