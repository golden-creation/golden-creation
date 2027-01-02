import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Footer from "../components/Footer";
import Navbar from "../components/Navbar";
import dashboard from "../assets/dashboard.png";
import menu from "../assets/menu.png";
import down from "../assets/down-arrow.png";
import star from "../assets/star.png";
import leftIcon from "../assets/left.png";
import chevron from "../assets/chevron.png";
import { PRODUCT_IMAGE_PLACEHOLDER } from "../lib/productImages";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import PriceOffer from "../components/PriceOffer";
import { getBrands, getCategories, getProducts, getVariantFilters, productPath } from "../lib/api";
import { resolveBrandedPenCategoryMap } from "../lib/brandedPens";
import {
  brandsWithFacetCounts,
  categoriesWithFacetCounts,
  clearAllPreservesLanding,
  countClearableFilters,
  resolveCatalogLanding,
  variantFiltersFromSearchParams,
  variantFiltersToQuery,
} from "../lib/catalogListingContext";
import ProductRating from "../components/ProductRating";
import ProductRequestActions from "../components/ProductRequestActions";
import { ProductGridSkeleton } from "../components/Skeleton";

const ratingOptions = [4, 3, 2];
const priceRanges = [
  { label: "Under ₹500", min: 0, max: 500 },
  { label: "₹500 - ₹1,500", min: 500, max: 1500 },
  { label: "₹1,500 - ₹3,000", min: 1500, max: 3000 },
  { label: "Above ₹3,000", min: 3000, max: Infinity },
];

