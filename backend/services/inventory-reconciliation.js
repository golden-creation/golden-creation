const SCALE = 1_000_000;

export const DISPLAY = {
  NOT_IMPORTED: "Not Imported",
  NOT_RECORDED: "Not Recorded",
  NOT_COUNTED: "Not Counted",
  NOT_CONFIGURED: "Not Configured",
  UNVERIFIED: "Unverified",
  VERIFIED: "Verified",
  VARIANT_PENDING: "Variant count pending",
};

function text(value) {
  if (value === null || value === undefined) return "";
  return String(value).trim();
}

export function preserveItemCode(value) {
  if (value === null || value === undefined) return "";
  return String(value);
}

function quantity(value) {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function sameQuantity(left, right) {
  return Math.round(Number(left) * SCALE) === Math.round(Number(right) * SCALE);
}

function zeroIsVerified(quantityValue, verified) {
  return quantityValue !== 0 || verified === true;
}

export function classifyPhysicalCount({
  recorded = false,
  quantity: rawQuantity = null,
  verified = false,
  variantPending = false,
} = {}) {
  if (variantPending) {
    return {
      recorded: false,
      quantity: null,
      verified: false,
      status: "variant_pending",
      label: DISPLAY.VARIANT_PENDING,
    };
  }
  if (!recorded) {
    return {
      recorded: false,
      quantity: null,
      verified: false,
      status: "not_recorded",
      label: DISPLAY.NOT_RECORDED,
    };
  }
  const parsed = quantity(rawQuantity);
  if (parsed === null) {
    return {
      recorded: true,
      quantity: null,
      verified: false,
      status: "invalid",
      label: "Invalid quantity",
    };
  }
  if (parsed === 0 && verified !== true) {
    return {
      recorded: true,
      quantity: 0,
      verified: false,
      status: "unverified_zero",
      label: `${DISPLAY.UNVERIFIED} zero`,
    };
  }
  return {
    recorded: true,
    quantity: parsed,
    verified: parsed !== 0 || verified === true,
    status: parsed === 0 ? "verified_zero" : "verified",
    label: parsed === 0 ? "Verified zero" : DISPLAY.VERIFIED,
  };
}

export function classifySkuMapping({ itemCode = "", mapped = false, ambiguous = false } = {}) {
  const code = preserveItemCode(itemCode).trim();
  if (!code) return { status: "unmapped", label: "Unmapped SKU" };
  if (ambiguous) return { status: "ambiguous", label: "Ambiguous SKU" };
  if (!mapped) return { status: "unmapped", label: "Unmapped SKU" };
  return { status: "mapped", label: "Mapped" };
}

export function compatibleUom(inventoryUom, busyUom) {
  const left = text(inventoryUom).toLowerCase();
  const right = text(busyUom).toLowerCase();
  if (!left || !right) return false;
  return left === right;
}

export function calculateBtcDifference({
  busyBookStock = null,
  shopCount = null,
  warehouseCount = null,
  countsVerified = false,
  skuMapped = false,
  uomCompatible = false,
  variantPending = false,
} = {}) {
  const busy = quantity(busyBookStock);
  const shop = quantity(shopCount);
  const warehouse = quantity(warehouseCount);
  if (
    busy === null
    || shop === null
    || warehouse === null
    || countsVerified !== true
    || skuMapped !== true
    || uomCompatible !== true
    || variantPending === true
  ) {
    return null;
  }
  if (busy < 0 || shop < 0 || warehouse < 0) return null;
  return Number((busy - (shop + warehouse)).toFixed(6));
}

export function classifyReconciliationStatus(item = {}) {
  const sku = classifySkuMapping(item);
  const variantPending = item.variantPending === true;
  const shop = classifyPhysicalCount({
    recorded: item.shopRecorded,
    quantity: item.shopStock,
    verified: item.shopVerified,
    variantPending,
  });
  const warehouse = classifyPhysicalCount({
    recorded: item.warehouseRecorded,
    quantity: item.warehouseStock,
    verified: item.warehouseVerified,
    variantPending,
  });
  const busy = quantity(item.busyBookStock);
  const inventoryUom = text(item.inventoryUom);
  const busyUom = text(item.busyUom);
  const uomCompatible = compatibleUom(inventoryUom, busyUom);
  const countsVerified = shop.verified === true && warehouse.verified === true
    && shop.quantity !== null && warehouse.quantity !== null
    && shop.quantity >= 0 && warehouse.quantity >= 0;
  const btcDifference = calculateBtcDifference({
    busyBookStock: item.busyBookStock,
    shopCount: shop.quantity,
    warehouseCount: warehouse.quantity,
    countsVerified,
    skuMapped: sku.status === "mapped",
    uomCompatible,
    variantPending,
  });

  const blockers = [];
  if (sku.status !== "mapped") blockers.push(sku.status);
  if (variantPending) blockers.push("variant_pending");
  if (busy === null) blockers.push("missing_busy");
  if (busy !== null && busy < 0) blockers.push("negative_busy_book");
  if (!inventoryUom) blockers.push("uom_not_configured");
  if (inventoryUom && busy !== null && !uomCompatible) blockers.push("incompatible_uom");
  if (shop.status === "not_recorded" || warehouse.status === "not_recorded") blockers.push("missing_counts");
  if (shop.status === "unverified_zero" || warehouse.status === "unverified_zero") blockers.push("unverified_counts");
  if (item.countConflict) blockers.push("count_conflict");
  if (item.countStale) blockers.push("stale_counts");
  if (shop.status === "invalid" || warehouse.status === "invalid") blockers.push("invalid_quantities");
  if ((shop.quantity !== null && shop.quantity < 0) || (warehouse.quantity !== null && warehouse.quantity < 0)) {
    blockers.push("invalid_quantities");
  }

  let status = "red";
  if (!blockers.length && btcDifference !== null) {
    status = sameQuantity(btcDifference, 0) ? "green" : "orange";
  }

  const countVerification = variantPending
    ? DISPLAY.VARIANT_PENDING
    : shop.status === "not_recorded"
      ? DISPLAY.NOT_COUNTED
      : warehouse.status === "not_recorded"
      ? DISPLAY.NOT_RECORDED
      : shop.status === "unverified_zero" || warehouse.status === "unverified_zero"
        ? DISPLAY.UNVERIFIED
        : shop.status === "invalid" || warehouse.status === "invalid"
          ? "Invalid quantity"
          : DISPLAY.VERIFIED;

  return {
    skuStatus: sku.status,
    skuLabel: sku.label,
    shop,
    warehouse,
    totalPhysical: shop.quantity === null || warehouse.quantity === null
      ? null
      : Number((shop.quantity + warehouse.quantity).toFixed(6)),
    busyBookStock: busy,
    busyLabel: busy === null ? DISPLAY.NOT_IMPORTED : busy,
    inventoryUom: inventoryUom || DISPLAY.NOT_CONFIGURED,
    btcDifference,
    btcLabel: btcDifference === null ? DISPLAY.NOT_IMPORTED : btcDifference,
    countVerification,
    reconciliationStatus: status,
    blockers,
    uomCompatible,
  };
}

export function websitePhysicalComparison({
  websiteStock = null,
  shopStock = null,
  warehouseStock = null,
  shopVerified = false,
  warehouseVerified = false,
  variantPending = false,
} = {}) {
  if (variantPending) {
    return { status: "variant_pending", label: DISPLAY.VARIANT_PENDING };
  }
  const shop = quantity(shopStock);
  const warehouse = quantity(warehouseStock);
  if (shop === null || warehouse === null) {
    return { status: "not_recorded", label: DISPLAY.NOT_RECORDED };
  }
  if (!zeroIsVerified(shop, shopVerified) || !zeroIsVerified(warehouse, warehouseVerified)) {
    return { status: "unverified", label: DISPLAY.UNVERIFIED };
  }
  const website = quantity(websiteStock) ?? 0;
  return sameQuantity(website, shop + warehouse)
    ? { status: "balanced", label: "Website matches physical" }
    : { status: "mismatch", label: "Website differs from physical" };
}

export function displayQuantityOrLabel(value, missingLabel) {
  if (value === null || value === undefined || value === "") return missingLabel;
  return value;
}

export function reconciliationExportValue(value, missingLabel) {
  if (value === null || value === undefined || value === "") return missingLabel;
  return value;
}
