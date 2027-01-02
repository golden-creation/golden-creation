/**
 * STEP 41-B3 — Homepage section → Manage Categories browse mapping (multi-category).
 * Persists in store_settings (no schema migration). Assigned homepage products stay independent.
 */
import db from "../config/db.js";
import {
  categoryMembershipMatchSql,
  loadProductCategoryMemberships,
  probeProductCategoryMembership,
} from "./category-membership.service.js";

export const HOMEPAGE_BROWSE_SETTING_KEY = "homepage_section_browse_categories";
export const HOMEPAGE_BROWSE_SETTING_CATEGORY = "homepage";

/** Keep in sync with homepage-sections.service HOMEPAGE_SECTION_KEYS (avoid circular import). */
export const BROWSE_SECTION_KEYS = Object.freeze(["bestsellers", "writing", "desk", "art"]);

/**
 * Defaults when setting missing — Manage Categories IDs (local/prod shared catalog IDs).
 * Writing = Branded Pen #440 + Pencil #71 + Mechanical Pencil #3 (not Office Stationery).
 * Desk Supplies = Table Accessories #16. Art = #429. Bestsellers = collection Browse All.
 */
export const DEFAULT_HOMEPAGE_BROWSE_MAPPINGS = Object.freeze({
  bestsellers: Object.freeze({
    categoryIds: Object.freeze([]),
    browseCollectionSlug: "our-bestsellers",
  }),
  writing: Object.freeze({
    categoryIds: Object.freeze([440, 71, 3]),
    browseCollectionSlug: null,
  }),
  desk: Object.freeze({
    categoryIds: Object.freeze([16]),
    browseCollectionSlug: null,
  }),
  art: Object.freeze({
    categoryIds: Object.freeze([429]),
    browseCollectionSlug: null,
  }),
});

/** Navbar / mega-menu reference scopes (not homepage section keys). */
export const REFERENCE_CATEGORY_SCOPES = Object.freeze({
  officeEssentials: Object.freeze({ id: 454, name: "Office Stationery" }),
  schoolStationery: Object.freeze({ id: 424, name: "School Stationery" }),
  deskSupplies: Object.freeze({ id: 16, name: "Table Accessories for Office" }),
  artCraft: Object.freeze({ id: 429, name: "Art & Craft" }),
  writingGroup: Object.freeze({
    ids: Object.freeze([440, 71, 3]),
    names: Object.freeze(["Branded Pen", "Pencil", "Mechanical Pencil"]),
  }),
});

/** @deprecated Prefer DEFAULT_HOMEPAGE_BROWSE_MAPPINGS — kept for B2 test compat. */
export const DEFAULT_HOMEPAGE_BROWSE_CATEGORY_IDS = Object.freeze({
  bestsellers: null,
  writing: 440,
  desk: 16,
  art: 429,
});

function dbQuery(sql, values = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, values, (error, results) => {
      if (error) reject(error);
      else resolve(results);
    });
  });
}

function cleanString(value) {
  return String(value ?? "").trim();
}

export function normalizeBrowseCategoryId(value) {
  if (value === null || value === undefined || value === "" || value === "null") return null;
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) return null;
  return id;
}

