/**
 * Dynamic branded-pen eligibility from category + brand relationships.
 * Does not treat "has a brand" alone as enough. Does not rely on product title keywords alone.
 */

function cleanName(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Categories that are never branded pens (accessories, paper, pencil systems, ink/nibs/cartridges, etc.). */
export const BRANDED_PEN_EXCLUDE_PATTERNS = Object.freeze([
  /\bpencils?\b/,
  /\bleads?\b/,
  /\bgraphite\b/,
  /\bnotebooks?\b/,
  /\bnotepads?\b/,
  /\bdiaries?\b/,
  /\bjournals?\b/,
  /\bsketch books?\b/,
  /\bsketchbooks?\b/,
  /\brefills?\b/,
  /\bcartridges?\b/,
  /\bnibs?\b/,
  /\breplacement nibs?\b/,
  /\bink bottles?\b/,
  /\bpen inks?\b/,
  /\binks?\b/,
  /\berasers?\b/,
  /\bsharpeners?\b/,
  /\bstaplers?\b/,
  /\btapes?\b/,
  /\bfolders?\b/,
  /\bmouse\b/,
  /\bcleaning\b/,
  /\bcrayons?\b/,
  /\bpastels?\b/,
  /\bbrushes?\b/,
  /\bpaints?\b/,
  /\baccessories?\b/,
]);
/**
 * Category names that qualify as genuine pen / branded writing instrument groups.
 * "gel" alone is not enough (cleaning gels); require gel pen / gel pens wording or broader pen roots.
 * Accessories that contain "pen" (cartridges, nibs, inks) are excluded above before these run.
 */
export const BRANDED_PEN_INCLUDE_PATTERNS = Object.freeze([
  /\bbranded writing instruments?\b/,
  /\bwriting instruments?\b/,
  /\bfountain\b/,
  /\bball ?points?\b/,
  /\bballpoints?\b/,
  /\broller ?balls?\b/,
  /\brollerballs?\b/,
  /\bgel pens?\b/,
  /\bfineliners?\b/,
  /\bcalligraphy pens?\b/,
  /\bpen sets?\b/,
  /\bpens?\b/,
]);

export const BRANDED_PEN_AMBIGUOUS_PATTERNS = Object.freeze([
  /\bmarkers?\b/,
  /\bhighlighters?\b/,
  /\bsketch pens?\b/,
  /\bpermanent\b/,
]);

export function detectPenTypeLabel(categoryName = "") {
  const name = cleanName(categoryName);
  if (/\bnibs?\b|\bcartridges?\b|\binks?\b|\brefills?\b/.test(name)) return null;
  if (/\bfountain\b/.test(name)) return "Fountain";
  if (/\bball ?points?\b|\bballpoints?\b/.test(name)) return "Ballpoint";
  if (/\broller ?balls?\b|\brollerballs?\b/.test(name)) return "Rollerball";
  if (/\bgel pens?\b/.test(name)) return "Gel";
  if (/\bfineliners?\b/.test(name)) return "Fineliner";
  if (/\bcalligraphy pens?\b/.test(name)) return "Calligraphy";
  if (/\bpen sets?\b/.test(name)) return "Pen Set";
  if (/\bbranded writing instruments?\b|\bwriting instruments?\b/.test(name)) return "Writing Instrument";
  if (/\bpens?\b/.test(name)) return "Pen";
  return "Other Pen";
}

export function classifyCategoryForBrandedPens(category = {}) {
  const name = cleanName(category.name || category.title);
  if (!name) {
    return { eligible: false, ambiguous: false, reason: "missing_name", penType: null };
  }
  if (BRANDED_PEN_EXCLUDE_PATTERNS.some((pattern) => pattern.test(name))) {
    return { eligible: false, ambiguous: false, reason: "excluded_category", penType: null };
  }
  if (BRANDED_PEN_INCLUDE_PATTERNS.some((pattern) => pattern.test(name))) {
    return {
      eligible: true,
      ambiguous: false,
      reason: "included_category",
      penType: detectPenTypeLabel(name),
    };
  }
  if (BRANDED_PEN_AMBIGUOUS_PATTERNS.some((pattern) => pattern.test(name))) {
    return { eligible: false, ambiguous: true, reason: "ambiguous_category", penType: null };
  }
  return { eligible: false, ambiguous: false, reason: "unrelated_category", penType: null };
}

/**
 * Resolve eligible category IDs:
 * - direct include matches
 * - descendants of included parents, unless a node is explicitly excluded
 * Ambiguous categories are reported but not auto-included.
 */
export function resolveBrandedPenCategoryMap(categories = []) {
  const rows = (Array.isArray(categories) ? categories : []).map((category) => ({
    id: Number(category.id),
    parentId: Number(category.parent_id || category.parentId || 0) || 0,
    name: category.name || category.title || "",
    status: String(category.status || "Active").trim().toLowerCase(),
    classification: classifyCategoryForBrandedPens(category),
  })).filter((row) => row.id && row.status === "active");

  const byId = new Map(rows.map((row) => [row.id, row]));
  const childrenOf = new Map();
  for (const row of rows) {
    const list = childrenOf.get(row.parentId) || [];
    list.push(row.id);
    childrenOf.set(row.parentId, list);
  }

  const eligible = new Set();
  const ambiguous = [];

  for (const row of rows) {
    if (row.classification.ambiguous) {
      ambiguous.push({ id: row.id, name: row.name, reason: row.classification.reason });
    }
    if (row.classification.eligible) eligible.add(row.id);
  }

  const queue = [...eligible];
  while (queue.length) {
    const parentId = queue.pop();
    for (const childId of childrenOf.get(parentId) || []) {
      const child = byId.get(childId);
      if (!child) continue;
      if (child.classification.reason === "excluded_category") continue;
      if (child.classification.ambiguous) {
        ambiguous.push({ id: child.id, name: child.name, reason: "ambiguous_under_pen_parent" });
        continue;
      }
      if (!eligible.has(childId)) {
        eligible.add(childId);
        queue.push(childId);
      }
    }
  }

  const penTypes = [];
  for (const id of eligible) {
    const row = byId.get(id);
    if (!row) continue;
    penTypes.push({
      id: row.id,
      name: row.name,
      penType: row.classification.penType || detectPenTypeLabel(row.name),
    });
  }
  penTypes.sort((left, right) => String(left.name).localeCompare(String(right.name), "en", { sensitivity: "base" }));

  return {
    eligibleCategoryIds: [...eligible].sort((a, b) => a - b),
    ambiguousCategories: ambiguous,
    penTypeCategories: penTypes,
  };
}

export function productHasActiveBrand(product = {}) {
  const brandId = Number(product.brand_id ?? product.brandId ?? 0);
  if (brandId > 0) {
    const brandStatus = String(product.brand_status || product.brandStatus || product.brand?.status || "Active")
      .trim()
      .toLowerCase();
    if (brandStatus && brandStatus !== "active") return false;
    if (product.brand_deleted_at || product.brandDeletedAt) return false;
    return true;
  }
  // Fallback only when brand id is missing from payload but a real brand name/slug is present
  // and not a placeholder house label used without brand_id.
  const brandName = String(product.brandName || product.brand_name || product.brand || "").trim();
  if (!brandName) return false;
  if (/^golden creation$/i.test(brandName) && !brandId) return false;
  return Boolean(product.brandSlug || product.brand_slug || brandName);
}

export function isBrandedPenProduct(product = {}, categories = []) {
  const { eligibleCategoryIds } = resolveBrandedPenCategoryMap(categories);
  const categoryId = Number(product.categoryId ?? product.category_id ?? 0);
  if (!categoryId || !eligibleCategoryIds.includes(categoryId)) return false;
  if (!productHasActiveBrand(product)) return false;
  const status = String(product.status || "Active").trim().toLowerCase();
  if (status && status !== "active") return false;
  if (product.deleted_at || product.deletedAt) return false;
  return true;
}

export function filterBrandedPenProducts(products = [], categories = []) {
  const seen = new Set();
  const filtered = [];
  for (const product of products) {
    if (!isBrandedPenProduct(product, categories)) continue;
    const key = Number(product.id) || String(product.sku || product.slug || "").trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    filtered.push(product);
  }
  return filtered;
}

export function describeBrandedPenFilter() {
  return Object.freeze({
    requiresActivePublishedProduct: true,
    requiresBrandRelationship: true,
    categorySource: "categories table include/exclude patterns + descendant inheritance",
    excludes: "pencils, notebooks, refills, cartridges, nibs, inks, ink bottles, markers, highlighters, stationery accessories, unrelated branded goods",
    doesNotUse: "brand assignment alone, product title keyword-only classification, hardcoded brand list",
  });
}
