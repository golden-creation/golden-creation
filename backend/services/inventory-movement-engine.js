import crypto from "node:crypto";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { catalogIdentityKey, normalizeCatalogIdentity } from "./catalog-identity-conflicts.js";
import { convertBusyQuantityToInventoryUom } from "./busy-verified-snapshot.service.js";
import {
  displayUnitForConfig,
  lookupConversionFactor,
  resolveEnteredUnitId,
  uomFromUnitConfigContext,
} from "./inventory-unit-config.js";
import { TRANSACTION_GATES } from "./inventory-transaction-engine.js";

export const MOVEMENT_GATES = {
  ...TRANSACTION_GATES,
  transferExecutionEnabled: false,
  adjustmentExecutionEnabled: false,
  btcPostingEnabled: false,
};

export const TRANSFER_STATES = ["draft", "submitted", "approved", "in_transit", "received", "rejected", "cancelled"];
export const ADJUSTMENT_REASONS = [
  "damaged",
  "missing",
  "excess",
  "counting_correction",
  "supplier_return",
  "write_off",
];
export const BTC_RESOLUTION_STATUSES = [
  "prepared",
  "allocated",
  "awaiting_busy_posting",
  "posting_confirmed",
  "resolved",
  "rejected",
];
export const BTC_ALLOCATION_REASONS = ["damaged", "untraceable", "bill_to_cut", "excess", "other"];

function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

export function quantityText(value) {
  if (value === null || value === undefined || value === "") return "";
  const text = String(value).trim().replace(/,/g, "");
  if (!text || !Number.isFinite(Number(text))) return "";
  return Number(text).toFixed(6);
}

export function quantityNumber(value) {
  const text = quantityText(value);
  return text === "" ? null : Number(text);
}

export function movementIdentity({ kind, itemCode, catalogIdentity, sourceRef, lineRef = "1" }) {
  return [kind, catalogIdentity || "", preserveItemCode(itemCode || ""), sourceRef || "", lineRef].join("|");
}

function conversionFor(line, context) {
  if (!line.productId) return { ok: false, blocked: true, reason: "unmapped_item", assumedFactorOne: false };
  if (line.variantId) return { ok: false, blocked: true, reason: "variant_conversion_unverified", assumedFactorOne: false };
  return convertBusyQuantityToInventoryUom(context.unitConfig, {
    productId: line.productId,
    quantity: line.quantity,
    uom: line.uom || line.inventoryUom,
  });
}

function unitName(context, unitId) {
  const alias = displayUnitForConfig({ main_unit_id: unitId }, context.aliases || []);
  if (alias) return alias;
  const unit = (context.units || []).find((row) => Number(row.id) === Number(unitId));
  return String(unit?.code || "").trim();
}

function transferConversionFor(line, context) {
  const unitConfig = context.unitConfig;
  const entered = String(line.uom || line.inventoryUom || "").trim();
  let conversion = conversionFor(line, context);
  if (!unitConfig || !line.productId || line.variantId) return conversion;
  if (conversion.reason === "unknown_alias") {
    const resolved = resolveEnteredUnitId(unitConfig.aliases || [], unitConfig.units || [], entered);
    if (resolved.unitId) {
      conversion = convertBusyQuantityToInventoryUom({
        ...unitConfig,
        aliases: [...(unitConfig.aliases || []), { unit_id: resolved.unitId, alias: entered, normalized_alias: entered }],
      }, { productId: line.productId, quantity: line.quantity, uom: entered });
      if (conversion.ok) {
        const mapped = uomFromUnitConfigContext(unitConfig, line.productId);
        conversion = { ...conversion, inventoryUom: mapped.uom || "" };
      }
    }
  }
  if (!conversion.ok) return conversion;
  const product = (unitConfig.products || []).find((row) => Number(row.id) === Number(line.productId));
  const config = (unitConfig.configs || []).find((row) => Number(row.id) === Number(product?.active_unit_config_id));
  if (!config) return conversion;
  const baseFactor = lookupConversionFactor(unitConfig.conversions || [], config.id, config.base_unit_id).factor;
  if (baseFactor === "1.0000000000" && conversion.inventoryFactorToBase !== "1.0000000000") {
    const baseUom = unitName(unitConfig, config.base_unit_id);
    if (baseUom) {
      return { ...conversion, inventoryQuantity: conversion.baseQuantity, inventoryUom: baseUom };
    }
  }
  return { ...conversion, inventoryUom: conversion.inventoryUom || unitName(unitConfig, config.main_unit_id) };
}