export function normalizeBrowseCategoryIds(value) {
  if (value == null || value === "" || value === "null") return [];
  const list = Array.isArray(value)
    ? value
    : String(value)
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
  const ids = [];
  const seen = new Set();
  for (const entry of list) {
    const id = normalizeBrowseCategoryId(entry);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function defaultEntryForKey(key) {
  const base = DEFAULT_HOMEPAGE_BROWSE_MAPPINGS[key] || {
    categoryIds: [],
    browseCollectionSlug: null,
  };
  return {
    categoryIds: [...(base.categoryIds || [])],
    browseCollectionSlug: base.browseCollectionSlug || null,
  };
}

function parseEntry(rawEntry, key) {
  const defaults = defaultEntryForKey(key);
  if (rawEntry == null) return defaults;

  if (typeof rawEntry === "number" || typeof rawEntry === "string") {
    const single = normalizeBrowseCategoryId(rawEntry);
    return {
      categoryIds: single ? [single] : [],
      browseCollectionSlug: defaults.browseCollectionSlug,
    };
  }

  if (typeof rawEntry !== "object") return defaults;

  let categoryIds = [];
  if (Object.prototype.hasOwnProperty.call(rawEntry, "categoryIds")) {
    categoryIds = normalizeBrowseCategoryIds(rawEntry.categoryIds);
  } else if (Object.prototype.hasOwnProperty.call(rawEntry, "category_ids")) {
    categoryIds = normalizeBrowseCategoryIds(rawEntry.category_ids);
  } else if (
    Object.prototype.hasOwnProperty.call(rawEntry, "categoryId") ||
    Object.prototype.hasOwnProperty.call(rawEntry, "category_id")
  ) {
    const single = normalizeBrowseCategoryId(rawEntry.categoryId ?? rawEntry.category_id);
    categoryIds = single ? [single] : [];
  } else {
    categoryIds = [...defaults.categoryIds];
  }

  let browseCollectionSlug = defaults.browseCollectionSlug;
  if (
    Object.prototype.hasOwnProperty.call(rawEntry, "browseCollectionSlug") ||
    Object.prototype.hasOwnProperty.call(rawEntry, "browse_collection_slug")
  ) {
    const slug = cleanString(
      rawEntry.browseCollectionSlug ?? rawEntry.browse_collection_slug
    );
    browseCollectionSlug = slug || null;
  }

  return { categoryIds, browseCollectionSlug };
}

export function parseBrowseMappingSetting(raw) {
  const defaults = Object.fromEntries(
    BROWSE_SECTION_KEYS.map((key) => [key, defaultEntryForKey(key)])
  );
  if (!raw) return defaults;
  let parsed = raw;
  if (typeof raw === "string") {
    try {
      parsed = JSON.parse(raw);
    } catch {
      return defaults;
    }
  }
  if (!parsed || typeof parsed !== "object") return defaults;
  const next = { ...defaults };
  for (const key of BROWSE_SECTION_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(parsed, key)) continue;
    next[key] = parseEntry(parsed[key], key);
  }
  return next;
}

/** Flat categoryId map for callers that still expect B2 shape (first id or null). */
export function flattenBrowseMappingToCategoryIds(mapping) {
  const next = {};
  for (const key of BROWSE_SECTION_KEYS) {
    const ids = mapping?.[key]?.categoryIds || [];
    next[key] = ids.length ? ids[0] : null;
  }
  return next;
}

export function buildCategoryListingPath(category) {
  if (!category?.id) return null;
  if (category.slug) return `/category/${encodeURIComponent(category.slug)}`;
  return `/writing-essentials?category=${Number(category.id)}`;
}

export function buildBrowseListingPath({
  categories = [],
  categoryIds = [],
  browseCollectionSlug = null,
} = {}) {
  const slug = cleanString(browseCollectionSlug);
  if (slug) return `/collections/${encodeURIComponent(slug)}`;

  const ids = normalizeBrowseCategoryIds(categoryIds);
  if (!ids.length) return null;

  const byId = new Map(categories.map((row) => [Number(row.id), row]));
  if (ids.length === 1) {
    const category = byId.get(ids[0]);
    return category
      ? buildCategoryListingPath(category)
      : `/writing-essentials?category=${ids[0]}`;
  }

  return `/writing-essentials?categories=${ids.join(",")}`;
}

export async function loadActiveCategories() {
  return dbQuery(
    `
      SELECT id, name, parent_id, slug, status
        FROM categories
       WHERE COALESCE(status, 'Active') = 'Active'
       ORDER BY name ASC
    `
  );
}

export function descendantCategoryIdSet(categories, rootId) {
  const root = Number(rootId);
  if (!root) return new Set();
  const ids = new Set([root]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const category of categories) {
      const id = Number(category.id);
      const parentId = Number(category.parent_id || category.parentId || 0);
      if (ids.has(parentId) && !ids.has(id)) {
        ids.add(id);
        grew = true;
      }
    }
  }
  return ids;
}

/** Union of descendant trees with dedupe (overlapping trees produce each id once). */
export function unionDescendantCategoryIdSet(categories, rootIds = []) {
  const union = new Set();
  for (const rootId of normalizeBrowseCategoryIds(rootIds)) {
    for (const id of descendantCategoryIdSet(categories, rootId)) {
      union.add(id);
    }
  }
  return union;
}

