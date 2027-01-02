import { appendUniqueBrands, compareBrandNames, hasAnotherBrandPage } from "./brandCatalog.js";
import { resolveProductionApiBase, resolveProductionSiteBase } from "./apiOrigin.js";
import { publicRecaptchaSiteKey } from "./publicFrontendConfig.js";
import { asProductArray, shouldIncludeProductsMeta } from "./productListShape.js";
import { resolveRecaptchaSiteKey } from "./recaptchaSiteKey.js";
import { rememberProductImage, splitJoinedImageUrls } from "./productImages.js";

export { asProductArray, shouldIncludeProductsMeta } from "./productListShape.js";

const BROWSER_ORIGIN =
  typeof window !== "undefined"
    ? window.location.origin.replace(/\/$/, "")
    : "";

function browserIsPublicOrigin() {
  return Boolean(BROWSER_ORIGIN) && !/localhost|127\.0\.0\.1/i.test(BROWSER_ORIGIN);
}

function resolveSiteBaseUrl() {
  const configuredSiteUrl = String(import.meta.env.VITE_SITE_BASE_URL || "").trim();
  if (import.meta.env.PROD || browserIsPublicOrigin()) {
    return resolveProductionSiteBase({
      configured: configuredSiteUrl,
      origin: BROWSER_ORIGIN,
    });
  }
  return (configuredSiteUrl || BROWSER_ORIGIN).replace(/\/$/, "");
}

function resolveApiBaseUrl() {
  const configuredApiUrl = String(import.meta.env.VITE_API_BASE_URL || "").trim();
  if (import.meta.env.PROD || browserIsPublicOrigin()) {
    return resolveProductionApiBase({ configured: configuredApiUrl });
  }
  return (configuredApiUrl || "/api").replace(/\/$/, "");
}

export const SITE_BASE_URL =
  resolveSiteBaseUrl();

export const API_BASE_URL =
  resolveApiBaseUrl();

const RECAPTCHA_SITE_KEY = resolveRecaptchaSiteKey({
  configured: import.meta.env.VITE_RECAPTCHA_SITE_KEY,
  fallback: publicRecaptchaSiteKey,
});

let recaptchaScriptPromise = null;

function loadRecaptchaScript() {
  if (!RECAPTCHA_SITE_KEY || typeof window === "undefined") {
    return Promise.resolve(false);
  }

  if (window.grecaptcha?.execute) {
    return Promise.resolve(true);
  }

  if (!recaptchaScriptPromise) {
    recaptchaScriptPromise = new Promise((resolve, reject) => {
      const existingScript = document.querySelector(
        `script[src*="recaptcha/api.js?render=${RECAPTCHA_SITE_KEY}"]`
      );

      if (existingScript) {
        existingScript.addEventListener("load", () => resolve(true), { once: true });
        existingScript.addEventListener("error", reject, { once: true });
        return;
      }

      const script = document.createElement("script");
      script.src = `https://www.google.com/recaptcha/api.js?render=${encodeURIComponent(
        RECAPTCHA_SITE_KEY
      )}`;
      script.async = true;
      script.defer = true;
      script.onload = () => resolve(true);
      script.onerror = () => reject(new Error("Unable to load reCAPTCHA"));
      document.head.appendChild(script);
    });
  }

  return recaptchaScriptPromise;
}

export async function getRecaptchaToken(action) {
  if (typeof window === "undefined") {
    return "";
  }

  if (!RECAPTCHA_SITE_KEY) {
    throw new Error("reCAPTCHA site key is not configured");
  }

  await loadRecaptchaScript();

  return new Promise((resolve, reject) => {
    window.grecaptcha.ready(() => {
      window.grecaptcha
        .execute(RECAPTCHA_SITE_KEY, { action })
        .then(resolve)
        .catch(reject);
    });
  });
}

export async function initializeRecaptcha(action = "page_view") {
  if (!RECAPTCHA_SITE_KEY || typeof window === "undefined") {
    return "";
  }

  try {
    return await getRecaptchaToken(action);
  } catch (error) {
    console.warn("reCAPTCHA initialization failed", error);
    return "";
  }
}

const CUSTOMER_SESSION_KEY = "goldencreation.customer.session";
const REFERRAL_ATTRIBUTION_KEY = "goldencreation.referral.attribution";
const REFERRAL_VISITOR_KEY = "goldencreation.referral.visitor";

function readCustomerSession() {
  if (typeof window === "undefined") return null;
  try {
    return JSON.parse(window.localStorage.getItem(CUSTOMER_SESSION_KEY) || "null");
  } catch {
    return null;
  }
}

export function saveCustomerSession(payload) {
  if (typeof window === "undefined" || !payload?.session) return;
  window.localStorage.setItem(CUSTOMER_SESSION_KEY, JSON.stringify(payload.session));
}

export function clearCustomerSession() {
  if (typeof window !== "undefined") {
    window.localStorage.removeItem(CUSTOMER_SESSION_KEY);
  }
}

export const CUSTOMER_SESSION_EXPIRED_EVENT = "goldencreation:customer-session-expired";

export function hasCustomerSession() {
  const session = readCustomerSession();
  if (!session?.accessToken && !session?.refreshToken) return false;
  const refreshExpiresAt = Date.parse(session.refreshExpiresAt || "");
  return !(Number.isFinite(refreshExpiresAt) && refreshExpiresAt <= Date.now());
}

function expireCustomerSession() {
  clearCustomerSession();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(CUSTOMER_SESSION_EXPIRED_EVENT));
  }
}

let pendingSessionRefresh = null;

function refreshCustomerSession(usedAccessToken) {
  const current = readCustomerSession();
  if (usedAccessToken && current?.accessToken && current.accessToken !== usedAccessToken) {
    return Promise.resolve(true);
  }
  if (!pendingSessionRefresh) {
    pendingSessionRefresh = rotateStoredCustomerSession().finally(() => {
      pendingSessionRefresh = null;
    });
  }
  return pendingSessionRefresh;
}

