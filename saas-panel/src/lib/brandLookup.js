import { getAdminLookup } from "./adminApi";

export async function loadEveryBrandLookup(query = "", catalog) {
  const results = [];
  let page = 1;
  let total = Infinity;

  while (results.length < total && page <= 50) {
    const payload = await getAdminLookup("brands", { q: query, catalog, limit: 200, page });
    const batch = payload.results || payload.options || [];
    total = Number(payload.pagination?.total ?? batch.length);
    results.push(...batch);
    if (!batch.length || results.length >= total) break;
    page += 1;
  }

  return {
    results: results.sort((left, right) => String(left.label || "").localeCompare(String(right.label || ""), "en", {
      sensitivity: "base",
      numeric: true,
    })),
  };
}
