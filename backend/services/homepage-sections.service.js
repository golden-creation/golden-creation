/**
 * STEP 39-O2 — Homepage product sections via reserved manual collections.
 * Stores product IDs + sort_order only. No schema migration.
 */
import db from "../config/db.js";
import {
  beginTransaction,
  commit,
  getConnection,
  rollback,
} from "./commerce.service.js";
import { replaceCollectionProducts } from "./merchandising.service.js";
import {
  assertProductsInBrowseScope,
  enrichBrowseMappingForSection,
  listCategoriesForBrowsePicker,
  normalizeBrowseCategoryId,
  normalizeBrowseCategoryIds,
  writeBrowseCategoryMapping,
} from "./homepage-browse-mapping.service.js";

/** Local empty-section seed size only. Assigned homepage products are not capped. */
export const HOMEPAGE_SECTION_SLOT_COUNT = 5;

/** Stable section keys → reserved collection slugs (our-bestsellers preserved). */
export const HOMEPAGE_SECTIONS = Object.freeze({
  bestsellers: {
    key: "bestsellers",
    slug: "our-bestsellers",
    name: "Our Bestsellers",
    description:
      "Homepage Our Bestsellers — curated products managed from Homepage Management.",
    seoTitle: "Our Bestsellers | Golden Creation",
    seoDescription: "Shop Golden Creation bestsellers curated for the homepage.",
    seedMode: "newest",
  },
  writing: {
    key: "writing",
    slug: "homepage-writing-essentials",
    name: "Pens and pencils for everyday writing",
    description:
      "Homepage writing essentials — curated products managed from Homepage Management.",
    seoTitle: "Writing Essentials | Golden Creation",
    seoDescription: "Pens and pencils curated for the homepage writing section.",
    seedMode: "showcase",
    seedTerms: ["pen", "writing", "pencil"],
    seedOffset: 5,
  },
  desk: {
    key: "desk",
    slug: "homepage-desk-supplies",
    name: "Desk supplies for productive work",
    description:
      "Homepage desk supplies — curated products managed from Homepage Management.",
    seoTitle: "Desk Supplies | Golden Creation",
    seoDescription: "Desk supplies curated for the homepage office section.",
    seedMode: "showcase",
    seedTerms: ["office", "desk", "stationery"],
    seedOffset: 10,
  },
  art: {
    key: "art",
    slug: "homepage-art-craft-picks",
    name: "Art and craft picks",
    description:
      "Homepage art and craft picks — curated products managed from Homepage Management.",
    seoTitle: "Art and Craft | Golden Creation",
    seoDescription: "Art and craft picks curated for the homepage creative section.",
    seedMode: "showcase",
    seedTerms: ["art", "craft", "colour", "color"],
    seedOffset: 15,
  },
});

export const HOMEPAGE_SECTION_KEYS = Object.freeze(Object.keys(HOMEPAGE_SECTIONS));

function cleanString(value) {
  return String(value ?? "").trim();
}

function dbQuery(sql, values = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, values, (error, results) => {
      if (error) reject(error);
      else resolve(results);
    });
  });
}

function connectionQuery(connection, sql, values = []) {
  return new Promise((resolve, reject) => {
    connection.query(sql, values, (error, results) => {
      if (error) reject(error);
      else resolve(results);
    });
  });
}

export function resolveHomepageSection(sectionKeyOrSlug) {
  const raw = cleanString(sectionKeyOrSlug).toLowerCase();
  if (!raw) return null;
  if (HOMEPAGE_SECTIONS[raw]) return HOMEPAGE_SECTIONS[raw];
  return (
    Object.values(HOMEPAGE_SECTIONS).find((section) => section.slug === raw) || null
  );
}

export function normalizeHomepageAssignedProductIds(productIds = []) {
  const seen = new Set();
  const normalized = [];
  for (const raw of productIds) {
    const id = Number(raw);
    if (!Number.isInteger(id) || id <= 0 || seen.has(id)) continue;
    seen.add(id);
    normalized.push(id);
  }
  return normalized;
}

export function normalizeHomepageSectionProductIds(productIds = []) {
  return normalizeHomepageAssignedProductIds(productIds);
}

