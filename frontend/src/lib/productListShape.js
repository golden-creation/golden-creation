/**
 * Product list response shape helpers.
 * Keep free of Vite env / browser globals so Node tests can import them.
 */

/**
 * Decide whether getProducts should return { products, pagination }.
 * Bare `limit` alone must NOT trigger meta — callers that only cap the list
 * expect a plain array (BundleShopping, CorporateOrders, detail fallbacks).
 */
export function shouldIncludeProductsMeta(options) {
  if (!options || typeof options !== "object") return false;
  if (Boolean(options.withMeta)) return true;
  if (String(options.view || "").trim().toLowerCase() === "branded-pens") return true;
  if (options.page || options.paginate) return true;
  return false;
}

/** Normalize getProducts results so callers can safely .map / .filter / .slice. */
export function asProductArray(rows) {
  if (Array.isArray(rows)) return rows;
  if (rows && Array.isArray(rows.products)) return rows.products;
  return [];
}
