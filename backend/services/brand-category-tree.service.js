import { dbQuery, slugify } from "./brand.service.js";
import {
  isProductCategoryMembershipReady,
  probeProductCategoryMembership,
} from "./category-membership.service.js";

const MAX_BATCH_SLUGS = 25;

export function isActiveCategory(category = {}) {
  return String(category.status || "Active").trim().toLowerCase() === "active";
}

export function descendantCategoryIds(categories = [], rootId) {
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

/**
 * STEP 41-B8 may add extra product-category mappings.
 * Union them here so brand trees stay derived from assignments, not a brand-category table.
 */
export function mergeBrandCategoryAssignments(primary = [], extra = []) {
  const seen = new Set();
  const merged = [];
  for (const row of [...primary, ...extra]) {
    const brandId = Number(row.brand_id || row.brandId);
    const productId = Number(row.product_id || row.productId);
    const categoryId = Number(row.category_id || row.categoryId);
    if (!brandId || !productId || !categoryId) continue;
    const key = `${brandId}:${productId}:${categoryId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ brand_id: brandId, product_id: productId, category_id: categoryId });
  }
  return merged;
}

function nearestIncludedAncestor(category, includedIds, byId) {
  let parentId = Number(category.parent_id || category.parentId || 0);
  const seen = new Set();
  while (parentId && !seen.has(parentId)) {
    seen.add(parentId);
    if (includedIds.has(parentId)) return parentId;
    parentId = Number(byId.get(parentId)?.parent_id || byId.get(parentId)?.parentId || 0);
  }
  return null;
}

function sortByName(left, right) {
  return String(left.name || "").localeCompare(String(right.name || ""), "en", {
    sensitivity: "base",
    numeric: true,
  });
}

export function brandCategoryListingUrl(brandSlug, categoryId) {
  const slug = String(brandSlug || "").trim();
  const id = Number(categoryId);
  if (!slug) return "/brands";
  if (!id) return `/brand/${slug}`;
  return `/brand/${slug}?category=${id}`;
}

export function buildBrandCategoryTree({
  brand,
  categories = [],
  assignments = [],
  extraAssignments = [],
} = {}) {
  const brandId = Number(brand?.id);
  const brandSlug = String(brand?.slug || "").trim();
  const activeCategories = categories.filter(isActiveCategory).map((category) => ({
    id: Number(category.id),
    name: category.name,
    slug: category.slug || "",
    parent_id: category.parent_id ? Number(category.parent_id) : null,
    status: category.status || "Active",
  }));
  const byId = new Map(activeCategories.map((category) => [category.id, category]));
  const merged = mergeBrandCategoryAssignments(assignments, extraAssignments).filter(
    (row) => !brandId || row.brand_id === brandId
  );

  const productsByCategory = new Map();
  const brandProductIds = new Set();
  for (const row of merged) {
    brandProductIds.add(row.product_id);
    if (!byId.has(row.category_id)) continue;
    if (!productsByCategory.has(row.category_id)) {
      productsByCategory.set(row.category_id, new Set());
    }
    productsByCategory.get(row.category_id).add(row.product_id);
  }

  const subtreeProducts = new Map();
  for (const category of activeCategories) {
    const ids = descendantCategoryIds(activeCategories, category.id);
    const products = new Set();
    for (const id of ids) {
      for (const productId of productsByCategory.get(id) || []) {
        products.add(productId);
      }
    }
    subtreeProducts.set(category.id, products);
  }

  const includedIds = new Set(
    activeCategories
      .filter((category) => (subtreeProducts.get(category.id) || new Set()).size > 0)
      .map((category) => category.id)
  );

  const nodes = new Map();
  for (const category of activeCategories) {
    if (!includedIds.has(category.id)) continue;
    const productCount = (subtreeProducts.get(category.id) || new Set()).size;
    const directCount = (productsByCategory.get(category.id) || new Set()).size;
    nodes.set(category.id, {
      id: category.id,
      name: category.name,
      slug: category.slug,
      parent_id: category.parent_id,
      product_count: productCount,
      productCount,
      direct_product_count: directCount,
      url: brandCategoryListingUrl(brandSlug, category.id),
      children: [],
    });
  }

  const roots = [];
  for (const node of nodes.values()) {
    const parentId = nearestIncludedAncestor(byId.get(node.id) || node, includedIds, byId);
    if (parentId && nodes.has(parentId) && parentId !== node.id) {
      nodes.get(parentId).children.push(node);
    } else {
      roots.push(node);
    }
  }

  const sortTree = (items) => {
    items.sort(sortByName);
    for (const item of items) sortTree(item.children);
    return items;
  };

  const productCount = Number(brand?.product_count);
  const resolvedCount = Number.isFinite(productCount) ? productCount : brandProductIds.size;

  return {
    brand: {
      id: brandId || null,
      name: brand?.name || "",
      slug: brandSlug,
      product_count: resolvedCount,
    },
    product_count: resolvedCount,
    categories: sortTree(roots),
    empty: resolvedCount === 0,
  };
}

export function flattenBrandCategoryTree(nodes = [], acc = []) {
  for (const node of nodes) {
    acc.push(node);
    flattenBrandCategoryTree(node.children || [], acc);
  }
  return acc;
}

export async function loadActiveCategories() {
  return dbQuery(
    `SELECT id, name, slug, parent_id, status
       FROM categories
      WHERE COALESCE(status, 'Active') = 'Active'`
  );
}

export async function loadPublicBrandsBySlugs(slugs = []) {
  const unique = [...new Set(slugs.map((slug) => slugify(slug)).filter(Boolean))];
  if (!unique.length) return [];
  return dbQuery(
    `SELECT b.id, b.name, b.slug, b.status,
            COUNT(DISTINCT CASE WHEN p.status = 'Active' AND p.deleted_at IS NULL THEN p.id END) AS product_count
       FROM brands b
       LEFT JOIN products p ON p.brand_id = b.id
      WHERE b.deleted_at IS NULL
        AND COALESCE(b.status, 'Active') = 'Active'
        AND b.slug IN (${unique.map(() => "?").join(", ")})
      GROUP BY b.id, b.name, b.slug, b.status`,
    unique
  );
}

export async function loadBrandCategoryAssignments(brandIds = []) {
  const ids = [...new Set(brandIds.map(Number).filter((id) => id > 0))];
  if (!ids.length) return [];
  await probeProductCategoryMembership();
  const primary = await dbQuery(
    `SELECT p.brand_id, p.id AS product_id, p.category_id
       FROM products p
      WHERE p.brand_id IN (${ids.map(() => "?").join(", ")})
        AND p.status = 'Active'
        AND p.deleted_at IS NULL
        AND p.category_id IS NOT NULL`,
    ids
  );
  if (!isProductCategoryMembershipReady()) return primary;
  const extra = await dbQuery(
    `SELECT p.brand_id, p.id AS product_id, pc.category_id
       FROM products p
       INNER JOIN product_categories pc ON pc.product_id = p.id
      WHERE p.brand_id IN (${ids.map(() => "?").join(", ")})
        AND p.status = 'Active'
        AND p.deleted_at IS NULL`,
    ids
  );
  return [...primary, ...extra];
}

export async function loadBrandCategoryTrees(slugs = []) {
  const unique = [...new Set(slugs.map((slug) => slugify(slug)).filter(Boolean))].slice(0, MAX_BATCH_SLUGS);
  const brands = await loadPublicBrandsBySlugs(unique);
  const categories = await loadActiveCategories();
  const assignments = await loadBrandCategoryAssignments(brands.map((brand) => brand.id));
  const trees = {};
  for (const brand of brands) {
    trees[brand.slug] = buildBrandCategoryTree({
      brand,
      categories,
      assignments: assignments.filter((row) => Number(row.brand_id) === Number(brand.id)),
    });
  }
  return { trees, requested: unique, limit: MAX_BATCH_SLUGS };
}

export async function loadBrandCategoryTree(slug) {
  const normalized = slugify(slug);
  if (!normalized) return null;
  const { trees } = await loadBrandCategoryTrees([normalized]);
  return trees[normalized] || null;
}

export { MAX_BATCH_SLUGS };