async function rotateStoredCustomerSession() {
  const session = readCustomerSession();
  if (!session?.refreshToken) return false;
  const response = await fetch(`${API_BASE_URL}/customer/session/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken: session.refreshToken }),
  });
  if (!response.ok) {
    if (response.status === 401 || response.status === 403) {
      const payload = await response.clone().json().catch(() => ({}));
      const latest = readCustomerSession();
      if (latest?.refreshToken && latest.refreshToken !== session.refreshToken) return true;
      if (payload?.code === "SESSION_REFRESH_STALE") return false;
      const refreshExpiresAt = Date.parse(session.refreshExpiresAt || "");
      if (Number.isFinite(refreshExpiresAt) && refreshExpiresAt <= Date.now()) {
        expireCustomerSession();
      }
    }
    return false;
  }
  saveCustomerSession(await response.json());
  return true;
}

async function recoverCustomerSession(usedAccessToken) {
  if (!readCustomerSession()?.refreshToken) {
    expireCustomerSession();
    return false;
  }
  return refreshCustomerSession(usedAccessToken);
}

async function request(
  path,
  options = {},
  retried = false
) {
  const { authenticated = false, headers: extraHeaders = {}, ...fetchOptions } = options;
  const session = readCustomerSession();
  const response = await fetch(
    `${API_BASE_URL}${path}`,
    {
      headers: {
        "Content-Type":
          "application/json",
        ...(authenticated && session?.accessToken
          ? { Authorization: `Bearer ${session.accessToken}` }
          : {}),
        ...extraHeaders,
      },
      ...fetchOptions,
    }
  );

  if (authenticated && response.status === 401) {
    if (!retried) {
      if (await recoverCustomerSession(session?.accessToken)) {
        return request(path, options, true);
      }
    } else if (readCustomerSession()?.accessToken === session?.accessToken) {
      expireCustomerSession();
    }
  }

  const contentType =
    response.headers.get(
      "content-type"
    ) || "";

  const payload =
    contentType.includes(
      "application/json"
    )
      ? await response.json()
      : await response.text();

  if (!response.ok) {
    const message =
      typeof payload === "string"
        ? payload
        : payload?.message ||
          "Something went wrong";

    const error = new Error(message);
    error.status = response.status;
    if (payload && typeof payload === "object") {
      error.code = payload.code;
      error.retryAfter = payload.retryAfter;
      error.channels = payload.channels;
    }
    throw error;
  }

  return payload;
}

function getReferralVisitorKey() {
  if (typeof window === "undefined") return "";
  const existing = window.localStorage.getItem(REFERRAL_VISITOR_KEY);
  if (existing) return existing;
  const next =
    typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `visitor-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  window.localStorage.setItem(REFERRAL_VISITOR_KEY, next);
  return next;
}

export function getStoredReferralAttribution() {
  if (typeof window === "undefined") return null;
  try {
    const value = JSON.parse(window.localStorage.getItem(REFERRAL_ATTRIBUTION_KEY) || "null");
    if (!value?.code) return null;
    if (value.expiresAt && Date.now() > Number(value.expiresAt)) {
      window.localStorage.removeItem(REFERRAL_ATTRIBUTION_KEY);
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

function saveReferralAttribution(referral, source, landingUrl) {
  if (typeof window === "undefined" || !referral?.code) return null;
  const days = Number(referral.attributionWindowDays || 30) || 30;
  const payload = {
    code: String(referral.code).toUpperCase(),
    ownerType: referral.ownerType || "",
    ownerId: referral.ownerId || "",
    ownerName: referral.ownerName || "",
    source: source || referral.ownerType || "website",
    capturedAt: new Date().toISOString(),
    landingUrl,
    visitorKey: getReferralVisitorKey(),
    expiresAt: Date.now() + days * 24 * 60 * 60 * 1000,
  };
  window.localStorage.setItem(REFERRAL_ATTRIBUTION_KEY, JSON.stringify(payload));
  return payload;
}

export async function captureReferralFromUrl() {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const rawCode = params.get("aff") || params.get("ref") || params.get("utm_ref");
  const code = String(rawCode || "").trim();
  if (!code) return getStoredReferralAttribution();

  const source = params.get("aff") ? "affiliate" : params.get("ref") ? "customer_referral" : "utm_ref";
  try {
    const resolved = await request(`/referrals/resolve/${encodeURIComponent(code)}`);
    const attribution = saveReferralAttribution(resolved.referral, source, window.location.href);
    if (attribution) {
      await request("/referrals/click", {
        method: "POST",
        body: JSON.stringify({
          code: attribution.code,
          source,
          landingUrl: window.location.href,
          visitorKey: attribution.visitorKey,
        }),
      }).catch(() => undefined);
    }
    return attribution;
  } catch {
    return getStoredReferralAttribution();
  }
}

export function buildReferralLink(path = "/", code = "", type = "ref") {
  const targetPath = String(path || "/");
  const separator = targetPath.includes("?") ? "&" : "?";
  return `${SITE_BASE_URL}${targetPath.startsWith("/") ? targetPath : `/${targetPath}`}${separator}${type}=${encodeURIComponent(code)}`;
}

export function buildImageUrl(
  imagePath
) {
  if (!imagePath) {
    return `${SITE_BASE_URL}/images/product-placeholder.png`;
  }

  if (
    /^https?:\/\//i.test(
      imagePath
    ) ||
    /^data:image\//i.test(imagePath) ||
    /^blob:/i.test(imagePath)
  ) {
    return imagePath;
  }

  const normalizedPath =
    imagePath.startsWith("/")
      ? imagePath
      : `/images/${imagePath}`;

  return `${SITE_BASE_URL}${normalizedPath}`;
}

function clampRating(value) {
  const numericValue =
    Number(value);

  if (
    !Number.isFinite(
      numericValue
    )
  ) {
    return null;
  }

  return Math.max(
    1,
    Math.min(
      5,
      Number(
        numericValue.toFixed(1)
      )
    )
  );
}

function inferBrand(product) {
  const explicitBrand =
    product.brand ||
    product.brandName ||
    product.brand_name ||
    product.manufacturer ||
    product.vendor ||
    "";

  if (
    String(explicitBrand).trim()
  ) {
    return String(
      explicitBrand
    ).trim();
  }

  const name = String(
    product.name || ""
  ).trim();

  const firstWord =
    name.split(/\s+/)[0];

  if (firstWord) {
    return firstWord;
  }

  return "Golden Creation";
}

function inferRating(product) {
  const explicitRating =
    clampRating(
      product.rating ??
        product.customerRating ??
        product.averageRating ??
        product.average_rating
    );

  if (
    explicitRating != null
  ) {
    return explicitRating;
  }

  return 0;
}

function parseMaybeJson(value, fallbackValue = null) {
  if (!value) return fallbackValue;
  if (typeof value === "object") return value;

  try {
    return JSON.parse(value);
  } catch {
    return fallbackValue;
  }
}

function buildProductImageUrl(imagePath) {
  return rememberProductImage(buildImageUrl(imagePath));
}

export function normaliseProduct(
  product
) {
  if (!product) {
    return null;
  }

  const imageDetails = Array.isArray(product.imagesDetailed || product.images_detailed)
    ? (product.imagesDetailed || product.images_detailed)
        .flatMap((image) => {
          const parts = splitJoinedImageUrls(image.url || image.image_url || image.image || "");
          return parts.length > 1 ? parts.map((url) => ({ ...image, url })) : [image];
        })
        .map((image, index) => ({
          ...image,
          id: image.id ? Number(image.id) : null,
          url: buildProductImageUrl(image.url || image.image_url || image.image || ""),
          altText: image.altText || image.alt_text || image.alt || "",
          titleText: image.titleText || image.title_text || "",
          caption: image.caption || "",
          description: image.description || "",
          sortOrder: Number(image.sortOrder || image.sort_order || index + 1) || index + 1,
        }))
        .filter((image, index, list) => image.url && list.findIndex((item) => item.url === image.url) === index)
    : [];

  const rawImages =
    Array.isArray(product.images)
      ? product.images
      : typeof product.images ===
        "string"
      ? product.images.split(",")
      : [];

  const imageCandidates = [
    product.image,
    product.image_url,
    product.imageUrl,
    product.photo,
    product.thumbnail,
    ...rawImages,
  ]
    .map((item) =>
      typeof item === "string"
        ? item.trim()
        : ""
    )
    .filter(Boolean)
    .flatMap(splitJoinedImageUrls);

  const images = [
    ...new Set(
      imageCandidates.map(
        buildProductImageUrl
      )
    ),
  ];

  const tagNames = Array.isArray(product.tags)
    ? product.tags
    : typeof product.tags === "string"
    ? product.tags.split(",")
    : [];
  const tagSlugs = Array.isArray(product.tagSlugs)
    ? product.tagSlugs
    : typeof product.tag_slugs === "string"
    ? product.tag_slugs.split(",")
    : [];
  const variants = Array.isArray(product.variants)
    ? product.variants.map((variant) => ({
        ...variant,
        cost_price: undefined,
        costPrice: undefined,
        purchase_price: undefined,
        purchasePrice: undefined,
        id: Number(variant.id),
        productId: Number(variant.productId || variant.product_id || product.id),
        sku: variant.sku || "",
        barcode: variant.barcode || "",
        price: Number(variant.price) || 0,
        comparePrice:
          variant.comparePrice === null || variant.compare_price === null
            ? null
            : Number(variant.comparePrice ?? variant.compare_price ?? 0) || null,
        stock: Number(variant.stock) || 0,
        weight: variant.weight === null || variant.weight === undefined ? null : Number(variant.weight) || null,
        weightUnit: variant.weightUnit || variant.weight_unit || "",
        dimensions: parseMaybeJson(variant.dimensions, variant.dimensions || null),
        specifications: parseMaybeJson(variant.specifications, variant.specifications || null),
        image: variant.image ? buildProductImageUrl(splitJoinedImageUrls(variant.image)[0] || variant.image) : "",
        status: variant.status || "Active",
        visibility: variant.visibility || "Visible",
        isDefault: Boolean(variant.isDefault || variant.is_default),
        options: Array.isArray(variant.options) ? variant.options : [],
        optionSummary:
          variant.optionSummary ||
          (Array.isArray(variant.options)
            ? variant.options.map((option) => `${option.optionName}: ${option.value}`).join(" / ")
            : ""),
      }))
    : [];
  const variantOptions = Array.isArray(product.variantOptions || product.variant_options)
    ? (product.variantOptions || product.variant_options).map((option) => ({
        ...option,
        id: Number(option.id),
        name: option.name,
        values: Array.isArray(option.values)
          ? option.values.map((value) => ({
              ...value,
              id: Number(value.id),
              value: value.value,
            }))
          : [],
      }))
    : [];
  const defaultVariant =
    variants.find((variant) => variant.isDefault && variant.status === "Active" && variant.visibility !== "Hidden") ||
    variants.find((variant) => variant.status === "Active" && variant.visibility !== "Hidden") ||
    variants[0] ||
    null;

  return {
    ...product,
    cost_price: undefined,
    costPrice: undefined,
    purchase_price: undefined,
    purchasePrice: undefined,

    id: Number(product.id),

    sku: product.sku || product.SKU || "",

    slug:
      product.slug ||
      product.product_slug ||
      product.productSlug ||
      "",

    categoryId: Number(
      product.category_id ??
        product.categoryId ??
        0
    ),

    categoryName:
      product.category_name ||
      product.categoryName ||
      product.category ||
      product.category_title ||
      "Stationery",

    categories: Array.isArray(product.categories) ? product.categories : [],
    additionalCategories: Array.isArray(product.additionalCategories)
      ? product.additionalCategories
      : Array.isArray(product.additional_categories)
      ? product.additional_categories
      : [],

    brandId:
      Number(product.brand_id ?? product.brandId ?? 0) || null,

    brandName:
      product.brand_name ||
      product.brandName ||
      product.brand ||
      "",

    brandSlug:
      product.brand_slug ||
      product.brandSlug ||
      "",

    brandLogo:
      product.brand_logo
        ? buildImageUrl(product.brand_logo)
        : product.brandLogo
        ? buildImageUrl(product.brandLogo)
        : "",

    brand: inferBrand(
      product
    ),

    price:
      Number(defaultVariant?.price ?? product.price) ||
      0,

    comparePrice:
      defaultVariant?.comparePrice ||
      Number(product.default_compare_price || product.compare_price) ||
      null,

    discountPercent:
      Number(parseMaybeJson(product.specifications, {})?.__product_offer?.percent) || 0,

    mrp:
      Number(parseMaybeJson(product.specifications, {})?.__product_offer?.mrp) || null,

    gstInclusive:
      product.gst_inclusive === undefined && product.gstInclusive === undefined
        ? true
        : Boolean(Number(product.gst_inclusive ?? product.gstInclusive)),

    basePrice:
      Number(product.price) ||
      0,

    stock:
      Number(product.stock ?? product.stock_quantity ?? product.stockQuantity ?? 0) || 0,

    variantCount: Number(product.variant_count ?? product.variantCount ?? 0) || 0,

    visibleVariantCount:
      product.visible_variant_count == null && product.visibleVariantCount == null
        ? null
        : Number(product.visible_variant_count ?? product.visibleVariantCount) || 0,

    variantStock:
      product.variant_stock == null && product.variantStock == null
        ? null
        : Number(product.variant_stock ?? product.variantStock) || 0,

    availableOnRequest:
      product.availableOnRequest === true ||
      product.available_on_request === true ||
      Number(product.available_on_request ?? product.availableOnRequest) === 1,

    rating: inferRating(
      product
    ),

    averageRating:
      Number(product.average_rating ?? product.averageRating ?? product.rating ?? 0) ||
      0,

    reviewCount:
      Number(product.review_count ?? product.reviewCount ?? 0) || 0,

    description:
      product.description ||
      "A premium stationery product selected for everyday creativity.",

    imageUrl: defaultVariant?.image || images[0] || "",

    images,

    imagesDetailed: imageDetails.length
      ? imageDetails
      : images.map((url, index) => ({
          id: null,
          url,
          altText: product.name || "Golden Creation product image",
          titleText: product.name || "",
          caption: "",
          description: "",
          sortOrder: index + 1,
        })),

    hasVariants:
      Boolean(product.hasVariants || product.has_variants) ||
      variants.some((variant) => variant.status !== "Inactive" && variant.visibility !== "Hidden"),

    variants,

    variantOptions,

    defaultVariant,

    barcode:
      product.barcode || "",

    weight:
      product.weight === null || product.weight === undefined
        ? null
        : Number(product.weight) || null,

    weightUnit:
      product.weightUnit || product.weight_unit || "",

    dimensions:
      parseMaybeJson(product.dimensions, product.dimensions || null),

    specifications:
      parseMaybeJson(product.specifications, product.specifications || null),

    tags: tagNames.map((item) => String(item || "").trim()).filter(Boolean),

    tagSlugs: tagSlugs.map((item) => String(item || "").trim()).filter(Boolean),
  };
}

export function slugifyPath(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 140);
}

export function productPath(product) {
  const slug = product?.slug || product?.productSlug || product?.product_slug;
  const suffix = slug || [slugifyPath(product?.name), product?.id].filter(Boolean).join("-");
  return `/product/${encodeURIComponent(suffix || product?.id || "")}`;
}

export function pushDataLayer(event, payload = {}) {
  if (typeof window === "undefined" || !event) {
    return;
  }

  const eventId = payload.event_id || window.crypto?.randomUUID?.() || `${event}-${Date.now()}`;
  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push({ ecommerce: null });
  window.dataLayer.push({ event, event_id: eventId, ...payload });
}

export function analyticsItem(product, quantity = 1) {
  return {
    item_id: String(product?.sku || product?.id || ""),
    item_name: product?.name || "",
    item_brand: product?.brandName || product?.brand || "",
    item_category: product?.categoryName || "",
    price: Number(product?.price || 0),
    quantity: Number(quantity || 1),
  };
}

export function sanitiseUser(
  user
) {
  if (!user) {
    return null;
  }

  const safeUser = { ...user };
  delete safeUser.otp;
  delete safeUser.password;

  return safeUser;
}

export function formatCurrency(
  amount,
  { fractionDigits } = {}
) {
  const digits = Number.isInteger(fractionDigits) ? fractionDigits : 0;
  return new Intl.NumberFormat(
    "en-IN",
    {
      style: "currency",
      currency: "INR",
      minimumFractionDigits: digits,
      maximumFractionDigits: digits,
    }
  ).format(Number(amount) || 0);
}

export function formatCheckoutCurrency(amount) {
  return formatCurrency(amount, { fractionDigits: 2 });
}

export function formatDate(value) {
  const date = value
    ? new Date(value)
    : new Date();

  return new Intl.DateTimeFormat(
    "en-IN",
    {
      day: "numeric",
      month: "short",
      year: "numeric",
    }
  ).format(date);
}

export async function getProducts(
  options
) {
  const params = new URLSearchParams();

  if (typeof options === "number" || typeof options === "string") {
    if (options) {
      params.set("category", options);
    }
  } else if (options && typeof options === "object") {
    Object.entries(options).forEach(([key, value]) => {
      if (Array.isArray(value) && value.length) {
        params.set(key, value.join(","));
      } else if (value !== undefined && value !== null && value !== "") {
        params.set(key, value);
      }
    });
  }

  const query = params.toString() ? `?${params.toString()}` : "";

  const payload =
    await request(
      `/products${query}`
    );

  const withMeta = shouldIncludeProductsMeta(options);

  if (Array.isArray(payload)) {
    const products = payload.map(normaliseProduct);
    return withMeta
      ? {
          products,
          pagination: {
            total: products.length,
            page: Number(options?.page) || 1,
            limit: Number(options?.limit) || products.length || 1,
            totalPages: 1,
          },
        }
      : products;
  }

  if (payload && Array.isArray(payload.products)) {
    const products = payload.products.map(normaliseProduct);
    if (withMeta) {
      return {
        products,
        pagination: payload.pagination || {
          total: products.length,
          page: Number(options?.page) || 1,
          limit: Number(options?.limit) || products.length || 1,
          totalPages: 1,
        },
        facets: payload.facets || { categories: [], brands: [] },
      };
    }
    return products;
  }

  return withMeta
    ? {
        products: [],
        pagination: { total: 0, page: 1, limit: Number(options?.limit) || 9, totalPages: 1 },
        facets: { categories: [], brands: [] },
      }
    : [];
}

export async function getProductById(
  productId
) {
  let payload;

  try {
    payload = await request(`/products/${productId}`);
  } catch (error) {
    const identifier = String(productId || "").trim();
    const trailingNumber = identifier.match(/-(\d+)$/)?.[1];
    const candidates = [trailingNumber].filter(Boolean);

    for (const candidate of candidates) {
      try {
        payload = await request(`/products/${candidate}`);
        break;
      } catch {
        // Try the next fallback before surfacing the original error.
      }
    }

    if (!payload) {
      const searchTerm = identifier.replace(/-\d+$/, "").replace(/-/g, " ");
      const matches = asProductArray(
        searchTerm ? await getProducts({ q: searchTerm, limit: 12 }).catch(() => []) : []
      );
      const normalizedIdentifier = slugifyPath(identifier);
      const matchedProduct = matches.find((item) => {
        const values = [
          item.id,
          item.slug,
          item.sku,
          item.variantSku,
          item.name,
        ].map((value) => slugifyPath(value));
        return values.includes(normalizedIdentifier) || values.some((value) => value && normalizedIdentifier.endsWith(value));
      });

      if (matchedProduct) {
        return getProductById(matchedProduct.id);
      }

      throw error;
    }
  }

  return normaliseProduct(
    payload
  );
}

export async function getVariantFilters(options = {}) {
  const params = new URLSearchParams();
  Object.entries(options || {}).forEach(([key, value]) => {
    if (Array.isArray(value) && value.length) params.set(key, value.join(","));
    else if (value !== undefined && value !== null && value !== "") params.set(key, value);
  });
  const query = params.toString() ? `?${params.toString()}` : "";
  const payload = await request(`/products/variant-filters${query}`);
  return {
    filters: Array.isArray(payload?.filters) ? payload.filters : [],
    ratedProductCount: Number(payload?.ratedProductCount || 0),
  };
}

export async function getCategories() {
  const payload =
    await request(
      "/categories"
    );

  return Array.isArray(payload)
    ? payload.map((item) => ({
        ...item,

        id: Number(item.id),

        name:
          item.name ||
          item.category_name ||
          item.categoryName ||
          item.title ||
          "Uncategorized",
      }))
    : [];
}

function mapBrandRecords(brands) {
  return (brands || []).map((brand) => ({
    ...brand,
    logo: brand.logo ? buildImageUrl(brand.logo) : "",
    banner: brand.banner ? buildImageUrl(brand.banner) : "",
  }));
}

export async function getBrands(options = {}) {
  const params = new URLSearchParams();
  const explicitPage = options.page !== undefined && options.page !== null && options.page !== "";

  Object.entries(options).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      params.set(key, value);
    }
  });

  if (!params.has("limit")) {
    params.set("limit", "500");
  }

  if (!explicitPage) {
    params.set("page", "1");
  }

  const payload = await request(`/brands?${params.toString()}`);
  let brands = mapBrandRecords(payload?.brands);
  let pagination = payload?.pagination;
  let page = Number(pagination?.page || params.get("page") || 1);

  if (!explicitPage) {
    while (hasAnotherBrandPage(pagination, brands.length) && page < 100) {
      page += 1;
      params.set("page", String(page));

      try {
        const nextPayload = await request(`/brands?${params.toString()}`);
        const merged = appendUniqueBrands(brands, mapBrandRecords(nextPayload?.brands));
        if (!merged.added) break;
        brands = merged.brands;
        pagination = nextPayload?.pagination || pagination;
      } catch {
        break;
      }
    }
  }

  return brands.sort((left, right) => compareBrandNames(left.name, right.name));
}

