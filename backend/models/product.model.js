import db from "../config/db.js";
import {
  categoryMembershipMatchSql,
  isProductCategoryMembershipReady,
  probeProductCategoryMembership,
  rollupCategoryFacetCounts,
} from "../services/category-membership.service.js";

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
    (SELECT COUNT(*) FROM product_variants list_pv WHERE list_pv.product_id = p.id AND list_pv.status = 'Active' AND list_pv.visibility <> 'Hidden') AS visible_variant_count,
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
    (SELECT COALESCE(SUM(list_pv.stock), 0) FROM product_variants list_pv WHERE list_pv.product_id = p.id AND list_pv.status = 'Active' AND list_pv.visibility <> 'Hidden') AS variant_stock,
    (SELECT COUNT(*) FROM product_variants list_pv WHERE list_pv.product_id = p.id AND list_pv.status = 'Active' AND list_pv.visibility <> 'Hidden') AS visible_variant_count
  FROM products p
  LEFT JOIN categories c ON p.category_id = c.id
  LEFT JOIN brands b ON p.brand_id = b.id
`;

const productSelectOnly = "SELECT * FROM products";
const publicProductSql = "p.status = 'Active' AND p.deleted_at IS NULL";
const publicProductSqlUnaliased = "status = 'Active' AND deleted_at IS NULL";

const VARIANT_OPTION_QUERY_KEYS = {
  color: ["color", "colour"],
  colour: ["color", "colour"],
  size: ["size"],
  material: ["material"],
  pack: ["pack"],
  pack_size: ["pack size"],
  packSize: ["pack size"],
};

function splitFilterValues(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

export function parseVariantOptionFilters(filters = {}) {
  const groups = [];
  const seen = new Set();

  const addGroup = (optionNames, rawValues) => {
    const values = splitFilterValues(rawValues);
    const names = [...new Set(optionNames.map((name) => String(name || "").trim().toLowerCase()).filter(Boolean))];
    if (!names.length || !values.length) return;
    const key = names.slice().sort().join("|");
    if (seen.has(key)) return;
    seen.add(key);
    groups.push({ key, optionNames: names, values });
  };

  for (const [queryKey, optionNames] of Object.entries(VARIANT_OPTION_QUERY_KEYS)) {
    if (filters[queryKey] != null && String(filters[queryKey]).trim() !== "") {
      addGroup(optionNames, filters[queryKey]);
    }
  }

  const encoded = String(filters.options || filters.variant_options || "").trim();
  if (encoded) {
    for (const part of encoded.split(";")) {
      const [rawName, rawValues] = part.split(":");
      const optionName = String(rawName || "").trim().toLowerCase();
      if (!optionName) continue;
      addGroup([optionName], rawValues);
    }
  }

  return groups;
}

function variantOptionMatchSql(group, values) {
  values.push(...group.optionNames, ...group.values);
  return `EXISTS (
    SELECT 1
      FROM variant_attribute_map filter_vam
      INNER JOIN variant_options filter_vo ON filter_vo.id = filter_vam.option_id
      INNER JOIN variant_option_values filter_vov ON filter_vov.id = filter_vam.value_id
     WHERE filter_vam.variant_id = filter_vpv.id
       AND LOWER(filter_vo.name) IN (${group.optionNames.map(() => "?").join(", ")})
       AND LOWER(filter_vov.value) IN (${group.values.map(() => "?").join(", ")})
  )`;
}

export function appendCatalogAttributeFilters(where, values, filters = {}, options = {}) {
  const omitVariantOption = String(options.omitVariantOption || "").trim().toLowerCase();
  const groups = parseVariantOptionFilters(filters).filter((group) => {
    if (!omitVariantOption) return true;
    return !group.optionNames.includes(omitVariantOption) && group.key !== omitVariantOption;
  });

  if (groups.length) {
    where.push(`EXISTS (
      SELECT 1
        FROM product_variants filter_vpv
       WHERE filter_vpv.product_id = p.id
         AND filter_vpv.status = 'Active'
         AND filter_vpv.visibility <> 'Hidden'
         AND ${groups.map((group) => variantOptionMatchSql(group, values)).join(" AND ")}
    )`);
  }

  const ratingMin = Number(filters.rating_min ?? filters.ratingMin ?? filters.rating);
  if (Number.isFinite(ratingMin) && ratingMin > 0) {
    where.push(`(
      SELECT AVG(rating_pr.rating)
        FROM product_reviews rating_pr
       WHERE rating_pr.product_id = p.id
         AND rating_pr.status = 'Published'
    ) >= ?`);
    values.push(ratingMin);
  }
}

function buildProductSearchWhere(filters = {}, options = {}) {
  const values = [];
  const where = [];
  const omitCategory = options.omitCategory === true;
  const omitBrand = options.omitBrand === true;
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
  if (!omitCategory) {
    if (categoryIds.length) {
      const match = categoryMembershipMatchSql(categoryIds);
      where.push(match.sql);
      values.push(...match.values);
    } else if (categoryId) {
      const match = categoryMembershipMatchSql([categoryId]);
      where.push(match.sql);
      values.push(...match.values);
    }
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
      const match = categoryMembershipMatchSql(brandedPenCategoryIds);
      where.push(match.sql);
      values.push(...match.values);
    } else {
      where.push("1 = 0");
    }
  }

  if (!omitBrand) {
    if (brandId) {
      where.push("p.brand_id = ?");
      values.push(brandId);
    }

    if (brandSlugs.length) {
      where.push(`b.slug IN (${brandSlugs.map(() => "?").join(", ")})`);
      values.push(...brandSlugs);
    }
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

  appendCatalogAttributeFilters(where, values, filters, options);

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
      ${
        isProductCategoryMembershipReady()
          ? `OR EXISTS (
        SELECT 1
          FROM product_categories search_pc
          INNER JOIN categories search_c ON search_c.id = search_pc.category_id
         WHERE search_pc.product_id = p.id
           AND search_c.name LIKE ?
      )`
          : ""
      }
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
      ...(isProductCategoryMembershipReady() ? [`%${q}%`] : []),
      `%${q}%`,
      `%${q}%`,
      `%${q}%`,
    );
  }

  return { where, values };
}

function productSearchJoinSql(whereSql) {
  return `
        FROM products p
        LEFT JOIN categories c ON p.category_id = c.id
        LEFT JOIN brands b ON p.brand_id = b.id
        LEFT JOIN product_tags pt ON pt.product_id = p.id
        LEFT JOIN tags t ON t.id = pt.tag_id AND t.deleted_at IS NULL
      ${whereSql}
  `;
}

function loadProductFacets(filters, done) {
  const categoryWhere = buildProductSearchWhere(filters, { omitCategory: true });
  const brandWhere = buildProductSearchWhere(filters, { omitBrand: true });
  const membershipReady = isProductCategoryMembershipReady();
  const membershipJoin = membershipReady
    ? `INNER JOIN (
         SELECT id AS product_id, category_id
           FROM products
          WHERE category_id IS NOT NULL
         UNION
         SELECT product_id, category_id
           FROM product_categories
       ) facet_membership ON facet_membership.product_id = p.id
       INNER JOIN categories c ON c.id = facet_membership.category_id`
    : `INNER JOIN categories c ON c.id = p.category_id`;

  const categoryFacetWhere = [
    ...categoryWhere.where,
    "c.id IS NOT NULL",
    "COALESCE(c.status, 'Active') = 'Active'",
  ];
  const categoryFacetSql = `
      SELECT p.id AS product_id, c.id AS category_id
        FROM products p
        ${membershipJoin}
        LEFT JOIN brands b ON p.brand_id = b.id
        LEFT JOIN product_tags pt ON pt.product_id = p.id
        LEFT JOIN tags t ON t.id = pt.tag_id AND t.deleted_at IS NULL
       WHERE ${categoryFacetWhere.join(" AND ")}
  `;
  const categoryCatalogSql = `
      SELECT id, name, slug, parent_id
        FROM categories
       WHERE COALESCE(status, 'Active') = 'Active'
  `;

  const brandFacetWhere = [
    ...brandWhere.where,
    "b.id IS NOT NULL",
    "b.deleted_at IS NULL",
    "COALESCE(b.status, 'Active') = 'Active'",
  ];
  const brandFacetSql = `
      SELECT b.id, b.name, b.slug, COUNT(DISTINCT p.id) AS product_count
        FROM products p
        LEFT JOIN categories c ON p.category_id = c.id
        LEFT JOIN brands b ON p.brand_id = b.id
        LEFT JOIN product_tags pt ON pt.product_id = p.id
        LEFT JOIN tags t ON t.id = pt.tag_id AND t.deleted_at IS NULL
       WHERE ${brandFacetWhere.join(" AND ")}
       GROUP BY b.id, b.name, b.slug
      HAVING product_count > 0
       ORDER BY b.name ASC
  `;

  db.query(categoryCatalogSql, (catalogError, catalogRows) => {
    if (catalogError) {
      done(catalogError);
      return;
    }
    db.query(categoryFacetSql, categoryWhere.values, (categoryError, categoryRows) => {
    if (categoryError) {
      done(categoryError);
      return;
    }
    db.query(brandFacetSql, brandWhere.values, (brandError, brandRows) => {
      if (brandError) {
        done(brandError);
        return;
      }
      done(null, {
        categories: rollupCategoryFacetCounts(catalogRows || [], categoryRows || []),
        brands: (brandRows || []).map((row) => ({
          id: Number(row.id),
          name: row.name,
          slug: row.slug,
          product_count: Number(row.product_count) || 0,
        })),
      });
    });
    });
  });
}

function queryAsync(sql, values = []) {
  return new Promise((resolve, reject) => {
    db.query(sql, values, (error, rows) => {
      if (error) reject(error);
      else resolve(rows || []);
    });
  });
}

export async function listScopedVariantFilters(filters = {}) {
  const optionRows = await queryAsync(
    `SELECT DISTINCT vo.name
       FROM variant_options vo
       INNER JOIN variant_attribute_map vam ON vam.option_id = vo.id
       INNER JOIN product_variants pv ON pv.id = vam.variant_id
       INNER JOIN products p ON p.id = pv.product_id
      WHERE pv.status = 'Active'
        AND pv.visibility <> 'Hidden'
        AND p.status = 'Active'
        AND p.deleted_at IS NULL
      ORDER BY vo.name`
  );

  const groups = [];
  for (const optionRow of optionRows) {
    const optionName = String(optionRow.name || "").trim();
    if (!optionName) continue;
    const scoped = buildProductSearchWhere(filters, { omitVariantOption: optionName });
    const where = [
      ...scoped.where,
      "pv.status = 'Active'",
      "pv.visibility <> 'Hidden'",
      "LOWER(vo.name) = ?",
    ];
    const rows = await queryAsync(
      `SELECT vo.id AS option_id, vo.name AS option_name, vov.id AS value_id, vov.value,
              COUNT(DISTINCT p.id) AS product_count
         FROM products p
         LEFT JOIN categories c ON p.category_id = c.id
         LEFT JOIN brands b ON p.brand_id = b.id
         LEFT JOIN product_tags pt ON pt.product_id = p.id
         LEFT JOIN tags t ON t.id = pt.tag_id AND t.deleted_at IS NULL
         INNER JOIN product_variants pv ON pv.product_id = p.id
         INNER JOIN variant_attribute_map vam ON vam.variant_id = pv.id
         INNER JOIN variant_options vo ON vo.id = vam.option_id
         INNER JOIN variant_option_values vov ON vov.id = vam.value_id
        WHERE ${where.join(" AND ")}
        GROUP BY vo.id, vo.name, vov.id, vov.value
       HAVING product_count > 0
        ORDER BY vov.value ASC`,
      [...scoped.values, optionName.toLowerCase()]
    );

    if (!rows.length) continue;
    groups.push({
      id: Number(rows[0].option_id),
      name: rows[0].option_name,
      values: rows.map((row) => ({
        id: Number(row.value_id),
        value: row.value,
        productCount: Number(row.product_count || 0),
      })),
    });
  }

  const ratingScope = buildProductSearchWhere({ ...filters, rating: undefined, rating_min: undefined, ratingMin: undefined });
  const ratingRows = await queryAsync(
    `SELECT COUNT(DISTINCT p.id) AS rated_product_count
       FROM products p
       LEFT JOIN categories c ON p.category_id = c.id
       LEFT JOIN brands b ON p.brand_id = b.id
       LEFT JOIN product_tags pt ON pt.product_id = p.id
       LEFT JOIN tags t ON t.id = pt.tag_id AND t.deleted_at IS NULL
      WHERE ${ratingScope.where.join(" AND ")}
        AND EXISTS (
          SELECT 1 FROM product_reviews rated_pr
           WHERE rated_pr.product_id = p.id
             AND rated_pr.status = 'Published'
        )`,
    ratingScope.values
  );

  return {
    filters: groups,
    ratedProductCount: Number(ratingRows[0]?.rated_product_count || 0),
  };
}

export const Product = {
  search: (filters = {}, callback) => {
    const startSearch = () => {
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
    const includeFacets = filters.includeFacets === true || includePagination;

    const runProducts = (total, facets) => {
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
            facets: facets || { categories: [], brands: [] },
          });
        }
      );
    };

    if (!includePagination) {
      runProducts(0, null);
      return;
    }

    const countSql = `
      SELECT COUNT(DISTINCT p.id) AS total
      ${productSearchJoinSql(whereSql)}
    `;

    db.query(countSql, values, (countError, countRows) => {
      if (countError) {
        callback(countError);
        return;
      }
      const total = countRows?.[0]?.total || 0;
      if (!includeFacets) {
        runProducts(total, null);
        return;
      }
      loadProductFacets(filters, (facetError, facets) => {
        if (facetError) {
          callback(facetError);
          return;
        }
        runProducts(total, facets);
      });
    });
    };
    probeProductCategoryMembership()
      .then(startSearch)
      .catch(() => startSearch());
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
    const run = () => {
      const match = categoryMembershipMatchSql([categoryId]);
      queryFirstAvailable(
        [
          `${productSelectWithImages} WHERE ${match.sql} ${admin ? "" : `AND ${publicProductSql}`} GROUP BY p.id`,
          `${productSelectWithCategory} WHERE ${match.sql} ${admin ? "" : `AND ${publicProductSql}`} GROUP BY p.id`,
        ],
        match.values,
        callback
      );
    };
    const start = () => {
      if (admin) {
        probeProductCategoryMembership().then(run).catch(run);
        return;
      }
      db.query(
        `SELECT id
           FROM categories
          WHERE id = ?
            AND COALESCE(status, 'Active') = 'Active'
          LIMIT 1`,
        [categoryId],
        (statusError, statusRows) => {
          if (statusError) {
            callback(statusError);
            return;
          }
          if (!statusRows?.length) {
            callback(null, []);
            return;
          }
          probeProductCategoryMembership().then(run).catch(run);
        }
      );
    };
    start();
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

  create: (data, callback, connection = db) => {
    const sql = `
      INSERT INTO products
        (name, slug, meta_title, meta_description, seo_description, focus_keyword,
         search_keywords, canonical_url, robots_directive, og_image, schema_override_json,
         description, price, image, category_id, brand_id, sku, stock_quantity,
         reorder_level, status, barcode, weight, weight_unit, dimensions, specifications,
         gst_inclusive, available_on_request)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `;
    connection.query(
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
        data.available_on_request === true || data.availableOnRequest === true || Number(data.available_on_request ?? data.availableOnRequest) === 1 ? 1 : 0,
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

  update: (id, data, callback, connection = db) => {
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
          weight_unit=?, dimensions=?, specifications=IF(? IS NULL, specifications, ?), gst_inclusive=?,
          available_on_request=COALESCE(?, available_on_request)
      WHERE id=?
    `;
    connection.query(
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
        data.available_on_request === undefined && data.availableOnRequest === undefined
          ? null
          : data.available_on_request === true || data.availableOnRequest === true || Number(data.available_on_request ?? data.availableOnRequest) === 1
            ? 1
            : 0,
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
