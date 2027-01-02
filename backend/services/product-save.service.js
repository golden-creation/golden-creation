import db from "../config/db.js";
import { Product } from "../models/product.model.js";
import { ensureProductSlug, slugify } from "./seo.service.js";
import {
  getProductVariants,
  persistProductPurchaseCost,
  replaceProductVariants,
} from "./variant.service.js";
import {
  loadProductCategoryMemberships,
  probeProductCategoryMembership,
  syncProductCategoryMembership,
} from "./category-membership.service.js";
import { defaultVariantCost, parsePurchaseCostInput } from "./purchase-cost.service.js";

let failurePoint = null;

export function setProductSaveFailurePoint(point) {
  failurePoint = point || null;
}

function maybeFail(point) {
  if (failurePoint === point) {
    const error = new Error(`Forced product save failure at ${point}`);
    error.statusCode = 500;
    throw error;
  }
}

function query(sql, values = [], connection = db) {
  return new Promise((resolve, reject) => {
    connection.query(sql, values, (error, results) => {
      if (error) reject(error);
      else resolve(results);
    });
  });
}

function callProduct(method, args, connection) {
  return new Promise((resolve, reject) => {
    Product[method](...args, (error, result) => {
      if (error) reject(error);
      else resolve(result);
    }, connection);
  });
}

async function withProductSaveTransaction(work) {
  const connection = await new Promise((resolve, reject) => {
    db.getConnection((error, conn) => (error ? reject(error) : resolve(conn)));
  });
  try {
    await query("START TRANSACTION", [], connection);
    const result = await work(connection);
    await query("COMMIT", [], connection);
    return result;
  } catch (error) {
    try {
      await query("ROLLBACK", [], connection);
    } catch {
      // Keep the original failure.
    }
    throw error;
  } finally {
    connection.release();
  }
}

async function syncProductImageList(productId, primaryImage, images, connection) {
  if (!Array.isArray(images)) return;
  const listed = [...images];
  if (
    primaryImage &&
    !listed.some(
      (value) =>
        String(value?.url || value?.image_url || value?.image || value || "").trim() === String(primaryImage).trim()
    )
  ) {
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

  await query("DELETE FROM product_images WHERE product_id=?", [productId], connection);
  for (const image of unique) {
    await query(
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
      ],
      connection
    );
  }
  await query("UPDATE products SET image=? WHERE id=?", [unique[0]?.url || null, productId], connection);
}

async function assertCategoryIds(primaryCategoryId, additionalCategoryIds, connection) {
  const ids = [primaryCategoryId, ...(additionalCategoryIds || [])]
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0);
  for (const id of ids) {
    const rows = await query("SELECT id FROM categories WHERE id = ? LIMIT 1", [id], connection);
    if (!rows.length) {
      const error = new Error(id === Number(primaryCategoryId) ? "Primary category was not found" : `Additional category ${id} was not found`);
      error.statusCode = 400;
      throw error;
    }
  }
}

function applyDefaultCostToVariants(variants, productCost) {
  if (!productCost.provided) return variants;
  return (variants || []).map((variant) => {
    const hasCost =
      Object.prototype.hasOwnProperty.call(variant, "costPrice") ||
      Object.prototype.hasOwnProperty.call(variant, "cost_price");
    if (hasCost) return variant;
    return { ...variant, costPrice: productCost.value };
  });
}

export async function createProductAtomically(body, { allowCostWrite = true } = {}) {
  const productCost = parsePurchaseCostInput(body);
  if (productCost.provided && !allowCostWrite) {
    const error = new Error("Admin authorization is required to modify purchase cost");
    error.statusCode = 403;
    throw error;
  }

  const additionalCategoryIds = body.additional_category_ids || body.additionalCategoryIds || [];
  const canonicalSlug = await ensureProductSlug(0, body.name, body.slug);

  return withProductSaveTransaction(async (connection) => {
    await probeProductCategoryMembership(connection);
    await assertCategoryIds(body.category_id, additionalCategoryIds, connection);

    const result = await callProduct(
      "create",
      [
        {
          name: body.name,
          description: body.description,
          price: body.price,
          image: body.image,
          category_id: body.category_id,
          brand_id: body.brand_id ?? body.brandId,
          sku: body.sku,
          barcode: body.barcode,
          weight: body.weight,
          weight_unit: body.weight_unit ?? body.weightUnit,
          dimensions: body.dimensions,
          specifications: body.specifications,
          gst_inclusive: body.gst_inclusive ?? body.gstInclusive,
          slug: canonicalSlug,
          meta_title: body.meta_title || body.metaTitle,
          meta_description: body.meta_description || body.metaDescription,
          seo_description: body.seo_description || body.seoDescription,
          focus_keyword: body.focus_keyword || body.focusKeyword,
          search_keywords: body.search_keywords || body.searchKeywords,
          canonical_url: body.canonical_url || body.canonicalUrl,
          robots_directive: body.robots_directive || body.robotsDirective,
          og_image: body.og_image || body.ogImage,
          schema_override_json: body.schema_override_json || body.schemaOverrideJson,
          stock_quantity: body.stock_quantity ?? body.stock,
          reorder_level: body.reorder_level,
          status: body.status,
          available_on_request: body.available_on_request ?? body.availableOnRequest,
        },
      ],
      connection
    );

    const productId = result.insertId;
    maybeFail("after_insert");
    await query("UPDATE products SET slug=? WHERE id=?", [canonicalSlug, productId], connection);

    await syncProductCategoryMembership(
      productId,
      {
        primaryCategoryId: body.category_id,
        additionalCategoryIds,
      },
      connection
    );
    maybeFail("membership");

    await syncProductImageList(productId, body.image, body.images || (body.image ? [body.image] : []), connection);

    const variantOptions = body.variantOptions || body.variant_options || [];
    const variants = applyDefaultCostToVariants(body.variants || [], productCost);
    let variantPayload = { variants: [], variantOptions: [] };
    if ((body.hasVariants || body.has_variants) && variants.length) {
      variantPayload = await replaceProductVariants(productId, variantOptions, variants, {
        connection,
        allowCostWrite,
      });
    } else if (productCost.provided) {
      await persistProductPurchaseCost(productId, productCost.value, {
        connection,
        productSku: body.sku,
        productPrice: body.price,
        productStock: body.stock_quantity ?? body.stock,
        allowCostWrite,
      });
      variantPayload = await getProductVariants(productId, { includeCost: true, connection });
    }
    maybeFail("variants");

    return {
      productId,
      slug: canonicalSlug,
      variantPayload,
    };
  });
}

