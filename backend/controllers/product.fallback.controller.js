import jwt from "jsonwebtoken";
import { configuredJwtSecret } from "../config/runtime-safety.js";
import { adminSessionRevoked } from "../services/admin-session.js";
import {
  createMockProduct,
  deleteMockProduct,
  updateMockProduct,
} from "../config/mock-store.js";
import { Product, listScopedVariantFilters } from "../models/product.model.js";
import { syncProductTags } from "../services/merchandising.service.js";
import {
  attachVariantsToProduct,
  dbQuery,
  getProductVariants,
  replaceProductVariants,
  stripConfidentialCostFields,
} from "../services/variant.service.js";
import { resolveBrandedPenCategoryMap } from "../services/branded-pens.js";
import {
  attachCategoriesToProduct,
  probeProductCategoryMembership,
} from "../services/category-membership.service.js";
import { createProductAtomically, updateProductAtomically } from "../services/product-save.service.js";
import { attachPurchaseCost } from "../services/purchase-cost.service.js";
import { loadProductCategoryTrail } from "../services/product-breadcrumb.js";

async function syncProductImageList(productId, primaryImage, images) {
  if (!Array.isArray(images)) return;
  const listed = [...images];
  if (primaryImage && !listed.some((value) => String(value?.url || value?.image_url || value?.image || value || "").trim() === String(primaryImage).trim())) {
    listed.unshift(primaryImage);
  }
  const unique = listed
    .map((value, index) => {
      if (typeof value === "string") {
        return { url: value.trim(), sortOrder: index + 1 };
      }
      return {
        url: String(value?.url || value?.image_url || value?.image || "").trim(),
        altText: String(value?.altText || value?.alt_text || value?.alt || "").trim(),
        titleText: String(value?.titleText || value?.title_text || "").trim(),
        caption: String(value?.caption || "").trim(),
        description: String(value?.description || "").trim(),
        seoFilename: String(value?.seoFilename || value?.seo_filename || "").trim(),
        sortOrder: Number(value?.sortOrder || value?.sort_order || index + 1) || index + 1,
        key: String(value?.key || value?.storage_key || "").trim(),
      };
    })
    .filter((value, index, list) => value.url && list.findIndex((item) => item.url === value.url) === index);
  await dbQuery("DELETE FROM product_images WHERE product_id=?", [productId]);
  for (const image of unique) {
    await dbQuery(
      `INSERT INTO product_images
        (product_id,image_url,alt_text,title_text,caption,description,seo_filename,sort_order,storage_key)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [
        productId,
        image.url,
        image.altText || null,
        image.titleText || image.altText || null,
        image.caption || null,
        image.description || null,
        image.seoFilename || null,
        image.sortOrder,
        image.key || null,
      ]
    );
  }
  await dbQuery("UPDATE products SET image=? WHERE id=?", [unique[0]?.url || null, productId]);
}

function parseAdminPermissions(value) {
  if (Array.isArray(value)) return value.map((item) => String(item).trim()).filter(Boolean);
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed.map((item) => String(item).trim()).filter(Boolean) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function adminCanManageProducts(admin) {
  const role = String(admin?.role || "").trim().toLowerCase();
  if (["super admin", "technical developer", "admin"].includes(role)) return true;
  const permissions = parseAdminPermissions(admin?.permissions);
  return permissions.includes("products");
}

async function loadAdminFromRequest(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) return null;
  try {
    const payload = jwt.verify(token, configuredJwtSecret(process.env, "JWT_SECRET"));
    if (payload.type !== "admin" || !payload.id) return null;
    const rows = await dbQuery(
      "SELECT id, role, status, permissions FROM admins WHERE id = ? AND status = 'Active' LIMIT 1",
      [payload.id]
    );
    if (!rows[0] || (await adminSessionRevoked(token))) return null;
    return rows[0];
  } catch {
    return null;
  }
}

async function adminRequest(req) {
  return Boolean(await loadAdminFromRequest(req));
}

export async function requireProductWriteAuth(req, res, next) {
  const admin = await loadAdminFromRequest(req);
  if (!admin) {
    return res.status(401).json({ message: "Admin login required" });
  }
  if (!adminCanManageProducts(admin)) {
    return res.status(403).json({ message: "Product permission required" });
  }
  req.admin = admin;
  next();
}

function wantsBrandedPens(query = {}) {
  const view = String(query.view || "").trim().toLowerCase();
  const flag = String(query.branded_pens || query.brandedPens || "").trim().toLowerCase();
  return view === "branded-pens" || ["1", "true", "yes", "on"].includes(flag);
}

function descendantCategoryIdSet(categories = [], rootId) {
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

export const getProducts = async (req, res) => {
  await probeProductCategoryMembership().catch(() => false);
  const filters = { ...req.query, adminRequest: await adminRequest(req) };
  const brandedPens = wantsBrandedPens(req.query);
  const handler = (err, results) => {
    if (err) {
      res.status(500).json({ message: "Failed to load products" });
      return;
    }

    res.json(filters.adminRequest === true ? results : stripConfidentialCostFields(results));
  };

  if (brandedPens) {
    try {
      const categories = await dbQuery(
        `SELECT id, parent_id, name, status
           FROM categories
          WHERE COALESCE(status, 'Active') = 'Active'`
      );
      const { eligibleCategoryIds } = resolveBrandedPenCategoryMap(categories);
      const eligible = new Set(eligibleCategoryIds.map(Number).filter((id) => id > 0));
      const selectedCategory = Number(req.query.category);
      let scopedIds = [...eligible];
      if (selectedCategory > 0) {
        const descendants = descendantCategoryIdSet(categories, selectedCategory);
        scopedIds = scopedIds.filter((id) => descendants.has(id));
        // Pen-type filter already scopes category ids; avoid double-applying exact category.
        delete filters.category;
      }
      filters.brandedPens = true;
      filters.brandedPenCategoryIds = scopedIds;
      filters.includePagination = true;
      // Keep page size within existing max (120); default a modest page for listings.
      if (!filters.limit) filters.limit = 9;
    } catch (error) {
      return res.status(500).json({ message: "Failed to resolve branded pen categories" });
    }
  }

  const wantsCatalogPagination =
    !brandedPens &&
    (req.query.page ||
      req.query.limit ||
      ["1", "true", "yes", "on"].includes(String(req.query.paginate || "").trim().toLowerCase()));

  if (wantsCatalogPagination) {
    filters.includePagination = true;
    if (!filters.limit) filters.limit = 9;
    const multiRaw = req.query.categories ?? req.query.categoryIds;
    const categoryRaw = req.query.category;
    const rootIds = [];
    if (multiRaw != null && String(multiRaw).trim() !== "") {
      for (const part of String(multiRaw).split(",")) {
        const id = Number(String(part).trim());
        if (Number.isInteger(id) && id > 0) rootIds.push(id);
      }
    } else if (categoryRaw != null && String(categoryRaw).trim() !== "") {
      const selectedCategory = Number(categoryRaw);
      if (!Number.isInteger(selectedCategory) || selectedCategory <= 0) {
        // Explicit but invalid category must not fall back to the full catalog.
        res.set("Cache-Control", "no-store");
        return res.json({
          products: [],
          pagination: {
            total: 0,
            page: Math.max(1, Number(req.query.page) || 1),
            limit: Math.min(120, Math.max(1, Number(filters.limit) || 9)),
            totalPages: 1,
          },
          facets: { categories: [], brands: [] },
        });
      }
      rootIds.push(selectedCategory);
    }

    if (rootIds.length) {
      try {
        const categories = await dbQuery(
          `SELECT id, parent_id, name, status
             FROM categories
            WHERE COALESCE(status, 'Active') = 'Active'`
        );
        const activeIds = new Set(categories.map((row) => Number(row.id)));
        const scope = new Set();
        let anyValid = false;
        for (const rootId of rootIds) {
          if (!activeIds.has(rootId)) continue;
          anyValid = true;
          for (const id of descendantCategoryIdSet(categories, rootId)) {
            scope.add(id);
          }
        }
        if (!anyValid) {
          res.set("Cache-Control", "no-store");
          return res.json({
            products: [],
            pagination: {
              total: 0,
              page: Math.max(1, Number(req.query.page) || 1),
              limit: Math.min(120, Math.max(1, Number(filters.limit) || 9)),
              totalPages: 1,
            },
            facets: { categories: [], brands: [] },
          });
        }
        filters.categoryIds = [...scope];
        delete filters.category;
        delete filters.categories;
      } catch (error) {
        return res.status(500).json({ message: "Failed to resolve category filter" });
      }
    }
  }

  const hasAdvancedFilters =
    brandedPens ||
    wantsCatalogPagination ||
    req.query.q ||
    req.query.search ||
    req.query.brands ||
    req.query.brand_id ||
    req.query.brandId ||
    req.query.tags ||
    req.query.tag ||
    req.query.sort ||
    req.query.page ||
    req.query.limit ||
    req.query.price_min ||
    req.query.price_max ||
    req.query.availability ||
    req.query.categories ||
    req.query.categoryIds ||
    req.query.color ||
    req.query.colour ||
    req.query.size ||
    req.query.material ||
    req.query.pack ||
    req.query.pack_size ||
    req.query.packSize ||
    req.query.options ||
    req.query.variant_options ||
    req.query.rating ||
    req.query.rating_min ||
    req.query.ratingMin ||
    filters.categoryIds;

  if (hasAdvancedFilters && typeof Product.search === "function") {
    const respond = (err, results) => {
      if (!err && filters.includePagination) {
        res.set("Cache-Control", "no-store");
      }
      handler(err, results);
    };
    Product.search(filters, respond);
    return;
  }

  if (req.query.category && !isNaN(req.query.category)) {
    Product.getAllByCategory(Number(req.query.category), handler, filters);
    return;
  }

  Product.getAll(handler, filters);
};

export const getProduct = async (req, res) => {
  const id = String(req.params.id || "").trim();

  if (!id) {
    return res.status(400).json({ message: "Invalid product identifier" });
  }

  const filters = { adminRequest: await adminRequest(req) };
  Product.getById(id, (err, results) => {
    if (err) {
      return res.status(500).json({ message: "Failed to load product" });
    }
    if (!results.length) {
      return res.status(404).json({ message: "Product not found" });
    }

    const product = results[0];
    const fallbackImages = product.images ? product.images.split(",").filter(Boolean) : [];
    dbQuery(
      `SELECT id, image_url AS url, alt_text AS altText, title_text AS titleText,
              caption, description, seo_filename AS seoFilename, sort_order AS sortOrder, storage_key AS storageKey
         FROM product_images
        WHERE product_id = ?
        ORDER BY COALESCE(NULLIF(sort_order, 0), id), id`,
      [product.id]
    )
      .then((imageRows) => {
        product.imagesDetailed = imageRows;
        product.images = imageRows.length ? imageRows.map((image) => image.url).filter(Boolean) : fallbackImages;
        return attachVariantsToProduct(product, { includeCost: filters.adminRequest === true });
      })
      .then((productWithVariants) => attachCategoriesToProduct(productWithVariants))
      .then(async (productWithCategories) => {
        const categoryTrail = await loadProductCategoryTrail(dbQuery, {
          categoryId: productWithCategories.category_id,
          memberships: productWithCategories.categories,
        }).catch(() => []);
        return { ...productWithCategories, categoryTrail };
      })
      .then((productWithCategories) => {
        const payload =
          filters.adminRequest === true
            ? attachPurchaseCost(productWithCategories, productWithCategories.variants)
            : productWithCategories;
        res.json(filters.adminRequest === true ? payload : stripConfidentialCostFields(payload));
      })
      .catch(() => {
        product.images = fallbackImages;
        res.json(filters.adminRequest === true ? product : stripConfidentialCostFields(product));
      });
  }, filters);
};

async function scopedCatalogFilters(req) {
  const filters = { ...req.query, adminRequest: false };
  const brandedPens = wantsBrandedPens(req.query);

  if (brandedPens) {
    const categories = await dbQuery(
      `SELECT id, parent_id, name, status
         FROM categories
        WHERE COALESCE(status, 'Active') = 'Active'`
    );
    const { eligibleCategoryIds } = resolveBrandedPenCategoryMap(categories);
    const eligible = new Set(eligibleCategoryIds.map(Number).filter((id) => id > 0));
    const selectedCategory = Number(req.query.category);
    let scopedIds = [...eligible];
    if (selectedCategory > 0) {
      const descendants = descendantCategoryIdSet(categories, selectedCategory);
      scopedIds = scopedIds.filter((id) => descendants.has(id));
      delete filters.category;
    }
    filters.brandedPens = true;
    filters.brandedPenCategoryIds = scopedIds;
    return filters;
  }

  const multiRaw = req.query.categories ?? req.query.categoryIds;
  const categoryRaw = req.query.category;
  const rootIds = [];
  if (multiRaw != null && String(multiRaw).trim() !== "") {
    for (const part of String(multiRaw).split(",")) {
      const id = Number(String(part).trim());
      if (Number.isInteger(id) && id > 0) rootIds.push(id);
    }
  } else if (categoryRaw != null && String(categoryRaw).trim() !== "") {
    const selectedCategory = Number(categoryRaw);
    if (!Number.isInteger(selectedCategory) || selectedCategory <= 0) {
      filters.categoryIds = [-1];
      delete filters.category;
      return filters;
    }
    rootIds.push(selectedCategory);
  }

  if (!rootIds.length) return filters;

  const categories = await dbQuery(
    `SELECT id, parent_id, name, status
       FROM categories
      WHERE COALESCE(status, 'Active') = 'Active'`
  );
  const activeIds = new Set(categories.map((row) => Number(row.id)));
  const scope = new Set();
  let anyValid = false;
  for (const rootId of rootIds) {
    if (!activeIds.has(rootId)) continue;
    anyValid = true;
    for (const id of descendantCategoryIdSet(categories, rootId)) scope.add(id);
  }
  filters.categoryIds = anyValid ? [...scope] : [-1];
  delete filters.category;
  delete filters.categories;
  return filters;
}

export const getVariantFilters = async (req, res) => {
  try {
    const filters = await scopedCatalogFilters(req);
    const payload = await listScopedVariantFilters(filters);
    res.set("Cache-Control", "no-store");
    res.json(payload);
  } catch (error) {
    res.status(500).json({ message: "Failed to load variant filters" });
  }
};

export const getProductVariantDetail = async (req, res) => {
  const id = Number(req.params.id);

  if (!id) {
    return res.status(400).json({ message: "Invalid product ID" });
  }

  try {
    const isAdmin = await adminRequest(req);
    const payload = await getProductVariants(id, { includeCost: isAdmin });
    res.json(isAdmin ? payload : stripConfidentialCostFields(payload));
  } catch (error) {
    res.status(500).json({ message: "Failed to load product variants" });
  }
};

export const updateProductVariantDetail = async (req, res) => {
  const id = Number(req.params.id);

  if (!id) {
    return res.status(400).json({ message: "Invalid product ID" });
  }

  try {
    const payload = await replaceProductVariants(
      id,
      req.body.variantOptions || req.body.variant_options || [],
      req.body.variants || [],
      { allowCostWrite: true }
    );

    res.json({
      message: "Product variants updated successfully",
      ...payload,
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({ message: error.message || "Failed to update product variants" });
  }
};

export const createProduct = async (req, res) => {
  const {
    name,
    description,
    price,
    category_id,
    brand_id,
    brandId,
    image,
    images,
    sku,
    stock_quantity,
    stock,
    reorder_level,
    status,
    barcode,
    weight,
    weight_unit,
    weightUnit,
    dimensions,
    specifications,
    gst_inclusive,
    gstInclusive,
    tags,
    tagIds,
    tag_ids,
    slug,
    meta_title,
    metaTitle,
    meta_description,
    metaDescription,
    seo_description,
    seoDescription,
    focus_keyword,
    focusKeyword,
    search_keywords,
    searchKeywords,
    canonical_url,
    canonicalUrl,
    robots_directive,
    robotsDirective,
    og_image,
    ogImage,
    schema_override_json,
    schemaOverrideJson,
  } = req.body;

  if (!name || !price || !category_id) {
    return res.status(400).json({
      message: "Name, price and category_id are required",
    });
  }

  try {
    const saved = await createProductAtomically(req.body, { allowCostWrite: true });
    const tagInput = tags ?? tagIds ?? tag_ids ?? [];
    syncProductTags(saved.productId, tagInput).finally(() => {});
    const visibleVariants = (saved.variantPayload.variants || []).filter(
      (variant) => variant.status === "Active" && variant.visibility !== "Hidden"
    );

    res.status(201).json({
      message: "Product created successfully",
      product: attachPurchaseCost(
        {
          id: saved.productId,
          slug: saved.slug,
          name,
          description,
          price: Number(price),
          image: image || null,
          category_id: Number(category_id),
          brand_id: Number(brand_id ?? brandId) || null,
          sku: sku || null,
          barcode: barcode || null,
          weight: Number(weight || 0) || null,
          weight_unit: weight_unit || weightUnit || null,
          dimensions: dimensions || null,
          specifications: specifications || null,
          gst_inclusive: gst_inclusive === false || gstInclusive === false || Number(gst_inclusive ?? gstInclusive) === 0 ? 0 : 1,
          stock_quantity: Number(stock_quantity ?? stock ?? 0) || 0,
          reorder_level: Number(reorder_level ?? 0) || 0,
          status: status || "Active",
          tags: Array.isArray(tagInput) ? tagInput : [],
          hasVariants: visibleVariants.length > 0,
          variants: saved.variantPayload.variants,
          variantOptions: saved.variantPayload.variantOptions,
        },
        saved.variantPayload.variants
      ),
    });
  } catch (err) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({
        message: err.message || "Product could not be saved",
      });
    }
    const product = createMockProduct({
      name,
      description,
      price,
      image,
      category_id,
      brand_id: brand_id ?? brandId,
      images,
      sku,
      barcode,
      weight,
      weight_unit: weight_unit ?? weightUnit,
      dimensions,
      specifications,
      gst_inclusive: gst_inclusive ?? gstInclusive,
      stock_quantity: stock_quantity ?? stock,
      reorder_level,
      status,
    });

    return res.status(201).json({
      message: "Product created successfully",
      product,
    });
  }
};

export const updateProduct = async (req, res) => {
  const id = Number(req.params.id);

  if (isNaN(id)) {
    return res.status(400).json({ message: "Invalid product ID" });
  }

  try {
    const saved = await updateProductAtomically(id, req.body, { allowCostWrite: true });
    const tagInput = req.body.tags ?? req.body.tagIds ?? req.body.tag_ids;
    if (tagInput !== undefined) {
      syncProductTags(id, tagInput).finally(() => {});
    }
    res.json({
      message: "Product updated successfully",
      ...attachPurchaseCost({}, saved.variantPayload.variants),
      variants: saved.variantPayload.variants,
      variantOptions: saved.variantPayload.variantOptions,
    });
  } catch (err) {
    if (err?.statusCode) {
      return res.status(err.statusCode).json({
        message: err.message || "Product could not be saved",
      });
    }
    const product = updateMockProduct(id, req.body);
    if (!product) {
      return res.status(404).json({ message: "Product not found" });
    }
    return res.json({ message: "Product updated successfully", product });
  }
};

export const deleteProduct = (req, res) => {
  const id = Number(req.params.id);

  if (isNaN(id)) {
    return res.status(400).json({ message: "Invalid product ID" });
  }

  Product.delete(id, (err) => {
    if (err) {
      if (err.statusCode) {
        return res.status(err.statusCode).json({ message: err.message });
      }
      const product = deleteMockProduct(id);

      if (!product) {
        return res.status(404).json({ message: "Product not found" });
      }

      return res.json({ message: "Product deleted successfully", product });
    }

    res.json({ message: "Product deleted successfully" });
  });
};