export async function getFeaturedBrands(limit = 8) {
  const payload = await request(`/brands/featured?limit=${limit}`);
  return (payload?.brands || []).map((brand) => ({
    ...brand,
    logo: brand.logo ? buildImageUrl(brand.logo) : "",
    banner: brand.banner ? buildImageUrl(brand.banner) : "",
  }));
}

export async function getBrandCategoryTree(slug) {
  return request(`/brands/${encodeURIComponent(slug)}/category-tree`);
}

export async function getBrandCategoryTrees(slugs = []) {
  const unique = [...new Set((slugs || []).map((slug) => String(slug || "").trim()).filter(Boolean))];
  if (!unique.length) return { trees: {} };
  const params = new URLSearchParams({ slugs: unique.join(",") });
  return request(`/brands/category-trees?${params.toString()}`);
}

export async function getBrandBySlug(slug) {
  const payload = await request(`/brands/${encodeURIComponent(slug)}`);
  return {
    brand: payload?.brand
      ? {
          ...payload.brand,
          logo: payload.brand.logo ? buildImageUrl(payload.brand.logo) : "",
          banner: payload.brand.banner ? buildImageUrl(payload.brand.banner) : "",
        }
      : null,
    products: Array.isArray(payload?.products) ? payload.products.map(normaliseProduct) : [],
  };
}

