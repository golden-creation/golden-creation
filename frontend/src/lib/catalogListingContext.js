/**
 * STEP 41-B — landing context for brand/category catalog pages.
 * Clear All restores the landing URL; additional filters stay in query params.
 */

export function resolveCatalogLanding(pathname = "", searchParams, categories = []) {
  const path = String(pathname || "").replace(/\/$/, "") || "/";
  const brandMatch = path.match(/^\/brand\/([^/]+)$/i);
  if (brandMatch) {
    const brandSlug = decodeURIComponent(brandMatch[1]);
    const multiCategoriesRaw = searchParams?.get?.("categories") || searchParams?.get?.("categoryIds");
    const landingCategoryIds = String(multiCategoriesRaw || "")
      .split(",")
      .map((part) => Number(String(part).trim()))
      .filter((id) => Number.isInteger(id) && id > 0);
    return {
      kind: "brand",
      brandSlug,
      categoryId: landingCategoryIds[0] || null,
      categorySlug: null,
      basePath: `/brand/${brandSlug}`,
      landingCategoryIds,
    };
  }

  const categoryMatch = path.match(/^\/category\/([^/]+)$/i);
  if (categoryMatch) {
    const categorySlug = decodeURIComponent(categoryMatch[1]);
    const category = categories.find((row) => row.slug === categorySlug);
    return {
      kind: "category",
      brandSlug: null,
      categoryId: category ? Number(category.id) : null,
      categorySlug,
      basePath: `/category/${categorySlug}`,
    };
  }

  if (path.endsWith("/branded-pens") || path === "/branded-pens") {
    return {
      kind: "branded-pens",
      brandSlug: null,
      categoryId: null,
      categorySlug: null,
      basePath: "/branded-pens",
    };
  }

  const multiCategoriesRaw = searchParams?.get?.("categories") || searchParams?.get?.("categoryIds");
  if (multiCategoriesRaw && path.includes("writing-essentials")) {
    const landingCategoryIds = String(multiCategoriesRaw)
      .split(",")
      .map((part) => Number(String(part).trim()))
      .filter((id) => Number.isInteger(id) && id > 0);
    if (landingCategoryIds.length) {
      return {
        kind: "category-group",
        brandSlug: null,
        categoryId: landingCategoryIds[0],
        categorySlug: null,
        basePath: "/writing-essentials",
        landingCategoryParam: landingCategoryIds[0],
        landingCategoryIds,
      };
    }
  }

  const categoryParam = Number(searchParams?.get?.("category"));
  if (Number.isFinite(categoryParam) && categoryParam > 0 && path.includes("writing-essentials")) {
    return {
      kind: "category",
      brandSlug: null,
      categoryId: categoryParam,
      categorySlug: categories.find((row) => Number(row.id) === categoryParam)?.slug || null,
      basePath: "/writing-essentials",
      landingCategoryParam: categoryParam,
      landingCategoryIds: [categoryParam],
    };
  }

  return {
    kind: "catalog",
    brandSlug: null,
    categoryId: null,
    categorySlug: null,
    basePath: path.includes("all-products") ? "/all-products" : "/writing-essentials",
  };
}

export function clearAllPreservesLanding(landing, brandedPensMode = false) {
  if (landing?.kind === "brand" && landing.brandSlug) {
    const ids = Array.isArray(landing.landingCategoryIds) ? landing.landingCategoryIds : [];
    if (ids.length) return `${landing.basePath}?categories=${ids.join(",")}`;
    return landing.basePath;
  }
  if (landing?.kind === "category") {
    if (landing.categorySlug) return `/category/${landing.categorySlug}`;
    if (landing.landingCategoryParam) {
      return `/writing-essentials?category=${landing.landingCategoryParam}`;
    }
  }
  if (landing?.kind === "category-group" && Array.isArray(landing.landingCategoryIds) && landing.landingCategoryIds.length) {
    return `/writing-essentials?categories=${landing.landingCategoryIds.join(",")}`;
  }
  if (landing?.kind === "branded-pens" || brandedPensMode) return "/branded-pens";
  return landing?.basePath || "/writing-essentials";
}

/** Extra filters beyond the landing brand/category context. */
export function variantQueryKey(optionName = "") {
  const key = String(optionName || "").trim().toLowerCase();
  if (key === "colour" || key === "color") return "color";
  if (key === "pack size") return "pack_size";
  if (key === "size" || key === "material" || key === "pack") return key;
  return "";
}

export function variantFiltersFromSearchParams(searchParams) {
  const selected = {};
  const named = [
    ["Color", "color"],
    ["Size", "size"],
    ["Material", "material"],
    ["Pack", "pack"],
    ["Pack Size", "pack_size"],
  ];
  for (const [optionName, queryKey] of named) {
    const values = String(searchParams.get(queryKey) || "")
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean);
    if (values.length) selected[optionName] = values;
  }

  const encoded = String(searchParams.get("options") || "").trim();
  if (encoded) {
    for (const part of encoded.split(";")) {
      const [rawName, rawValues] = part.split(":");
      const optionName = String(rawName || "").trim();
      const values = String(rawValues || "")
        .split(",")
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean);
      if (optionName && values.length) selected[optionName] = values;
    }
  }
  return selected;
}

