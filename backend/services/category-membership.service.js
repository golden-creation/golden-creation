import db from "../config/db.js";

let membershipTableReady = false;
let membershipProbe = null;

function dbQuery(sql, values = [], connection = db) {
  return new Promise((resolve, reject) => {
    connection.query(sql, values, (error, results) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(results);
    });
  });
}

export function isProductCategoryMembershipReady() {
  return membershipTableReady;
}

export function setProductCategoryMembershipReady(ready) {
  membershipTableReady = Boolean(ready);
}

export function resetProductCategoryMembershipProbe() {
  membershipTableReady = false;
  membershipProbe = null;
}

export const MEMBERSHIP_MIGRATION_REQUIRED_MESSAGE =
  "Additional categories require the product category membership migration";

export function requestedAdditionalCategoryIds(value) {
  if (value === undefined || value === null || value === "") return [];
  const list = Array.isArray(value) ? value : String(value).split(/[,\|]/);
  return [...new Set(list.map(Number).filter((id) => Number.isInteger(id) && id > 0))];
}

export function assertAdditionalCategoriesAvailable(
  additionalCategoryIds,
  ready = membershipTableReady
) {
  const ids = requestedAdditionalCategoryIds(additionalCategoryIds);
  if (ids.length && !ready) {
    const error = new Error(MEMBERSHIP_MIGRATION_REQUIRED_MESSAGE);
    error.statusCode = 409;
    throw error;
  }
  return ids;
}

export async function isPublicCategoryActive(categoryId, connection = db) {
  const id = Number(categoryId);
  if (!id) return false;
  const rows = await dbQuery(
    `SELECT id
       FROM categories
      WHERE id = ?
        AND COALESCE(status, 'Active') = 'Active'
      LIMIT 1`,
    [id],
    connection
  );
  return rows.length > 0;
}

export async function probeProductCategoryMembership(connection = db) {
  if (membershipProbe) return membershipProbe;
  membershipProbe = dbQuery(
    `SELECT COUNT(*) AS n
       FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'product_categories'`,
    [],
    connection
  )
    .then((rows) => {
      membershipTableReady = Number(rows?.[0]?.n || 0) > 0;
      return membershipTableReady;
    })
    .catch(() => {
      membershipTableReady = false;
      membershipProbe = null;
      return false;
    });
  return membershipProbe;
}