export async function getTags(options = {}) {
  const params = new URLSearchParams();

  Object.entries(options).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      params.set(key, value);
    }
  });

  const payload = await request(`/tags${params.toString() ? `?${params.toString()}` : ""}`);
  return payload?.tags || [];
}

export async function getCollections(options = {}) {
  const params = new URLSearchParams();

  Object.entries(options).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      params.set(key, value);
    }
  });

  const payload = await request(`/collections${params.toString() ? `?${params.toString()}` : ""}`);
  return (payload?.collections || []).map((collection) => ({
    ...collection,
    banner: collection.banner ? buildImageUrl(collection.banner) : "",
  }));
}

export async function getCollectionBySlug(slug, options = {}) {
  const params = new URLSearchParams();

  Object.entries(options).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      params.set(key, value);
    }
  });

  const payload = await request(`/collections/${encodeURIComponent(slug)}${params.toString() ? `?${params.toString()}` : ""}`);
  return {
    collection: payload?.collection
      ? {
          ...payload.collection,
          banner: payload.collection.banner ? buildImageUrl(payload.collection.banner) : "",
        }
      : null,
    products: Array.isArray(payload?.products) ? payload.products.map(normaliseProduct) : [],
  };
}

export async function getNavbarMenu() {
  const payload = await request("/menus/navbar");
  return Array.isArray(payload?.menus) ? payload.menus : [];
}

