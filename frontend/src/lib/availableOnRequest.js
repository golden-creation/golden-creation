export function isAvailableOnRequestFlag(value) {
  return value === true || value === 1 || value === "1" || String(value || "").trim().toLowerCase() === "true";
}

function productWebsiteStock(product = {}) {
  return Number(product.stock ?? product.stock_quantity ?? 0) || 0;
}

function visibleActiveVariants(variants = []) {
  return variants.filter(
    (variant) => String(variant.status || "Active") === "Active" && String(variant.visibility || "") !== "Hidden"
  );
}

function visibleVariantCount(product = {}) {
  const raw = product.visibleVariantCount ?? product.visible_variant_count;
  if (raw == null || raw === "") return null;
  return Number(raw) || 0;
}

export function listingWebsiteStock(product = {}) {
  if (Array.isArray(product.variants) && product.variants.length) {
    const visible = visibleActiveVariants(product.variants);
    if (visible.length) {
      return visible.reduce((sum, variant) => sum + (Number(variant.stock) || 0), 0);
    }
    return productWebsiteStock(product);
  }

  const visibleCount = visibleVariantCount(product);
  if (visibleCount != null) {
    if (visibleCount > 0) {
      return Number(product.variantStock ?? product.variant_stock) || 0;
    }
    return productWebsiteStock(product);
  }

  if (product.hasVariants === true || product.has_variants === true) {
    const variantStock = product.variantStock ?? product.variant_stock;
    if (variantStock != null) return Number(variantStock) || 0;
  }
  if (product.hasVariants === false || product.has_variants === false) {
    return productWebsiteStock(product);
  }

  const variantCount = Number(product.variantCount ?? product.variant_count ?? 0) || 0;
  if (variantCount > 0 && (product.variantStock != null || product.variant_stock != null)) {
    return Number(product.variantStock ?? product.variant_stock) || 0;
  }
  return productWebsiteStock(product);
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
