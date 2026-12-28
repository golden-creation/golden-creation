function text(value) {
  return String(value ?? "").trim();
}

function categoryId(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

function categoryVisible(row) {
  const status = text(row.status);
  return !status || status.toLowerCase() === "active";
}

export function breadcrumbCategoryPath(category) {
  const slug = text(category?.slug);
  if (slug) return `/category/${encodeURIComponent(slug)}`;
  const id = categoryId(category?.id);
  return id ? `/writing-essentials?category=${id}` : "";
}

export function selectBreadcrumbCategoryId(primaryCategoryId, memberships = []) {
  const primary = categoryId(primaryCategoryId);
  if (primary) return primary;
  const rows = (Array.isArray(memberships) ? memberships : [])
    .map((row) => ({
      id: categoryId(row.id ?? row.category_id),
      primary: Boolean(row.is_primary || row.isPrimary),
    }))
    .filter((row) => row.id)
    .sort((left, right) => Number(right.primary) - Number(left.primary) || left.id - right.id);
  return rows[0]?.id || 0;
}

export function buildCategoryTrail(categories = [], leafId) {
  const byId = new Map((Array.isArray(categories) ? categories : []).map((row) => [categoryId(row.id), row]));
  const trail = [];
  const seen = new Set();
  let current = categoryId(leafId);
  while (current && byId.has(current) && !seen.has(current)) {
    seen.add(current);
    const row = byId.get(current);
    const name = text(row.name);
    if (name && categoryVisible(row)) {
      trail.unshift({
        id: current,
        name,
        slug: text(row.slug),
        path: breadcrumbCategoryPath({ id: current, slug: row.slug }),
      });
    }
    current = categoryId(row.parent_id);
  }
  return trail;
}

export function productBreadcrumbItems({ trail = [], productName, productPath }) {
  return [
    { name: "Home", path: "/" },
    ...trail.map((item) => ({ name: item.name, path: item.path })),
    { name: text(productName), path: productPath },
  ];
}

export async function loadProductCategoryTrail(query, { categoryId: primaryId, memberships = [] } = {}) {
  const leafId = selectBreadcrumbCategoryId(primaryId, memberships);
  if (!leafId) return [];
  const rows = [];
  const seen = new Set();
  let current = leafId;
  while (current && !seen.has(current) && seen.size < 32) {
    seen.add(current);
    const found = await query("SELECT * FROM categories WHERE id = ? LIMIT 1", [current]);
    const row = found?.[0];
    if (!row) break;
    rows.push(row);
    current = categoryId(row.parent_id);
  }
  return buildCategoryTrail(rows, leafId);
}
