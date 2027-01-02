import crypto from "node:crypto";
import { preserveItemCode } from "./inventory-reconciliation.js";
import { catalogIdentityKey, normalizeCatalogIdentity } from "./catalog-identity-conflicts.js";
import { classifySnapshotBoundary } from "./inventory-spreadsheet-mapping.js";
import { convertBusyQuantityToInventoryUom } from "./busy-verified-snapshot.service.js";

export const TRANSACTION_GATES = {
  postingEnabled: false,
  schedulerEnabled: false,
  busyApiNetworkEnabled: false,
  googleSheetsSyncEnabled: false,
  operationalStockWrites: false,
  websiteStockWrites: false,
};

export const TRANSACTION_TYPES = [
  "purchase",
  "sale",
  "purchase_return",
  "sales_return",
  "cancellation",
  "voucher_amendment",
];

const TYPE_SET = new Set(TRANSACTION_TYPES);

function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

export function dateOnly(value) {
  if (!value) return "";
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  const text = String(value).trim();
  const iso = text.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const dmy = text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2].padStart(2, "0")}-${dmy[1].padStart(2, "0")}`;
  return "";
}

export function quantityText(value) {
  if (value === null || value === undefined || value === "") return "";
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return String(value).trim();
}

function signedImpact(transactionType, inventoryQuantity) {
  if (inventoryQuantity === null || inventoryQuantity === undefined || inventoryQuantity === "") return null;
  const qty = quantityText(inventoryQuantity);
  if (transactionType === "purchase" || transactionType === "sales_return") return qty;
  if (transactionType === "sale" || transactionType === "purchase_return") {
    return qty.startsWith("-") ? qty.slice(1) : `-${qty}`;
  }
  if (transactionType === "cancellation" || transactionType === "voucher_amendment") return "0";
  return null;
}

export function classifyVoucherType(value, fallback = "") {
  const text = String(value || "").trim().toLowerCase();
  if (!text) return fallback;
  if (/(purchase\s*return|purc\.?\s*return|debit\s*note)/.test(text)) return "purchase_return";
  if (/(sales?\s*return|credit\s*note)/.test(text)) return "sales_return";
  if (/(cancel)/.test(text)) return "cancellation";
  if (/(amend)/.test(text)) return "voucher_amendment";
  if (/(sale|invoice)/.test(text)) return "sale";
  if (/(purchase)/.test(text)) return "purchase";
  return fallback;
}

export function normalizeInventoryTransaction(raw = {}, { source = "excel" } = {}) {
  const fallbackType = raw.importType === "sales" ? "sale" : raw.importType === "purchase" ? "purchase" : "";
  const transactionType = TYPE_SET.has(String(raw.transactionType || "").trim())
    ? String(raw.transactionType).trim()
    : classifyVoucherType(raw.voucherType, fallbackType);
  const originalItemCode = preserveItemCode(raw.originalItemCode || raw.itemCode || "");
  const voucherIdentity = preserveItemCode(raw.voucherIdentity || raw.billNo || raw.voucherNo || "").trim();
  const voucherLineId = preserveItemCode(raw.voucherLineId || raw.lineId || "").trim();
  const transactionDate = dateOnly(raw.transactionDate || raw.date);
  const quantity = quantityText(raw.quantity ?? raw.qty);
  const uom = String(raw.uom || raw.unit || "").trim();
  const materialCentre = String(raw.materialCentre || "").trim();
  const websiteOrderRef = preserveItemCode(raw.websiteOrderRef || raw.orderNumber || "").trim();
  const originalVoucherIdentity = preserveItemCode(raw.originalVoucherIdentity || raw.originalBillNo || "").trim();
  const sourceRow = raw.sourceRow || raw.rowNumber || null;
  const errors = [...(raw.errors || [])];
  if (!TYPE_SET.has(transactionType)) errors.push("Transaction type is required");
  if (!originalItemCode.trim()) errors.push("Item code is required");
  if (!voucherIdentity) errors.push("Voucher identity is required");
  if (!transactionDate) errors.push("Transaction date is required");
  if (quantity === "" || !Number.isFinite(Number(quantity))) errors.push("Quantity is required");
  if (!uom) errors.push("UOM is required");
  const stableVoucherLineIdentity = voucherIdentity && voucherLineId
    ? `${transactionType}|${voucherIdentity}|${voucherLineId}|${originalItemCode.trim()}`
    : "";
  return {
    source: source === "busy_api" || source === "busy_api_fake" || source === "manual" ? source : "excel",
    transactionType,
    originalItemCode,
    voucherIdentity,
    voucherLineId,
    sourceLineIdentity: sourceRow ? `row:${sourceRow}` : (voucherLineId ? `line:${voucherLineId}` : ""),
    stableVoucherLineIdentity,
    postingIdentityAvailable: Boolean(stableVoucherLineIdentity),
    transactionDate,
    materialCentre,
    quantity,
    uom,
    websiteOrderRef,
    originalVoucherIdentity,
    particulars: String(raw.particulars || "").trim(),
    itemAmount: raw.itemAmount ?? null,
    barcode: preserveItemCode(raw.barcode || "").trim(),
    voucherType: String(raw.voucherType || "").trim(),
    sourceRow,
    errors,
  };
}

function uniqueCatalogMatch(code, catalog = []) {
  const identity = normalizeCatalogIdentity(code);
  if (!identity) return { matchStatus: "invalid", matches: [] };
  const matches = catalog.filter((row) => normalizeCatalogIdentity(row.itemCode) === identity);
  if (matches.length === 1) return { matchStatus: "mapped", ...matches[0], matches };
  if (matches.length > 1) return { matchStatus: "ambiguous", matches };
  return { matchStatus: "unmatched", matches: [] };
}

function resolveMapping(tx, context) {
  const approved = context.approvedMappings instanceof Map
    ? context.approvedMappings.get(normalizeCatalogIdentity(tx.originalItemCode))
    : null;
  if (approved?.catalogIdentity) {
    const catalog = (context.catalog || []).find((row) => row.catalogIdentity === approved.catalogIdentity);
    if (catalog) return { matchStatus: "mapped", mappingSource: "approved_busy_mapping", ...catalog };
  }
  const unique = uniqueCatalogMatch(tx.originalItemCode, context.catalog || []);
  return { ...unique, mappingSource: unique.matchStatus === "mapped" ? "unique_catalog_sku" : unique.matchStatus };
}

function paymentClass(order = {}) {
  const blob = `${order.payment_method || ""} ${order.payment_status || ""} ${order.payment_mode || ""}`.toLowerCase();
  if (/partial/.test(blob)) return "Partial COD";
  if (/cod|cash on delivery/.test(blob)) return "Full COD";
  if (/paid|online|razorpay|prepaid/.test(blob)) return "Full Online";
  return String(order.payment_status || order.payment_method || "").trim() || "Unknown";
}

function websiteOrdersForRef(ref, ordersByRef) {
  if (!ref) return [];
  return ordersByRef.get(String(ref)) || [];
}

export function matchWebsiteSale(tx, context = {}) {
  if (!["sale", "sales_return", "cancellation"].includes(tx.transactionType)) {
    return { saleSource: "", websiteMatched: false, matchingBasis: "not_applicable" };
  }
  const refs = [...new Set([tx.websiteOrderRef, tx.voucherIdentity].filter(Boolean))];
  const ordersByRef = context.websiteOrdersByRef instanceof Map ? context.websiteOrdersByRef : new Map();
  const matched = [];
  for (const ref of refs) {
    for (const order of websiteOrdersForRef(ref, ordersByRef)) {
      if (!matched.some((row) => Number(row.id) === Number(order.id))) matched.push(order);
    }
  }
  if (matched.length > 1) {
    return {
      saleSource: "unresolved",
      websiteMatched: false,
      matchingBasis: "ambiguous_order_reference",
      reason: "Ambiguous website order identity; amount, customer name, SKU and date were not used",
    };
  }
  if (!matched.length) {
    if (!tx.voucherIdentity) {
      return {
        saleSource: "unresolved",
        websiteMatched: false,
        matchingBasis: "missing_voucher_identity",
        reason: "Sale identity cannot be established without a voucher reference",
      };
    }
    return {
      saleSource: "offline_shop",
      websiteMatched: false,
      matchingBasis: "no_authoritative_website_reference",
      reason: "No website order reference matched this voucher",
    };
  }
  const order = matched[0];
  if (/cancel/i.test(String(order.order_status || ""))) {
    return {
      saleSource: "website",
      websiteMatched: true,
      websiteOrderId: order.id,
      websiteOrderNumber: order.order_number || order.sequential_order_no || "",
      websiteAlreadyDeducted: false,
      physicalAlreadyDeducted: false,
      paymentClass: paymentClass(order),
      matchingBasis: "authoritative_order_reference",
      cancelledWebsiteOrder: true,
    };
  }
  const items = (context.websiteOrderItems || []).filter((row) => Number(row.order_id) === Number(order.id));
  const catalogSku = normalizeCatalogIdentity(tx.catalogSku || tx.mappedSku || "");
  const original = normalizeCatalogIdentity(tx.originalItemCode);
  const line = items.find((row) => {
    const sku = normalizeCatalogIdentity(row.variant_sku || row.sku || "");
    return sku && (sku === original || (catalogSku && sku === catalogSku));
  }) || items.find((row) => tx.productId && Number(row.product_id) === Number(tx.productId) && !normalizeCatalogIdentity(row.variant_sku || ""));
  if (!line) {
    return {
      saleSource: "unresolved",
      websiteMatched: true,
      websiteOrderId: order.id,
      websiteOrderNumber: order.order_number || order.sequential_order_no || "",
      matchingBasis: "order_reference_without_verified_line",
      reason: "Website order matched but verified line identity is unavailable",
      paymentClass: paymentClass(order),
    };
  }
  return {
    saleSource: "website",
    websiteMatched: true,
    websiteOrderId: order.id,
    websiteOrderNumber: order.order_number || order.sequential_order_no || "",
    websiteOrderItemRef: String(line.id),
    websiteAlreadyDeducted: true,
    physicalAlreadyDeducted: Boolean(order.physical_stock_deducted_at),
    paymentClass: paymentClass(order),
    matchingBasis: "authoritative_order_reference_and_verified_line",
  };
}

function conversionFor(tx, mapping, context) {
  if (mapping.matchStatus !== "mapped" || !mapping.productId) {
    return { ok: false, blocked: true, reason: "unmapped_item", assumedFactorOne: false };
  }
  if (mapping.variantId) {
    return { ok: false, blocked: true, reason: "variant_conversion_unverified", assumedFactorOne: false };
  }
  return convertBusyQuantityToInventoryUom(context.unitConfig, {
    productId: mapping.productId,
    quantity: tx.quantity,
    uom: tx.uom,
  });
}

function previousByStable(context) {
  return context.previousStableIdentities instanceof Set ? context.previousStableIdentities : new Set();
}

function previousWebsiteLines(context) {
  return context.previousWebsiteLineRefs instanceof Set ? context.previousWebsiteLineRefs : new Set();
}

function previousVouchers(context) {
  return context.previousVoucherLines instanceof Map ? context.previousVoucherLines : new Map();
}

function previousFingerprints(context) {
  return context.previousVoucherFingerprints instanceof Set ? context.previousVoucherFingerprints : new Set();
}

export function voucherFingerprintBase(tx) {
  return [
    tx.transactionType || "",
    tx.voucherIdentity || "",
    normalizeCatalogIdentity(tx.originalItemCode || ""),
    tx.transactionDate || "",
    quantityText(tx.quantity),
    String(tx.uom || "").trim(),
  ].join("|");
}

export function voucherFingerprint(tx, occurrence = 1) {
  return `${voucherFingerprintBase(tx)}|${occurrence}`;
}

export function processInventoryTransactions(rawTransactions = [], context = {}) {
  const snapshotDate = dateOnly(context.snapshotDate || context.snapshot?.snapshotDate || "");
  const processed = [];
  const seenStable = new Set();
  const seenWebsiteLines = new Set();
  const seenFingerprints = new Set();
  const fingerprintCounts = new Map();
  const counts = {
    new: 0,
    duplicate: 0,
    already_accounted: 0,
    ambiguous: 0,
    rejected: 0,
    eligible: 0,
  };

  for (const raw of rawTransactions) {
    const tx = raw.transactionType && raw.stableVoucherLineIdentity !== undefined
      ? raw
      : normalizeInventoryTransaction(raw, { source: raw.source || context.source || "excel" });
    const errors = [...(tx.errors || [])];
    const mapping = resolveMapping(tx, context);
    if (mapping.matchStatus === "unmatched") errors.push("Unmatched item code");
    if (mapping.matchStatus === "ambiguous") errors.push("Ambiguous SKU match");
    const catalogIdentity = mapping.catalogIdentity || (mapping.productId
      ? catalogIdentityKey({ itemCode: mapping.itemCode || tx.originalItemCode, productId: mapping.productId, variantId: mapping.variantId })
      : "");
    const quarantinedSkus = context.quarantine?.quarantinedSkus || context.quarantine?.excludedSkus || [];
    const quarantined = Boolean(
      (catalogIdentity && context.quarantine?.excludedIdentities?.has?.(catalogIdentity))
      || quarantinedSkus.includes(normalizeCatalogIdentity(tx.originalItemCode))
      || quarantinedSkus.includes(normalizeCatalogIdentity(mapping.itemCode || ""))
    );
    if (quarantined) errors.push("Quarantined catalog identity is excluded from operational posting");

    const conversion = conversionFor({ ...tx, productId: mapping.productId }, mapping, context);
    if (mapping.matchStatus === "mapped" && conversion.blocked) {
      errors.push(conversion.reason === "missing_conversion_factor" || conversion.reason === "missing_busy_unit"
        ? "Verified UOM conversion is missing"
        : "UOM conversion is blocked");
    }
    if (conversion.assumedFactorOne) errors.push("Conversion factor 1 was assumed");

    const website = matchWebsiteSale({
      ...tx,
      productId: mapping.productId,
      catalogSku: mapping.itemCode,
      mappedSku: mapping.itemCode,
    }, context);
    if (website.saleSource === "unresolved") errors.push(website.reason || "Sale identity is unresolved");

    const snapshotBoundary = classifySnapshotBoundary(tx.transactionDate, snapshotDate);
    if (!snapshotDate) errors.push("Verified BUSY snapshot cutoff is unavailable");
    if (snapshotBoundary === "pre_snapshot") errors.push("Transaction is already included in the BUSY snapshot and must not be replayed");
    if (snapshotBoundary === "same_day_cutoff_unknown") errors.push("Same-day snapshot cut-off is unknown; manual review required");
    if (snapshotBoundary === "unknown" && snapshotDate) errors.push("Transaction date cannot be compared with the snapshot cutoff");

    const previous = previousVouchers(context).get(tx.stableVoucherLineIdentity)
      || [...previousVouchers(context).values()].find((item) => (
        String(item.voucherIdentity) === String(tx.originalVoucherIdentity || tx.voucherIdentity)
        && String(item.voucherLineId) === String(tx.voucherLineId)
        && String(item.originalItemCode) === String(tx.originalItemCode)
      ));
    const fingerprintBase = voucherFingerprintBase(tx);
    const occurrence = (fingerprintCounts.get(fingerprintBase) || 0) + 1;
    fingerprintCounts.set(fingerprintBase, occurrence);
    const fingerprint = voucherFingerprint(tx, occurrence);
    const duplicateStable = Boolean(
      tx.stableVoucherLineIdentity
      && (previousByStable(context).has(tx.stableVoucherLineIdentity) || seenStable.has(tx.stableVoucherLineIdentity))
    );
    const duplicateFingerprint = Boolean(
      previousFingerprints(context).has(fingerprint) || seenFingerprints.has(fingerprint)
    );
    const duplicateFile = Boolean(context.duplicateFile);
    if (duplicateFile) errors.push("Duplicate register file already staged");
    if (duplicateStable) errors.push("Duplicate voucher line already staged");
    if (duplicateFingerprint) errors.push("Duplicate voucher identity already staged from Excel or BUSY API");
    if (context.overlappingPeriod) errors.push("Overlapping register period requires review");

    let amendment = false;
    if (tx.transactionType === "voucher_amendment" || previous) {
      if (previous && (
        quantityText(previous.quantity) !== quantityText(tx.quantity)
        || String(previous.originalItemCode) !== String(tx.originalItemCode)
        || String(previous.uom) !== String(tx.uom)
      )) {
        amendment = true;
      }
      if (tx.transactionType === "voucher_amendment" && !previous && !tx.originalVoucherIdentity) {
        errors.push("Voucher amendment requires the original voucher identity");
      }
    }

    const websiteLineKey = website.websiteOrderItemRef ? `web:${website.websiteOrderId}:${website.websiteOrderItemRef}` : "";
    const websiteDuplicate = Boolean(
      websiteLineKey && (previousWebsiteLines(context).has(websiteLineKey) || seenWebsiteLines.has(websiteLineKey))
    );
    if (websiteDuplicate) errors.push("Website order line already accounted from another source");

    let status = "new";
    if (errors.some((message) => /is required$|Unmatched item|Ambiguous SKU|Quarantined|UOM conversion|Conversion factor 1/i.test(message)) || mapping.matchStatus === "invalid") {
      status = "rejected";
    } else if (
      !tx.postingIdentityAvailable
      || mapping.matchStatus === "ambiguous"
      || website.saleSource === "unresolved"
      || snapshotBoundary === "same_day_cutoff_unknown"
      || snapshotBoundary === "unknown"
      || !snapshotDate
      || context.overlappingPeriod
      || amendment
    ) {
      status = "ambiguous";
    } else if (duplicateFile || duplicateStable || websiteDuplicate || duplicateFingerprint) {
      status = "duplicate";
    } else if (snapshotBoundary === "pre_snapshot" || website.websiteAlreadyDeducted || website.cancelledWebsiteOrder) {
      status = "already_accounted";
    } else if (errors.length) {
      status = "rejected";
    } else {
      status = "eligible";
    }

    const restoreEvidence = ["sales_return", "cancellation"].includes(tx.transactionType)
      ? Boolean(tx.originalVoucherIdentity && (previousByStable(context).has(`${tx.transactionType === "cancellation" ? "sale" : "sale"}|${tx.originalVoucherIdentity}|${tx.voucherLineId}|${tx.originalItemCode}`) || website.websiteMatched))
      : true;
    if (["sales_return", "cancellation"].includes(tx.transactionType) && !restoreEvidence) {
      status = status === "rejected" ? status : "ambiguous";
      errors.push("Return or cancellation restoration requires original voucher evidence");
    }

    let stockImpactPreview = "0";
    if (status === "eligible" && conversion.ok) {
      stockImpactPreview = signedImpact(tx.transactionType, conversion.inventoryQuantity) || "0";
    } else if (status === "already_accounted" || website.websiteAlreadyDeducted || snapshotBoundary === "pre_snapshot") {
      stockImpactPreview = "0";
    }

    if (tx.stableVoucherLineIdentity) seenStable.add(tx.stableVoucherLineIdentity);
    if (websiteLineKey) seenWebsiteLines.add(websiteLineKey);
    seenFingerprints.add(fingerprint);
    counts[status] = (counts[status] || 0) + 1;

    processed.push({
      ...tx,
      matchStatus: mapping.matchStatus,
      mappingSource: mapping.mappingSource,
      productId: mapping.productId || null,
      variantId: mapping.variantId || null,
      catalogIdentity: catalogIdentity || null,
      mappedSku: mapping.itemCode || "",
      quarantined,
      conversion: {
        ok: Boolean(conversion.ok),
        blocked: Boolean(conversion.blocked),
        assumedFactorOne: false,
        inventoryQuantity: conversion.inventoryQuantity ?? null,
        inventoryUom: conversion.inventoryUom || "",
        factorToBase: conversion.factorToBase || null,
        inventoryFactorToBase: conversion.inventoryFactorToBase || null,
        reason: conversion.reason || null,
      },
      website,
      saleSource: website.saleSource || "",
      snapshotBoundary,
      snapshotDate: snapshotDate || null,
      voucherFingerprint: fingerprint,
      duplicateFile,
      duplicateStable,
      duplicateFingerprint,
      websiteDuplicate,
      amendment,
      restoreEvidence,
      status,
      postingBlocked: status !== "eligible" || !tx.postingIdentityAvailable,
      postingEnabled: false,
      stockImpactPreview,
      operationalStockChanged: false,
      errors: [...new Set(errors)],
    });
  }

  return {
    source: context.source || processed[0]?.source || "excel",
    snapshotDate: snapshotDate || null,
    counts,
    transactions: processed,
    postingEnabled: false,
    schedulerEnabled: false,
    busyApiNetworkEnabled: false,
    googleSheetsSyncEnabled: false,
    operationalStockChanged: false,
    websiteStockChanged: false,
    assumedFactorOne: false,
    matchingSha256: sha256(processed.map((row) => [
      row.source,
      row.transactionType,
      row.voucherIdentity,
      row.voucherLineId,
      row.originalItemCode,
      row.quantity,
      row.status,
    ].join("|")).join("\n")),
  };
}

export function transactionsFromNormalizedRegister(lines = [], { source = "excel", importType = "purchase" } = {}) {
  return (lines || []).map((line) => normalizeInventoryTransaction({
    ...line,
    importType,
    transactionType: line.transactionType || classifyVoucherType(line.voucherType, importType === "sales" ? "sale" : "purchase"),
    originalItemCode: line.originalItemCode || line.itemCode,
    voucherIdentity: line.voucherIdentity || line.billNo,
    transactionDate: line.transactionDate || line.date,
    quantity: line.quantity ?? line.qty,
    uom: line.uom || line.unit,
    sourceRow: line.sourceRow || line.rowNumber,
    websiteOrderRef: line.websiteOrderRef || "",
  }, { source }));
}
