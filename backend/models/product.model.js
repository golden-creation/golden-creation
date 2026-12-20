import db from "../config/db.js";

function clean(value) {
  return String(value ?? "").trim();
}

function slugify(value) {
  return clean(value)
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 180);
}

function queryFirstAvailable(sqlStatements, values, callback) {
  const statements = [...sqlStatements];

  function runNext(lastError) {
    const sql = statements.shift();

    if (!sql) {
      callback(lastError || new Error("No product query available"));
      return;
    }

    db.query(sql, values, (error, results, fields) => {
      if (error) {
        runNext(error);
        return;
      }

      callback(null, results, fields);
    });
  }

  runNext();
}

const productSelectWithImages = `
  SELECT
    p.*,
    c.name AS category_name,
    b.name AS brand_name,
    b.slug AS brand_slug,
    b.logo AS brand_logo,
    GROUP_CONCAT(DISTINCT pi.image_url) AS images,
    GROUP_CONCAT(DISTINCT t.name ORDER BY t.name SEPARATOR ',') AS tags,
    GROUP_CONCAT(DISTINCT t.slug ORDER BY t.name SEPARATOR ',') AS tag_slugs,
    (SELECT COUNT(*) FROM product_variants list_pv WHERE list_pv.product_id = p.id) AS variant_count,
    (SELECT MIN(list_pv.price) FROM product_variants list_pv WHERE list_pv.product_id = p.id AND list_pv.status = 'Active' AND list_pv.visibility <> 'Hidden') AS min_variant_price,
    (SELECT list_pv.compare_price FROM product_variants list_pv WHERE list_pv.product_id = p.id AND list_pv.status = 'Active' AND list_pv.visibility <> 'Hidden' AND list_pv.compare_price > list_pv.price ORDER BY list_pv.is_default DESC, list_pv.id LIMIT 1) AS default_compare_price,
    (SELECT MAX(list_pv.price) FROM product_variants list_pv WHERE list_pv.product_id = p.id AND list_pv.status = 'Active' AND list_pv.visibility <> 'Hidden') AS max_variant_price,
    (SELECT COALESCE(SUM(list_pv.stock), 0) FROM product_variants list_pv WHERE list_pv.product_id = p.id AND list_pv.status = 'Active' AND list_pv.visibility <> 'Hidden') AS variant_stock,
    COALESCE(AVG(CASE WHEN pr.status = 'Published' THEN pr.rating END), 0) AS average_rating,
    COUNT(DISTINCT CASE WHEN pr.status = 'Published' THEN pr.id END) AS review_count
  FROM products p
  LEFT JOIN categories c ON p.category_id = c.id
  LEFT JOIN brands b ON p.brand_id = b.id
  LEFT JOIN product_images pi ON p.id = pi.product_id
  LEFT JOIN product_reviews pr ON p.id = pr.product_id
  LEFT JOIN product_tags pt ON pt.product_id = p.id
  LEFT JOIN tags t ON t.id = pt.tag_id AND t.deleted_at IS NULL
`;

const productSelectWithCategory = `
  SELECT
    p.*,
    c.name AS category_name,
    b.name AS brand_name,
    b.slug AS brand_slug,
    b.logo AS brand_logo,
    (SELECT COUNT(*) FROM product_variants list_pv WHERE list_pv.product_id = p.id) AS variant_count,
    (SELECT MIN(list_pv.price) FROM product_variants list_pv WHERE list_pv.product_id = p.id AND list_pv.status = 'Active' AND list_pv.visibility <> 'Hidden') AS min_variant_price,
    (SELECT list_pv.compare_price FROM product_variants list_pv WHERE list_pv.product_id = p.id AND list_pv.status = 'Active' AND list_pv.visibility <> 'Hidden' AND list_pv.compare_price > list_pv.price ORDER BY list_pv.is_default DESC, list_pv.id LIMIT 1) AS default_compare_price,
    (SELECT MAX(list_pv.price) FROM product_variants list_pv WHERE list_pv.product_id = p.id AND list_pv.status = 'Active' AND list_pv.visibility <> 'Hidden') AS max_variant_price,
    (SELECT COALESCE(SUM(list_pv.stock), 0) FROM product_variants list_pv WHERE list_pv.product_id = p.id AND list_pv.status = 'Active' AND list_pv.visibility <> 'Hidden') AS variant_stock
  FROM products p
  LEFT JOIN categories c ON p.category_id = c.id
  LEFT JOIN brands b ON p.brand_id = b.id
`;