export function categoryParentPath(categories, categoryId) {
  const byId = new Map(categories.map((row) => [Number(row.id), row]));
  const parts = [];
  let current = Number(categoryId);
  const seen = new Set();
  while (current && byId.has(current) && !seen.has(current)) {
    seen.add(current);
    const row = byId.get(current);
    parts.unshift(row.name);
    current = Number(row.parent_id || row.parentId || 0);
  }
  return parts.join(" › ");
}

async function countActiveProductsInCategoryTrees(categories, rootIds) {
  const ids = [...unionDescendantCategoryIdSet(categories, rootIds)];
  if (!ids.length) return 0;
  await probeProductCategoryMembership();
  const match = categoryMembershipMatchSql(ids);
  const rows = await dbQuery(
    `
      SELECT COUNT(DISTINCT p.id) AS total
        FROM products p
       WHERE p.status = 'Active'
         AND p.deleted_at IS NULL
         AND ${match.sql}
    `,
    match.values
  );
  return Number(rows[0]?.total || 0);
}

export async function suggestEligibleReplacementProducts({
  categories,
  rootIds,
  excludeProductIds = [],
  limit = 8,
} = {}) {
  const scopeIds = [...unionDescendantCategoryIdSet(categories, rootIds)];
  if (!scopeIds.length) return [];

  const exclude = [...new Set(excludeProductIds.map(Number).filter((id) => id > 0))];
  await probeProductCategoryMembership();
  const match = categoryMembershipMatchSql(scopeIds);
  const values = [...match.values];
  let excludeSql = "";
  if (exclude.length) {
    excludeSql = `AND p.id NOT IN (${exclude.map(() => "?").join(",")})`;
    values.push(...exclude);
  }
  values.push(Math.max(1, Math.min(24, Number(limit) || 8)));

  const rows = await dbQuery(
    `
      SELECT p.id, p.sku, p.name, p.image, p.category_id,
             c.name AS category_name, b.name AS brand_name,
             (
               SELECT pi.image_url
                 FROM product_images pi
                WHERE pi.product_id = p.id
                ORDER BY pi.id ASC
                LIMIT 1
             ) AS gallery_image
        FROM products p
        LEFT JOIN categories c ON c.id = p.category_id
        LEFT JOIN brands b ON b.id = p.brand_id
       WHERE p.status = 'Active'
         AND p.deleted_at IS NULL
         AND ${match.sql}
         ${excludeSql}
       ORDER BY p.updated_at DESC, p.id DESC
       LIMIT ?
    `,
    values
  );

  return rows.map((row) => ({
    productId: Number(row.id),
    sku: row.sku || "",
    name: row.name || "",
    categoryId: row.category_id == null ? null : Number(row.category_id),
    categoryName: row.category_name || "",
    brandName: row.brand_name || "",
    image: row.gallery_image || row.image || "",
  }));
}

export async function readBrowseCategoryMapping() {
  const rows = await dbQuery(
    `
      SELECT setting_value
        FROM store_settings
       WHERE setting_key = ?
       LIMIT 1
    `,
    [HOMEPAGE_BROWSE_SETTING_KEY]
  );
  return parseBrowseMappingSetting(rows[0]?.setting_value);
}