function resolveCatalog(line, catalog = []) {
  if (line.catalogIdentity) {
    const match = catalog.find((row) => row.catalogIdentity === line.catalogIdentity);
    if (match) return match;
  }
  const identity = normalizeCatalogIdentity(line.itemCode || "");
  const matches = catalog.filter((row) => normalizeCatalogIdentity(row.itemCode) === identity);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) return { matchStatus: "ambiguous" };
  return { matchStatus: "unmatched" };
}

function quarantined(line, catalogRow, context) {
  const identity = catalogRow?.catalogIdentity || line.catalogIdentity || "";
  const sku = normalizeCatalogIdentity(line.itemCode || catalogRow?.itemCode || "");
  const skus = context.quarantine?.quarantinedSkus || context.quarantine?.excludedSkus || [];
  const persisted = context.quarantine?.persistedExclusions || [];
  return Boolean(
    (identity && context.quarantine?.excludedIdentities?.has?.(identity))
    || persisted.some((row) => row.rowIdentity === identity || normalizeCatalogIdentity(row.payload?.itemCode || "") === sku)
    || skus.includes(sku)
    || skus.includes(normalizeCatalogIdentity(catalogRow?.itemCode || ""))
  );
}

export function simulateTransferLine(line, context = {}) {
  const errors = [];
  const catalogRow = resolveCatalog(line, context.catalog || []);
  if (catalogRow.matchStatus === "unmatched") errors.push("Unmatched item code");
  if (catalogRow.matchStatus === "ambiguous") errors.push("Ambiguous SKU match");
  const resolved = {
    ...line,
    productId: catalogRow.productId || line.productId || null,
    variantId: catalogRow.variantId || line.variantId || null,
    catalogIdentity: catalogRow.catalogIdentity || line.catalogIdentity || (
      catalogRow.productId
        ? catalogIdentityKey({ itemCode: catalogRow.itemCode || line.itemCode, productId: catalogRow.productId, variantId: catalogRow.variantId })
        : ""
    ),
    itemCode: preserveItemCode(line.itemCode || catalogRow.itemCode || ""),
  };
  if (quarantined(resolved, catalogRow, context)) errors.push("Quarantined catalog identity is excluded from operational posting");
  const conversion = transferConversionFor(resolved, context);
  if (conversion.blocked) errors.push(conversion.reason === "missing_conversion_factor" || conversion.reason === "missing_busy_unit"
    ? "Verified UOM conversion is missing"
    : conversion.reason === "missing_configuration_pointer"
      ? "UOM conversion is blocked: confirm this product's stock unit in Inventory first"
      : "UOM conversion is blocked");
  if (conversion.assumedFactorOne) errors.push("Conversion factor 1 was assumed");
  const qty = quantityText(conversion.inventoryQuantity ?? line.quantity);
  const sourceKey = resolved.catalogIdentity || resolved.itemCode;
  const sourceBefore = quantityNumber(context.sourceQtyByIdentity?.get?.(sourceKey) ?? context.sourceQtyByIdentity?.[sourceKey]);
  const destBefore = quantityNumber(context.destinationQtyByIdentity?.get?.(sourceKey) ?? context.destinationQtyByIdentity?.[sourceKey]);
  const reserved = quantityNumber(context.reservedQtyByIdentity?.get?.(sourceKey) ?? context.reservedQtyByIdentity?.[sourceKey] ?? context.reservedQtyByIdentity?.get?.(resolved.itemCode) ?? 0) || 0;
  const available = sourceBefore === null ? null : sourceBefore - reserved;
  const sourceCountDate = context.sourceCountDates?.get?.(sourceKey) || context.sourceCountDates?.get?.(resolved.itemCode) || "";
  const destCountDate = context.destinationCountDates?.get?.(sourceKey) || context.destinationCountDates?.get?.(resolved.itemCode) || "";
  if (sourceBefore === null) errors.push("Source physical stock is not recorded");
  if (destBefore === null) errors.push("Destination physical stock is not recorded");
  if (context.currentBusyStockReadable) {
    if (!sourceCountDate || !destCountDate || sourceCountDate !== context.snapshotDate || destCountDate !== context.snapshotDate) {
      errors.push("Physical count cutoff is incompatible with the verified BUSY snapshot");
    }
  }
  if (qty && sourceBefore !== null && Number(qty) > sourceBefore) errors.push("Transfer would create negative source stock");
  if (qty && available !== null && Number(qty) > available && reserved > 0) {
    errors.push("Transfer would overcommit reserved source stock");
  }
  const sourceAfter = sourceBefore === null || !qty ? null : quantityText(sourceBefore - Number(qty));
  const destAfter = !qty || destBefore === null ? null : quantityText(destBefore + Number(qty));
  const combinedBefore = sourceBefore === null || destBefore === null ? null : quantityText(sourceBefore + destBefore);
  const combinedAfter = sourceAfter === null || destAfter === null ? null : quantityText(Number(sourceAfter) + Number(destAfter));
  return {
    ...resolved,
    quantity: quantityText(line.quantity),
    inventoryQuantity: qty || null,
    conversion: {
      ok: Boolean(conversion.ok),
      assumedFactorOne: false,
      inventoryQuantity: conversion.inventoryQuantity ?? null,
      inventoryUom: conversion.inventoryUom || line.uom || "",
      reason: conversion.reason || null,
    },
    sourceBefore: sourceBefore === null ? null : quantityText(sourceBefore),
    destinationBefore: destBefore === null ? null : quantityText(destBefore),
    reservedQuantity: quantityText(reserved),
    availableQuantity: available === null ? null : quantityText(available),
    sourceAfter,
    destinationAfter: destAfter,
    combinedBefore,
    combinedAfter,
    companyStockConserved: combinedBefore !== null && combinedBefore === combinedAfter,
    busyMainStoreUnchanged: true,
    errors,
    blocked: errors.length > 0,
  };
}