/** STEP 39-M — admin-managed homepage Our Bestsellers */
export async function getHomepageBestsellers() {
  const payload = await request("/homepage/bestsellers");
  return {
    visible: payload?.visible !== false,
    products: Array.isArray(payload?.products)
      ? payload.products.map(normaliseProduct).filter(Boolean)
      : [],
  };
}

function normaliseHomepageSection(payload = {}) {
  return {
    key: payload?.key || null,
    slug: payload?.slug || null,
    visible: payload?.visible !== false,
    products: Array.isArray(payload?.products)
      ? payload.products.map(normaliseProduct).filter(Boolean)
      : [],
  };
}

/** STEP 39-O2 — all curated homepage product sections */
export async function getHomepageSections() {
  const payload = await request("/homepage/sections");
  const sections = payload?.sections || {};
  return {
    bestsellers: normaliseHomepageSection(sections.bestsellers),
    writing: normaliseHomepageSection(sections.writing),
    desk: normaliseHomepageSection(sections.desk),
    art: normaliseHomepageSection(sections.art),
  };
}

/** STEP 40-A — published homepage hero / curated images */
export async function getHomepageImages() {
  const payload = await request("/homepage/images").catch(() => ({ images: {} }));
  const images = payload?.images || {};
  const pick = (key) => {
    const slot = images[key] || {};
    const url = String(slot.imageUrl || "").trim();
    return {
      key,
      imageUrl: url || null,
      isDefault: slot.isDefault !== false && !url,
      alt: slot.alt || "",
    };
  };
  return {
    "hero-banner": pick("hero-banner"),
    "curated-bundles": pick("curated-bundles"),
  };
}