export async function updateProductAtomically(id, body, { allowCostWrite = true } = {}) {
  const productId = Number(id);
  const productCost = parsePurchaseCostInput(body);
  if (productCost.provided && !allowCostWrite) {
    const error = new Error("Admin authorization is required to modify purchase cost");
    error.statusCode = 403;
    throw error;
  }

  if (body?.slug || body?.name) {
    body.slug = await ensureProductSlug(productId, body.name, body.slug).catch(() => slugify(body.slug || body.name));
  }

  return withProductSaveTransaction(async (connection) => {
    await probeProductCategoryMembership(connection);
    const previous = await query("SELECT id, category_id, sku, price, stock_quantity FROM products WHERE id = ? LIMIT 1", [productId], connection);
    if (!previous.length) {
      const error = new Error("Product not found");
      error.statusCode = 404;
      throw error;
    }

    const previousVariants = await getProductVariants(productId, { includeCost: true, connection });
    await callProduct("update", [productId, body], connection);
    maybeFail("after_insert");

    if (
      body.category_id !== undefined ||
      body.additional_category_ids !== undefined ||
      body.additionalCategoryIds !== undefined
    ) {
      let additionalCategoryIds = body.additional_category_ids ?? body.additionalCategoryIds;
      if (additionalCategoryIds === undefined) {
        const existingMemberships = await loadProductCategoryMemberships([productId], connection).catch(() => []);
        additionalCategoryIds = existingMemberships.filter((row) => !row.is_primary).map((row) => row.category_id);
      }
      await assertCategoryIds(
        body.category_id !== undefined ? body.category_id : previous[0].category_id,
        additionalCategoryIds,
        connection
      );
      await syncProductCategoryMembership(
        productId,
        {
          primaryCategoryId: body.category_id !== undefined ? body.category_id : previous[0].category_id,
          additionalCategoryIds,
        },
        connection
      );
    }
    maybeFail("membership");

    if (Array.isArray(body.images)) {
      await syncProductImageList(productId, body.image, body.images, connection);
    }

    const variantsRequested =
      body.hasVariants !== undefined ||
      body.has_variants !== undefined ||
      body.variants !== undefined ||
      body.variantOptions !== undefined ||
      body.variant_options !== undefined;

    if (variantsRequested) {
      if (body.hasVariants || body.has_variants) {
        await replaceProductVariants(
          productId,
          body.variantOptions || body.variant_options || [],
          applyDefaultCostToVariants(body.variants || [], productCost),
          { connection, allowCostWrite }
        );
      } else {
        await replaceProductVariants(productId, [], [], { connection, allowCostWrite });
      }
    }

    if (productCost.provided) {
      await persistProductPurchaseCost(productId, productCost.value, {
        connection,
        productSku: body.sku || previous[0].sku,
        productPrice: body.price ?? previous[0].price,
        productStock: body.stock_quantity ?? body.stock ?? previous[0].stock_quantity,
        allowCostWrite,
      });
    } else if (variantsRequested && !(body.hasVariants || body.has_variants)) {
      const previousCost = defaultVariantCost(previousVariants.variants);
      if (previousCost !== null) {
        await persistProductPurchaseCost(productId, previousCost, {
          connection,
          productSku: body.sku || previous[0].sku,
          productPrice: body.price ?? previous[0].price,
          productStock: body.stock_quantity ?? body.stock ?? previous[0].stock_quantity,
          allowCostWrite: true,
        });
      }
    }
    maybeFail("variants");

    const variantPayload = await getProductVariants(productId, { includeCost: true, connection });
    return { productId, variantPayload };
  });
}
