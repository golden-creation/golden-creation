function numberOrNull(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export const SELLABLE_STOCK_POLICY = {
  executionEnabled: false,
  ownerApprovalRequired: true,
  productionActivation: false,
  equatePhysicalToWebsite: false,
  formula: "verified_physical - reserved - non_sellable - outstanding_website_commitments_not_yet_in_physical, converted with verified product/variant UOM",
};

export function computeSellableStockProposal({
  shopStock = null,
  warehouseStock = null,
  shopVerified = false,
  warehouseVerified = false,
  reservedStock = 0,
  nonSellableStock = 0,
  outstandingCommitments = 0,
  websiteUomFactor = null,
  inventoryUom = "",
  websiteUom = "",
} = {}) {
  const shop = numberOrNull(shopStock);
  const warehouse = numberOrNull(warehouseStock);
  if (!shopVerified || !warehouseVerified || shop === null || warehouse === null) {
    return {
      ok: false,
      proposed: null,
      reason: "Verified physical stock is incomplete",
      executionEnabled: false,
    };
  }
  if (!textUom(inventoryUom)) {
    return { ok: false, proposed: null, reason: "Inventory UOM is not configured", executionEnabled: false };
  }
  const physical = shop + warehouse;
  const reserved = Number(reservedStock || 0);
  const nonSellable = Number(nonSellableStock || 0);
  const outstanding = Number(outstandingCommitments || 0);
  let available = physical - reserved - nonSellable - outstanding;
  if (available < 0) available = 0;
  if (textUom(websiteUom) && textUom(inventoryUom) && textUom(websiteUom).toLowerCase() !== textUom(inventoryUom).toLowerCase()) {
    const factor = numberOrNull(websiteUomFactor);
    if (factor == null || factor <= 0) {
      return {
        ok: false,
        proposed: null,
        reason: "Verified website UOM conversion is missing",
        executionEnabled: false,
      };
    }
    available = available / factor;
  }
  return {
    ok: true,
    proposed: available,
    physical,
    reserved,
    nonSellable,
    outstanding,
    reason: "Verified physical stock minus reservations, non-sellable stock and outstanding website commitments",
    executionEnabled: false,
    equatePhysicalToWebsite: false,
  };
}

function textUom(value) {
  return String(value ?? "").trim();
}
