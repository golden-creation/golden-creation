import { preserveItemCode } from "./inventory-reconciliation.js";
import { ADJUSTMENT_REASONS, BTC_ALLOCATION_REASONS, MOVEMENT_GATES } from "./inventory-movement-engine.js";

export const MANUAL_ENTRY_GATES = {
  ...MOVEMENT_GATES,
  postingEnabled: false,
  transferExecutionEnabled: false,
  adjustmentExecutionEnabled: false,
  websiteStockWrites: false,
  operationalStockWrites: false,
  googleSheetsSyncEnabled: false,
  busyApiNetworkEnabled: false,
  assumedFactorOne: false,
};

export const DATA_ENTRY_SECTIONS = [
  "busy-import",
  "busy-correction",
  "shop",
  "warehouse",
  "btc",
  "purchase",
  "sales",
  "transfer",
  "adjustment",
];

export const REVIEW_SECTIONS = ["overview", "website-sync", "reports", "sheets"];

export const SECTION_FIELDS = {
  "busy-import": ["snapshotDate", "busyItemCode", "uom", "closingQty", "sourceReference"],
  "busy-correction": ["originalItemCode", "reviewedItemCode", "sku", "remarks"],
  shop: ["productName", "itemCode", "uom", "previousCount", "newCount", "countDate"],
  warehouse: ["productName", "itemCode", "uom", "previousCount", "newCount", "countDate"],
  btc: ["caseId", "reason", "quantity", "remarks"],
  purchase: ["voucherNo", "voucherDate", "party", "itemCode", "quantity", "uom", "voucherLineId"],
  sales: ["voucherNo", "voucherDate", "party", "itemCode", "quantity", "uom", "voucherLineId"],
  transfer: ["sourceBucket", "destinationBucket", "itemCode", "quantity", "uom", "transferDate"],
  adjustment: ["bucket", "itemCode", "reason", "direction", "quantity", "uom", "evidence", "adjustmentDate"],
};

function text(value) {
  return String(value ?? "").trim();
}

function httpError(message, status) {
  const error = new Error(message);
  error.status = status;
  return error;
}

export function normalizeSection(section) {
  const value = text(section);
  if (value === "godown") return "warehouse";
  return value;
}

export function catalogIdentity(row = {}) {
  const productId = Number(row.productId || 0);
  const variantId = row.variantId ? Number(row.variantId) : 0;
  if (productId) return `${productId}:${variantId}`;
  const code = preserveItemCode(row.itemCode || row.busyItemCode || row.sku || "").trim().toLowerCase();
  return code ? `code:${code}` : "";
}

export function isBlankCount(value) {
  return value === null || value === undefined || text(value) === "";
}

export function isExplicitZero(value) {
  return !isBlankCount(value) && Number(value) === 0;
}

export function parseQuantity(value, { allowBlank = false, allowZero = true } = {}) {
  if (isBlankCount(value)) {
    if (allowBlank) return { blank: true, value: null };
    return { blank: false, error: "Quantity is required" };
  }
  const parsed = Number(String(value).replace(/,/g, ""));
  if (!Number.isFinite(parsed)) return { error: "Quantity must be numeric" };
  if (parsed < 0) return { error: "Negative quantity is not allowed" };
  if (!allowZero && parsed === 0) return { error: "Quantity must be greater than zero" };
  return { blank: false, value: parsed };
}

export function parseClipboardGrid(raw) {
  const textValue = String(raw || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!textValue.trim()) return [];
  return textValue.split("\n").filter((line) => line.length).map((line) => line.split("\t"));
}