export function simulateTransfer(payload = {}, context = {}) {
  const source = String(payload.sourceBucket || "").trim();
  const destination = String(payload.destinationBucket || "").trim();
  const errors = [];
  if (!["shop", "warehouse"].includes(source) || !["shop", "warehouse"].includes(destination)) {
    errors.push("Source and destination must be shop or warehouse");
  }
  if (source && source === destination) errors.push("Same-location transfer is not allowed");
  const lines = (payload.lines || []).map((line) => simulateTransferLine(line, context));
  if (!lines.length) errors.push("At least one transfer line is required");
  return {
    sourceBucket: source,
    destinationBucket: destination,
    lines,
    errors,
    blocked: errors.length > 0 || lines.some((line) => line.blocked),
    companyStockConserved: lines.every((line) => line.companyStockConserved),
    busyMainStoreUnchanged: true,
    operationalStockChanged: false,
    gates: MOVEMENT_GATES,
    matchingSha256: sha256(lines.map((line) => [line.catalogIdentity, line.inventoryQuantity, line.sourceAfter, line.destinationAfter].join("|")).join("\n")),
  };
}

export function simulatePartialReceipt(transfer, receipts = []) {
  const lines = (transfer.lines || []).map((line) => {
    const receipt = receipts.find((row) => String(row.lineId || row.itemCode) === String(line.id || line.itemCode)) || {};
    const transferred = quantityNumber(line.inventoryQuantity || line.quantity) || 0;
    const received = quantityNumber(receipt.receivedQuantity);
    const discrepancy = received === null ? null : quantityText(transferred - received);
    const errors = [];
    if (received === null) errors.push("Received quantity is required");
    if (received !== null && received < 0) errors.push("Received quantity cannot be negative");
    if (received !== null && received - transferred > 1e-9) errors.push("Received quantity cannot exceed transferred quantity");
    return {
      ...line,
      receivedQuantity: received === null ? null : quantityText(received),
      discrepancyQuantity: discrepancy,
      discrepancy: received !== null && Math.abs(transferred - received) > 1e-9,
      errors,
    };
  });
  return {
    lines,
    partial: lines.some((line) => line.discrepancy),
    blocked: lines.some((line) => line.errors.length),
    operationalStockChanged: false,
  };
}