export function variantFiltersToQuery(selected = {}) {
  const query = {};
  const extra = [];
  for (const [optionName, values] of Object.entries(selected)) {
    if (!values?.length) continue;
    const queryKey = variantQueryKey(optionName);
    if (queryKey) query[queryKey] = values.join(",");
    else extra.push(`${optionName}:${values.join(",")}`);
  }
  if (extra.length) query.options = extra.join(";");
  return query;
}

export function countClearableFilters({
  landing,
  selectedCategory,
  selectedBrands = [],
  selectedTags = [],
  selectedVariantFilters = {},
  selectedRatings = [],
  selectedPriceRange = "",
  selectedAvailability = "",
  searchTerm = "",
}) {
  const landingBrand = landing?.kind === "brand" ? landing.brandSlug : null;
  const landingCategoryId =
    landing?.kind === "category" || landing?.kind === "category-group"
      ? Number(landing.categoryId || landing.landingCategoryParam)
      : null;
  const landingCategoryIds = Array.isArray(landing?.landingCategoryIds)
    ? landing.landingCategoryIds.map(Number)
    : landingCategoryId
      ? [landingCategoryId]
      : [];

  const brandExtras = selectedBrands.filter((slug) => slug && slug !== landingBrand);
  const categoryIsExtra =
    selectedCategory != null &&
    !(
      landingCategoryIds.length &&
      (landing?.kind === "category-group"
        ? landingCategoryIds.includes(Number(selectedCategory))
        : Number(selectedCategory) === landingCategoryId)
    );

  return (
    (categoryIsExtra ? 1 : 0) +
    brandExtras.length +
    selectedTags.length +
    Object.values(selectedVariantFilters).reduce((sum, values) => sum + (values?.length || 0), 0) +
    selectedRatings.length +
    (selectedPriceRange ? 1 : 0) +
    (selectedAvailability ? 1 : 0) +
    (searchTerm ? 1 : 0)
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
  const ids = [...new Set((sourceIds || []).map(Number).filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return "";
  if (ids.length === 1) {
    const category = categories.find((row) => Number(row.id) === ids[0]) || { id: ids[0] };
    return categoryListingUrl(category);
  }
  return `/writing-essentials?categories=${ids.join(",")}`;
}

/**
 * Storefront navbar dropdowns are brand-only. Category menus open listings directly.
 */
export function usesCategoryMegaMenu() {
  return false;
}

/** Categories with matching products (count > 0), preserving hierarchy order. */
export function categoriesWithFacetCounts(categories = [], facetCategories = [], options = {}) {
  const counts = new Map(
    (facetCategories || [])
      .map((row) => [Number(row.id), Number(row.product_count ?? row.count ?? 0) || 0])
      .filter(([id, count]) => id > 0 && count > 0)
  );

  const byId = new Map(categories.map((row) => [Number(row.id), row]));
  const landingRootIds = [
    ...new Set(
      [
        ...(Array.isArray(options.landingCategoryIds) ? options.landingCategoryIds : []),
        options.landingCategoryId,
      ]
        .map(Number)
        .filter((id) => Number.isInteger(id) && id > 0)
    ),
  ];

  const isDescendantOf = (id, rootId) => {
    if (!rootId) return true;
    let current = Number(id);
    const seen = new Set();
    while (current && !seen.has(current)) {
      if (current === rootId) return true;
      seen.add(current);
      current = Number(byId.get(current)?.parent_id || byId.get(current)?.parentId || 0);
    }
    return false;
  };

  const inLandingScope = (id) => {
    if (!landingRootIds.length) return true;
    return landingRootIds.some((rootId) => isDescendantOf(id, rootId));
  };

  const withCounts = categories
    .map((category) => {
      const id = Number(category.id);
      const count = counts.get(id) || 0;
      return {
        ...category,
        product_count: count,
        productCount: count,
      };
    })
    .filter((category) => {
      const id = Number(category.id);
      if (!(counts.get(id) > 0)) return false;
      if (landingRootIds.includes(id)) return options.includeLandingRoot === true;
      if (landingRootIds.length) return inLandingScope(id);
      return true;
    })
    .sort((left, right) =>
      String(left.name || "").localeCompare(String(right.name || ""), "en", {
        sensitivity: "base",
        numeric: true,
      })
    );

  return withCounts;
}

export function brandsWithFacetCounts(facetBrands = []) {
  return (facetBrands || [])
    .map((brand) => ({
      name: brand.name,
      slug: brand.slug,
      count: Number(brand.product_count ?? brand.count ?? 0) || 0,
      logo: brand.logo,
      id: brand.id,
    }))
    .filter((brand) => brand.slug && brand.count > 0)
    .sort((left, right) =>
      left.name.localeCompare(right.name, "en", { sensitivity: "base", numeric: true })
    );
}