export function duplicateContextKey(section, row = {}, context = {}) {
  const identity = catalogIdentity(row);
  if (section === "shop" || section === "warehouse") {
    return `${section}|${identity}|${text(row.countDate || context.countDate)}`;
  }
  if (section === "busy-import") {
    return `${section}|${preserveItemCode(row.busyItemCode || row.itemCode).trim().toLowerCase()}|${text(row.snapshotDate || context.snapshotDate)}`;
  }
  if (section === "purchase" || section === "sales") {
    return `${section}|${text(row.voucherNo)}|${text(row.voucherLineId || row.lineId)}|${preserveItemCode(row.itemCode).trim().toLowerCase()}`;
  }
  if (section === "transfer") {
    return `${section}|${text(row.sourceBucket || context.sourceBucket)}|${text(row.destinationBucket || context.destinationBucket)}|${identity}|${text(row.transferDate || context.transferDate)}`;
  }
  if (section === "adjustment") {
    return `${section}|${identity}|${text(row.reason)}|${text(row.quantity)}|${text(row.adjustmentDate || context.adjustmentDate)}`;
  }
  if (section === "btc") {
    return `${section}|${text(row.caseId)}|${text(row.reason)}|${text(row.quantity)}`;
  }
  if (section === "busy-correction") {
    return `${section}|${preserveItemCode(row.originalItemCode || row.itemCode).trim().toLowerCase()}|${text(row.reviewedItemCode || row.sku)}`;
  }
  return `${section}|${identity}`;
}

function requireVerifiedUom(row, catalogRow) {
  const requested = text(row.uom);
  const verified = text(catalogRow?.inventoryUom || row.verifiedUom);
  if (!verified) return "Verified UOM is missing";
  if (requested && requested.toLowerCase() !== verified.toLowerCase()) {
    return "UOM does not match the verified inventory UOM";
  }
  if (row.assumedFactorOne) return "Conversion factor 1 was assumed";
  return "";
}

export function validateManualEntryRow(sectionInput, row = {}, catalogRow = null, context = {}) {
  const section = normalizeSection(sectionInput);
  const errors = [];
  const identity = catalogIdentity({ ...row, productId: row.productId || catalogRow?.productId, variantId: row.variantId || catalogRow?.variantId });

  if (DATA_ENTRY_SECTIONS.includes(section) && section !== "btc" && section !== "busy-correction") {
    if (!identity && !preserveItemCode(row.itemCode || row.busyItemCode || "").trim()) {
      errors.push("Product, SKU, BUSY code, or barcode is required");
    }
    if (catalogRow?.matchStatus === "ambiguous") errors.push("Ambiguous catalog identity");
    if (catalogRow?.matchStatus === "unmatched") errors.push("Unmatched catalog identity");
    if (catalogRow && catalogRow.variantRequired && !catalogRow.variantId && catalogRow.hasVariants) {
      errors.push("Variant selection is required");
    }
  }

  if (section === "shop" || section === "warehouse") {
    if (isBlankCount(row.newCount ?? row.proposedQty)) {
      return {
        section,
        identity,
        status: "pending",
        counted: false,
        label: "Not Counted",
        errors: [],
        uom: text(row.uom || catalogRow?.inventoryUom),
      };
    }
    const qty = parseQuantity(row.newCount ?? row.proposedQty, { allowZero: true });
    if (qty.error) errors.push(qty.error);
    const uomError = requireVerifiedUom(row, catalogRow);
    if (uomError) errors.push(uomError);
    if (!text(row.countDate || context.countDate)) errors.push("Count date is required");
  } else if (section === "busy-import") {
    if (!text(row.snapshotDate || context.snapshotDate)) errors.push("Snapshot date is required");
    if (!preserveItemCode(row.busyItemCode || row.itemCode || "").trim()) errors.push("BUSY item code is required");
    const qty = parseQuantity(row.closingQty, { allowZero: true });
    if (qty.error) errors.push(qty.error);
    const uomError = requireVerifiedUom(row, catalogRow);
    if (uomError) errors.push(uomError);
    if (!text(row.sourceReference || context.sourceReference)) errors.push("Source reference is required");
  } else if (section === "busy-correction") {
    if (!preserveItemCode(row.originalItemCode || row.itemCode || "").trim()) errors.push("Original BUSY item code is required");
    if (!text(row.remarks)) errors.push("Remarks are required");
    if (!text(row.reviewedItemCode || row.sku)) errors.push("Reviewed item code or SKU is required");
  } else if (section === "btc") {
    if (!text(row.caseId)) errors.push("BTC case is required");
    if (!BTC_ALLOCATION_REASONS.includes(text(row.reason))) errors.push("Authorized BTC reason is required");
    const qty = parseQuantity(row.quantity, { allowZero: false });
    if (qty.error) errors.push(qty.error);
  } else if (section === "purchase" || section === "sales") {
    if (!text(row.voucherNo)) errors.push("Voucher number is required");
    if (!text(row.voucherDate || context.voucherDate)) errors.push("Voucher date is required");
    if (!text(row.party || context.party)) errors.push("Party is required");
    if (!text(row.voucherLineId || row.lineId)) errors.push("Stable voucher line identity is required");
    const qty = parseQuantity(row.quantity, { allowZero: false });
    if (qty.error) errors.push(qty.error);
    const uomError = requireVerifiedUom(row, catalogRow);
    if (uomError) errors.push(uomError);
  } else if (section === "transfer") {
    const source = text(row.sourceBucket || context.sourceBucket);
    const destination = text(row.destinationBucket || context.destinationBucket);
    if (!["shop", "warehouse"].includes(source) || !["shop", "warehouse"].includes(destination)) {
      errors.push("Transfers are limited to Shop and Warehouse");
    }
    if (source && source === destination) errors.push("Same-location transfer is not allowed");
    const qty = parseQuantity(row.quantity, { allowZero: false });
    if (qty.error) errors.push(qty.error);
    const uomError = requireVerifiedUom(row, catalogRow);
    if (uomError) errors.push(uomError);
    if (!text(row.transferDate || context.transferDate)) errors.push("Transfer date is required");
  } else if (section === "adjustment") {
    if (!ADJUSTMENT_REASONS.includes(text(row.reason))) errors.push("Operation-specific adjustment reason is required");
    if (!text(row.evidence)) errors.push("Supporting evidence is required");
    const qty = parseQuantity(row.quantity, { allowZero: false });
    if (qty.error) errors.push(qty.error);
    const uomError = requireVerifiedUom(row, catalogRow);
    if (uomError) errors.push(uomError);
    const bucket = text(row.bucket || context.bucket);
    if (bucket && !["shop", "warehouse"].includes(bucket)) errors.push("Adjustments are limited to Shop and Warehouse");
  } else if (REVIEW_SECTIONS.includes(section)) {
    errors.push("This section does not accept arbitrary stock editing");
  } else {
    errors.push("Unknown inventory section");
  }

  return {
    section,
    identity,
    status: errors.length ? "rejected" : "accepted",
    counted: section === "shop" || section === "warehouse" ? true : undefined,
    errors,
    uom: text(row.uom || catalogRow?.inventoryUom),
    verifiedUom: text(catalogRow?.inventoryUom || row.verifiedUom),
  };
}