export async function getGoogleReviews() {
  const payload = await request("/google-reviews");

  return {
    source: payload?.source || "fallback",
    placeName: payload?.placeName || "Golden Creation",
    rating: Number(payload?.rating || 0),
    reviewCount: Number(payload?.reviewCount || 0),
    googleMapsUrl:
      payload?.googleMapsUrl ||
      "https://www.google.com/maps/search/?api=1&query=Golden%20Creation%20Gurugram",
    reviews: Array.isArray(payload?.reviews) ? payload.reviews : [],
  };
}

export async function getBundles(options = {}) {
  const params = new URLSearchParams();

  Object.entries(options).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== "") {
      params.set(key, value);
    }
  });

  const payload = await request(`/bundles${params.toString() ? `?${params.toString()}` : ""}`);
  return (payload?.bundles || []).map((bundle) => ({
    ...bundle,
    image: bundle.image ? buildImageUrl(bundle.image) : "",
    imageUrl: bundle.image ? buildImageUrl(bundle.image) : "",
    items: Array.isArray(bundle.items)
      ? bundle.items.map((item) => ({
          ...item,
          imageUrl: item.imageUrl ? buildProductImageUrl(item.imageUrl) : "",
        }))
      : [],
  }));
}

export async function getBundleBySlug(slug) {
  const payload = await request(`/bundles/${encodeURIComponent(slug)}`);
  const bundle = payload?.bundle || null;

  if (!bundle) return null;

  return {
    ...bundle,
    image: bundle.image ? buildImageUrl(bundle.image) : "",
    imageUrl: bundle.image ? buildImageUrl(bundle.image) : "",
    items: Array.isArray(bundle.items)
      ? bundle.items.map((item) => ({
          ...item,
          imageUrl: item.imageUrl ? buildProductImageUrl(item.imageUrl) : "",
        }))
      : [],
  };
}

export async function submitProductRequest(payload) {
  let recaptchaToken = "";
  try {
    recaptchaToken = await getRecaptchaToken("product_request");
  } catch {
    recaptchaToken = "";
  }
  return request("/product-requests", {
    method: "POST",
    body: JSON.stringify({
      ...payload,
      recaptchaToken,
    }),
  });
}

export async function submitCorporateEnquiry(enquiry) {
  const recaptchaToken =
    await getRecaptchaToken(
      "corporate_enquiry"
    );

  return request("/corporate/enquiries", {
    method: "POST",
    body: JSON.stringify({
      ...enquiry,
      recaptchaToken,
    }),
  });
}

export async function getStoreTaxRules() {
  const payload =
    await request(
      "/store/tax-rules"
    );

  return Array.isArray(payload?.rules)
    ? payload.rules
    : [];
}

export async function getCheckoutShippingPolicy() {
  const payload = await request("/store/checkout-shipping-policy");
  return {
    liveCheckoutShipping: payload?.liveCheckoutShipping === true,
    billingPolicy: payload?.billingPolicy === "verified_courier" ? "verified_courier" : "closed_gate",
  };
}

export async function sendEmailOtp(
  email
) {
  const recaptchaToken =
    await getRecaptchaToken(
      "otp_request"
    );

  return request(
    "/auth/send-otp",
    {
      method: "POST",

      body: JSON.stringify({
        email,
        recaptchaToken,
      }),
    }
  );
}

export function verifyEmailOtp(
  email,
  otp
) {
  return request(
    "/auth/verify-otp",
    {
      method: "POST",

      body: JSON.stringify({
        email,
        otp,
      }),
    }
  ).then((payload) => {
    saveCustomerSession(payload);
    return payload;
  });
}

