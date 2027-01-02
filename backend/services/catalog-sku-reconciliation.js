import { preserveItemCode } from "./inventory-reconciliation.js";

export function normalizeSku(value) {
  return preserveItemCode(value).trim();
}

function addIndex(index, sku, row) {
  const key = normalizeSku(sku);
  if (!key) return;
  const current = index.get(key) || [];
  current.push(row);
  index.set(key, current);
}

export function buildCatalogIndex({ products = [], variants = [] } = {}) {
  const productIndex = new Map();
  const variantIndex = new Map();
  const missingSkuProducts = [];
  const missingSkuVariants = [];
  for (const product of products) {
    const sku = normalizeSku(product.sku);
    if (!sku) missingSkuProducts.push(product);
    else addIndex(productIndex, sku, { ...product, sku, identityType: "product" });
  }
  for (const variant of variants) {
    const sku = normalizeSku(variant.sku);
    if (!sku) missingSkuVariants.push(variant);
    else addIndex(variantIndex, sku, { ...variant, sku, identityType: "variant" });
  }
  return { productIndex, variantIndex, missingSkuProducts, missingSkuVariants };
}

export function matchExactSku(code, catalog) {
  const sku = normalizeSku(code);
  if (!sku) return { status: "missing_sku", sku: "", productMatches: [], variantMatches: [] };
  const productMatches = catalog.productIndex.get(sku) || [];
  const variantMatches = catalog.variantIndex.get(sku) || [];
  const total = productMatches.length + variantMatches.length;
  if (total === 0) return { status: "unmatched", sku, productMatches, variantMatches };
  if (total > 1) return { status: "ambiguous", sku, productMatches, variantMatches };
  if (productMatches.length === 1) return { status: "product", sku, productMatches, variantMatches, match: productMatches[0] };
  return { status: "variant", sku, productMatches, variantMatches, match: variantMatches[0] };
}

export function barcodesDiffer(left, right) {
  const a = String(left || "").trim();
  const b = String(right || "").trim();
  if (!a || !b) return false;
  return a !== b;
}

export function uomConflict(busyUom, catalogUom) {
  const busy = String(busyUom || "").trim();
  const catalog = String(catalogUom || "").trim();
  if (!busy || !catalog) return { missing: true, conflict: false };
  return { missing: false, conflict: busy.toLowerCase() !== catalog.toLowerCase() };
}

export function catalogSkuSet(catalog) {
  return new Set([...catalog.productIndex.keys(), ...catalog.variantIndex.keys()]);
}