export function validateHomepageSectionPublish({
  visible,
  productIds,
  sectionName = "section",
}) {
  const raw = Array.isArray(productIds)
    ? productIds.map(Number).filter((id) => Number.isInteger(id) && id > 0)
    : [];
  if (raw.length !== new Set(raw).size) {
    return `Duplicate products are not allowed in ${sectionName}.`;
  }
  const ids = normalizeHomepageSectionProductIds(productIds);
  if (visible && ids.length < 1) {
    return `Select at least one product before publishing a visible ${sectionName} section.`;
  }
  return null;
}

async function loadCollectionRow(slug, { includeDeleted = false } = {}) {
  const rows = await dbQuery(
    `
      SELECT co.*
      FROM collections co
      WHERE co.slug = ?
        ${includeDeleted ? "" : "AND co.deleted_at IS NULL"}
      ORDER BY co.deleted_at IS NULL DESC, co.id ASC
      LIMIT 1
    `,
    [slug]
  );
  return rows[0] || null;
}

export async function ensureHomepageSectionCollection(section) {
  let row = await loadCollectionRow(section.slug, { includeDeleted: true });
  if (row?.deleted_at) {
    await dbQuery(
      `
        UPDATE collections
        SET deleted_at = NULL,
            name = ?,
            type = 'manual',
            description = ?,
            status = COALESCE(NULLIF(status, ''), 'Active')
        WHERE id = ?
      `,
      [section.name, section.description, row.id]
    );
    row = await loadCollectionRow(section.slug);
  }

  if (!row) {
    const result = await dbQuery(
      `
        INSERT INTO collections
          (name, slug, type, description, banner, conditions_json, status, seo_title, seo_description)
        VALUES (?, ?, 'manual', ?, NULL, '{}', 'Active', ?, ?)
      `,
      [
        section.name,
        section.slug,
        section.description,
        section.seoTitle,
        section.seoDescription,
      ]
    );
    row = {
      id: result.insertId,
      name: section.name,
      slug: section.slug,
      type: "manual",
      status: "Active",
    };
  }

  return row;
}

async function loadOrderedMembership(collectionId) {
  return dbQuery(
    `
      SELECT cp.product_id, cp.sort_order, cp.pinned
      FROM collection_products cp
      WHERE cp.collection_id = ?
      ORDER BY cp.sort_order ASC, cp.product_id ASC
    `,
    [collectionId]
  );
}

