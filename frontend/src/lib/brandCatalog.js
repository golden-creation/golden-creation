export function brandIdentity(brand) {
  if (brand?.id) return `id:${brand.id}`;
  if (brand?.slug) return `slug:${String(brand.slug).toLowerCase()}`;
  if (brand?.name) return `name:${String(brand.name).trim().toLowerCase()}`;
  return "";
}

export function appendUniqueBrands(existing = [], incoming = []) {
  const seen = new Set(existing.map(brandIdentity).filter(Boolean));
  const brands = existing.slice();
  let added = 0;

  for (const brand of incoming) {
    const key = brandIdentity(brand);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    brands.push(brand);
    added += 1;
  }

  return { brands, added };
}

export function hasAnotherBrandPage(pagination, loadedCount) {
  const total = Number(pagination?.total || 0);
  if (!Number.isFinite(total) || total <= 0) return false;
  return loadedCount < total;
}

export function compareBrandNames(left, right) {
  return String(left || "").localeCompare(String(right || ""), "en", {
    sensitivity: "base",
    numeric: true,
  });
}

export function brandsForMenu(brands = []) {
  const visible = appendUniqueBrands([], brands).brands.filter((brand) => {
    const status = String(brand.status || "Active").trim().toLowerCase();
    return status !== "inactive" && !brand.deleted_at;
  });

  return visible.sort((left, right) => compareBrandNames(left.name, right.name));
}

export function brandedPensBrandListingUrl(brand = {}) {
  const slug = String(brand.slug || "").trim();
  const name = String(brand.name || brand.title || "").trim();
  const token = slug || name;
  return token ? `/branded-pens?brands=${encodeURIComponent(token)}` : "/branded-pens";
}

export function brandMenuChildren(brands, { brandedPens = false } = {}) {
  const visible = brandsForMenu(brands);

  if (!visible.length) {
    return [
      {
        id: "no-brands",
        title: "No brands available",
        url: brandedPens ? "/branded-pens" : "/brands",
        children: [],
      },
    ];
  }

  return visible.map((brand) => ({
    id: `brand-${brand.id || brand.slug || brand.name}`,
    title: brand.name,
    type: "brand",
    reference_id: brand.id,
    slug: brand.slug || "",
    url: brandedPens
      ? brandedPensBrandListingUrl(brand)
      : brand.slug
        ? `/brand/${brand.slug}`
        : `/writing-essentials?brands=${encodeURIComponent(brand.name)}`,
    icon: brand.logo || "",
    product_count: Number(brand.product_count || brand.productCount || 0) || 0,
    expandable: false,
    children: [],
  }));
}

export function brandAlphabetKey(name = "") {
  const letter = String(name || "")
    .trim()
    .charAt(0)
    .toUpperCase();
  return /[A-Z]/.test(letter) ? letter : "#";
}

export function groupBrandsByAlphabet(brands = []) {
  const groups = [];
  const index = new Map();
  for (const brand of brands) {
    const key = brandAlphabetKey(brand.title || brand.name);
    if (!index.has(key)) {
      const group = { letter: key, brands: [] };
      index.set(key, group);
      groups.push(group);
    }
    index.get(key).brands.push(brand);
  }
  return groups;
}

export function brandCategoryListingUrl(brandSlug, categoryId) {
  const slug = String(brandSlug || "").trim();
  const id = Number(categoryId);
  if (!slug) return "/brands";
  if (!id) return `/brand/${slug}`;
  return `/brand/${slug}?category=${id}`;
}