export async function sendMobileOtp(
  phone
) {
  const recaptchaToken =
    await getRecaptchaToken(
      "otp_request"
    );

  return request(
    "/auth/send-otp-mobile",
    {
      method: "POST",

      body: JSON.stringify({
        phone,
        recaptchaToken,
      }),
    }
  ).then((payload) => {
    saveCustomerSession(payload);
    return payload;
  });
}

export function verifyMobileOtp(
  phone,
  otp
) {
  return request(
    "/auth/verify-otp-mobile",
    {
      method: "POST",

      body: JSON.stringify({
        phone,
        otp,
      }),
    }
  ).then((payload) => {
    saveCustomerSession(payload);
    return payload;
  });
}

export function startGoogleLogin(redirectTo = "/") {
  const params = new URLSearchParams({
    redirectTo,
  });

  window.location.href = `${API_BASE_URL}/auth/google?${params.toString()}`;
}

export async function completeGoogleLogin(token) {
  const payload =
    await request(
      "/auth/google/session",
      {
        method: "POST",
        body: JSON.stringify({
          token,
        }),
      }
    );

  saveCustomerSession(payload);
  return sanitiseUser(payload?.user || null);
}

export function getCustomerState() {
  return request("/customer/state", { authenticated: true });
}

export function upsertCustomerCartItem(cartKey, item) {
  const metadata = item?.variantSku || item?.variantTitle
    ? { ...(item.metadata || {}), variantSku: item.variantSku || "", variantTitle: item.variantTitle || "" }
    : item?.metadata;
  return request(`/customer/cart/items/${encodeURIComponent(cartKey)}`, {
    method: "PUT",
    authenticated: true,
    body: JSON.stringify(metadata ? { ...item, metadata } : item),
  });
}

export function removeCustomerCartItem(cartKey) {
  return request(`/customer/cart/items/${encodeURIComponent(cartKey)}`, {
    method: "DELETE",
    authenticated: true,
  });
}

export function clearCustomerCart() {
  return request("/customer/cart", {
    method: "DELETE",
    authenticated: true,
  });
}

export function addCustomerWishlistItem(productId) {
  return request(`/customer/wishlist/${productId}`, {
    method: "PUT",
    authenticated: true,
    body: "{}",
  });
}

export function removeCustomerWishlistItem(productId) {
  return request(`/customer/wishlist/${productId}`, {
    method: "DELETE",
    authenticated: true,
  });
}

export function createCustomerAddress(address) {
  return request("/customer/addresses", {
    method: "POST",
    authenticated: true,
    body: JSON.stringify(address),
  });
}

export function updateCustomerAddress(id, address) {
  return request(`/customer/addresses/${id}`, {
    method: "PUT",
    authenticated: true,
    body: JSON.stringify(address),
  });
}

export function removeCustomerAddress(id) {
  return request(`/customer/addresses/${id}`, {
    method: "DELETE",
    authenticated: true,
  });
}

export function setDefaultCustomerAddress(id) {
  return request(`/customer/addresses/${id}/default`, {
    method: "PUT",
    authenticated: true,
    body: "{}",
  });
}

export async function logoutCustomerSession() {
  let session = readCustomerSession();
  const expiresAt = Date.parse(session?.accessExpiresAt || "");
  if (session?.refreshToken && Number.isFinite(expiresAt) && expiresAt <= Date.now() + 5000) {
    await refreshCustomerSession(session.accessToken).catch(() => false);
    session = readCustomerSession();
  }
  try {
    await request("/customer/session/logout", {
      method: "POST",
      authenticated: true,
      body: JSON.stringify({ refreshToken: session?.refreshToken || "" }),
    });
  } finally {
    clearCustomerSession();
  }
}

export async function uploadMedia(file, folder = "customer") {
  if (!file) {
    throw new Error("File is required");
  }

  const formData = new FormData();
  formData.append("file", file);
  formData.append("folder", folder);
  formData.append(
    "recaptchaToken",
    await getRecaptchaToken(
      "media_upload"
    )
  );

  const response = await fetch(
    `${API_BASE_URL}/media/upload`,
    {
      method: "POST",
      body: formData,
    }
  );

  const payload = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(payload?.message || "Unable to upload file");
  }

  return payload.media;
}

export async function submitContactEnquiry(enquiry) {
  const recaptchaToken =
    await getRecaptchaToken(
      "contact_enquiry"
    );

  return request("/contact/enquiries", {
    method: "POST",
    body: JSON.stringify({
      ...enquiry,
      recaptchaToken,
    }),
  });
}

export async function getUserProfile() {
  const payload = await request("/auth/me", {
    authenticated: true,
  });

  return sanitiseUser(
    payload?.user || null
  );
}

export async function updateUserProfile({
  name,
  email,
  phone,
  profileImage,
  emailOtp,
  phoneOtp,
}) {
  const body = {
    name,
    email: email || null,
    phone: phone || null,
  };
  if (emailOtp) body.emailOtp = emailOtp;
  if (phoneOtp) body.phoneOtp = phoneOtp;
  if (profileImage !== undefined) {
    body.profileImage = profileImage;
  }
  const payload =
    await request(
      "/auth/me",
      {
        method: "PUT",
        authenticated: true,
        body: JSON.stringify(body),
      }
    );

  return sanitiseUser(
    payload?.user || null
  );
}

export function requestContactChangeOtp(channel, value) {
  return request("/auth/me/contact-otp", {
    method: "POST",
    authenticated: true,
    body: JSON.stringify({ channel, value }),
  });
}

/* ORDERS */

export async function createOrder(order) {
  const referralAttribution = order?.referralAttribution || getStoredReferralAttribution();
  const payload =
    await request(
      "/customer/orders",
      {
        method: "POST",
        authenticated: true,
        headers: order.idempotencyKey ? { "Idempotency-Key": order.idempotencyKey } : {},
        body: JSON.stringify(
          {
            ...order,
            referralAttribution,
          }
        ),
      }
    );

  return payload?.order || null;
}

export async function getCustomerOrders() {
  const payload = await request("/customer/orders", {
    authenticated: true,
  });

  return payload?.orders || [];
}

export async function removeUserProfileImage() {
  const payload = await request("/auth/me/image", {
    method: "DELETE",
    authenticated: true,
  });
  return sanitiseUser(payload?.user || null);
}