/** Build next mapping payload without writing — for transactional Save & Publish. */
export async function prepareBrowseCategoryMappingWrite(mappingInput = {}) {
  const current = await readBrowseCategoryMapping();
  const next = { ...current };

  for (const key of BROWSE_SECTION_KEYS) {
    if (!Object.prototype.hasOwnProperty.call(mappingInput, key)) continue;
    const incoming = mappingInput[key];
    if (incoming == null) {
      next[key] = { categoryIds: [], browseCollectionSlug: next[key]?.browseCollectionSlug || null };
      continue;
    }
    if (typeof incoming === "number" || typeof incoming === "string") {
      const single = normalizeBrowseCategoryId(incoming);
      next[key] = {
        categoryIds: single ? [single] : [],
        browseCollectionSlug: next[key]?.browseCollectionSlug || null,
      };
      continue;
    }
    if (typeof incoming === "object") {
      const parsed = parseEntry({ ...next[key], ...incoming }, key);
      // Explicit null/[] for categoryIds means clear.
      if (
        Object.prototype.hasOwnProperty.call(incoming, "categoryIds") ||
        Object.prototype.hasOwnProperty.call(incoming, "category_ids") ||
        Object.prototype.hasOwnProperty.call(incoming, "categoryId") ||
        Object.prototype.hasOwnProperty.call(incoming, "category_id")
      ) {
        parsed.categoryIds = normalizeBrowseCategoryIds(
          incoming.categoryIds ??
            incoming.category_ids ??
            (incoming.categoryId !== undefined || incoming.category_id !== undefined
              ? [incoming.categoryId ?? incoming.category_id]
              : [])
        );
      }
      next[key] = parsed;
    }
  }

  const categories = await loadActiveCategories();
  const byId = new Map(categories.map((row) => [Number(row.id), row]));
  for (const key of BROWSE_SECTION_KEYS) {
    for (const id of next[key].categoryIds || []) {
      if (!byId.has(id)) {
        const error = new Error(
          `Category ${id} is not an active Manage Categories entry for section "${key}".`
        );
        error.statusCode = 400;
        throw error;
      }
    }
  }

  const payload = JSON.stringify(
    Object.fromEntries(
      BROWSE_SECTION_KEYS.map((key) => [
        key,
        {
          categoryIds: next[key].categoryIds || [],
          browseCollectionSlug: next[key].browseCollectionSlug || null,
        },
      ])
    )
  );

  return { next, payload };
}

export async function writeBrowseCategoryMapping(mappingInput = {}, { connection } = {}) {
  const { next, payload } = await prepareBrowseCategoryMappingWrite(mappingInput);
  const sql = `
      INSERT INTO store_settings (setting_key, setting_value, category)
      VALUES (?, ?, ?)
      ON DUPLICATE KEY UPDATE
        setting_value = VALUES(setting_value),
        category = VALUES(category)
    `;
  const values = [HOMEPAGE_BROWSE_SETTING_KEY, payload, HOMEPAGE_BROWSE_SETTING_CATEGORY];

  // Optional connection keeps mapping + product save in one transaction (STEP 41-B3).
  if (connection) {
    await new Promise((resolve, reject) => {
      connection.query(sql, values, (error, results) => {
        if (error) reject(error);
        else resolve(results);
      });
    });
  } else {
    await dbQuery(sql, values);
  }

  return next;
}