const productSelectOnly = "SELECT * FROM products";
const publicProductSql = "p.status = 'Active' AND p.deleted_at IS NULL";
const publicProductSqlUnaliased = "status = 'Active' AND deleted_at IS NULL";

function buildProductSearchWhere(filters = {}) {
  const values = [];
  const where = [];
  const categoryId = Number(filters.category);
  const brandSlugs = String(filters.brands || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const brandId = Number(filters.brand_id || filters.brandId);
  const tagSlugs = String(filters.tags || filters.tag || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
  const q = String(filters.q || filters.search || "").trim();
  const includeInactive = filters.adminRequest === true;
  const priceMin = Number(filters.price_min ?? filters.priceMin);
  const priceMax = Number(filters.price_max ?? filters.priceMax);
  const availability = String(filters.availability || "").trim().toLowerCase();

  if (!includeInactive) {
    where.push(publicProductSql);
  }

  const categoryIds = Array.isArray(filters.categoryIds)
    ? filters.categoryIds.map(Number).filter((id) => id > 0)
    : [];
  if (categoryIds.length) {
    where.push(`p.category_id IN (${categoryIds.map(() => "?").join(", ")})`);
    values.push(...categoryIds);
  } else if (categoryId) {
    where.push("p.category_id = ?");
    values.push(categoryId);
  }

  const brandedPenCategoryIds = Array.isArray(filters.brandedPenCategoryIds)
    ? filters.brandedPenCategoryIds.map(Number).filter((id) => id > 0)
    : [];
  if (filters.brandedPens === true) {
    where.push("p.brand_id IS NOT NULL");
    where.push(`EXISTS (
      SELECT 1 FROM brands branded_pen_brand
       WHERE branded_pen_brand.id = p.brand_id
         AND branded_pen_brand.deleted_at IS NULL
         AND COALESCE(branded_pen_brand.status, 'Active') = 'Active'
    )`);
    if (brandedPenCategoryIds.length) {
      where.push(`p.category_id IN (${brandedPenCategoryIds.map(() => "?").join(", ")})`);
      values.push(...brandedPenCategoryIds);
    } else {
      where.push("1 = 0");
    }
  }

  if (brandId) {
    where.push("p.brand_id = ?");
    values.push(brandId);
  }

  if (brandSlugs.length) {
    where.push(`b.slug IN (${brandSlugs.map(() => "?").join(", ")})`);
    values.push(...brandSlugs);
  }

  if (tagSlugs.length) {
    where.push(`EXISTS (
      SELECT 1
      FROM product_tags filter_pt
      INNER JOIN tags filter_t ON filter_t.id = filter_pt.tag_id
      WHERE filter_pt.product_id = p.id
        AND filter_t.slug IN (${tagSlugs.map(() => "?").join(", ")})
        AND filter_t.deleted_at IS NULL
    )`);
    values.push(...tagSlugs);
  }

  if (Number.isFinite(priceMin)) {
    where.push("p.price >= ?");
    values.push(priceMin);
  }

  if (Number.isFinite(priceMax)) {
    where.push("p.price <= ?");
    values.push(priceMax);
  }

  if (availability === "in-stock" || availability === "instock") {
    where.push(`COALESCE(
      (SELECT SUM(stock_pv.stock) FROM product_variants stock_pv
        WHERE stock_pv.product_id = p.id AND stock_pv.status = 'Active' AND stock_pv.visibility <> 'Hidden'),
      p.stock_quantity,
      0
    ) > 0`);
  } else if (availability === "out-of-stock" || availability === "outofstock") {
    where.push(`COALESCE(
      (SELECT SUM(stock_pv.stock) FROM product_variants stock_pv
        WHERE stock_pv.product_id = p.id AND stock_pv.status = 'Active' AND stock_pv.visibility <> 'Hidden'),
      p.stock_quantity,
      0
    ) <= 0`);
  }

  if (q) {
    where.push(`(
      p.name LIKE ?
      OR p.sku LIKE ?
      OR p.barcode LIKE ?
      OR CAST(p.id AS CHAR) LIKE ?
      OR p.description LIKE ?
      OR c.name LIKE ?
      OR b.name LIKE ?
      OR b.slug LIKE ?
      OR t.name LIKE ?
      OR t.slug LIKE ?
      OR EXISTS (
        SELECT 1
        FROM product_variants search_pv
        LEFT JOIN variant_attribute_map search_vam ON search_vam.variant_id = search_pv.id
        LEFT JOIN variant_options search_vo ON search_vo.id = search_vam.option_id
        LEFT JOIN variant_option_values search_vov ON search_vov.id = search_vam.value_id
        WHERE search_pv.product_id = p.id
          AND (
            search_pv.sku LIKE ?
            OR search_vo.name LIKE ?
            OR search_vov.value LIKE ?
          )
      )
    )`);
    values.push(
      `%${q}%`,
      `%${q}%`,
      `%${q}%`,
      `%${q}%`,
      `%${q}%`,
      `%${q}%`,
      `%${q}%`,
      `%${q}%`,
      `%${q}%`,
      `%${q}%`,
      `%${q}%`,
      `%${q}%`,
      `%${q}%`
    );
  }

  return { where, values };
}

export const Product = {
  search: (filters = {}, callback) => {
    const { where, values } = buildProductSearchWhere(filters);
    const sortMap = {
      "price-low": "p.price ASC, p.id ASC",
      "price-high": "p.price DESC, p.id ASC",
      name: "p.name ASC, p.id ASC",
      newest: "p.created_at DESC, p.id ASC",
      featured: "p.created_at DESC, p.id ASC",
    };
    const orderBy = sortMap[filters.sort] || "p.created_at DESC, p.id ASC";
    const limit = Math.min(120, Math.max(1, Number(filters.limit) || 120));
    const page = Math.max(1, Number(filters.page) || 1);
    const offset = (page - 1) * limit;
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const includePagination = filters.includePagination === true;

    const runProducts = (total) => {
      queryFirstAvailable(
        [
          `${productSelectWithImages} ${whereSql} GROUP BY p.id ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
          `${productSelectWithCategory} ${whereSql} GROUP BY p.id ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
          `${productSelectOnly} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY id ASC LIMIT ? OFFSET ?`,
        ],
        [...values, limit, offset],
        (error, results) => {
          if (error) {
            callback(error);
            return;
          }
          if (!includePagination) {
            callback(null, results);
            return;
          }
          const safeTotal = Number(total) || 0;
          callback(null, {
            products: results,
            pagination: {
              total: safeTotal,
              page,
              limit,
              totalPages: Math.max(1, Math.ceil(safeTotal / limit) || 1),
            },
          });
        }
      );
    };

    if (!includePagination) {
      runProducts(0);
      return;
    }

    const countSql = `
      SELECT COUNT(DISTINCT p.id) AS total
        FROM products p
        LEFT JOIN categories c ON p.category_id = c.id
        LEFT JOIN brands b ON p.brand_id = b.id
        LEFT JOIN product_tags pt ON pt.product_id = p.id
        LEFT JOIN tags t ON t.id = pt.tag_id AND t.deleted_at IS NULL
      ${whereSql}
    `;

    db.query(countSql, values, (countError, countRows) => {
      if (countError) {
        callback(countError);
        return;
      }
      runProducts(countRows?.[0]?.total || 0);
    });
  },

  getAll: (callback, filters = {}) => {
    const admin = filters.adminRequest === true;
    queryFirstAvailable(
      [
        `${productSelectWithImages} ${admin ? "" : `WHERE ${publicProductSql}`} GROUP BY p.id`,
        `${productSelectWithCategory} ${admin ? "" : `WHERE ${publicProductSql}`} GROUP BY p.id`,
        admin ? productSelectOnly : `${productSelectOnly} WHERE ${publicProductSqlUnaliased}`,
      ],
      [],
      callback
    );
  },

  getAllByCategory: (categoryId, callback, filters = {}) => {
    const admin = filters.adminRequest === true;
    queryFirstAvailable(
      [
        `${productSelectWithImages} WHERE p.category_id = ? ${admin ? "" : `AND ${publicProductSql}`} GROUP BY p.id`,
        `${productSelectWithCategory} WHERE p.category_id = ? ${admin ? "" : `AND ${publicProductSql}`} GROUP BY p.id`,
        `${productSelectOnly} WHERE category_id = ? ${admin ? "" : `AND ${publicProductSqlUnaliased}`}`,
      ],
      [categoryId],
      callback
    );
  },

  getById: (id, callback, filters = {}) => {
    const identifier = clean(id);
    const numericId = /^\d+$/.test(identifier) ? Number(identifier) : 0;
    const admin = filters.adminRequest === true;
    queryFirstAvailable(
      [
        `${productSelectWithImages} WHERE (p.id = ? OR p.slug = ?) ${admin ? "" : `AND ${publicProductSql}`} GROUP BY p.id`,
        `${productSelectWithCategory} WHERE (p.id = ? OR p.slug = ?) ${admin ? "" : `AND ${publicProductSql}`} GROUP BY p.id`,
        `${productSelectOnly} WHERE (id = ? OR slug = ?) ${admin ? "" : `AND ${publicProductSqlUnaliased}`}`,
      ],
      [numericId, identifier],
      callback
    );
  },

  create: (data, callback) => {
    const sql = `
      INSERT INTO products
        (name, slug, meta_title, meta_description, seo_description, focus_keyword,
         search_keywords, canonical_url, robots_directive, og_image, schema_override_json,
         description, price, image, category_id, brand_id, sku, stock_quantity,
         reorder_level, status, barcode, weight, weight_unit, dimensions, specifications,
         gst_inclusive)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    db.query(
      sql,
      [
        data.name,
        slugify(data.slug) || null,
        data.meta_title || data.metaTitle || null,
        data.meta_description || data.metaDescription || null,
        data.seo_description || data.seoDescription || null,
        data.focus_keyword || data.focusKeyword || null,
        data.search_keywords || data.searchKeywords || null,
        data.canonical_url || data.canonicalUrl || null,
        data.robots_directive || data.robotsDirective || "index,follow",
        data.og_image || data.ogImage || null,
        data.schema_override_json || data.schemaOverrideJson || null,
        data.description,
        data.price,
        data.image,
        data.category_id,
        data.brand_id || null,
        data.sku || null,
        Number(data.stock_quantity ?? data.stock ?? 0) || 0,
        Number(data.reorder_level ?? 0) || 0,
        data.status || "Active",
        data.barcode || null,
        data.weight === undefined || data.weight === "" ? null : Number(data.weight) || null,
        data.weight_unit || data.weightUnit || null,
        data.dimensions
          ? typeof data.dimensions === "string"
            ? data.dimensions
            : JSON.stringify(data.dimensions)
          : null,
        data.specifications
          ? typeof data.specifications === "string"
            ? data.specifications
            : JSON.stringify(data.specifications)
          : null,
        data.gst_inclusive === false || Number(data.gst_inclusive) === 0 ? 0 : 1,
      ],
      callback
    );
  },

  addImages: (productId, images, callback) => {
    const values = images.map((image, index) => {
      const media = typeof image === "string" ? { url: image } : image || {};
      return [
        productId,
        media.url || media.image_url || media.image || "",
        media.altText || media.alt_text || media.alt || null,
        media.titleText || media.title_text || null,
        media.caption || null,
        media.description || null,
        media.seoFilename || media.seo_filename || null,
        Number(media.sortOrder ?? media.sort_order ?? index + 1) || index + 1,
        media.key || media.storage_key || null,
      ];
    }).filter((row) => row[1]);
    db.query(
      `INSERT INTO product_images
         (product_id, image_url, alt_text, title_text, caption, description, seo_filename, sort_order, storage_key)
       VALUES ?`,
      [values],
      callback
    );
  },

  update: (id, data, callback) => {
    const sql = `
      UPDATE products
      SET name=?, slug=COALESCE(NULLIF(?, ''), slug),
          meta_title=COALESCE(?, meta_title),
          meta_description=COALESCE(?, meta_description),
          seo_description=COALESCE(?, seo_description),
          focus_keyword=COALESCE(?, focus_keyword),
          search_keywords=COALESCE(?, search_keywords),
          canonical_url=COALESCE(?, canonical_url),
          robots_directive=COALESCE(NULLIF(?, ''), robots_directive),
          og_image=COALESCE(?, og_image),
          schema_override_json=COALESCE(?, schema_override_json),
          description=?, price=?, image=?, category_id=?, brand_id=?, sku=?,
          stock_quantity=?, reorder_level=?, status=?, barcode=?, weight=?,
          weight_unit=?, dimensions=?, specifications=IF(? IS NULL, specifications, ?), gst_inclusive=?
      WHERE id=?
    `;
    db.query(
      sql,
      [
        data.name,
        slugify(data.slug),
        data.meta_title || data.metaTitle || null,
        data.meta_description || data.metaDescription || null,
        data.seo_description || data.seoDescription || null,
        data.focus_keyword || data.focusKeyword || null,
        data.search_keywords || data.searchKeywords || null,
        data.canonical_url || data.canonicalUrl || null,
        data.robots_directive || data.robotsDirective || "index,follow",
        data.og_image || data.ogImage || null,
        data.schema_override_json || data.schemaOverrideJson || null,
        data.description,
        data.price,
        data.image,
        data.category_id,
        data.brand_id || null,
        data.sku || null,
        Number(data.stock_quantity ?? data.stock ?? 0) || 0,
        Number(data.reorder_level ?? 0) || 0,
        data.status || "Active",
        data.barcode || null,
        data.weight === undefined || data.weight === "" ? null : Number(data.weight) || null,
        data.weight_unit || data.weightUnit || null,
        data.dimensions
          ? typeof data.dimensions === "string"
            ? data.dimensions
            : JSON.stringify(data.dimensions)
          : null,
        ...(() => {
          if (data.specifications === undefined) return [null, null];
          const specifications = !data.specifications
            ? "{}"
            : typeof data.specifications === "string"
              ? data.specifications
              : JSON.stringify(data.specifications);
          return [specifications, specifications];
        })(),
        data.gst_inclusive === false || Number(data.gst_inclusive) === 0 ? 0 : 1,
        id,
      ],
      callback
    );
  },

  delete: (id, callback) => {
    const queryOn = (connection, sql, values = []) =>
      new Promise((resolve, reject) => {
        connection.query(sql, values, (error, results) => {
          if (error) reject(error);
          else resolve(results);
        });
      });

    db.getConnection((connectionError, connection) => {
      if (connectionError) {
        callback(connectionError);
        return;
      }

      const finish = (error, result) => {
        connection.release();
        callback(error, result);
      };

      const rollbackAndFinish = (error) => {
        connection.query("ROLLBACK", () => finish(error));
      };

      connection.query("START TRANSACTION", async (startError) => {
        if (startError) {
          finish(startError);
          return;
        }
        try {
          const orderRows = await queryOn(
            connection,
            "SELECT id FROM order_items WHERE product_id = ? LIMIT 1",
            [id]
          );
          if (orderRows?.length) {
            const blocked = new Error("This product is used by existing orders and was not deleted");
            blocked.statusCode = 409;
            throw blocked;
          }

          const membershipTables = await queryOn(
            connection,
            `SELECT COUNT(*) AS n
               FROM information_schema.TABLES
              WHERE TABLE_SCHEMA = DATABASE()
                AND TABLE_NAME = 'product_categories'`
          );
          if (Number(membershipTables?.[0]?.n || 0) > 0) {
            await queryOn(connection, "DELETE FROM product_categories WHERE product_id = ?", [id]);
          }

          const result = await queryOn(connection, "DELETE FROM products WHERE id = ?", [id]);
          await queryOn(connection, "COMMIT");
          finish(null, result);
        } catch (error) {
          if (error && (error.code === "ER_ROW_IS_REFERENCED_2" || error.errno === 1451)) {
            const blocked = new Error("This product is used by existing records and was not deleted");
            blocked.statusCode = 409;
            rollbackAndFinish(blocked);
            return;
          }
          rollbackAndFinish(error);
        }
      });
    });
  },
};