export function simulateAdjustment(payload = {}, context = {}) {
  const errors = [];
  const reason = String(payload.reason || "").trim();
  if (!ADJUSTMENT_REASONS.includes(reason)) errors.push("Adjustment reason is required");
  if (!String(payload.evidence || payload.supportingEvidence || "").trim()) errors.push("Supporting evidence is required");
  const qty = quantityText(payload.quantity);
  if (!qty || Number(qty) <= 0) errors.push("Adjustment quantity must be greater than zero");
  const catalogRow = resolveCatalog(payload, context.catalog || []);
  if (catalogRow.matchStatus === "unmatched") errors.push("Unmatched item code");
  if (catalogRow.matchStatus === "ambiguous") errors.push("Ambiguous SKU match");
  const line = {
    ...payload,
    productId: catalogRow.productId || payload.productId || null,
    variantId: catalogRow.variantId || payload.variantId || null,
    catalogIdentity: catalogRow.catalogIdentity || payload.catalogIdentity || "",
    itemCode: preserveItemCode(payload.itemCode || catalogRow.itemCode || ""),
    quantity: qty,
    uom: payload.uom || payload.inventoryUom,
  };
  if (quarantined(line, catalogRow, context)) errors.push("Quarantined catalog identity is excluded from operational posting");
  const conversion = conversionFor(line, context);
  if (conversion.blocked) errors.push("Verified UOM conversion is missing");
  const inventoryQty = quantityText(conversion.inventoryQuantity ?? qty);
  const decrease = ["damaged", "missing", "supplier_return", "write_off"].includes(reason)
    || (reason === "counting_correction" && String(payload.direction || payload.effect || "").toLowerCase() === "decrease");
  const sellable = ["excess", "counting_correction"].includes(reason);
  const overlap = (context.existingTransactions || []).some((row) => (
    normalizeCatalogIdentity(row.originalItemCode || row.itemCode) === normalizeCatalogIdentity(line.itemCode)
    && String(row.transactionDate || "") === String(payload.adjustmentDate || payload.date || "")
    && quantityText(row.quantity) === qty
    && ["purchase", "sale", "purchase_return", "sales_return"].includes(row.transactionType)
  ));
  if (overlap) errors.push("Adjustment overlaps an existing purchase, sales or return transaction");
  const duplicate = (context.previousAdjustments || []).some((row) => (
    row.status !== "reversed"
    && normalizeCatalogIdentity(row.itemCode) === normalizeCatalogIdentity(line.itemCode)
    && row.reason === reason
    && quantityText(row.quantity) === qty
    && String(row.adjustmentDate || "") === String(payload.adjustmentDate || payload.date || "")
  ));
  if (duplicate) errors.push("Duplicate adjustment already recorded");
  if (context.currentBusyStockReadable) {
    const identity = line.catalogIdentity || line.itemCode;
    const shopDate = context.shopCountDates?.get?.(identity) || context.shopCountDates?.get?.(line.itemCode) || "";
    const warehouseDate = context.warehouseCountDates?.get?.(identity) || context.warehouseCountDates?.get?.(line.itemCode) || "";
    if ((shopDate && shopDate !== context.snapshotDate) || (warehouseDate && warehouseDate !== context.snapshotDate)) {
      errors.push("Physical count cutoff is incompatible with the verified BUSY snapshot");
    }
    if (!shopDate && !warehouseDate) {
      errors.push("Approved physical count evidence is missing for the current BUSY snapshot cutoff");
    }
  }
  const signed = decrease ? `-${inventoryQty}` : inventoryQty;
  return {
    ...line,
    reason,
    sellableQuantity: sellable ? inventoryQty : "0.000000",
    nonSellableQuantity: sellable ? "0.000000" : inventoryQty,
    stockImpactPreview: errors.length ? "0.000000" : signed,
    conversion: {
      ok: Boolean(conversion.ok),
      assumedFactorOne: false,
      inventoryQuantity: inventoryQty,
      inventoryUom: conversion.inventoryUom || "",
    },
    errors,
    blocked: errors.length > 0,
    operationalStockChanged: false,
    gates: MOVEMENT_GATES,
  };
}