export async function enrichBrowseMappingForSection(sectionKey, productSlots = []) {
  const mapping = await readBrowseCategoryMapping();
  const entry = mapping[sectionKey] || defaultEntryForKey(sectionKey);
  const categoryIds = normalizeBrowseCategoryIds(entry.categoryIds);
  const browseCollectionSlug = entry.browseCollectionSlug || null;
  const categories = await loadActiveCategories();
  const byId = new Map(categories.map((row) => [Number(row.id), row]));

  const browseCategories = categoryIds
    .map((id) => {
      const category = byId.get(id);
      if (!category) return null;
      return {
        id: Number(category.id),
        name: category.name,
        slug: category.slug || null,
        path: categoryParentPath(categories, category.id),
      };
    })
    .filter(Boolean);

  let matchingProductCount = null;
  let scopeMismatches = [];
  let replacementSuggestions = [];

  if (categoryIds.length) {
    matchingProductCount = await countActiveProductsInCategoryTrees(categories, categoryIds);
    const scope = unionDescendantCategoryIdSet(categories, categoryIds);
    const assignedIds = (productSlots || [])
      .filter((slot) => slot?.productId)
      .map((slot) => Number(slot.productId));
    const memberships = await loadProductCategoryMemberships(assignedIds);
    const membershipsByProduct = new Map();
    for (const row of memberships) {
      if (!membershipsByProduct.has(row.product_id)) membershipsByProduct.set(row.product_id, new Set());
      membershipsByProduct.get(row.product_id).add(Number(row.category_id));
    }
    scopeMismatches = (productSlots || [])
      .filter((slot) => slot?.productId && slot?.product)
      .map((slot) => {
        const assigned = Number(slot.product.categoryId || slot.product.category_id || 0);
        const productCategories = membershipsByProduct.get(Number(slot.productId)) || new Set(assigned ? [assigned] : []);
        if ([...productCategories].some((categoryId) => scope.has(categoryId))) return null;
        return {
          productId: Number(slot.productId),
          sku: slot.product.sku || "",
          name: slot.product.name || "",
          image: slot.product.image || "",
          currentCategoryId: assigned || null,
          currentCategoryName: slot.product.categoryName || slot.product.category_name || "",
          mappedCategoryIds: categoryIds,
          mappedCategoryNames: browseCategories.map((row) => row.name),
        };
      })
      .filter(Boolean);

    if (scopeMismatches.length) {
      replacementSuggestions = await suggestEligibleReplacementProducts({
        categories,
        rootIds: categoryIds,
        excludeProductIds: assignedIds,
        limit: 8,
      });
    }
  }

  const primary = browseCategories[0] || null;
  const browseUrl = buildBrowseListingPath({
    categories,
    categoryIds,
    browseCollectionSlug,
  });

  return {
    browseCategoryIds: categoryIds,
    browseCategories,
    browseCategoryId: primary ? Number(primary.id) : null,
    browseCategoryName: primary?.name || null,
    browseCategorySlug: primary?.slug || null,
    browseCategoryPath: primary?.path || null,
    browseCollectionSlug,
    browseUrl,
    matchingProductCount,
    scopeMismatches,
    replacementSuggestions,
    allowUnscopedBrowse: !categoryIds.length && !browseCollectionSlug,
  };
}

export async function assertProductsInBrowseScope(
  sectionKey,
  productRows = [],
  { categoryIds: overrideCategoryIds } = {}
) {
  let categoryIds;
  if (overrideCategoryIds !== undefined) {
    categoryIds = normalizeBrowseCategoryIds(overrideCategoryIds);
  } else {
    const mapping = await readBrowseCategoryMapping();
    const entry = mapping[sectionKey] || defaultEntryForKey(sectionKey);
    categoryIds = normalizeBrowseCategoryIds(entry.categoryIds);
  }
  if (!categoryIds.length) return;

  const categories = await loadActiveCategories();
  const scope = unionDescendantCategoryIdSet(categories, categoryIds);
  const memberships = await loadProductCategoryMemberships(
    productRows.map((row) => Number(row.id || row.productId || 0))
  );
  const membershipsByProduct = new Map();
  for (const membership of memberships) {
    if (!membershipsByProduct.has(membership.product_id)) {
      membershipsByProduct.set(membership.product_id, new Set());
    }
    membershipsByProduct.get(membership.product_id).add(Number(membership.category_id));
  }
  const outOfScope = [];
  for (const row of productRows) {
    const productId = Number(row.id || row.productId || 0);
    const assigned = Number(row.categoryId || row.category_id || 0);
    if (!productId) continue;
    const productCategories = membershipsByProduct.get(productId) || new Set(assigned ? [assigned] : []);
    if (![...productCategories].some((categoryId) => scope.has(categoryId))) {
      outOfScope.push({
        productId,
        sku: row.sku || "",
        name: row.name || "",
        categoryId: assigned || null,
        categoryName: row.categoryName || row.category_name || "",
      });
    }
  }
  if (outOfScope.length) {
    const labels = outOfScope
      .slice(0, 5)
      .map((row) => `#${row.productId} ${row.name || row.sku || ""}`.trim())
      .join("; ");
    const error = new Error(
      `Out-of-scope product selection for this section's category mapping: ${labels}. Replace with products from the configured categories.`
    );
    error.statusCode = 400;
    error.code = "HOMEPAGE_SCOPE_MISMATCH";
    error.outOfScope = outOfScope;
    throw error;
  }
}

export async function listCategoriesForBrowsePicker() {
  const categories = await loadActiveCategories();
  return categories.map((row) => ({
    id: Number(row.id),
    name: row.name,
    slug: row.slug,
    parent_id: row.parent_id == null ? null : Number(row.parent_id),
    path: categoryParentPath(categories, row.id),
  }));
}