export async function getPaymentPreview(payload) {
  return request("/checkout/payment-preview", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function getCheckoutWeightPreview(payload) {
  const response = await request("/checkout/weight-preview", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return response.weightLimit || null;
}

export async function getCheckoutQuote(payload) {
  const response = await request("/customer/checkout/quote", {
    method: "POST",
    authenticated: true,
    body: JSON.stringify({
      ...payload,
      referralAttribution: payload?.referralAttribution || getStoredReferralAttribution(),
    }),
  });
  return response.quote;
}

export async function getCheckoutShippingPilotQuote(payload) {
  const response = await request("/customer/checkout/pilot-quote", {
    method: "POST",
    authenticated: true,
    body: JSON.stringify(payload),
  });
  return response.preview;
}

export async function getCheckoutShippingPilotPaymentPreview(payload) {
  const response = await request("/customer/checkout/pilot-payment-preview", {
    method: "POST",
    authenticated: true,
    body: JSON.stringify(payload),
  });
  return response.preview;
}

export async function createRazorpayCheckoutOrder(payload) {
  const response = await request("/customer/checkout/payments/razorpay/order", {
    method: "POST",
    authenticated: true,
    headers: payload.idempotencyKey ? { "Idempotency-Key": payload.idempotencyKey } : {},
    body: JSON.stringify({
      ...payload,
      referralAttribution: payload?.referralAttribution || getStoredReferralAttribution(),
    }),
  });
  return response.order;
}

export async function getCustomerReferralSummary() {
  return request("/customer/referrals/summary", {
    authenticated: true,
  });
}

export async function getCustomerReferralLedger(limit = 100) {
  return request(`/customer/referrals/ledger?limit=${encodeURIComponent(limit)}`, {
    authenticated: true,
  });
}

export async function getCustomerPayoutMethods() {
  const payload = await request("/customer/wallet/payout-methods", {
    authenticated: true,
  });
  return payload?.methods || [];
}

export async function saveCustomerPayoutMethod(method) {
  return request("/customer/wallet/payout-methods", {
    method: "POST",
    authenticated: true,
    body: JSON.stringify(method),
  });
}

export async function deleteCustomerPayoutMethod(id) {
  return request(`/customer/wallet/payout-methods/${encodeURIComponent(id)}`, {
    method: "DELETE",
    authenticated: true,
  });
}

export async function requestCustomerWithdrawal(amount) {
  return request("/customer/wallet/withdrawals", {
    method: "POST",
    authenticated: true,
    body: JSON.stringify({ amount }),
  });
}

export async function getCustomerWithdrawals() {
  const payload = await request("/customer/wallet/withdrawals", {
    authenticated: true,
  });
  return payload?.withdrawals || [];
}

export async function submitAffiliateApplication(application) {
  return request("/affiliate/applications", {
    method: "POST",
    body: JSON.stringify(application),
  });
}

export async function verifyRazorpayCheckoutPayment(payload) {
  const response = await request("/customer/checkout/payments/razorpay/verify", {
    method: "POST",
    authenticated: true,
    body: JSON.stringify(payload),
  });
  return response.order;
}

export async function subscribeNewsletter(email, source = "website") {
  return request("/newsletter/subscribe", {
    method: "POST",
    body: JSON.stringify({ email, source }),
  });
}

export async function getBlogPosts(filters = {}) {
  const params = new URLSearchParams(filters);
  const payload = await request(`/blog${params.toString() ? `?${params.toString()}` : ""}`);
  return payload || { posts: [], featured: null, pagination: {} };
}

export async function getBlogPost(slug) {
  const payload = await request(`/blog/${encodeURIComponent(slug)}`);
  return payload?.post || null;
}

export async function createReturnRequest(payload) {
  return request("/customer/returns", {
    method: "POST",
    authenticated: true,
    body: JSON.stringify(payload),
  });
}

export async function getCustomerReturns() {
  const payload = await request("/customer/returns", {
    authenticated: true,
  });
  return payload?.requests || [];
}

export async function validateCartDiscount(payload) {
  return request(
    "/discounts/validate",
    {
      method: "POST",
      body: JSON.stringify(payload),
    }
  );
}

export async function getProductReviews(productId) {
  const payload =
    await request(
      `/products/${productId}/reviews`
    );

  return {
    averageRating:
      Number(payload?.averageRating || 0),
    reviewCount:
      Number(payload?.reviewCount || 0),
    reviews:
      Array.isArray(payload?.reviews)
        ? payload.reviews
        : [],
  };
}

export async function submitProductReview(productId, review) {
  const recaptchaToken =
    await getRecaptchaToken(
      "product_review"
    );
  return request(
    `/customer/products/${productId}/reviews`,
    {
      method: "POST",
      authenticated: true,
      body: JSON.stringify({
        ...review,
        recaptchaToken,
      }),
    }
  );
}

export async function downloadOrderInvoice(orderNumber) {
  async function download(retried = false) {
    const session = readCustomerSession();
    const response = await fetch(
      `${API_BASE_URL}/customer/orders/${encodeURIComponent(orderNumber)}/invoice`,
      {
        headers: session?.accessToken
          ? { Authorization: `Bearer ${session.accessToken}` }
          : {},
      }
    );
    if (response.status === 401) {
      if (!retried) {
        if (await recoverCustomerSession(session?.accessToken)) return download(true);
      } else if (readCustomerSession()?.accessToken === session?.accessToken) {
        expireCustomerSession();
      }
    }
    return response;
  }

  const response = await download();

  if (!response.ok) {
    let message = "Failed to download invoice";

    try {
      const payload = await response.json();
      message = payload?.message || message;
    } catch {
      // Keep the generic message for non-JSON error responses.
    }

    throw new Error(message);
  }

  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${orderNumber}-invoice.pdf`;
  link.click();
  URL.revokeObjectURL(url);
}

/* ADMIN ORDERS */

export async function getAdminOrders() {
  const token =
    localStorage.getItem(
      "admin_token"
    );

  return request(
    "/admin/orders",
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );
}