async function loadCatalogProductsByIds(productIds) {
  const ids = normalizeHomepageAssignedProductIds(productIds);
  if (!ids.length) return [];

  const rows = await dbQuery(
    `
      SELECT
        p.id,
        p.name,
        p.sku,
        p.slug,
        p.price,
        p.stock_quantity,
        p.available_on_request,
        p.status,
        p.image,
        p.deleted_at,
        p.category_id,
        c.name AS category_name,
        b.name AS brand_name,
        (
          SELECT list_pv.compare_price
          FROM product_variants list_pv
          WHERE list_pv.product_id = p.id
            AND list_pv.status = 'Active'
            AND list_pv.visibility <> 'Hidden'
            AND list_pv.compare_price > list_pv.price
          ORDER BY list_pv.is_default DESC, list_pv.id
          LIMIT 1
        ) AS compare_price,
        GROUP_CONCAT(DISTINCT pi.image_url ORDER BY pi.id SEPARATOR ',') AS images,
        (SELECT COUNT(*) FROM product_variants list_pv WHERE list_pv.product_id = p.id) AS variant_count,
        (SELECT COUNT(*) FROM product_variants list_pv WHERE list_pv.product_id = p.id AND list_pv.status = 'Active' AND list_pv.visibility <> 'Hidden') AS visible_variant_count,
        (SELECT COALESCE(SUM(list_pv.stock), 0) FROM product_variants list_pv WHERE list_pv.product_id = p.id AND list_pv.status = 'Active' AND list_pv.visibility <> 'Hidden') AS variant_stock
      FROM products p
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN brands b ON p.brand_id = b.id
      LEFT JOIN product_images pi ON pi.product_id = p.id
      WHERE p.id IN (${ids.map(() => "?").join(",")})
      GROUP BY p.id, p.name, p.sku, p.slug, p.price, p.stock_quantity, p.available_on_request,
        p.status, p.image, p.deleted_at, p.category_id, c.name, b.name
    `,
    ids
  );

  const byId = new Map(rows.map((row) => [Number(row.id), row]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}

function isPublicProduct(row) {
  return row && !row.deleted_at && cleanString(row.status || "Active") === "Active";
}

function mapPreviewProduct(row) {
  if (!row) return null;
  const images =
    typeof row.images === "string" && row.images
      ? row.images.split(",").map((value) => value.trim()).filter(Boolean)
      : [];
  return {
    id: Number(row.id),
    name: row.name,
    sku: row.sku || "",
    slug: row.slug || "",
    price: Number(row.price) || 0,
    comparePrice: row.compare_price != null ? Number(row.compare_price) : null,
    stock: Number(row.stock_quantity) || 0,
    available_on_request: Number(row.available_on_request) === 1,
    availableOnRequest: Number(row.available_on_request) === 1,
    variant_count: Number(row.variant_count) || 0,
    visible_variant_count: Number(row.visible_variant_count) || 0,
    visibleVariantCount: Number(row.visible_variant_count) || 0,
    variant_stock: row.variant_stock == null ? null : Number(row.variant_stock) || 0,
    status: row.status || "Active",
    image: images[0] || row.image || "",
    images,
    brandName: row.brand_name || "",
    categoryId: row.category_id == null ? null : Number(row.category_id),
    categoryName: row.category_name || "",
    deleted: Boolean(row.deleted_at),
    publishable: isPublicProduct(row),
  };
}

function productSearchText(row) {
  return [row.name, row.category_name, row.brand_name]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

async function loadNewestActiveProducts(limit = 120) {
  return dbQuery(
    `
      SELECT
        p.id,
        p.name,
        p.status,
        p.deleted_at,
        c.name AS category_name,
        b.name AS brand_name
      FROM products p
      LEFT JOIN categories c ON p.category_id = c.id
      LEFT JOIN brands b ON p.brand_id = b.id
      WHERE p.status = 'Active' AND p.deleted_at IS NULL
      ORDER BY p.created_at DESC, p.id ASC
      LIMIT ?
    `,
    [limit]
  );
}

function showcaseSeedIds(products, terms = [], fallbackOffset = 0, slotCount = HOMEPAGE_SECTION_SLOT_COUNT) {
  const normalizedTerms = terms.map((term) => String(term).toLowerCase());
  const matches = products.filter((product) => {
    const haystack = productSearchText(product);
    return normalizedTerms.some((term) => haystack.includes(term));
  });
  const matchIds = new Set(matches.map((product) => Number(product.id)));
  const fallback = products
    .slice(fallbackOffset)
    .concat(products.slice(0, fallbackOffset))
    .filter((product) => !matchIds.has(Number(product.id)));
  return normalizeHomepageAssignedProductIds(
    [...matches, ...fallback].map((product) => product.id)
  ).slice(0, slotCount);
}

async function defaultSeedProductIds(section) {
  if (section.seedMode === "showcase") {
    const catalog = await loadNewestActiveProducts(120);
    return showcaseSeedIds(
      catalog,
      section.seedTerms || [],
      section.seedOffset || 0,
      HOMEPAGE_SECTION_SLOT_COUNT
    );
  }

  const rows = await dbQuery(
    `
      SELECT p.id
      FROM products p
      WHERE p.status = 'Active' AND p.deleted_at IS NULL
      ORDER BY p.created_at DESC, p.id ASC
      LIMIT ?
    `,
    [HOMEPAGE_SECTION_SLOT_COUNT]
  );
  return rows.map((row) => Number(row.id));
}

function allowLocalEmptyMembershipSeed() {
  // Production never auto-inserts products. Local DB may seed empty sections once for DX.
  return (
    process.env.DB_NAME === "goldencreation_local" ||
    process.env.HOMEPAGE_SECTION_AUTO_SEED === "true"
  );
}

/**
 * Return existing membership only. Never overwrite published selections.
 * Empty membership is seeded only on isolated local DB (or explicit env flag).
 */
export async function ensureHomepageSectionSeeded(section, collection) {
  const membership = await loadOrderedMembership(collection.id);
  if (membership.length) {
    return normalizeHomepageAssignedProductIds(membership.map((row) => row.product_id));
  }

  if (!allowLocalEmptyMembershipSeed()) {
    return [];
  }

  const seedIds = await defaultSeedProductIds(section);
  if (!seedIds.length) return [];

  await replaceCollectionProducts(
    collection.id,
    seedIds.map((id, index) => ({ product_id: id, sort_order: index + 1, pinned: false }))
  );
  return seedIds;
}

async function buildAdminConfig(section, collection, productIds, catalogRows) {
  const byId = new Map(catalogRows.map((row) => [Number(row.id), mapPreviewProduct(row)]));
  const slots = productIds.map((productId, index) => ({
    position: index + 1,
    productId,
    product: byId.get(productId) || null,
  }));

  const browse = await enrichBrowseMappingForSection(section.key, slots);

  return {
    key: section.key,
    visible: cleanString(collection.status) === "Active",
    collectionId: Number(collection.id),
    slug: section.slug,
    name: section.name,
    slotCount: productIds.length,
    productIds,
    slots,
    ...browse,
  };
}

export async function getHomepageSectionAdminConfig(sectionKeyOrSlug) {
  const section = resolveHomepageSection(sectionKeyOrSlug);
  if (!section) {
    const error = new Error("Unknown homepage section");
    error.statusCode = 404;
    throw error;
  }

  const collection = await ensureHomepageSectionCollection(section);
  const productIds = await ensureHomepageSectionSeeded(section, collection);
  const catalog = await loadCatalogProductsByIds(productIds);
  return buildAdminConfig(section, collection, productIds, catalog);
}

export async function getAllHomepageSectionsAdminConfig() {
  const sections = {};
  for (const key of HOMEPAGE_SECTION_KEYS) {
    sections[key] = await getHomepageSectionAdminConfig(key);
  }
  const browseCategories = await listCategoriesForBrowsePicker();
  return { sections, keys: HOMEPAGE_SECTION_KEYS, browseCategories };
}

export async function saveHomepageSectionAdminConfig(
  sectionKeyOrSlug,
  { visible, productIds, browseCategoryId, browseCategoryIds, browseCollectionSlug }
) {
  const section = resolveHomepageSection(sectionKeyOrSlug);
  if (!section) {
    const error = new Error("Unknown homepage section");
    error.statusCode = 404;
    throw error;
  }

  const ids = normalizeHomepageAssignedProductIds(productIds);
  const validation = validateHomepageSectionPublish({
    visible: Boolean(visible),
    productIds,
    sectionName: section.name,
  });
  if (validation) {
    const error = new Error(validation);
    error.statusCode = 400;
    throw error;
  }

  let resolvedBrowseCategoryIds;
  const mappingPatch = {};
  if (
    browseCategoryIds !== undefined ||
    browseCategoryId !== undefined ||
    browseCollectionSlug !== undefined
  ) {
    const patch = {};
    if (browseCategoryIds !== undefined) {
      patch.categoryIds = normalizeBrowseCategoryIds(browseCategoryIds);
      resolvedBrowseCategoryIds = patch.categoryIds;
    } else if (browseCategoryId !== undefined) {
      const single = normalizeBrowseCategoryId(browseCategoryId);
      patch.categoryIds = single ? [single] : [];
      resolvedBrowseCategoryIds = patch.categoryIds;
    }
    if (browseCollectionSlug !== undefined) {
      patch.browseCollectionSlug = browseCollectionSlug;
    }
    mappingPatch[section.key] = patch;
  }

  if (ids.length) {
    const catalog = await loadCatalogProductsByIds(ids);
    const byId = new Map(catalog.map((row) => [Number(row.id), row]));
    const previewRows = [];
    for (const id of ids) {
      const row = byId.get(id);
      if (!isPublicProduct(row)) {
        const error = new Error(
          `Product ${id} is not active and published. Choose another product for ${section.name}.`
        );
        error.statusCode = 400;
        throw error;
      }
      previewRows.push(mapPreviewProduct(row));
    }
    // Bestsellers stay independent of category scope; other sections enforce mapping.
    if (section.key !== "bestsellers") {
      await assertProductsInBrowseScope(section.key, previewRows, {
        categoryIds: resolvedBrowseCategoryIds,
      });
    }
  }

  const collection = await ensureHomepageSectionCollection(section);
  const connection = await getConnection();
  try {
    await beginTransaction(connection);
    // Category mapping + slot membership commit together (atomic Save & Publish).
    if (Object.keys(mappingPatch).length) {
      await writeBrowseCategoryMapping(mappingPatch, { connection });
    }
    await connectionQuery(
      connection,
      `
        UPDATE collections
        SET status = ?, name = ?, type = 'manual', deleted_at = NULL
        WHERE id = ?
      `,
      [visible ? "Active" : "Inactive", section.name, collection.id]
    );
    await connectionQuery(connection, "DELETE FROM collection_products WHERE collection_id = ?", [
      collection.id,
    ]);
    if (ids.length) {
      await connectionQuery(
        connection,
        `
          INSERT INTO collection_products (collection_id, product_id, sort_order, pinned)
          VALUES ?
        `,
        [ids.map((id, index) => [collection.id, id, index + 1, 0])]
      );
    }
    await commit(connection);
  } catch (error) {
    await rollback(connection);
    throw error;
  } finally {
    connection.release();
  }

  return getHomepageSectionAdminConfig(section.key);
}

export async function getHomepageSectionPublicConfig(sectionKeyOrSlug) {
  const section = resolveHomepageSection(sectionKeyOrSlug);
  if (!section) {
    const error = new Error("Unknown homepage section");
    error.statusCode = 404;
    throw error;
  }

  const collection = await ensureHomepageSectionCollection(section);
  const visible = cleanString(collection.status) === "Active";
  const browse = await enrichBrowseMappingForSection(section.key, []);
  const browsePublic = {
    browseCategoryId: browse.browseCategoryId,
    browseCategoryIds: browse.browseCategoryIds,
    browseUrl: browse.browseUrl,
    browseCategoryName: browse.browseCategoryName,
    browseCollectionSlug: browse.browseCollectionSlug,
  };

  if (!visible) {
    return {
      key: section.key,
      slug: section.slug,
      visible: false,
      products: [],
      ...browsePublic,
    };
  }

  await ensureHomepageSectionSeeded(section, collection);
  const membership = await loadOrderedMembership(collection.id);
  const productIds = normalizeHomepageAssignedProductIds(membership.map((row) => row.product_id));
  if (!productIds.length) {
    return {
      key: section.key,
      slug: section.slug,
      visible: true,
      products: [],
      ...browsePublic,
    };
  }

  const catalog = await loadCatalogProductsByIds(productIds);
  return {
    key: section.key,
    slug: section.slug,
    visible: true,
    products: catalog.filter(isPublicProduct),
    ...browsePublic,
  };
}

export async function getAllHomepageSectionsPublicConfig() {
  const sections = {};
  for (const key of HOMEPAGE_SECTION_KEYS) {
    sections[key] = await getHomepageSectionPublicConfig(key);
  }
  return { sections };
}

/* ---------- Back-compat wrappers for STEP 39-M bestsellers API ---------- */

export const BESTSELLERS_SLUG = HOMEPAGE_SECTIONS.bestsellers.slug;
export const BESTSELLERS_NAME = HOMEPAGE_SECTIONS.bestsellers.name;
export const BESTSELLERS_SLOT_COUNT = HOMEPAGE_SECTION_SLOT_COUNT;

export function normalizeBestsellersProductIds(productIds = []) {
  return normalizeHomepageSectionProductIds(productIds);
}

export function validateBestsellersPublish({ visible, productIds }) {
  return validateHomepageSectionPublish({
    visible,
    productIds,
    sectionName: BESTSELLERS_NAME,
  });
}

export async function ensureBestsellersCollection() {
  return ensureHomepageSectionCollection(HOMEPAGE_SECTIONS.bestsellers);
}

export async function ensureBestsellersSeeded(collection) {
  return ensureHomepageSectionSeeded(HOMEPAGE_SECTIONS.bestsellers, collection);
}

export async function getBestsellersAdminConfig() {
  return getHomepageSectionAdminConfig("bestsellers");
}

export async function saveBestsellersAdminConfig(payload) {
  return saveHomepageSectionAdminConfig("bestsellers", payload);
}

export async function getBestsellersPublicConfig() {
  const config = await getHomepageSectionPublicConfig("bestsellers");
  return { visible: config.visible, products: config.products };
}
