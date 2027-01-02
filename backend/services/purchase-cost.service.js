const COST_KEYS = ["cost_price", "costPrice", "purchase_price", "purchasePrice", "purchase_cost", "purchaseCost"];

export function readPurchaseCostInput(source = {}) {
  for (const key of COST_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source, key)) {
      return { provided: true, raw: source[key] };
    }
  }
  return { provided: false, raw: undefined };
}

export function parsePurchaseCost(value) {
  if (value === undefined) return { provided: false, value: undefined };
  if (value === null || value === "") return { provided: true, value: null };
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    const error = new Error("Purchase cost must be a valid non-negative number");
    error.statusCode = 400;
    throw error;
  }
  return { provided: true, value: Number(parsed.toFixed(2)) };
}

export function parsePurchaseCostInput(source = {}) {
  const input = readPurchaseCostInput(source);
  if (!input.provided) return { provided: false, value: undefined };
  return parsePurchaseCost(input.raw);
}

export function requestIncludesPurchaseCost(body = {}) {
  if (readPurchaseCostInput(body).provided) return true;
  const variants = Array.isArray(body.variants) ? body.variants : [];
  return variants.some((variant) => readPurchaseCostInput(variant).provided);
}

export function defaultVariantCost(variants = []) {
  const rows = Array.isArray(variants) ? variants : [];
  const preferred =
    rows.find((variant) => variant.isDefault || variant.is_default) ||
    rows[0] ||
    null;
  if (!preferred) return null;
  const parsed = parsePurchaseCost(preferred.costPrice ?? preferred.cost_price ?? null);
  return parsed.value ?? null;
}

export function attachPurchaseCost(product, variants = []) {
  if (!product) return product;
  const cost = defaultVariantCost(variants);
  return {
    ...product,
    cost_price: cost,
    costPrice: cost,
  };
}