export function reviewManualEntryRows(sectionInput, rows = [], context = {}) {
  const section = normalizeSection(sectionInput);
  const seen = new Map();
  const reviewed = (rows || []).map((row, index) => {
    const catalogRow = row.catalogMatch || null;
    const result = validateManualEntryRow(section, row, catalogRow, context);
    const key = duplicateContextKey(section, row, context);
    const errors = [...result.errors];
    if (result.status !== "pending" && key && seen.has(key)) {
      errors.push("Duplicate product or voucher identity in this batch");
    } else if (result.status !== "pending" && key) {
      seen.set(key, index);
    }
    const status = result.status === "pending" ? "pending" : (errors.length ? "rejected" : "accepted");
    return {
      ...row,
      rowNumber: index + 1,
      ...result,
      errors,
      status,
    };
  });
  return {
    section,
    rows: reviewed,
    accepted: reviewed.filter((row) => row.status === "accepted").length,
    rejected: reviewed.filter((row) => row.status === "rejected").length,
    pending: reviewed.filter((row) => row.status === "pending").length,
    gates: MANUAL_ENTRY_GATES,
    postingEnabled: false,
    operationalStockChanged: false,
    websiteStockChanged: false,
    assumedFactorOne: false,
  };
}

export function assertDataEntrySection(sectionInput) {
  const section = normalizeSection(sectionInput);
  if (!DATA_ENTRY_SECTIONS.includes(section)) {
    throw httpError("This inventory section does not accept stock entry", 422);
  }
  return section;
}

export function transferConservesCompanyStock(line = {}) {
  if (line.combinedBefore == null || line.combinedAfter == null) return false;
  return String(line.combinedBefore) === String(line.combinedAfter);
}