function verifiedSaleQuantity(sale, context = {}) {
  if (context.unitConfig && (sale.productId || context.productId)) {
    const conversion = convertBusyQuantityToInventoryUom(context.unitConfig, {
      productId: sale.productId || context.productId,
      quantity: sale.quantity,
      uom: sale.uom || sale.originalUom || sale.inventoryUom,
    });
    if (!conversion.ok || conversion.assumedFactorOne || conversion.inventoryQuantity == null) {
      return { ok: false, reason: "Verified UOM conversion is missing" };
    }
    return {
      ok: true,
      quantity: quantityText(conversion.inventoryQuantity),
      uom: conversion.inventoryUom || sale.uom || "",
    };
  }
  if (
    sale.conversion?.ok === true
    && sale.conversion?.assumedFactorOne !== true
    && sale.conversion?.inventoryQuantity != null
    && String(sale.uom || sale.originalUom || sale.conversion.inventoryUom || "").trim()
  ) {
    return {
      ok: true,
      quantity: quantityText(sale.conversion.inventoryQuantity),
      uom: sale.uom || sale.originalUom || sale.conversion.inventoryUom,
    };
  }
  return { ok: false, reason: "Verified UOM conversion is missing" };
}

export function matchBillToCutSales(caseRow, sales = [], context = {}) {
  const item = normalizeCatalogIdentity(caseRow.itemCode || "");
  let remaining = quantityNumber(caseRow.remainingQuantity ?? caseRow.difference) || 0;
  const already = new Set((caseRow.matchedVoucherLines || []).map((row) => row.stableVoucherLineIdentity).filter(Boolean));
  const usedElsewhere = context.usedVoucherLines instanceof Set
    ? context.usedVoucherLines
    : new Set(context.usedVoucherLines || []);
  const billToCutAllocated = (caseRow.allocations || [])
    .filter((row) => String(row.reasonCategory || row.reason || "") === "bill_to_cut")
    .reduce((sum, row) => sum + (quantityNumber(row.quantity) || 0), 0);
  const alreadyMatchedQty = (caseRow.matchedVoucherLines || [])
    .reduce((sum, row) => sum + (quantityNumber(row.quantity) || 0), 0);
  let unmatchedAllocated = Math.max(0, billToCutAllocated - alreadyMatchedQty);
  const matches = [];
  for (const sale of sales) {
    if (!["sale", "sales_return"].includes(sale.transactionType) && sale.importType !== "sales") continue;
    if (normalizeCatalogIdentity(sale.originalItemCode || sale.itemCode) !== item) continue;
    if (sale.quarantined) {
      matches.push({
        voucherIdentity: sale.voucherIdentity,
        status: "evidence_only",
        reason: "Quarantined catalog identity is excluded from BTC voucher matching",
      });
      continue;
    }
    if (sale.approvedEvidence !== true) {
      matches.push({
        voucherIdentity: sale.voucherIdentity,
        status: "evidence_only",
        reason: "Later BUSY voucher matching requires approved STEP45-C sales evidence",
      });
      continue;
    }
    if (!sale.stableVoucherLineIdentity) {
      matches.push({
        voucherIdentity: sale.voucherIdentity,
        status: "evidence_only",
        reason: "Genuine BUSY sales rows without stable voucher-line identity cannot complete BTC resolution",
      });
      continue;
    }
    const verified = verifiedSaleQuantity(sale, context);
    if (!verified.ok) {
      matches.push({
        voucherIdentity: sale.voucherIdentity,
        voucherLineId: sale.voucherLineId,
        status: "evidence_only",
        stableVoucherLineIdentity: sale.stableVoucherLineIdentity,
        reason: verified.reason,
      });
      continue;
    }
    if (already.has(sale.stableVoucherLineIdentity)) {
      matches.push({
        voucherIdentity: sale.voucherIdentity,
        voucherLineId: sale.voucherLineId,
        quantity: verified.quantity,
        status: "already_matched",
        stableVoucherLineIdentity: sale.stableVoucherLineIdentity,
        reason: "This BUSY sales voucher was already applied to the BTC case",
      });
      continue;
    }
    if (usedElsewhere.has(sale.stableVoucherLineIdentity)) {
      matches.push({
        voucherIdentity: sale.voucherIdentity,
        voucherLineId: sale.voucherLineId,
        quantity: verified.quantity,
        status: "already_matched",
        stableVoucherLineIdentity: sale.stableVoucherLineIdentity,
        reason: "This BUSY sales voucher quantity already resolved another BTC case",
      });
      continue;
    }
    const qty = quantityNumber(verified.quantity) || 0;
    const allocatedCover = Math.min(qty, unmatchedAllocated);
    const remainingNeed = qty - allocatedCover;
    if (remainingNeed - remaining > 1e-9) {
      matches.push({
        voucherIdentity: sale.voucherIdentity,
        voucherLineId: sale.voucherLineId,
        quantity: verified.quantity,
        status: "evidence_only",
        stableVoucherLineIdentity: sale.stableVoucherLineIdentity,
        reason: "BUSY voucher quantity exceeds the remaining verified BTC difference",
      });
      continue;
    }
    unmatchedAllocated -= allocatedCover;
    remaining -= remainingNeed;
    already.add(sale.stableVoucherLineIdentity);
    usedElsewhere.add(sale.stableVoucherLineIdentity);
    matches.push({
      voucherIdentity: sale.voucherIdentity,
      voucherLineId: sale.voucherLineId,
      quantity: verified.quantity,
      uom: verified.uom,
      status: "matched",
      stableVoucherLineIdentity: sale.stableVoucherLineIdentity,
      remainingReducedBy: quantityText(remainingNeed),
      cStockImpactAlreadyRecorded: sale.status === "eligible" && Number(sale.stockImpactPreview || 0) !== 0,
      duplicateDeductionPrevented: true,
    });
  }
  const matchedQty = matches
    .filter((row) => row.status === "matched")
    .reduce((sum, row) => sum + (quantityNumber(row.quantity) || 0), 0);
  return {
    matches,
    matchedQuantity: quantityText(matchedQty),
    remainingAfterMatch: quantityText(Math.max(0, remaining)),
    duplicateDeductionPrevented: matchedQty > 0 || matches.some((row) => row.status === "already_matched" || row.duplicateDeductionPrevented),
    busyStockChanged: false,
    postingConfirmed: false,
  };
}