export function descendantCategoryIds(categories = [], rootId) {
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

export function unionDescendantCategoryIds(categories = [], rootIds = []) {
  const ids = new Set();
  for (const rootId of rootIds) {
    for (const id of descendantCategoryIds(categories, rootId)) ids.add(id);
  }
  return ids;
}

export function categoryMembershipMatchSql(categoryIds = [], { ready = membershipTableReady } = {}) {
  const ids = [...new Set(categoryIds.map(Number).filter((id) => id > 0))];
  if (!ids.length) {
    return { sql: "1 = 0", values: [] };
  }
  const placeholders = ids.map(() => "?").join(", ");
  if (!ready) {
    return {
      sql: `p.category_id IN (${placeholders})`,
      values: ids,
    };
  }
  return {
    sql: `(
      p.category_id IN (${placeholders})
      OR EXISTS (
        SELECT 1
          FROM product_categories pc_match
         WHERE pc_match.product_id = p.id
           AND pc_match.category_id IN (${placeholders})
      )
    )`,
    values: [...ids, ...ids],
  };
}

export function rollupCategoryFacetCounts(categories = [], membershipRows = []) {
  const productsByCategory = new Map();
  for (const row of membershipRows) {
    const productId = Number(row.product_id || row.productId);
    const categoryId = Number(row.category_id || row.categoryId);
    if (!productId || !categoryId) continue;
    if (!productsByCategory.has(categoryId)) productsByCategory.set(categoryId, new Set());
    productsByCategory.get(categoryId).add(productId);
  }

  return categories
    .map((category) => {
      const id = Number(category.id);
      const products = new Set();
      for (const descendantId of descendantCategoryIds(categories, id)) {
        for (const productId of productsByCategory.get(descendantId) || []) {
          products.add(productId);
        }
      }
      return {
        id,
        name: category.name,
        slug: category.slug,
        parent_id: category.parent_id == null ? null : Number(category.parent_id),
        product_count: products.size,
      };
    })
    .filter((row) => row.product_count > 0)
    .sort((left, right) =>
      String(left.name || "").localeCompare(String(right.name || ""), "en", {
        sensitivity: "base",
        numeric: true,
      })
    );
}

export function normalizeCategoryAssignment({ primaryCategoryId, additionalCategoryIds = [] } = {}) {
  const primary = Number(primaryCategoryId) || null;
  const additional = [];
  const seen = new Set(primary ? [primary] : []);
  for (const raw of additionalCategoryIds) {
    const id = Number(raw);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    additional.push(id);
  }
  return { primaryCategoryId: primary, additionalCategoryIds: additional };
}

export async function loadProductCategoryMemberships(productIds = [], connection = db) {
  const ids = [...new Set(productIds.map(Number).filter((id) => id > 0))];
  if (!ids.length) return [];
  await probeProductCategoryMembership(connection);
  const placeholders = ids.map(() => "?").join(", ");
  const primaryRows = await dbQuery(
    `SELECT p.id AS product_id, p.category_id, 1 AS is_primary, 0 AS sort_order,
            c.name, c.slug, c.parent_id
       FROM products p
       LEFT JOIN categories c ON c.id = p.category_id
      WHERE p.id IN (${placeholders})
        AND p.category_id IS NOT NULL`,
    ids,
    connection
  );
  if (!membershipTableReady) {
    return primaryRows.map((row) => ({
      product_id: Number(row.product_id),
      category_id: Number(row.category_id),
      is_primary: true,
      sort_order: 0,
      name: row.name || "",
      slug: row.slug || "",
      parent_id: row.parent_id == null ? null : Number(row.parent_id),
    }));
  }

  const extraRows = await dbQuery(
    `SELECT pc.product_id, pc.category_id, pc.is_primary, pc.sort_order,
            c.name, c.slug, c.parent_id
       FROM product_categories pc
       LEFT JOIN categories c ON c.id = pc.category_id
      WHERE pc.product_id IN (${placeholders})
      ORDER BY pc.is_primary DESC, pc.sort_order ASC, pc.category_id ASC`,
    ids,
    connection
  );

  const merged = [];
  const seen = new Set();
  for (const row of [...primaryRows, ...extraRows]) {
    const productId = Number(row.product_id);
    const categoryId = Number(row.category_id);
    const key = `${productId}:${categoryId}`;
    if (!productId || !categoryId || seen.has(key)) continue;
    seen.add(key);
    merged.push({
      product_id: productId,
      category_id: categoryId,
      is_primary: Boolean(Number(row.is_primary)) || Number(row.category_id) === Number(primaryRows.find((item) => Number(item.product_id) === productId)?.category_id),
      sort_order: Number(row.sort_order || 0),
      name: row.name || "",
      slug: row.slug || "",
      parent_id: row.parent_id == null ? null : Number(row.parent_id),
    });
  }
  return merged;
}

export function categoriesForProduct(memberships = [], productId, primaryCategoryId = null) {
  const rows = memberships.filter((row) => Number(row.product_id) === Number(productId));
  const primaryId = Number(primaryCategoryId) || rows.find((row) => row.is_primary)?.category_id || null;
  return rows
    .map((row) => ({
      id: Number(row.category_id),
      name: row.name || "",
      slug: row.slug || "",
      parent_id: row.parent_id,
      path: row.path || row.name || "",
      is_primary: Number(row.category_id) === Number(primaryId),
      isPrimary: Number(row.category_id) === Number(primaryId),
    }))
    .sort((left, right) => Number(right.is_primary) - Number(left.is_primary));
}

export async function attachCategoriesToProduct(product, connection = db) {
  if (!product?.id) return product;
  const memberships = await loadProductCategoryMemberships([product.id], connection);
  const categories = categoriesForProduct(memberships, product.id, product.category_id);
  return {
    ...product,
    categories,
    categoryIds: categories.map((row) => row.id),
    additionalCategories: categories.filter((row) => !row.is_primary),
    additional_category_ids: categories.filter((row) => !row.is_primary).map((row) => row.id),
  };
}

export async function syncProductCategoryMembership(
  productId,
  { primaryCategoryId, additionalCategoryIds = [] } = {},
  connection = db
) {
  const id = Number(productId);
  if (!id) throw new Error("Product ID is required");
  await probeProductCategoryMembership(connection);
  const assignment = normalizeCategoryAssignment({ primaryCategoryId, additionalCategoryIds });
  assertAdditionalCategoriesAvailable(assignment.additionalCategoryIds);

  if (assignment.primaryCategoryId) {
    const categoryRows = await dbQuery(
      `SELECT id FROM categories WHERE id = ? LIMIT 1`,
      [assignment.primaryCategoryId],
      connection
    );
    if (!categoryRows.length) {
      const error = new Error("Primary category was not found");
      error.statusCode = 400;
      throw error;
    }
  }

  for (const categoryId of assignment.additionalCategoryIds) {
    const categoryRows = await dbQuery(`SELECT id FROM categories WHERE id = ? LIMIT 1`, [categoryId], connection);
    if (!categoryRows.length) {
      const error = new Error(`Additional category ${categoryId} was not found`);
      error.statusCode = 400;
      throw error;
    }
  }

  const previous = await dbQuery(`SELECT category_id FROM products WHERE id = ? LIMIT 1`, [id], connection);
  if (!previous.length) {
    const error = new Error("Product not found");
    error.statusCode = 404;
    throw error;
  }

  await dbQuery(`UPDATE products SET category_id = ? WHERE id = ?`, [assignment.primaryCategoryId, id], connection);

  if (!membershipTableReady) {
    return assignment;
  }

  await dbQuery(`DELETE FROM product_categories WHERE product_id = ?`, [id], connection);
  if (assignment.primaryCategoryId) {
    await dbQuery(
      `INSERT INTO product_categories (product_id, category_id, is_primary, sort_order)
       VALUES (?, ?, 1, 0)`,
      [id, assignment.primaryCategoryId],
      connection
    );
  }
  let sortOrder = 1;
  for (const categoryId of assignment.additionalCategoryIds) {
    await dbQuery(
      `INSERT INTO product_categories (product_id, category_id, is_primary, sort_order)
       VALUES (?, ?, 0, ?)`,
      [id, categoryId, sortOrder],
      connection
    );
    sortOrder += 1;
  }
  return assignment;
}

export async function withCategoryMembershipTransaction(work) {
  const connection = await new Promise((resolve, reject) => {
    db.getConnection((error, conn) => (error ? reject(error) : resolve(conn)));
  });
  try {
    await dbQuery("START TRANSACTION", [], connection);
    const result = await work(connection);
    await dbQuery("COMMIT", [], connection);
    return result;
  } catch (error) {
    try {
      await dbQuery("ROLLBACK", [], connection);
    } catch {
      // Keep the original failure.
    }
    throw error;
  } finally {
    connection.release();
  }
}

export async function productIdsInCategoryScope(categoryIds = [], connection = db) {
  const match = categoryMembershipMatchSql(categoryIds);
  if (match.sql === "1 = 0") return [];
  const rows = await dbQuery(
    `SELECT DISTINCT p.id
       FROM products p
      WHERE ${match.sql}`,
    match.values,
    connection
  );
  return rows.map((row) => Number(row.id));
}
