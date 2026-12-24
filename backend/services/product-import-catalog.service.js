import {
  assertAdditionalCategoriesAvailable,
  loadProductCategoryMemberships,
  probeProductCategoryMembership,
  requestedAdditionalCategoryIds,
  syncProductCategoryMembership,
} from "./category-membership.service.js";

let failurePoint = null;

export function setImportCatalogFailurePoint(point) {
  failurePoint = point || null;
}

function maybeFail(point) {
  if (failurePoint === point) {
    const error = new Error(`Forced import catalog failure at ${point}`);
    error.statusCode = 500;
    throw error;
  }
}

export async function resolveImportedAdditionalCategoryIds(productId, additionalSource) {
  const additionalProvided = String(additionalSource || "").trim() !== "";
  let additionalCategoryIds = requestedAdditionalCategoryIds(additionalSource);
  if (!additionalProvided && productId) {
    const existingMemberships = await loadProductCategoryMemberships([productId]).catch(() => []);
    additionalCategoryIds = existingMemberships
      .filter((row) => !row.is_primary)
      .map((row) => Number(row.category_id))
      .filter((id) => id > 0);
  }
  return { additionalProvided, additionalCategoryIds };
}

export async function validateImportedCategoryAssignment({
  primaryCategoryId,
  additionalCategoryIds = [],
  connection,
} = {}) {
  await probeProductCategoryMembership(connection);
  assertAdditionalCategoriesAvailable(additionalCategoryIds);

  const ids = [primaryCategoryId, ...requestedAdditionalCategoryIds(additionalCategoryIds)]
    .map(Number)
    .filter((id) => Number.isInteger(id) && id > 0);
  for (const id of ids) {
    const rows = await new Promise((resolve, reject) => {
      connection.query("SELECT id FROM categories WHERE id = ? LIMIT 1", [id], (error, results) => {
        if (error) reject(error);
        else resolve(results || []);
      });
    });
    if (!rows.length) {
      const error = new Error(
        id === Number(primaryCategoryId) ? "Primary category was not found" : `Additional category ${id} was not found`
      );
      error.statusCode = 400;
      throw error;
    }
  }
}

export async function syncImportedProductMembership(
  connection,
  productId,
  { primaryCategoryId, additionalCategoryIds = [] } = {}
) {
  await validateImportedCategoryAssignment({
    primaryCategoryId,
    additionalCategoryIds,
    connection,
  });
  await syncProductCategoryMembership(
    productId,
    { primaryCategoryId, additionalCategoryIds },
    connection
  );
  maybeFail("membership");
}