function WritingEssentials() {
  const [products, setProducts] = useState([]);
  const [categories, setCategories] = useState([]);
  const [brands, setBrands] = useState([]);
  const [variantFilters, setVariantFilters] = useState([]);
  const [ratedProductCount, setRatedProductCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [page, setPage] = useState(1);
  const [activeIcon, setActiveIcon] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [viewMode, setViewMode] = useState("grid");
  const [sortBy, setSortBy] = useState("featured");
  const [selectedCategory, setSelectedCategory] = useState(null);
  const [selectedBrands, setSelectedBrands] = useState([]);
  const [selectedTags, setSelectedTags] = useState([]);
  const [selectedVariantFilters, setSelectedVariantFilters] = useState({});
  const [selectedRatings, setSelectedRatings] = useState([]);
  const [selectedPriceRange, setSelectedPriceRange] = useState("");
  const [selectedAvailability, setSelectedAvailability] = useState("");
  const [error, setError] = useState("");
  const [listMeta, setListMeta] = useState({ total: 0, page: 1, limit: 9, totalPages: 1 });
  const [facets, setFacets] = useState({ categories: [], brands: [] });
  const [searchParams] = useSearchParams();
  const { slug: routeSlug } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const productRequestSeq = useRef(0);
  const itemsPerPage = 9;

  const pathNormalized = String(location.pathname || "").replace(/\/$/, "") || "/";
  const isBrandPath = /^\/brand\//i.test(pathNormalized);
  const isCategoryPath = /^\/category\//i.test(pathNormalized);
  const categorySlug = isCategoryPath ? routeSlug : null;
  const brandLandingSlug = isBrandPath ? routeSlug : null;
  const categorySlugUnresolved =
    Boolean(categorySlug) &&
    categories.length > 0 &&
    !categories.some((category) => category.slug === categorySlug);

  const searchTerm = (searchParams.get("q") || "").trim().toLowerCase();
  const brandedPensMode =
    searchParams.get("view") === "branded-pens" ||
    routeSlug === "branded-pens" ||
    pathNormalized.endsWith("/branded-pens");
  const landing = useMemo(
    () => resolveCatalogLanding(location.pathname, searchParams, categories),
    [location.pathname, searchParams, categories]
  );
  const getProductBrand = useCallback(
    (product) => product.brandName || product.brand || "Golden Creation",
    []
  );

  const landingCategoryIds = useMemo(() => {
    if (Array.isArray(landing?.landingCategoryIds) && landing.landingCategoryIds.length) {
      return landing.landingCategoryIds.map(Number).filter((id) => id > 0);
    }
    return [];
  }, [landing]);

  useEffect(() => {
    const categoryParam = searchParams.get("category");
    const categoryFromQuery = Number(categoryParam);
    const categoryFromSlug = categories.find((category) => category.slug === categorySlug)?.id;
    const landingCategoryId =
      landing.kind === "category" || landing.kind === "category-group"
        ? Number(landing.categoryId || landing.landingCategoryParam)
        : null;
    // Multi-root Browse All and scoped brand landings keep selectedCategory null so API uses categories= union.
    if (
      (landing.kind === "category-group" || (landing.kind === "brand" && landingCategoryIds.length)) &&
      !categoryParam &&
      !categorySlug
    ) {
      setSelectedCategory(null);
    } else {
      setSelectedCategory(
        categorySlug && categoryFromSlug
          ? categoryFromSlug
          : categoryParam && !Number.isNaN(categoryFromQuery)
          ? categoryFromQuery
          : landingCategoryId || null
      );
    }

    const brandsFromQuery = (searchParams.get("brands") || "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
    if (brandLandingSlug) {
      const merged = brandsFromQuery.includes(brandLandingSlug)
        ? brandsFromQuery
        : [brandLandingSlug, ...brandsFromQuery];
      setSelectedBrands(merged);
    } else {
      setSelectedBrands(brandsFromQuery);
    }
    setSelectedTags(
      (searchParams.get("tags") || "")
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean)
    );
    setSelectedVariantFilters(variantFiltersFromSearchParams(searchParams));
    setSelectedRatings(
      String(searchParams.get("rating") || "")
        .split(",")
        .map((item) => Number(item))
        .filter((item) => item >= 2 && item <= 5)
    );
    setSelectedAvailability(String(searchParams.get("availability") || "").trim());
    setPage(1);
  }, [searchParams, categorySlug, categories, brandLandingSlug, landing, landingCategoryIds]);

  useEffect(() => {
    let isMounted = true;

    async function loadShell() {
      try {
        const [apiCategories, apiBrands] = await Promise.all([
          getCategories(),
          getBrands({ sort: "name" }),
        ]);
        if (!isMounted) return;
        setCategories(apiCategories);
        setBrands(apiBrands);
      } catch (loadError) {
        if (isMounted) setError(loadError.message || "Unable to load catalog filters.");
      }
    }

    loadShell();
    return () => {
      isMounted = false;
    };
  }, []);

  const selectedPrice = priceRanges.find((range) => range.label === selectedPriceRange);

  useEffect(() => {
    let isMounted = true;
    const seq = ++productRequestSeq.current;

    async function loadProducts() {
      try {
        setLoading(true);
        // STEP 41-B2 — invalid /category/:slug must not load the unscoped catalog.
        if (categorySlugUnresolved) {
          setProducts([]);
          setListMeta({ total: 0, page: 1, limit: itemsPerPage, totalPages: 1 });
          setFacets({ categories: [], brands: [] });
          setError("This category is unavailable or inactive. No products to show.");
          setLoading(false);
          return;
        }
        const priceMax =
          selectedPrice && Number.isFinite(selectedPrice.max) ? selectedPrice.max : undefined;
        const response = await getProducts({
          ...(brandedPensMode ? { view: "branded-pens" } : { paginate: true }),
          withMeta: true,
          page,
          limit: itemsPerPage,
          brands: selectedBrands,
          category: selectedCategory || undefined,
          categories:
            !selectedCategory && landingCategoryIds.length
              ? landingCategoryIds
              : undefined,
          q: searchTerm || undefined,
          sort: sortBy === "featured" ? "featured" : sortBy,
          price_min: selectedPrice ? selectedPrice.min : undefined,
          price_max: priceMax,
          availability: selectedAvailability || undefined,
          tags: selectedTags,
          ...variantFiltersToQuery(selectedVariantFilters),
          rating: selectedRatings.length ? Math.max(...selectedRatings) : undefined,
        });
        if (!isMounted || seq !== productRequestSeq.current) return;
        const apiProducts = Array.isArray(response) ? response : response.products || [];
        setProducts(
          apiProducts.map((product) => ({
            ...product,
            img: product.imageUrl || PRODUCT_IMAGE_PLACEHOLDER,
          }))
        );
        setListMeta(
          response?.pagination || {
            total: apiProducts.length,
            page,
            limit: itemsPerPage,
            totalPages: Math.max(1, Math.ceil(apiProducts.length / itemsPerPage) || 1),
          }
        );
        setFacets(response?.facets || { categories: [], brands: [] });
        setError("");
      } catch (loadError) {
        if (isMounted && seq === productRequestSeq.current) {
          setError(loadError.message || "Unable to load products.");
        }
      } finally {
        if (isMounted && seq === productRequestSeq.current) {
          setLoading(false);
        }
      }
    }

    loadProducts();
    return () => {
      isMounted = false;
    };
  }, [
    brandedPensMode,
    page,
    selectedBrands,
    selectedCategory,
    landingCategoryIds,
    selectedTags,
    searchTerm,
    sortBy,
    selectedPriceRange,
    selectedAvailability,
    selectedPrice,
    selectedVariantFilters,
    selectedRatings,
    categorySlugUnresolved,
  ]);

  const brandedPenCategoryMap = useMemo(
    () => resolveBrandedPenCategoryMap(categories),
    [categories]
  );

  const catalogProducts = products;

  useEffect(() => {
    let isMounted = true;
    if (categorySlugUnresolved) {
      setVariantFilters([]);
      setRatedProductCount(0);
      return undefined;
    }

    getVariantFilters({
      ...(brandedPensMode ? { view: "branded-pens" } : {}),
      brands: selectedBrands,
      category: selectedCategory || undefined,
      categories:
        !selectedCategory && landingCategoryIds.length > 1
          ? landingCategoryIds
          : undefined,
      q: searchTerm || undefined,
      price_min: selectedPrice ? selectedPrice.min : undefined,
      price_max: selectedPrice && Number.isFinite(selectedPrice.max) ? selectedPrice.max : undefined,
      availability: selectedAvailability || undefined,
      tags: selectedTags,
      ...variantFiltersToQuery(selectedVariantFilters),
      rating: selectedRatings.length ? Math.max(...selectedRatings) : undefined,
    })
      .then((payload) => {
        if (!isMounted) return;
        setVariantFilters(payload.filters || []);
        setRatedProductCount(Number(payload.ratedProductCount || 0));
      })
      .catch(() => {
        if (!isMounted) return;
        setVariantFilters([]);
        setRatedProductCount(0);
      });

    return () => {
      isMounted = false;
    };
  }, [
    brandedPensMode,
    selectedBrands,
    selectedCategory,
    landingCategoryIds,
    selectedTags,
    searchTerm,
    selectedPrice,
    selectedAvailability,
    selectedVariantFilters,
    selectedRatings,
    categorySlugUnresolved,
  ]);

  const iconStyle = (name) =>
    `w-4 cursor-pointer transition transform ${
      activeIcon === name ? "scale-125 opacity-70" : "hover:scale-110"
    }`;

  const availableBrands = useMemo(() => {
    if (landing.kind === "brand" && landing.brandSlug) {
      const self =
        brands.find((brand) => brand.slug === landing.brandSlug) ||
        facets.brands?.find((brand) => brand.slug === landing.brandSlug);
      return [
        {
          name: self?.name || landing.brandSlug.replace(/-/g, " "),
          slug: landing.brandSlug,
          count: Number(listMeta.total || self?.product_count || self?.productCount || 0) || 0,
          logo: self?.logo,
        },
      ];
    }
    const fromFacets = brandsWithFacetCounts(facets.brands);
    if (fromFacets.length) return fromFacets;
    return brands
      .map((brand) => ({
        name: brand.name,
        slug: brand.slug,
        count: Number(brand.product_count || brand.productCount || 0) || 0,
        logo: brand.logo,
      }))
      .filter((brand) => brand.slug && (brandedPensMode || brand.count > 0))
      .sort((left, right) => left.name.localeCompare(right.name, "en", { sensitivity: "base" }));
  }, [brandedPensMode, brands, facets.brands, landing, listMeta.total]);

  const availableCategories = useMemo(() => {
    const source = brandedPensMode
      ? categories.filter((category) =>
          brandedPenCategoryMap.eligibleCategoryIds.includes(Number(category.id))
        )
      : categories;
    const landingCategoryIdsForSidebar =
      landing.kind === "category" || landing.kind === "category-group"
        ? (landing.landingCategoryIds && landing.landingCategoryIds.length
            ? landing.landingCategoryIds
            : [landing.categoryId || landing.landingCategoryParam]
          ).map(Number).filter((id) => id > 0)
        : [];
    const scoped = categoriesWithFacetCounts(source, facets.categories, {
      landingCategoryIds: landingCategoryIdsForSidebar,
      includeLandingRoot: false,
    });
    const mustScope =
      landing.kind === "brand" ||
      landing.kind === "category" ||
      landing.kind === "category-group" ||
      selectedBrands.length > 0 ||
      selectedCategory != null;
    if (mustScope) return scoped;
    if (scoped.length) return scoped;
    return source.map((category) => ({
      ...category,
      product_count: 0,
      productCount: 0,
    }));
  }, [
    brandedPensMode,
    brandedPenCategoryMap,
    categories,
    facets.categories,
    landing,
    selectedBrands.length,
    selectedCategory,
  ]);

  const filteredProducts = catalogProducts;
  const totalMatching = Number(listMeta.total) || filteredProducts.length;
  const totalPages = Math.max(
    1,
    Number(listMeta.totalPages) || Math.ceil(totalMatching / itemsPerPage) || 1
  );
  const currentPage = Math.min(page, totalPages);
  const pagedProducts = filteredProducts;

  const handleClear = () => {
    setSelectedTags([]);
    setSelectedVariantFilters({});
    setSelectedRatings([]);
    setSelectedPriceRange("");
    setSelectedAvailability("");
    setSortBy("featured");
    setPage(1);
    setActiveIcon("clear");
    setTimeout(() => setActiveIcon(""), 200);
    if (landing.kind === "brand" && landing.brandSlug) {
      setSelectedBrands([landing.brandSlug]);
      setSelectedCategory(null);
    } else if (landing.kind === "category") {
      setSelectedBrands([]);
      setSelectedCategory(landing.categoryId || landing.landingCategoryParam || null);
    } else if (landing.kind === "category-group") {
      setSelectedBrands([]);
      setSelectedCategory(null);
    } else {
      setSelectedCategory(null);
      setSelectedBrands([]);
    }
    navigate(clearAllPreservesLanding(landing, brandedPensMode));
  };

  const listingBasePath =
    landing.kind === "brand"
      ? landing.basePath
      : landing.kind === "category" && landing.categorySlug
      ? `/category/${landing.categorySlug}`
      : brandedPensMode
      ? "/branded-pens"
      : landing.basePath || "/writing-essentials";

  const updateListingParams = (mutator) => {
    const nextParams = new URLSearchParams(searchParams);
    if (brandedPensMode) nextParams.set("view", "branded-pens");
    mutator(nextParams);
    if (landing.kind === "category" && selectedCategory && !nextParams.get("category")) {
      nextParams.set("category", String(selectedCategory));
    }
    const query = nextParams.toString();
    navigate(`${listingBasePath}${query ? `?${query}` : ""}`);
  };

  const toggleBrand = (brandSlug) => {
    if (landing.kind === "brand" && brandSlug === landing.brandSlug) {
      return;
    }
    const nextBrands = selectedBrands.includes(brandSlug)
      ? selectedBrands.filter((item) => item !== brandSlug)
      : [...selectedBrands, brandSlug];
    const nextParams = new URLSearchParams(searchParams);
    if (brandedPensMode) nextParams.set("view", "branded-pens");
    if (landing.kind === "brand") {
      const extras = nextBrands.filter((slug) => slug !== landing.brandSlug);
      if (extras.length) nextParams.set("brands", extras.join(","));
      else nextParams.delete("brands");
    } else if (nextBrands.length) {
      nextParams.set("brands", nextBrands.join(","));
    } else {
      nextParams.delete("brands");
    }
    if (landing.kind === "category" && selectedCategory) {
      nextParams.set("category", String(selectedCategory));
    }
    const query = nextParams.toString();
    navigate(`${listingBasePath}${query ? `?${query}` : ""}`);
    setSelectedBrands(nextBrands);
    setPage(1);
  };

  const categoryHref = (category) => {
    const nextParams = new URLSearchParams();
    if (brandedPensMode) {
      nextParams.set("view", "branded-pens");
      nextParams.set("category", String(category.id));
      return `/branded-pens?${nextParams.toString()}`;
    }
    if (landing.kind === "brand" && landing.brandSlug) {
      if (landingCategoryIds.length) nextParams.set("categories", landingCategoryIds.join(","));
      nextParams.set("category", String(category.id));
      return `${landing.basePath}?${nextParams.toString()}`;
    }
    if (landing.kind === "category" && landing.categorySlug) {
      nextParams.set("category", String(category.id));
      const brands = selectedBrands.filter(Boolean);
      if (brands.length) nextParams.set("brands", brands.join(","));
      // Stay on parent category path when drilling into a child via query.
      return `${listingBasePath}?${nextParams.toString()}`;
    }
    return category?.slug
      ? `/category/${category.slug}`
      : `/writing-essentials?category=${category.id}`;
  };

  const toggleRating = (rating) => {
    const nextRatings = selectedRatings.includes(rating)
      ? selectedRatings.filter((item) => item !== rating)
      : [...selectedRatings, rating];
    updateListingParams((nextParams) => {
      if (nextRatings.length) nextParams.set("rating", String(Math.max(...nextRatings)));
      else nextParams.delete("rating");
    });
    setSelectedRatings(nextRatings);
    setPage(1);
  };

  const toggleVariantFilter = (optionName, value) => {
    const normalizedValue = String(value).toLowerCase();
    const currentValues = selectedVariantFilters[optionName] || [];
    const nextValues = currentValues.includes(normalizedValue)
      ? currentValues.filter((item) => item !== normalizedValue)
      : [...currentValues, normalizedValue];
    const nextSelected = {
      ...selectedVariantFilters,
      [optionName]: nextValues,
    };
    const query = variantFiltersToQuery(nextSelected);
    updateListingParams((nextParams) => {
      ["color", "size", "material", "pack", "pack_size", "options"].forEach((key) => nextParams.delete(key));
      Object.entries(query).forEach(([key, queryValue]) => nextParams.set(key, queryValue));
    });
    setSelectedVariantFilters(nextSelected);
    setPage(1);
  };

  const activeFilterCount = countClearableFilters({
    landing,
    selectedCategory,
    selectedBrands,
    selectedTags,
    selectedVariantFilters,
    selectedRatings,
    selectedPriceRange,
    selectedAvailability,
    searchTerm,
  });
  const selectedCategoryName =
    categories.find((category) => Number(category.id) === Number(selectedCategory))?.name || "";
  const landingCategoryName =
    categories.find((category) => Number(category.id) === Number(landing.categoryId || landing.landingCategoryParam))?.name ||
    "";
  const landingGroupTitle = (landing.landingCategoryIds || [])
    .map((id) => categories.find((category) => Number(category.id) === Number(id))?.name)
    .filter(Boolean)
    .join(", ");
  const landingBrandName =
    brands.find((brand) => brand.slug === brandLandingSlug)?.name ||
    availableBrands.find((brand) => brand.slug === brandLandingSlug)?.name ||
    (brandLandingSlug || "").replace(/-/g, " ");
  const selectedBrandNames = selectedBrands
    .map((slug) => availableBrands.find((brand) => brand.slug === slug)?.name || brands.find((brand) => brand.slug === slug)?.name || slug)
    .filter(Boolean);
  const catalogTitle = landing.kind === "brand" && landingBrandName
    ? selectedCategoryName
      ? `${landingBrandName} · ${selectedCategoryName}`
      : landingBrandName
    : selectedCategoryName
    ? selectedCategoryName
    : landing.kind === "category" && landingCategoryName
    ? landingCategoryName
    : landing.kind === "category-group" && landingGroupTitle
    ? landingGroupTitle
    : selectedTags.length
    ? selectedTags.map((tag) => tag.replace(/-/g, " ")).join(", ")
    : selectedBrandNames.length
    ? selectedBrandNames.join(", ")
    : searchTerm
    ? `Search results for "${searchParams.get("q") || ""}"`
    : brandedPensMode
    ? "Branded Pens"
    : "All Products";
  useEffect(() => {
    document.title = `${catalogTitle} | Golden Creation`;
  }, [catalogTitle]);
  const breadcrumbParts = [
    { label: "Home", href: "/" },
    landing.kind === "brand"
      ? { label: "Brands", href: "/brands" }
      : { label: "All Products", href: "/writing-essentials" },
    landing.kind === "brand" && landingBrandName
      ? { label: landingBrandName, href: landing.basePath }
      : null,
    selectedCategoryName
      ? { label: selectedCategoryName, href: null }
      : null,
  ].filter(Boolean);

  return (
    <>
      <div className="min-h-screen overflow-x-hidden bg-white">
        <Navbar />
        <div className="w-full border-b bg-white px-4 py-6 md:px-6 md:py-8">
          <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
            <div>
              <nav className="mb-2 flex flex-wrap items-center gap-1 text-xs text-gray-500" aria-label="Breadcrumb">
                {breadcrumbParts.map((part, index) => (
                  <span key={`${part.label}-${index}`} className="flex items-center gap-1">
                    {index > 0 && <span aria-hidden="true">/</span>}
                    {part.href ? (
                      <button type="button" onClick={() => navigate(part.href)} className="hover:text-[#1B332F]">
                        {part.label}
                      </button>
                    ) : (
                      <span className="font-medium text-gray-700">{part.label}</span>
                    )}
                  </span>
                ))}
              </nav>
              <p className="text-xs font-semibold uppercase tracking-wide text-[#1B332F]">
                {landing.kind === "brand" ? "Brand store" : "Shop the catalog"}
              </p>
              <h1 className="mt-1 text-xl font-semibold capitalize md:text-3xl">
                {catalogTitle}
              </h1>
              <p className="mt-2 max-w-3xl text-xs text-gray-600 md:text-sm">
                {brandedPensMode
                  ? "Active branded pens only — fountain, ballpoint, rollerball, gel and related pen categories, drawn from catalog brand and category relationships."
                  : landing.kind === "brand"
                  ? `Active ${landingBrandName} products only. Category filters show counts for this brand.`
                  : "Explore pens, notebooks, office supplies, art materials, and premium tools for every study, work, and creative routine."}
              </p>
            </div>
            <button
              onClick={() => setShowFilters(!showFilters)}
              className="flex w-full items-center justify-center gap-2 rounded bg-[#1B332F] px-4 py-2 text-sm text-white md:hidden"
            >
              {showFilters ? "Hide Filters" : "Show Filters"}
              {activeFilterCount > 0 && (
                <span className="rounded-full bg-white px-2 py-0.5 text-xs text-[#1B332F]">
                  {activeFilterCount}
                </span>
              )}
            </button>
          </div>
        </div>

        {error && (
          <div className="mx-4 mt-4 rounded-lg border border-[#1B332F] bg-[#93C57287] px-4 py-3 text-sm text-[#1B332F] md:mx-6">
            {error}
          </div>
        )}

        <div className="flex flex-col md:flex-row">
          {showFilters && (
            <button
              type="button"
              aria-label="Close filters"
              onClick={() => setShowFilters(false)}
              className="fixed inset-0 z-[990] bg-black/30 md:hidden"
            />
          )}
          <aside
            className={`fixed inset-x-0 bottom-[var(--announcement-offset)] z-[1000] max-h-[86vh] w-full overflow-y-auto rounded-t-3xl border-r bg-white px-4 py-5 shadow-2xl transition-transform duration-200 md:sticky md:bottom-auto md:top-[72px] md:z-auto md:block md:h-[calc(100vh-72px)] md:w-72 md:translate-y-0 md:rounded-none md:shadow-none md:px-6 md:visible md:pointer-events-auto ${
              showFilters ? "block visible translate-y-0" : "hidden pointer-events-none translate-y-full md:block md:translate-y-0"
            }`}
          >
            <div className="mb-4 flex items-center justify-between border-b pb-3">
              <div className="flex items-center gap-2">
                <img
                  src={dashboard}
                  onClick={() => setActiveIcon("dashboard")}
                  className={iconStyle("dashboard")}
                />
                <h2 className="text-sm font-semibold">Filters</h2>
              </div>
              <button
                onClick={handleClear}
                disabled={activeFilterCount === 0 && sortBy === "featured"}
                className={`text-xs disabled:text-gray-300 ${
                  activeIcon === "clear" ? "text-gray-400" : "hover:text-[#1B332F]"
                }`}
              >
                Clear All
              </button>
            </div>

            <div className="mb-6 border-b pb-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold">{brandedPensMode ? "Pen type" : "Categories"}</h3>
                <img
                  src={down}
                  onClick={() => setActiveIcon("cat")}
                  className={iconStyle("cat")}
                />
              </div>
              {availableCategories.map((category) => {
                const depth = (() => {
                  let level = 0;
                  let parentId = Number(category.parent_id || category.parentId || 0);
                  const seen = new Set();
                  while (parentId && !seen.has(parentId) && level < 4) {
                    seen.add(parentId);
                    const parent = categories.find((row) => Number(row.id) === parentId);
                    if (!parent) break;
                    level += 1;
                    parentId = Number(parent.parent_id || parent.parentId || 0);
                  }
                  return level;
                })();
                return (
                  <label
                    key={category.id}
                    className="mb-2 flex justify-between text-sm"
                    style={{ paddingLeft: depth ? `${depth * 12}px` : undefined }}
                  >
                    <div className="flex gap-2">
                      <input
                        type="radio"
                        name="category"
                        className="accent-[#1B332F]"
                        checked={Number(selectedCategory) === Number(category.id)}
                        onChange={() => {
                          setSelectedCategory(category.id);
                          setPage(1);
                          navigate(categoryHref(category));
                        }}
                      />
                      {category.name}
                    </div>
                    <span className="text-xs text-gray-400">
                      ({Number(category.product_count || category.productCount || 0)})
                    </span>
                  </label>
                );
              })}
              <label className="mt-2 flex justify-between text-sm">
                <div className="flex gap-2">
                  <input
                    type="radio"
                    name="category"
                    className="accent-[#1B332F]"
                    checked={
                      landing.kind === "category"
                        ? Number(selectedCategory) === Number(landing.categoryId || landing.landingCategoryParam)
                        : selectedCategory == null
                    }
                    onChange={() => {
                      setPage(1);
                      if (landing.kind === "brand") {
                        setSelectedCategory(null);
                        navigate(landing.basePath);
                        return;
                      }
                      if (landing.kind === "category") {
                        setSelectedCategory(landing.categoryId || landing.landingCategoryParam || null);
                        navigate(clearAllPreservesLanding(landing, brandedPensMode));
                        return;
                      }
                      setSelectedCategory(null);
                      navigate(brandedPensMode ? "/branded-pens" : "/writing-essentials");
                    }}
                  />
                  {brandedPensMode
                    ? "All pen types"
                    : landing.kind === "brand"
                    ? `All ${landingBrandName || "brand"} categories`
                    : landing.kind === "category"
                    ? `All ${selectedCategoryName || "in category"}`
                    : "All Categories"}
                </div>
                <span className="text-xs text-gray-400">({totalMatching})</span>
              </label>
            </div>

            <div className="mb-6 border-b pb-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold">Availability</h3>
                <img
                  src={down}
                  onClick={() => setActiveIcon("availability")}
                  className={iconStyle("availability")}
                />
              </div>
              {[
                { label: "In stock", value: "in-stock" },
                { label: "Out of stock", value: "out-of-stock" },
              ].map((option) => (
                <label key={option.value} className="mb-2 flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="availability"
                    className="accent-[#1B332F]"
                    checked={selectedAvailability === option.value}
                    onChange={() => {
                      setSelectedAvailability(option.value);
                      setPage(1);
                      updateListingParams((nextParams) => {
                        nextParams.set("availability", option.value);
                      });
                    }}
                  />
                  {option.label}
                </label>
              ))}
              <label className="mb-2 flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="availability"
                  className="accent-[#1B332F]"
                  checked={!selectedAvailability}
                  onChange={() => {
                    setSelectedAvailability("");
                    setPage(1);
                    updateListingParams((nextParams) => {
                      nextParams.delete("availability");
                    });
                  }}
                />
                Any availability
              </label>
            </div>

            <div className="mb-6 border-b pb-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold">Price</h3>
                <img
                  src={down}
                  onClick={() => setActiveIcon("price")}
                  className={iconStyle("price")}
                />
              </div>
              {priceRanges.map((range) => (
                <label key={range.label} className="mb-2 flex items-center gap-2 text-sm">
                  <input
                    type="radio"
                    name="price"
                    className="accent-[#1B332F]"
                    checked={selectedPriceRange === range.label}
                    onChange={() => {
                      setSelectedPriceRange(range.label);
                      setPage(1);
                    }}
                  />
                  {range.label}
                </label>
              ))}
              <label className="mt-2 flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="price"
                  className="accent-[#1B332F]"
                  checked={!selectedPriceRange}
                  onChange={() => {
                    setSelectedPriceRange("");
                    setPage(1);
                  }}
                />
                All Prices
              </label>
            </div>

            <div className="mb-6 border-b pb-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold">Sort</h3>
                <img
                  src={down}
                  onClick={() => setActiveIcon("sort")}
                  className={iconStyle("sort")}
                />
              </div>
              <select
                value={sortBy}
                onChange={(event) => {
                  setSortBy(event.target.value);
                  setPage(1);
                }}
                className="w-full rounded border p-2 text-sm"
              >
                <option value="featured">Featured</option>
                <option value="price-low">Price: Low to High</option>
                <option value="price-high">Price: High to Low</option>
                <option value="name">Name: A to Z</option>
              </select>
            </div>

            <div className="mb-6 border-b pb-4">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold">Brands</h3>
                <img
                  src={down}
                  onClick={() => setActiveIcon("brand")}
                  className={iconStyle("brand")}
                />
              </div>
              {availableBrands.map((brand) => {
                const lockedLandingBrand =
                  landing.kind === "brand" && brand.slug === landing.brandSlug;
                return (
                  <label key={brand.slug} className="mb-2 flex justify-between text-sm">
                    <div className="flex gap-2">
                      <input
                        type="checkbox"
                        className="accent-[#1B332F]"
                        checked={selectedBrands.includes(brand.slug) || lockedLandingBrand}
                        disabled={lockedLandingBrand}
                        onChange={() => toggleBrand(brand.slug)}
                      />
                      {brand.name}
                    </div>
                    <span className="text-xs text-gray-400">({brand.count})</span>
                  </label>
                );
              })}
            </div>

            {variantFilters.length > 0 && (
              <div className="mb-6 border-b pb-4">
                <div className="mb-3 flex items-center justify-between">
                  <h3 className="text-sm font-semibold">Variants</h3>
                  <img
                    src={down}
                    onClick={() => setActiveIcon("variant")}
                    className={iconStyle("variant")}
                  />
                </div>
                {variantFilters
                  .filter((option) => (option.values || []).length > 0)
                  .map((option) => (
                    <div key={option.id || option.name} className="mb-4">
                      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
                        {option.name}
                      </p>
                      {(option.values || []).map((value) => {
                        const normalizedValue = String(value.value).toLowerCase();
                        const selected = (selectedVariantFilters[option.name] || []).includes(normalizedValue);

                        return (
                          <label key={value.id || value.value} className="mb-2 flex justify-between text-sm">
                            <div className="flex gap-2">
                              <input
                                type="checkbox"
                                className="accent-[#1B332F]"
                                checked={selected}
                                onChange={() => toggleVariantFilter(option.name, value.value)}
                              />
                              {value.value}
                            </div>
                            <span className="text-xs text-gray-400">({value.productCount || 0})</span>
                          </label>
                        );
                      })}
                    </div>
                  ))}
              </div>
            )}

            {ratedProductCount > 0 && (
            <div className="pb-2">
              <div className="mb-3 flex items-center justify-between">
                <h3 className="text-sm font-semibold">Customer Rating</h3>
                <img
                  src={down}
                  onClick={() => setActiveIcon("rating")}
                  className={iconStyle("rating")}
                />
              </div>
              {ratingOptions.map((rating, index) => (
                <div key={index} className="mb-2 flex items-center gap-2">
                  <input
                    type="checkbox"
                    className="accent-[#1B332F]"
                    checked={selectedRatings.includes(rating)}
                    onChange={() => toggleRating(rating)}
                  />
                  <div className="flex">
                    {Array.from({ length: 5 }).map((_, starIndex) => (
                      <img
                        key={starIndex}
                        src={star}
                        className={`w-4 ${starIndex < rating ? "opacity-100" : "opacity-30"}`}
                      />
                    ))}
                  </div>
                  <span className="text-xs text-gray-600">& up</span>
                </div>
              ))}
            </div>
            )}
            <div className="sticky bottom-0 -mx-4 mt-5 border-t bg-white px-4 py-3 md:hidden">
              <button
                type="button"
                onClick={() => setShowFilters(false)}
                className="mobile-touch-target w-full rounded-full bg-[#1B332F] px-4 py-3 text-sm font-semibold text-white"
              >
                Show {totalMatching} products
              </button>
            </div>
          </aside>

          <div className="w-full flex-1 p-4 md:p-6">
            <div className="rounded-lg border bg-white p-3 shadow-sm">
              <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
                <p className="text-sm text-gray-700">
                  Showing <span className="font-semibold">{pagedProducts.length}</span> of{" "}
                  <span className="font-semibold">{totalMatching}</span> products
                  {searchTerm ? ` for "${searchTerm}"` : ""}
                </p>
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <label className="flex items-center gap-2 text-sm text-gray-600">
                    Sort
                    <select
                      value={sortBy}
                      onChange={(event) => {
                        setSortBy(event.target.value);
                        setPage(1);
                      }}
                      className="rounded border px-3 py-2 text-sm text-gray-800"
                    >
                      <option value="featured">Featured</option>
                      <option value="price-low">Price: Low to High</option>
                      <option value="price-high">Price: High to Low</option>
                      <option value="name">Name: A to Z</option>
                    </select>
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setViewMode("grid")}
                      className={`flex h-9 w-9 items-center justify-center rounded border ${
                        viewMode === "grid" ? "border-[#1B332F] bg-[#93C57287]" : "bg-white"
                      }`}
                      aria-label="Grid view"
                    >
                      <img src={dashboard} className="w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode("list")}
                      className={`flex h-9 w-9 items-center justify-center rounded border ${
                        viewMode === "list" ? "border-[#1B332F] bg-[#93C57287]" : "bg-white"
                      }`}
                      aria-label="List view"
                    >
                      <img src={menu} className="w-4" />
                    </button>
                  </div>
                </div>
              </div>

              {activeFilterCount > 0 && (
                <div className="mt-3 flex flex-wrap gap-2 border-t pt-3">
                  {searchTerm && <FilterPill label={`Search: ${searchTerm}`} />}
                  {selectedCategory != null && (
                    <FilterPill
                      label={
                        categories.find((category) => Number(category.id) === Number(selectedCategory))
                          ?.name || "Category"
                      }
                    />
                  )}
                  {selectedBrands.map((brand) => (
                    <FilterPill key={brand} label={availableBrands.find((item) => item.slug === brand)?.name || brand} />
                  ))}
                  {Object.entries(selectedVariantFilters).flatMap(([optionName, values]) =>
                    (values || []).map((value) => (
                      <FilterPill key={`${optionName}-${value}`} label={`${optionName}: ${value}`} />
                    ))
                  )}
                  {selectedPriceRange && <FilterPill label={selectedPriceRange} />}
                  {selectedRatings.map((rating) => (
                    <FilterPill key={rating} label={`${rating}+ stars`} />
                  ))}
                  <button
                    type="button"
                    onClick={handleClear}
                    className="rounded-full border border-[#1B332F] px-3 py-1 text-xs text-[#1B332F]"
                  >
                    Clear All
                  </button>
                </div>
              )}
            </div>

            {loading ? (
              <div className="mt-6">
                <ProductGridSkeleton count={6} />
              </div>
            ) : totalMatching === 0 ? (
              <div className="mt-6 rounded-lg border border-dashed border-gray-300 bg-white p-8 text-center">
                <h2 className="text-base font-semibold text-gray-800">No products found</h2>
                <p className="mt-2 text-sm text-gray-500">
                  Try a different category, brand, rating, or search term.
                </p>
                <button
                  type="button"
                  onClick={handleClear}
                  className="mt-4 rounded bg-[#1B332F] px-4 py-2 text-sm text-white"
                >
                  Clear Filters
                </button>
              </div>
            ) : (
              <div
                className={
                  viewMode === "grid"
                    ? "mt-6 grid grid-cols-2 gap-4 md:grid-cols-3 md:gap-6"
                    : "mt-6 flex flex-col gap-4"
                }
              >
                {pagedProducts.map((item) => (
                <div
                  key={item.id}
                  role="link"
                  tabIndex={0}
                  onClick={() => navigate(productPath(item))}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" || event.key === " ") navigate(productPath(item));
                  }}
                  className={`group cursor-pointer rounded-xl border bg-white p-2.5 text-left shadow-sm transition hover:border-[#1B332F] hover:shadow-md md:p-3 ${
                    viewMode === "list" ? "grid grid-cols-[110px_1fr] gap-4 sm:grid-cols-[160px_1fr]" : ""
                  }`}
                >
                  <div
                    className={`relative flex w-full items-center justify-center overflow-hidden rounded-lg bg-gray-50 ${
                      viewMode === "list" ? "h-28 sm:h-36" : "aspect-square"
                    }`}
                  >
                    <img
                      src={item.img}
                      className="h-full w-full object-contain p-2 transition duration-300 group-hover:scale-105"
                      alt={item.name}
                    />
                  </div>
                  <div className={viewMode === "list" ? "flex min-w-0 flex-col justify-center" : ""}>
                    <ProductRating product={item} className="mt-2" starClassName="h-4 w-4" />
                    <p className="mt-2 line-clamp-1 text-[10px] uppercase tracking-wide text-gray-400 md:text-xs">
                      {item.categoryName}
                    </p>
                    <p className="mt-1 line-clamp-1 text-xs font-semibold text-[#1B332F]">
                      {getProductBrand(item)}
                    </p>
                    <p className="mt-1 line-clamp-2 min-h-[38px] text-sm font-semibold leading-snug hover:text-[#1B332F]">
                      {item.name}
                    </p>
                    {viewMode === "list" && (
                      <p className="mt-2 line-clamp-2 text-xs text-gray-500">
                        {item.description || "Premium stationery selected for everyday use."}
                      </p>
                    )}
                    <div className="mt-3 flex items-center justify-between gap-2">
                      <PriceOffer price={item.price} comparePrice={item.comparePrice} mrp={item.mrp} percent={item.discountPercent} />
                      <span className="rounded-full bg-[#93C57287] px-2.5 py-1 text-[11px] font-semibold text-[#1B332F]">
                        View
                      </span>
                    </div>
                    <ProductRequestActions product={item} />
                  </div>
                </div>
                ))}
              </div>
            )}

            {!loading && totalMatching > 0 && (
            <div className="mt-10">
              <div className="mb-4 flex flex-wrap items-center justify-center gap-2 md:justify-end">
                <img
                  src={leftIcon}
                  onClick={() => setPage((previous) => Math.max(1, previous - 1))}
                  className="w-5 cursor-pointer"
                />
                {Array.from({ length: Math.min(totalPages, 5) }).map((_, index) => {
                  const windowStart = Math.max(1, Math.min(currentPage - 2, totalPages - 4));
                  const pageNumber = windowStart + index;
                  if (pageNumber > totalPages) return null;

                  return (
                    <span
                      key={pageNumber}
                      onClick={() => setPage(pageNumber)}
                      className={`cursor-pointer px-3 py-1 ${
                        pageNumber === currentPage ? "bg-[#1B332F] text-white" : ""
                      }`}
                    >
                      {pageNumber}
                    </span>
                  );
                })}
                <img
                  src={chevron}
                  onClick={() =>
                    setPage((previous) => Math.min(totalPages, previous + 1))
                  }
                  className="w-5 cursor-pointer"
                />
              </div>
              <p className="mb-4 text-sm text-gray-500">
                YOU'VE VIEWED {Math.min(totalMatching, currentPage * itemsPerPage)} OF{" "}
                {totalMatching} PRODUCTS
              </p>
              <div className="flex justify-start">
                <button
                  onClick={() =>
                    setPage((previous) => Math.min(totalPages, previous + 1))
                  }
                  disabled={currentPage >= totalPages}
                  className="w-full rounded bg-[#1B332F] px-8 py-2 text-white sm:w-auto"
                >
                  {currentPage >= totalPages ? "All Products Shown" : "Load More Products"}
                </button>
              </div>
            </div>
            )}

            <div className="mt-10 rounded-lg bg-[#93C57287] p-5 md:p-8">
              <h2 className="mb-4 text-lg font-semibold text-gray-800 md:text-2xl">
                Discover Premium Writing Tools
              </h2>
              <div className="grid grid-cols-1 gap-4 text-xs leading-relaxed text-gray-700 md:grid-cols-2 md:gap-6 md:text-sm">
                <p>
                  At Golden Creation, we believe that the right writing instrument can
                  transform your work and creative process. Our collection of
                  writing essentials features world-renowned brands known for
                  their heritage, craftsmanship, and innovation.
                </p>
                <p>
                  We source our products directly from trusted manufacturers to
                  ensure authenticity and premium quality. Our range is curated
                  to suit every style and need.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
      <Footer />
    </>
  );
}

function FilterPill({ label }) {
  return (
    <span className="rounded-full bg-gray-100 px-3 py-1 text-xs text-gray-700">
      {label}
    </span>
  );
}

export default WritingEssentials;