export function futureBusyMovementAdapter() {
  return {
    enabled: false,
    networkEnabled: false,
    inventedEndpoints: false,
    documentationPending: true,
  };
}

export function classifyBtcResolution({ allocated = 0, difference = 0, postingConfirmed = false, rejected = false, busyEvidence = false } = {}) {
  if (rejected) return "rejected";
  const absDiff = Math.abs(quantityNumber(difference) || 0);
  const allocatedQty = quantityNumber(allocated) || 0;
  if (allocatedQty <= 0) return "prepared";
  if (allocatedQty + 1e-9 < absDiff) return "allocated";
  if (!postingConfirmed) return "awaiting_busy_posting";
  if (!busyEvidence) return "posting_confirmed";
  return "resolved";
}

export function previewSheetRows({ worksheetKey, rows = [], previous = [] } = {}) {
  const previousByIdentity = new Map(previous.map((row) => [row.rowIdentity, row]));
  const seen = new Set();
  const accepted = [];
  const duplicates = [];
  const conflicts = [];
  for (const row of rows) {
    const identity = String(row.rowIdentity || row.transferRef || row.caseRef || row.itemCode || "").trim();
    const hash = sha256(JSON.stringify({
      identity,
      quantity: row.quantity || row.remainingQuantity || "",
      status: row.status || "",
      staff: row.staffRemarks || row.remarks || "",
    }));
    if (!identity) {
      conflicts.push({ ...row, reason: "Row identity is required" });
      continue;
    }
    if (seen.has(identity)) {
      duplicates.push({ ...row, rowIdentity: identity, reason: "Duplicate sheet submission" });
      continue;
    }
    seen.add(identity);
    const prior = previousByIdentity.get(identity);
    if (prior && prior.rowHash && row.expectedHash && prior.rowHash !== row.expectedHash) {
      conflicts.push({ ...row, rowIdentity: identity, reason: "Concurrent edit conflict" });
      continue;
    }
    accepted.push({
      ...row,
      rowIdentity: identity,
      rowHash: hash,
      staffEnteredPreserved: true,
      protectedFieldsUnchanged: true,
      worksheetKey,
    });
  }
  return {
    worksheetKey,
    accepted,
    duplicates,
    conflicts,
    googleApiEnabled: false,
    schedulerEnabled: false,
    liveExecutionEnabled: false,
  };
}
