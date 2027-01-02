export function isAvailableOnRequestFlag(value) {
  return value === true || value === 1 || value === "1" || String(value || "").trim().toLowerCase() === "true";
}

export function listingWebsiteStock(product = {}) {
  const variants = Array.isArray(product.variants)
    ? product.variants.filter((variant) => variant.status !== "Inactive" && variant.visibility !== "Hidden")
    : [];
  if (variants.length) {
    return variants.reduce((sum, variant) => sum + (Number(variant.stock) || 0), 0);
  }
  const variantCount = Number(product.variantCount ?? product.variant_count ?? 0) || 0;
  if (variantCount > 0 && (product.variantStock != null || product.variant_stock != null)) {
    return Number(product.variantStock ?? product.variant_stock) || 0;
  }
  return Number(product.stock ?? product.stock_quantity ?? 0) || 0;
}

export function productAvailability(product = {}, selectedStock) {
  const stock = selectedStock == null ? listingWebsiteStock(product) : Number(selectedStock) || 0;
  if (stock > 0) return "in_stock";
  if (isAvailableOnRequestFlag(product.availableOnRequest ?? product.available_on_request)) {
    return "available_on_request";
  }
  return "out_of_stock";
}

export function availabilityLabel(state) {
  if (state === "available_on_request") return "Available on Request";
  if (state === "out_of_stock") return "Out of Stock";
  return "";
}
