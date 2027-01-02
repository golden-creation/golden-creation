/**
 * Attach verified BUSY book stock to catalog inventory rows.
 * Website stock_quantity is not BUSY stock. Missing verified data stays unsynced.
 * Does not write stock quantities.
 */

function finiteQuantity(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function verifiedBusyStockForProduct(product = {}, snapshot = {}) {
  if (snapshot?.currentBusyStockReadable !== true) {
    return { verifiedBusyStock: null, busyStockSynced: false };
  }
  const byProduct = snapshot.byProduct instanceof Map ? snapshot.byProduct : new Map();
  const row = byProduct.get(Number(product.id));
  const quantity = finiteQuantity(row?.inventoryQuantity);
  if (quantity === null) {
    return { verifiedBusyStock: null, busyStockSynced: false };
  }
  return { verifiedBusyStock: quantity, busyStockSynced: true };
}

export function attachVerifiedBusyStock(products = [], snapshot = {}) {
  return (Array.isArray(products) ? products : []).map((product) => ({
    ...product,
    ...verifiedBusyStockForProduct(product, snapshot),
  }));
}

export async function loadVerifiedBusyStockSnapshot(query) {
  try {
    const { loadApprovedVerifiedBusySnapshot } = await import("./busy-verified-snapshot.service.js");
    return await loadApprovedVerifiedBusySnapshot(query);
  } catch {
    return { currentBusyStockReadable: false, snapshot: null, byIdentity: new Map(), byProduct: new Map() };
  }
}
